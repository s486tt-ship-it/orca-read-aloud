using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;
using Rect = System.Windows.Rect;
using Endpoint = System.Windows.Automation.Text.TextPatternRangeEndpoint;

static partial class Reader {
    sealed class SelectionAnchor {
        public readonly string Key = "@" + Guid.NewGuid().ToString("N");
        public string Chat;
        public TextPatternRange Range;
    }
    static volatile SelectionAnchor selected;
    static volatile Mark mark;
    static volatile bool trackingFill = true; // Legacy workers never send FILL.
    static readonly AutoResetEvent markChanged = new AutoResetEvent(false);

    sealed class Mark {
        public string Source;
        public int Start, End;
        public Color Tint;
        public int TextStart, TextEnd;
        public string Digest;
        public bool Explicit;

        public Mark Revisit() {
            return new Mark { Source = Source, Start = Start, End = End, Tint = Tint,
                TextStart = TextStart, TextEnd = TextEnd, Digest = Digest, Explicit = true };
        }
        public static Mark Parse(string line) {
            string[] fields = line.Split(' ');
            int start, end;
            int rgb = 0x348BFF;
            if ((fields.Length != 4 && fields.Length != 5 && fields.Length != 8) || fields[0] != "MARK" ||
                fields[1].Length == 0 || fields[1] == "-" ||
                !Int32.TryParse(fields[2], out start) || !Int32.TryParse(fields[3], out end) ||
                start < 0 || end <= start) return null;
            if (fields.Length >= 5 && (fields[4].Length != 7 || fields[4][0] != '#' ||
                !Int32.TryParse(fields[4].Substring(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out rgb))) return null;
            var result = new Mark { Source = fields[1], Start = start, End = end, Tint = Color.FromArgb(255, Color.FromArgb(rgb)) };
            if (fields.Length == 8) {
                if (!Int32.TryParse(fields[5], out result.TextStart) || !Int32.TryParse(fields[6], out result.TextEnd) ||
                    result.TextStart < 0 || result.TextStart > start || result.TextEnd <= result.TextStart ||
                    result.TextEnd - result.TextStart > end - start || fields[7].Length != 44) return null;
                result.Digest = fields[7];
            }
            return result;
        }

        // Keep in sync with sourceMap in watch.mjs. The ordinal counts UTF-16
        // units, so identical sentences on opposite sides of a gallery differ.
        public static bool Layout(char c) {
            return c == '\uFFFC' || c == '\r' || c == '\n' || c == '\t' || c == ' ';
        }
        public static string Fingerprint(string plain) {
            using (var hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Encoding.Unicode.GetBytes(plain)));
        }
        bool Resolve(string text, out int start, out int end) {
            start = Start;
            end = End;
            if (Digest == null) return end <= text.Length;
            var plain = new StringBuilder(text.Length);
            for (int i = 0; i < text.Length; i++) {
                if (Layout(text[i])) continue;
                if (plain.Length == TextStart) start = i;
                plain.Append(text[i]);
                if (plain.Length == TextEnd) end = i + 1;
            }
            return plain.Length >= TextEnd && Fingerprint(plain.ToString()) == Digest;
        }

        // Chromium FindText can return the wrong run after a paragraph break.
        // Measure the actual UTF-16 prefix, since one UIA Character can span
        // several code units (emoji, combining marks or a CRLF).
        static bool Extend(TextPatternRange range, TextPatternRange scope, int length) {
            int actual = 0;
            for (int pass = 0; actual != length && pass < 8; ++pass) {
                if (range.MoveEndpointByUnit(Endpoint.End, TextUnit.Character, length - actual) == 0) return false;
                if (range.CompareEndpoints(Endpoint.End, scope, Endpoint.End) > 0)
                    range.MoveEndpointByRange(Endpoint.End, scope, Endpoint.End);
                actual = range.GetText(-1).Length;
            }
            return actual == length;
        }
        public TextPatternRange[] Find(TextPatternRange scope, string text) {
            int start, end;
            if (scope == null || !Resolve(text, out start, out end)) return null;
            var raw = scope.GetText(-1);
            var trimmed = raw.TrimStart();
            int leading = raw.Length - trimmed.Length;
            if (!trimmed.StartsWith(text, StringComparison.Ordinal)) return null;
            var match = scope.Clone();
            match.MoveEndpointByRange(Endpoint.End, scope, Endpoint.Start);
            if (!Extend(match, scope, leading + start)) return null;
            var ranges = new List<TextPatternRange>();
            // An inline image can be taller than the entire viewport. Never
            // paint its rectangle or use it as the scroll destination.
            while (start < end) {
                int next = start;
                while (next < end && Layout(text[next])) ++next;
                bool skip = next != start;
                if (!skip) {
                    while (next < end && text[next] != '\uFFFC') ++next;
                    // A newline adjacent to an object can include the object's
                    // rectangle even when GetText omits the object itself.
                    while (next > start && Layout(text[next - 1])) --next;
                }
                match.MoveEndpointByRange(Endpoint.Start, match, Endpoint.End);
                if (!Extend(match, scope, next - start) || match.GetText(-1) != text.Substring(start, next - start)) return null;
                if (!skip) ranges.Add(match.Clone());
                start = next;
            }
            return ranges.Count == 0 ? null : ranges.ToArray();
        }
    }

    // Scroll the text run itself. Chromium may ignore ScrollIntoView on the
    // document range, or clip offscreen runs to a single pixel at the pane edge.
    static void Reveal(TextPatternRange range, Rect clip) {
        var first = range.Clone();
        first.MoveEndpointByRange(Endpoint.End, range, Endpoint.Start);
        first.MoveEndpointByUnit(Endpoint.End, TextUnit.Character, 1);
        var run = first.GetEnclosingElement();
        object item;
        if (run != null && run.Current.BoundingRectangle.Height <= clip.Height &&
            run.TryGetCurrentPattern(ScrollItemPattern.Pattern, out item)) {
            ((ScrollItemPattern)item).ScrollIntoView();
        } else {
            range.ScrollIntoView(true);
        }
    }

    sealed class HighlightFrame {
        public Mark Target;
        public string Chat;
        public Rect Clip;
        public Rectangle[] Lines;
        public long Measured = Stopwatch.GetTimestamp();

        public bool Current(Snapshot s, Mark target) {
            return target == Target && s != null && s.Chat == Chat && s.Clip == Clip &&
                Stopwatch.GetTimestamp() - Measured < Stopwatch.Frequency / 5;
        }
    }

    // UIA ranges can silently point at a different run when Chromium replaces
    // part of a reply. Resolve afresh on each chat scan and reuse only between
    // scans, while sampling the geometry more often than the toolbar scan.
    sealed class HighlightTracker {
        Mark target;
        Snapshot snapshot;
        TextPatternRange[] ranges;
        Rectangle[] previous;
        bool checkedVisibility;
        long resolved;
        string chat, before, after;
        int slot = -1;

        // Virtualized replies can be recreated under a new runtime ID. Only
        // accept the exact same slot in this chat, between the same neighbors.
        // Find also requires the complete text fingerprint before any scroll.
        static string KeyAt(Snapshot s, int index) {
            return index >= 0 && index < s.Answers.Count ? s.Answers[index].Key : null;
        }

        TextPatternRange[] Resolve(Snapshot s) {
            if (target.Source.StartsWith("@")) {
                var origin = selected;
                if (origin == null || origin.Chat != s.Chat || origin.Key != target.Source) return null;
                return target.Find(origin.Range, origin.Range.GetText(-1).Trim());
            }
            if (slot >= 0 && chat != s.Chat) return null;
            int index = s.Answers.FindIndex(a => a.Key == target.Source);
            if (index < 0) {
                if (slot < 0 || target.Digest == null || slot >= s.Answers.Count ||
                    before != KeyAt(s, slot - 1) || after != KeyAt(s, slot + 1)) return null;
                index = slot;
            }
            string text;
            var scope = s.Answers[index].TextRange(out text);
            var found = target.Find(scope, text);
            if (found != null) {
                slot = index;
                chat = s.Chat;
                before = KeyAt(s, index - 1);
                after = KeyAt(s, index + 1);
            }
            return found;
        }

        public HighlightFrame Sample(Snapshot s, Mark next) {
            if (next != target) {
                if (target == null || next == null || next.Source != target.Source || next.Digest != target.Digest) slot = -1;
                target = next;
                checkedVisibility = false;
                snapshot = null;
            }
            if (s == null || target == null || s.Chat.Length == 0 || s.Clip.IsEmpty) {
                snapshot = null;
                ranges = null;
                previous = null;
                return null;
            }
            try {
                // Large conversations can take much longer than one scan
                // interval. Don't keep using a range until that scan finishes.
                if (snapshot != s || Stopwatch.GetTimestamp() - resolved >= Stopwatch.Frequency / 4) {
                    if (snapshot == null || snapshot.Chat != s.Chat || snapshot.Clip != s.Clip) previous = null;
                    snapshot = s;
                    ranges = Resolve(s);
                    resolved = Stopwatch.GetTimestamp();
                }
                if (ranges == null) {
                    previous = null;
                    return null;
                }
                var lines = VisibleLines(ranges.SelectMany(r => r.GetBoundingRectangles()), s.Clip);
                if (target != mark) return null;
                if (!checkedVisibility && (target.Explicit || lines.Length == 0)) {
                    // One scroll per request. A manual scroll after this must
                    // remain in effect, including during a pause or fill change.
                    Reveal(ranges[0], s.Clip);
                    checkedVisibility = true;
                    previous = null;
                    return null;
                }
                bool stable = previous != null && lines.SequenceEqual(previous);
                if (previous != null && !stable) resolved = 0;
                previous = lines;
                if (!stable) return null;
                checkedVisibility = true;
                return new HighlightFrame { Target = target, Chat = s.Chat, Clip = s.Clip, Lines = lines };
            } catch (Exception) {
                snapshot = null;
                ranges = null;
                previous = null;
                return null;
            }
        }
    }

    static volatile HighlightFrame highlight;
    static void TrackHighlight() {
        var tracker = new HighlightTracker();
        while (running) {
            var target = mark;
            var active = GetForegroundWindow();
            var s = target != null && (active == host || Ours(active)) && !IsIconic(host) ? current : null;
            highlight = tracker.Sample(s, target);
            markChanged.WaitOne(s == null ? 175 : 45);
        }
    }

    static Rectangle[] VisibleLines(IEnumerable<Rect> fragments, Rect clip) {
        var lines = new List<Rectangle>();
        foreach (var r in fragments.OrderBy(r => r.Top).ThenBy(r => r.Left)) {
            if (!Overlaps(r, clip) || r.Width <= 1 || r.Height < 3) continue;
            var box = Rectangle.FromLTRB((int)Math.Max(clip.Left, Math.Floor(r.Left) - 2),
                (int)Math.Max(clip.Top, Math.Floor(r.Top) - 1), (int)Math.Min(clip.Right, Math.Ceiling(r.Right) + 2),
                (int)Math.Min(clip.Bottom, Math.Ceiling(r.Bottom) + 1));
            if (box.Width < 3 || box.Height < 3) continue;
            // Chromium can return separate rectangles for bold and linked runs.
            if (lines.Count > 0) {
                var last = lines[lines.Count - 1];
                if (Math.Abs(last.Top - box.Top) < Math.Min(last.Height, box.Height) / 2 &&
                    box.Left <= last.Right + 3 && last.Left <= box.Right + 3) {
                    lines[lines.Count - 1] = Rectangle.Union(last, box);
                    continue;
                }
            }
            lines.Add(box);
        }
        return lines.ToArray();
    }

    static HighlightWindow overlay;
    static void DrawHighlight(Rectangle[] lines, Color tint) {
        if (lines == null || lines.Length == 0) {
            if (overlay != null && overlay.Visible) overlay.Hide();
            return;
        }
        if (overlay == null) overlay = new HighlightWindow();
        overlay.Display(lines, tint, trackingFill);
    }

    // A single click-through, non-activating owned window. Per-pixel alpha keeps
    // both the text and the user's own selection readable on either theme.
    sealed class HighlightWindow : Form {
        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        struct Blend { public byte Operation, Flags, Alpha, Format; }
        [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr window, IntPtr dest,
            ref Point position, ref Size size, IntPtr source, ref Point origin, int color, ref Blend blend, int flags);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
        Rectangle[] previous;
        Color previousTint;
        public bool Filled { get; private set; }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x08000000 | 0x80000 | 0x80 | 0x20; // NOACTIVATE, LAYERED, TOOLWINDOW, TRANSPARENT
                return cp;
            }
        }
        public HighlightWindow() {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
        }
        public static void PaintLines(Graphics graphics, Rectangle[] lines, Color tint, bool filled) {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var fill = filled ? new SolidBrush(Color.FromArgb(48, tint)) : null)
            using (var border = new Pen(Color.FromArgb(240, tint), 2f)) {
                foreach (var line in lines) {
                    var box = Rectangle.Inflate(line, -1, -1);
                    int d = Math.Min(8, Math.Min(box.Width, box.Height));
                    using (var path = new GraphicsPath()) {
                        path.AddArc(box.Left, box.Top, d, d, 180, 90);
                        path.AddArc(box.Right - d, box.Top, d, d, 270, 90);
                        path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
                        path.AddArc(box.Left, box.Bottom - d, d, d, 90, 90);
                        path.CloseFigure();
                        if (fill != null) graphics.FillPath(fill, path);
                        graphics.DrawPath(border, path);
                    }
                }
            }
        }
        public void Display(Rectangle[] lines, Color tint, bool filled) {
            if (Visible && filled == Filled && tint == previousTint && lines.SequenceEqual(previous)) return;
            var bounds = lines.Aggregate(Rectangle.Union);
            using (var bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppPArgb)) {
                using (var g = Graphics.FromImage(bitmap)) {
                    g.TranslateTransform(-bounds.Left, -bounds.Top);
                    PaintLines(g, lines, tint, filled);
                }
                var point = bounds.Location;
                var size = bounds.Size;
                var origin = Point.Empty;
                var blend = new Blend { Alpha = 255, Format = 1 };
                var pixels = bitmap.GetHbitmap(Color.FromArgb(0));
                var dc = CreateCompatibleDC(IntPtr.Zero);
                var old = SelectObject(dc, pixels);
                try {
                    if (!UpdateLayeredWindow(Handle, IntPtr.Zero, ref point, ref size, dc, ref origin, 0, ref blend, 2)) {
                        Hide();
                        return;
                    }
                } finally {
                    SelectObject(dc, old);
                    DeleteDC(dc);
                    DeleteObject(pixels);
                }
            }
            previous = lines;
            previousTint = tint;
            Filled = filled;
            if (!Visible) Show(new WindowOwner(host));
        }
    }

    static bool CheckHighlight() {
        var sample = Mark.Parse("MARK @sample 3 7");
        if (sample == null || sample.Start != 3 || sample.End != 7 || sample.Source != "@sample" ||
            sample.Tint.B != 255 || Mark.Parse("MARK -") != null || Mark.Parse("MARK key 7 3") != null ||
            Mark.Parse("MARK key 0 1 #xxxxxx") != null || Mark.Parse("MARK key 0 1 #123") != null) return false;
        var colored = Mark.Parse("MARK key 0 1 #20B779");
        if (colored == null || colored.Tint != Color.FromArgb(32,183,121)) return false;
        const string digest = "rMjWE2yPuMLuM3nXrYdc1rro8a1cH5XO49uLLMivxwU=";
        if (Mark.Fingerprint("示例🟢") != digest || Mark.Parse("MARK key 4 6 #348BFF 4 3 " + digest) != null) return false;
        HandleCommand("MARK key 4 6 #348BFF 2 4 " + digest);
        var original = mark;
        HandleCommand("REVEAL");
        if (mark == null || mark == original || !mark.Explicit || mark.TextStart != 2 || mark.TextEnd != 4 || mark.Digest != digest) return false;
        HandleCommand("MARK -");
        HandleCommand("REVEAL");
        if (mark != null) return false;
        var lines = VisibleLines(new[] { new Rect(-10, 2, 40, 20), new Rect(30, 2, 50, 20),
            new Rect(10, 47, 1, 1), new Rect(20, 0, 80, 1),
            new Rect(10, 30, 140, 18), new Rect(0, 80, 100, 18) }, new Rect(0, 0, 120, 48));
        if (lines.Length != 2 || lines[0].Left != 0 || lines[0].Right != 82 || lines[1].Right != 120 || lines[1].Bottom != 48) return false;
        using (var image = new Bitmap(120, 48, PixelFormat.Format32bppPArgb)) {
            HandleCommand("FILL 0");
            HandleCommand("FILL 2");
            using (var g = Graphics.FromImage(image)) HighlightWindow.PaintLines(g, lines, colored.Tint, trackingFill);
            if (image.GetPixel(45, 12).A != 0 || image.GetPixel(45, 38).A != 0 ||
                image.GetPixel(45, 2).A <= 120 || image.GetPixel(45, 30).A <= 120) return false;
            HandleCommand("FILL 1");
            using (var g = Graphics.FromImage(image)) {
                g.Clear(Color.Transparent);
                HighlightWindow.PaintLines(g, lines, colored.Tint, trackingFill);
            }
            var fill = image.GetPixel(45, 12);
            return fill.A == 48 && fill.G > fill.B && fill.B > fill.R &&
                image.GetPixel(45, 2).A > 120 && image.GetPixel(100, 12).A == 0;
        }
    }
}
