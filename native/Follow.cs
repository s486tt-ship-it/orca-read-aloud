using System;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using Rect = System.Windows.Rect;

static partial class Reader {
    // Only the highlight thread samples the viewport. Commands replace the
    // session so an old range or pending retry cannot acquire a new permission.
    static volatile FollowSession follow = new FollowSession(0, false);
    static Func<bool> chatActive = () => {
        var foreground = GetForegroundWindow();
        return (foreground == host || Ours(foreground)) && !IsIconic(host);
    };

    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public uint Size, Time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput input);

    // No global hooks. Windows updates the input timestamp for wheel and
    // precision touchpad gestures. A timestamp alone never detaches a reader.
    sealed class ChatInput {
        uint time;
        POINT pointer;
        bool dragging, down;
        static readonly int[] navigation = { 0x21, 0x22, 0x23, 0x24, 0x26, 0x28, 0x20 };
        static bool KeyboardScroll(Snapshot s) {
            if (!navigation.Any(key => GetAsyncKeyState(key) != 0)) return false;
            var focused = AutomationElement.FocusedElement;
            return focused != null && focused.Current.ControlType != ControlType.Edit &&
                Ancestor(focused, e => Id(e) == s.Chat) != null;
        }
        public bool Read(Snapshot s, bool scrolled) {
            var input = new LastInput { Size = 8 };
            POINT point;
            if (!GetLastInputInfo(ref input) || time == input.Time || !GetCursorPos(out point)) return false;
            bool inside = s.Clip.Contains(point.X, point.Y) &&
                GetAncestor(WindowFromPoint(new Point(point.X, point.Y)), 2) == host;
            return Intent(s.Clip, input.Time, point, (GetAsyncKeyState(1) & 0x8000) != 0,
                GetForegroundWindow() == host, inside, scrolled, () => KeyboardScroll(s));
        }

        public bool Intent(Rect clip, uint stamp, POINT point, bool pressed, bool active,
                           bool inside, bool scrolled, Func<bool> navigationInChat) {
            bool fresh = time != 0 && time != stamp;
            bool moved = Math.Abs(point.X - pointer.X) > 3 || Math.Abs(point.Y - pointer.Y) > 3;
            pointer = point;
            time = stamp;
            bool wasDown = down;
            down = pressed;
            if (!pressed) dragging = false;
            if (!active) {
                dragging = false;
                return false;
            }
            if (!fresh) return false;
            if (inside) {
                if (pressed && !wasDown && point.X >= clip.Right - 24) dragging = true;
                if (!pressed && !wasDown && (!moved || scrolled)) return true;
            }
            return dragging || navigationInChat();
        }
    }

    static Func<Snapshot, bool, bool> scrollInput = new ChatInput().Read;

    sealed class FollowSession {
        public readonly int Id;
        public volatile bool Detached;
        public readonly WorkspaceReturn Return;
        volatile string chat;
        Rect clip;
        double top, height;
        long pendingUntil;
        string reference;

        public FollowSession(int id, bool detached, string conversation = null, WorkspaceReturn returning = null) {
            Id = id;
            Detached = detached;
            chat = conversation;
            Return = returning;
        }

        public FollowSession Resume() { return new FollowSession(Id, false, chat, Return); }

        public string RowKey(Snapshot s, string original) {
            return Return == null ? original : Return.RowKey(s, original);
        }

        // Prefer the pane, even if the reply has been virtualized. For a host
        // without ScrollPattern use the moving edge of the same reply only.
        bool Measure(Snapshot s, Mark cue, out double y, out double extent, out string key) {
            var scroll = ChatScroll(s);
            if (scroll != null) {
                double view = scroll.Current.VerticalViewSize, position = scroll.Current.VerticalScrollPercent;
                if (view > 0 && view < 100 && position >= 0) {
                    extent = s.Clip.Height * 100 / view;
                    y = (extent - s.Clip.Height) * position / 100;
                    key = s.Chat;
                    return true;
                }
            }
            var anchor = selected;
            string rowKey = RowKey(s, anchor != null && anchor.Key == cue.Source ? anchor.RowKey : cue.Source);
            key = rowKey;
            var row = s.Answers.Find(a => a.Key == rowKey);
            var bounds = row == null ? Rect.Empty : row.Body.Current.BoundingRectangle;
            y = s.Clip.Top - bounds.Top;
            extent = bounds.Height;
            return !bounds.IsEmpty && extent > 1;
        }

        public void Observe(Snapshot s, Mark cue) {
            if (Detached || cue != mark || this != follow) return;
            if (chat == null) {
                var anchor = selected;
                string rowKey = RowKey(s, anchor != null && anchor.Key == cue.Source ? anchor.RowKey : cue.Source);
                if (!s.Answers.Any(a => a.Key == rowKey) &&
                    !(anchor != null && anchor.Key == cue.Source && anchor.Chat == s.Chat)) return;
                chat = s.Chat;
            }
            if (s.Chat != chat) return;
            try {
                string key;
                double y, extent;
                if (!Measure(s, cue, out y, out extent, out key)) return;
                long now = Stopwatch.GetTimestamp();
                bool scrolled = Math.Abs(y - top) >= 12;
                bool input = scrollInput(s, scrolled);
                // A resized pane, lazy image or virtual list measurement can
                // change the percentage without a user moving through the text.
                if (clip != s.Clip || reference != key || Math.Abs(height - extent) > 2) {
                    reference = key;
                    clip = s.Clip;
                    height = extent;
                    pendingUntil = 0;
                } else {
                    // Hold writes while UIA catches up. Accumulate small deltas
                    // against one baseline, never let a timeout reattach.
                    if (input) pendingUntil = now + Stopwatch.Frequency / 3;
                    if (now < pendingUntil) {
                        if (scrolled) {
                            Detached = true;
                            if (Id > 0 && this == follow) Send("DETACHED " + Id);
                        }
                        return;
                    }
                }
                top = y;
            } catch (Exception) {
                // UIA can invalidate a pane between samples. Keep the latch.
            }
        }

        public bool CanScroll(Snapshot s, Mark cue) {
            if (Detached || !chatActive()) return false;
            Observe(s, cue);
            var latest = current;
            return this == follow && cue == mark && chat == s.Chat && !Detached && Stopwatch.GetTimestamp() >= pendingUntil &&
                latest != null && latest.Chat == s.Chat && latest.Clip == s.Clip && chatActive();
        }

        public bool TryScroll(Snapshot s, Mark cue, Action scroll) {
            if (!CanScroll(s, cue)) return false;
            scroll();
            // Rebase immediately. A user can scroll before the next scan.
            reference = null;
            Observe(s, cue);
            return true;
        }
    }
}
