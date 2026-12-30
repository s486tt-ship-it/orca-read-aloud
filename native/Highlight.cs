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
        string rowKey, rowDigest, selectionDigest;
        public string RowKey { get { return rowKey; } }
        public string RowDigest { get { return rowDigest; } }
        int offset, length;

        // Chromium can invalidate a cloned range when it replaces a paragraph.
        // Save its exact ordinal in the containing reply, including repeats.
        public void Remember(Answer row, string text) {
            try {
                string body;
                var prefix = row.TextRange(out body);
                if (prefix == null || Range.CompareEndpoints(Endpoint.Start, prefix, Endpoint.Start) < 0 ||
                    Range.CompareEndpoints(Endpoint.End, prefix, Endpoint.End) > 0) return;
                prefix.MoveEndpointByRange(Endpoint.End, Range, Endpoint.Start);
                string plain = Mark.Plain(body), selection = Mark.Plain(text);
                offset = Mark.Plain(prefix.GetText(-1).TrimStart()).Length;
                length = selection.Length;
                if (length == 0 || offset + length > plain.Length || plain.Substring(offset, length) != selection) return;
                rowDigest = Mark.Fingerprint(plain);
                selectionDigest = Mark.Fingerprint(selection);
                rowKey = row.Key;
            } catch (Exception) {
                // Keep the cloned range if UIA cannot measure the reply.
            }
        }

        public TextPatternRange[] Find(Snapshot s, Mark cue, TextPatternRange hint) {
            string key = follow.RowKey(s, rowKey);
            try {
                if (Chat == s.Chat && key == rowKey) {
                    var live = cue.Find(Range, Range.GetText(-1).Trim(), null, hint);
                    if (live != null) return live;
                }
            } catch (Exception) {
                // A detached range can also throw instead of returning empty text.
            }
            if (rowKey == null || cue.Digest != selectionDigest || cue.TextEnd > length) return null;
            var row = s.Answers.Find(a => a.Key == key);
            if (row == null) return null;
            string body;
            var scope = row.TextRange(out body);
            var mapped = new Mark { Digest = rowDigest, TextStart = offset + cue.TextStart, TextEnd = offset + cue.TextEnd };
            return mapped.Find(scope, body, null, hint);
        }
    }
    // A drag is pending only until the worker assigns it to a job. Paused
    // workspaces retain their own range even when a later drag has the same text.
    static volatile SelectionAnchor pendingSelection, selected;
    static readonly Dictionary<int, SelectionAnchor> selections = new Dictionary<int, SelectionAnchor>();
    static volatile int workspaceEpoch;

    static void BindSelection(string line) {
        var fields = line.Split(' ');
        int id;
        if (fields.Length < 2 || !Int32.TryParse(fields[1], out id) || id <= 0) return;
        if (fields[0] == "RELEASE" && fields.Length == 2) {
            selections.Remove(id);
            if (follow.Id == id) {
                selected = null;
                mark = null;
                markChanged.Set();
            }
        } else if (fields[0] == "BIND" && fields.Length == 3 && follow.Id == id &&
                   pendingSelection != null && pendingSelection.Key == fields[2] && !selections.ContainsKey(id)) {
            selected = selections[id] = pendingSelection;
            pendingSelection = null;
        }
    }
    static volatile Mark mark;
    static volatile bool trackingFill = true; // Legacy workers never send FILL.
    static readonly AutoResetEvent markChanged = new AutoResetEvent(false);

    // 离屏检查只统计读取长度，不传递文字。发布助手编译时移除观察调用。
    static partial void TextMeasured(int length);
    static string ReadRangeText(TextPatternRange range) {
        string value = range.GetText(-1);
        TextMeasured(value.Length);
        return value;
    }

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
        public static string Plain(string text) {
            var plain = new StringBuilder(text.Length);
            foreach (char c in text) if (!Layout(c)) plain.Append(c);
            return plain.ToString();
        }
        // Only for the same live reply after a full fingerprint match. A
        // lazy block can insert text elsewhere. Require the whole cue and
        // surrounding text to occur exactly once in both versions.
        bool MapLiveCue(string original, string plain, out int from) {
            from = TextStart;
            int left = Math.Max(0, TextStart - 24), right = Math.Min(original.Length, TextEnd + 24);
            string context = original.Substring(left, right - left);
            int match = plain.IndexOf(context, StringComparison.Ordinal);
            if (match < 0 || plain.LastIndexOf(context, StringComparison.Ordinal) != match ||
                original.IndexOf(context, StringComparison.Ordinal) != left ||
                original.LastIndexOf(context, StringComparison.Ordinal) != left) return false;
            from += match - left;
            return true;
        }
        bool Resolve(string text, string verified, out int start, out int end) {
            start = Start;
            end = End;
            if (Digest == null) return end <= text.Length;
            string plain = Plain(text);
            int from = TextStart;
            if (verified == null) {
                if (plain.Length < TextEnd || Fingerprint(plain) != Digest) return false;
            } else if (TextEnd > verified.Length || (plain != verified && !MapLiveCue(verified, plain, out from))) return false;
            int to = from + (TextEnd - TextStart), offset = 0;
            for (int i = 0; i < text.Length; i++) {
                if (Layout(text[i])) continue;
                if (offset == from) start = i;
                if (++offset == to) { end = i + 1; return true; }
            }
            return false;
        }

        // Chromium FindText can return the wrong run after a paragraph break.
        // Measure the actual UTF-16 prefix, since one UIA Character can span
        // several code units (emoji, combining marks or a CRLF).
        static bool Extend(TextPatternRange range, TextPatternRange scope, int length, int actual = 0) {
            for (int pass = 0; actual != length && pass < 8; ++pass) {
                if (range.MoveEndpointByUnit(Endpoint.End, TextUnit.Character, length - actual) == 0) return false;
                if (range.CompareEndpoints(Endpoint.End, scope, Endpoint.End) > 0)
                    range.MoveEndpointByRange(Endpoint.End, scope, Endpoint.End);
                actual = ReadRangeText(range).Length;
            }
            return actual == length;
        }
        // 从头逐字移动长前缀可能超过一帧的有效期。上次的起点只作提示，
        // 重新测量本轮范围内的 UTF-16 偏移，邻句只补走差值，随后仍逐段校验文字。
        static bool UseStart(TextPatternRange match, TextPatternRange scope, TextPatternRange hint, int offset, string raw) {
            if (hint == null || offset == 0) return false;
            try {
                if (hint.CompareEndpoints(Endpoint.Start, scope, Endpoint.Start) < 0 ||
                    hint.CompareEndpoints(Endpoint.Start, scope, Endpoint.End) >= 0) return false;
                match.MoveEndpointByRange(Endpoint.End, hint, Endpoint.Start);
                // 句首靠近末尾时，用本轮范围的短后缀核对 UTF-16 偏移。
                // 只借用提示的端点，仍从新范围取文、逐段校验并重测坐标。
                int actual;
                if (offset > raw.Length / 2) {
                    var tail = scope.Clone();
                    tail.MoveEndpointByRange(Endpoint.Start, hint, Endpoint.Start);
                    string suffix = ReadRangeText(tail);
                    if (suffix.Length == 0 || !raw.EndsWith(suffix, StringComparison.Ordinal)) return false;
                    actual = raw.Length - suffix.Length;
                } else actual = ReadRangeText(match).Length;
                return actual <= offset && Extend(match, scope, offset, actual);
            } catch (Exception) {
                // 段落重建时旧端点可能已失效，回到本轮原文重新定位。
                return false;
            }
        }
        public TextPatternRange[] Find(TextPatternRange scope, string text, string verified = null, TextPatternRange hint = null,
            string raw = null) {
            int start, end;
            if (scope == null || !Resolve(text, verified, out start, out end)) return null;
            if (raw == null) raw = ReadRangeText(scope);
            var trimmed = raw.TrimStart();
            int leading = raw.Length - trimmed.Length;
            if (!trimmed.StartsWith(text, StringComparison.Ordinal)) return null;
            var match = scope.Clone();
            if (!UseStart(match, scope, hint, leading + start, raw)) {
                match.MoveEndpointByRange(Endpoint.End, scope, Endpoint.Start);
                if (!Extend(match, scope, leading + start)) return null;
            }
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
                if (!Extend(match, scope, next - start) || ReadRangeText(match) != text.Substring(start, next - start)) return null;
                if (!skip) ranges.Add(match.Clone());
                start = next;
            }
            return ranges.Count == 0 ? null : ranges.ToArray();
        }
    }

    static ScrollPattern ChatScroll(Snapshot s) {
        object pattern;
        return s.ChatPane != null && s.ChatPane.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern)
            ? (ScrollPattern)pattern : null;
    }

    // Count visual line breaks before a specific endpoint. A line move may
    // cross the run into later replies. Keep the last in-range cursor and
    // halve the step when we overshoot, bounding the work on huge runs.
    static int LineBreaks(TextPatternRange run, TextPatternRange end) {
        var cursor = run.Clone();
        cursor.MoveEndpointByRange(Endpoint.End, run, Endpoint.Start);
        int count = 0;
        for (int step = 128; step > 0; step /= 2) {
            while (true) {
                var probe = cursor.Clone();
                if (probe.MoveEndpointByUnit(Endpoint.End, TextUnit.Line, step) != step ||
                    probe.CompareEndpoints(Endpoint.End, end, Endpoint.End) >= 0) break;
                cursor = probe;
                count += step;
                if (count >= 4096) return -1;
            }
        }
        return count;
    }

    static double RunFraction(TextPatternRange run, TextPatternRange first) {
        int breaks = LineBreaks(run, run);
        if (breaks > 0) {
            int line = LineBreaks(run, first);
            if (line >= 0 && line <= breaks) return (line + .5) / (breaks + 1);
        }
        // Without line navigation a character offset is just a scroll hint.
        // Only actual text rectangles can authorize drawing the outline.
        var prefix = run.Clone();
        prefix.MoveEndpointByRange(Endpoint.End, first, Endpoint.Start);
        return (double)prefix.GetText(-1).Length / Math.Max(1, run.GetText(-1).Length);
    }

    // Chromium can ignore ScrollIntoView on a text range. For a run taller
    // than the pane, scrolling its enclosing element would center the entire
    // paragraph. Estimate the line within that run only to move the viewport.
    // The outline always comes from the revalidated range's real rectangles.
    static bool ScrollToRun(Snapshot s, AutomationElement run, Rect box, TextPatternRange first, Mark target) {
        if (box.IsEmpty || box.Height <= 1 || s.Clip.Height <= 0) return false;
        var scroll = ChatScroll(s);
        if (scroll == null) return false;
        double view = scroll.Current.VerticalViewSize, position = scroll.Current.VerticalScrollPercent;
        if (view <= 0 || view >= 100 || position < 0) return false;
        double fraction = .5;
        if (box.Height > s.Clip.Height) {
            if (run.Current.ControlType != ControlType.Text) return false;
            var doc = Ancestor(run, e => e.Current.ControlType == ControlType.Document);
            if (doc == null) return false;
            var whole = ((TextPattern)doc.GetCurrentPattern(TextPattern.Pattern)).RangeFromChild(run);
            if (first.CompareEndpoints(Endpoint.Start, whole, Endpoint.Start) < 0 ||
                first.CompareEndpoints(Endpoint.End, whole, Endpoint.End) > 0) return false;
            fraction = RunFraction(whole, first);
        }
        double delta = box.Top + box.Height * fraction - (s.Clip.Top + s.Clip.Height / 2);
        double travel = s.Clip.Height * (100 - view) / view;
        return follow.TryScroll(s, target, () => scroll.SetScrollPercent(ScrollPattern.NoScroll,
            Math.Max(0, Math.Min(100, position + 100 * delta / travel))));
    }

    static void Reveal(TextPatternRange range, Snapshot s, Mark target, bool retry) {
        var first = range.Clone();
        first.MoveEndpointByRange(Endpoint.End, range, Endpoint.Start);
        first.MoveEndpointByUnit(Endpoint.End, TextUnit.Character, 1);
        var run = first.GetEnclosingElement();
        var box = run == null ? Rect.Empty : run.Current.BoundingRectangle;
        if (run != null && (retry || box.Height > s.Clip.Height) && ScrollToRun(s, run, box, first, target)) return;
        object item;
        if (run != null && run.TryGetCurrentPattern(ScrollItemPattern.Pattern, out item)) {
            follow.TryScroll(s, target, ((ScrollItemPattern)item).ScrollIntoView);
        } else {
            follow.TryScroll(s, target, () => range.ScrollIntoView(true));
        }
    }

    // The host restored this exact job. Its old UIA IDs can all be gone,
    // including both neighbors. Never infer a return from a new chat alone.
    sealed class WorkspaceReturn {
        Snapshot previous;
        string candidate, chat, original;
        volatile string replacement;
        long retryAt;
        Mark lastRequest;

        public WorkspaceReturn(Snapshot stale) { previous = stale; }

        public string RowKey(Snapshot s, string key) {
            string row = replacement;
            return row != null && s.Chat == chat && original == key ? row : key;
        }

        static string Digest(Answer row) {
            string text;
            return row.TextRange(out text) == null || text.Length == 0 ? null : Mark.Fingerprint(Mark.Plain(text));
        }

        public bool Ready(Snapshot s, Mark cue, Func<Answer, string> fingerprint = null) {
            // An unresolved or ambiguous return must not keep looking in
            // other conversations the user opens later in this workspace.
            if (chat != null && chat != s.Chat) return false;
            if (replacement != null) return true;
            string key = cue.Source, digest = cue.Digest;
            if (key.StartsWith("@")) {
                var anchor = selected;
                if (anchor == null || anchor.Key != key) return false;
                // A selection spanning several rows only has its live range.
                if (anchor.RowKey == null) return anchor.Chat == s.Chat;
                key = anchor.RowKey;
                digest = anchor.RowDigest;
            }
            if (key == null || digest == null) return false;
            // The workspace event can arrive before UIA drops the departing
            // view. Require two new scans of one pane before looking for text.
            if (s == previous) return false;
            previous = s;
            if (candidate != s.Chat) { candidate = s.Chat; return false; }
            if (s.Answers.Count == 0) return false;
            chat = s.Chat;
            var match = s.Answers.Find(a => a.Key == key);
            if (match == null) {
                // Avoid rereading a virtualized list at the scan rate. A user
                // request can always retry immediately, even while paused.
                long now = Stopwatch.GetTimestamp();
                if (now < retryAt && !(cue.Explicit && cue != lastRequest)) return false;
                lastRequest = cue;
                retryAt = now + Stopwatch.Frequency;
                // Reject duplicate replies and incomplete scans. The normal
                // range resolver checks the exact digest again before drawing.
                if (fingerprint == null) fingerprint = Digest;
                foreach (var row in s.Answers) {
                    string actual = fingerprint(row);
                    if (actual == null) return false;
                    if (actual != digest) continue;
                    if (match != null) return false;
                    match = row;
                }
            }
            if (match == null) return false;
            previous = null;
            original = key;
            replacement = match.Key;
            return true;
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
        WorkspaceReturn returning;
        Snapshot snapshot;
        TextPatternRange[] ranges;
        Rectangle[] previous;
        bool seen;
        int scrollAttempts;
        long lastScroll;
        long resolved;
        string chat, before, after, verified;
        int slot = -1;
        double lastVisiblePosition = ScrollPattern.NoScroll;
        bool restored;

        void RememberPosition(Snapshot s) {
            if (slot < 0 || target.Digest == null) return;
            try {
                var scroll = ChatScroll(s);
                if (scroll != null) lastVisiblePosition = scroll.Current.VerticalScrollPercent;
            } catch (Exception) {
                // A missing scroll pattern must not suppress a verified frame.
            }
        }

        // Only a button press may bring a recycled row back into the DOM.
        // This is a viewport hint, never sufficient to identify a reply.
        void RestorePosition(Snapshot s) {
            if (!target.Explicit || seen || restored || lastVisiblePosition < 0 || chat != s.Chat) return;
            var scroll = ChatScroll(s);
            if (scroll != null)
                restored = follow.TryScroll(s, target, () => scroll.SetScrollPercent(ScrollPattern.NoScroll, lastVisiblePosition));
        }

        // Virtualized replies can be recreated under a new runtime ID. Only
        // accept the exact same slot in this chat, between the same neighbors.
        // Remounts always require a full fingerprint match.
        static string KeyAt(Snapshot s, int index) {
            return index >= 0 && index < s.Answers.Count ? s.Answers[index].Key : null;
        }

        TextPatternRange[] Resolve(Snapshot s, TextPatternRange hint) {
            if (target.Source.StartsWith("@")) {
                var origin = selected;
                if (origin == null || origin.Key != target.Source || (origin.Chat != s.Chat && returning == null)) return null;
                return origin.Find(s, target, hint);
            }
            if (slot >= 0 && chat != s.Chat) return null;
            string key = follow.RowKey(s, target.Source);
            int index = s.Answers.FindIndex(a => a.Key == key);
            if (index < 0) {
                if (slot < 0 || target.Digest == null || slot >= s.Answers.Count ||
                    before != KeyAt(s, slot - 1) || after != KeyAt(s, slot + 1)) {
                    RestorePosition(s);
                    return null;
                }
                index = slot;
            }
            string text, raw;
            var scope = s.Answers[index].TextRange(out text, out raw);
            bool originalRow = s.Answers[index].Key == key;
            var found = target.Find(scope, text, originalRow ? verified : null, hint, raw);
            if (found != null) {
                if (originalRow && verified == null && target.Digest != null) verified = Mark.Plain(text);
                slot = index;
                chat = s.Chat;
                before = KeyAt(s, index - 1);
                after = KeyAt(s, index + 1);
            } else if (!originalRow) {
                // The same slot can now contain an unrelated reply, even if
                // both neighbors still match. Only restore the viewport hint.
                RestorePosition(s);
            }
            return found;
        }

        public HighlightFrame Sample(Snapshot s, Mark next) {
            var session = follow;
            var hint = ranges != null && snapshot != null && s != null && snapshot.Chat == s.Chat &&
                snapshot.Clip == s.Clip && returning == session.Return && next != null && target != null &&
                next.Source == target.Source && next.Digest == target.Digest ? ranges[0] : null;
            if (next != target || returning != session.Return) {
                if (returning != session.Return || target == null || next == null || next.Source != target.Source || next.Digest != target.Digest) {
                    slot = -1;
                    verified = null;
                    lastVisiblePosition = ScrollPattern.NoScroll;
                }
                returning = session.Return;
                target = next;
                seen = false;
                scrollAttempts = 0;
                restored = false;
                snapshot = null;
            }
            if (s == null || target == null || s.Chat.Length == 0 || s.Clip.IsEmpty) {
                snapshot = null;
                ranges = null;
                previous = null;
                return null;
            }
            try {
                if (returning != null && !returning.Ready(s, target)) return null;
                session.Observe(s, target);
                // Large conversations can take much longer than one scan
                // interval. Don't keep using a range until that scan finishes.
                if (snapshot != s || Stopwatch.GetTimestamp() - resolved >= Stopwatch.Frequency / 4) {
                    bool sameView = snapshot != null && snapshot.Chat == s.Chat && snapshot.Clip == s.Clip;
                    if (!sameView) previous = null;
                    snapshot = s;
                    ranges = Resolve(s, hint);
                    resolved = Stopwatch.GetTimestamp();
                }
                if (ranges == null) {
                    previous = null;
                    return null;
                }
                var lines = MeasureLines(() => VisibleLines(ranges.SelectMany(r => r.GetBoundingRectangles()), s.Clip),
                    seen && previous != null && previous.Length > 0);
                if (target != mark) return null;
                // A virtual list can restore its previous scroll offset after
                // UIA reports success. Retry only until the first stable,
                // visible frame. Once seen, manual scrolling always wins.
                if (!seen && !follow.Detached && scrollAttempts < 3 &&
                    (lines.Length == 0 || (target.Explicit && scrollAttempts == 0))) {
                    if (scrollAttempts > 0 && Stopwatch.GetTimestamp() - lastScroll < Stopwatch.Frequency / 5) return null;
                    if (!follow.CanScroll(s, target)) return null;
                    ++scrollAttempts;
                    lastScroll = Stopwatch.GetTimestamp();
                    Reveal(ranges[0], s, target, scrollAttempts > 1);
                    snapshot = null;
                    previous = null;
                    return null;
                }
                bool stable = previous != null && lines.SequenceEqual(previous);
                bool smallMove = seen && previous != null && !stable && SmallGeometryChange(previous, lines);
                if (previous != null && !stable && !smallMove) resolved = 0;
                previous = lines;
                if (!stable && !smallMove) return null;
                var frame = new HighlightFrame { Target = target, Chat = s.Chat, Clip = s.Clip, Lines = lines };
                if (lines.Length > 0 && !seen) {
                    seen = true;
                    RememberPosition(s);
                }
                return frame;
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
        string lastState = "idle";
        while (running) {
            var target = mark;
            var s = target != null && chatActive() ? current : null;
            var frame = tracker.Sample(s, target);
            highlight = frame;
            string result = LocationResult(frame, Stopwatch.GetTimestamp());
            if (result != null) Send(result);
            // Status changes only. Do not log speech text or its fingerprint.
            string state = target == null ? "idle" : s == null ? "inactive" :
                frame == null ? "locating" : frame.Lines.Length == 0 ? "offscreen" : "located";
            if (state != lastState) {
                lastState = state;
                Log("tracking " + state);
            }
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

    // 只有已经亮起的同一目标允许复读一次空矩形。两次均为空就立即清框，
    // 不沿用旧坐标，也不延长画面的 200 毫秒有效期。
    static Rectangle[] MeasureLines(Func<Rectangle[]> read, bool wasVisible) {
        var lines = read();
        return wasVisible && lines.Length == 0 ? read() : lines;
    }

    static bool SmallGeometryChange(Rectangle[] before, Rectangle[] after) {
        if (before == null || after == null || before.Length != after.Length) return false;
        for (int i = 0; i < before.Length; ++i) {
            if (Math.Abs(before[i].Left - after[i].Left) > 1 || Math.Abs(before[i].Top - after[i].Top) > 1 ||
                Math.Abs(before[i].Right - after[i].Right) > 1 || Math.Abs(before[i].Bottom - after[i].Bottom) > 1) return false;
        }
        return true;
    }

    // 仅离屏验收入口实现，发布的助手编译时会移除此调用。
    static partial void LayerUpdated(Bitmap bitmap);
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
                LayerUpdated(bitmap);
            }
            previous = lines;
            previousTint = tint;
            Filled = filled;
            if (!Visible) Show(new WindowOwner(host));
        }
    }

    static bool CheckWorkspaceReturn() {
        const string digest = "rMjWE2yPuMLuM3nXrYdc1rro8a1cH5XO49uLLMivxwU=";
        const string command = "MARK old 4 6 #348BFF 2 4 " + digest;
        Func<string, Snapshot> view = pane => new Snapshot { Chat = pane, Answers = {
            new Answer { Key = "neighbor" }, new Answer { Key = "new" } } };
        Func<Answer, string> unique = row => row.Key == "new" ? digest : "different";
        current = view("leaving");
        HandleCommand("SESSION 11 1");
        HandleCommand("RESTORE 10");
        if (follow.Return != null) return false;
        HandleCommand("RESTORE 11");
        HandleCommand(command);
        var pending = follow.Return;
        var first = view("returned");
        if (pending == null || pending.Ready(current, mark, unique) || pending.Ready(first, mark, unique) ||
            pending.Ready(first, mark, unique) || pending.Ready(view("returned"), mark, row => digest)) return false;
        // Repeated explicit requests must not bypass content or uniqueness checks.
        if (pending.Ready(view("unrelated"), mark.Revisit(), unique) ||
            pending.Ready(view("unrelated"), mark.Revisit(), unique) ||
            pending.Ready(view("returned"), mark.Revisit(), row => "changed") ||
            pending.Ready(view("returned"), mark.Revisit(), row => row.Key == "new" ? digest : null)) return false;
        var mounted = view("returned");
        if (!pending.Ready(mounted, mark.Revisit(), unique) || !follow.Detached ||
            follow.RowKey(mounted, "old") != "new" || follow.RowKey(mounted, "neighbor") != "neighbor" ||
            pending.Ready(current, mark, unique) || follow.RowKey(current, "old") != "old") return false;
        follow = follow.Resume();
        if (follow.Detached || follow.Return != pending || follow.RowKey(mounted, "old") != "new") return false;
        HandleCommand("SESSION 12 0");
        current = null;
        return follow.Return == null && follow.RowKey(mounted, "old") == "old";
    }

    static bool CheckSelectionSessions() {
        var first = new SelectionAnchor { Chat = "same" };
        var second = new SelectionAnchor { Chat = "same" };
        HandleCommand("SESSION 31 0");
        pendingSelection = first;
        HandleCommand("BIND 31 " + first.Key);
        HandleCommand("SESSION 32 0");
        if (selected != null) return false;
        pendingSelection = second;
        HandleCommand("BIND 31 " + second.Key);
        HandleCommand("BIND 32 " + first.Key);
        if (selected != null) return false;
        HandleCommand("BIND 32 " + second.Key);
        if (selected != second || pendingSelection != null) return false;
        HandleCommand("SESSION 31 0");
        if (selected != first) return false;
        HandleCommand("RELEASE 32");
        if (selected != first) return false;
        HandleCommand("RELEASE 31");
        HandleCommand("SESSION 32 0");
        return selected == null && selections.Count == 0;
    }

    static bool CheckLocation() {
        current = new Snapshot { Chat = "sample" };
        HandleCommand("SESSION 17 1");
        HandleCommand("MARK key 0 1");
        HandleCommand("REVEAL 16 1");
        if (!follow.Detached || pendingLocation != null) return false;
        HandleCommand("REVEAL 17 1");
        var frame = new HighlightFrame { Chat = current.Chat, Clip = current.Clip, Target = mark,
            Lines = new[] { new Rectangle(1, 1, 10, 15) } };
        HandleCommand("REVEAL 17 2");
        if (LocationResult(frame, 0) != null || LocationResult(null, Int64.MaxValue) != "MISSING 17 2" ||
            !follow.Detached || LocationResult(frame, 0) != null) return false;
        HandleCommand("REVEAL 17 3");
        frame.Target = mark;
        if (LocationResult(frame, 0) != "LOCATED 17 3" || follow.Detached) return false;
        HandleCommand("REVEAL 17 4");
        follow.Detached = true;
        if (LocationResult(null, Int64.MaxValue) != null || !follow.Detached) return false;
        HandleCommand("MARK -");
        current = null;
        return true;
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
        HandleCommand("SESSION 7 1");
        HandleCommand("MARK key 0 1");
        HandleCommand("MARK key 1 2");
        if (!follow.Detached || follow.Id != 7 || mark == null) return false;
        HandleCommand("SESSION 7 0");
        if (!follow.Detached) return false;
        HandleCommand("SESSION 8 0");
        if (follow.Detached || follow.Id != 8 || mark != null) return false;
        if (!CheckWorkspaceReturn() || !CheckLocation() || !CheckSelectionSessions()) return false;
        var lines = VisibleLines(new[] { new Rect(-10, 2, 40, 20), new Rect(30, 2, 50, 20),
            new Rect(10, 47, 1, 1), new Rect(20, 0, 80, 1),
            new Rect(10, 30, 140, 18), new Rect(0, 80, 100, 18) }, new Rect(0, 0, 120, 48));
        if (lines.Length != 2 || lines[0].Left != 0 || lines[0].Right != 82 || lines[1].Right != 120 || lines[1].Bottom != 48) return false;
        int reads = 0;
        var empty = new Rectangle[0];
        if (MeasureLines(() => ++reads == 1 ? empty : lines, true) != lines || reads != 2) return false;
        if (MeasureLines(() => { reads++; return empty; }, true) != empty || reads != 4) return false;
        if (MeasureLines(() => { reads++; return empty; }, false) != empty || reads != 5) return false;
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
