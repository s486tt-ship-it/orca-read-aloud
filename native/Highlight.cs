using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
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
        public bool CheckedVisibility;
        // Only the scan thread touches UIA. The input thread replaces the whole mark.
        public TextPatternRange Range;
        public static Mark Parse(string line) {
            string[] fields = line.Split(' ');
            int start, end;
            int rgb = 0x348BFF;
            if ((fields.Length != 4 && fields.Length != 5) || fields[0] != "MARK" ||
                fields[1].Length == 0 || fields[1] == "-" ||
                !Int32.TryParse(fields[2], out start) || !Int32.TryParse(fields[3], out end) ||
                start < 0 || end <= start) return null;
            if (fields.Length == 5 && (fields[4].Length != 7 || fields[4][0] != '#' ||
                !Int32.TryParse(fields[4].Substring(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out rgb))) return null;
            return new Mark { Source = fields[1], Start = start, End = end, Tint = Color.FromArgb(255, Color.FromArgb(rgb)) };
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
        public TextPatternRange Find(TextPatternRange scope, string text) {
            if (scope == null || End > text.Length) return null;
            var raw = scope.GetText(-1);
            var trimmed = raw.TrimStart();
            int leading = raw.Length - trimmed.Length;
            if (!trimmed.StartsWith(text, StringComparison.Ordinal)) return null;
            var match = scope.Clone();
            match.MoveEndpointByRange(Endpoint.End, scope, Endpoint.Start);
            if (!Extend(match, scope, leading + Start)) return null;
            match.MoveEndpointByRange(Endpoint.Start, match, Endpoint.End);
            if (!Extend(match, scope, End - Start)) return null;
            return match.GetText(-1) == text.Substring(Start, End - Start) ? match : null;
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

    static void LocateHighlight(Snapshot s, Mark target) {
        if (target == null || s.Chat.Length == 0 || s.Clip.IsEmpty) return;
        try {
            if (target.Source.StartsWith("@")) {
                var origin = selected;
                if (origin == null || origin.Chat != s.Chat || origin.Key != target.Source) return;
                if (target.Range == null) target.Range = target.Find(origin.Range, origin.Range.GetText(-1).Trim());
            } else {
                var row = s.Answers.Find(a => a.Key == target.Source);
                if (row == null) return;
                if (target.Range == null) {
                    string text;
                    var scope = row.TextRange(out text);
                    target.Range = target.Find(scope, text);
                }
            }
            if (target.Range == null) return;
            s.Lines = VisibleLines(target.Range.GetBoundingRectangles(), s.Clip);
            // A user scrolling away while paused must not fight the scan loop.
            if (!target.CheckedVisibility && target == mark) {
                target.CheckedVisibility = true;
                if (s.Lines.Length == 0) Reveal(target.Range, s.Clip);
            }
            s.Highlight = target;
        } catch (Exception) {
            // A virtualized row or a layout change can invalidate a range at any time.
            target.Range = null;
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
