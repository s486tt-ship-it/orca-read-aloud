using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;
using UI = System.Windows.Automation.AutomationElement;
using Rect = System.Windows.Rect;

// This helper never clicks Orca controls. The only text it returns is the UIA
// text range of a finished assistant answer, up to its own Copy button.
static class Reader {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, int flags);
    static readonly TreeWalker Raw = TreeWalker.RawViewWalker;
    static readonly Condition Chats = Names("对话", "Conversation");
    static readonly Condition Actions = Names("复制消息", "Copy message", "智能体正在回复", "Agent is responding");
    static readonly Condition Stop = Names("停止智能体", "Stop agent");
    static Condition Names(params string[] names) {
        return new OrCondition(names.Select(n => (Condition)new PropertyCondition(UI.NameProperty, n)).ToArray());
    }
    static string Id(UI e) { return String.Join("-", e.GetRuntimeId()); }
    static bool IsCopy(string name) { return name == "复制消息" || name == "Copy message"; }
    static UI Ancestor(UI e, Func<UI,bool> matches) {
        for(int i = 0; i < 96 && e != null; ++i, e = Raw.GetParent(e)) if(matches(e)) return e;
        return null;
    }
    class Answer {
        public string Key;
        public UI Body, Copy;
        public Rectangle Bounds;
        public string Read() {
            var doc = Ancestor(Body, e => e.Current.ControlType == ControlType.Document);
            if (doc == null || !IsCopy(Copy.Current.Name) || Id(Raw.GetParent(Copy)) != Id(Body)) return "";
            var pattern = (TextPattern)doc.GetCurrentPattern(TextPattern.Pattern);
            var range = pattern.RangeFromChild(Body);
            range.MoveEndpointByRange(TextPatternRangeEndpoint.End, pattern.RangeFromChild(Copy), TextPatternRangeEndpoint.Start);
            return range.GetText(-1).Trim();
        }
    }
    class Snapshot {
        public IntPtr Window;
        public string Chat = "";
        public bool Busy;
        public List<Answer> Answers = new List<Answer>();
        public Answer Latest;
    }
    static Rectangle Position(UI copy, Rect clip) {
        Rect r = copy.Current.BoundingRectangle;
        if (r.IsEmpty || r.Height < 12 || r.Top < clip.Top || r.Bottom > clip.Bottom) return Rectangle.Empty;
        double right = r.Right;
        bool timestamp = false;
        for(UI item = Raw.GetNextSibling(copy); item != null; item = Raw.GetNextSibling(item)) {
            Rect box = item.Current.BoundingRectangle;
            if (box.IsEmpty || Math.Abs(box.Top + box.Height/2 - r.Top - r.Height/2) > r.Height/2) break;
            right = Math.Max(right, box.Right);
            if (item.Current.ControlType == ControlType.Text) timestamp = true;
        }
        int side = (int)Math.Round(r.Height);
        int x = (int)Math.Ceiling(right + side * 0.25);
        if (!timestamp || x + side >= clip.Right) return Rectangle.Empty;
        return new Rectangle(x, (int)r.Top, side, side);
    }
    static Snapshot Scan(IntPtr handle) {
        var result = new Snapshot { Window = handle };
        if(handle == IntPtr.Zero || IsIconic(handle)) return result;
        var root = UI.FromHandle(handle);
        var chats = root.FindAll(TreeScope.Descendants, Chats).Cast<UI>()
            .Where(e => e.Current.ClassName.Contains("scrollbar-sleek") && !e.Current.IsOffscreen).ToList();
        if(chats.Count == 0) return result;
        UI chat = chats[0];
        if(chats.Count > 1) {
            var focused = Ancestor(UI.FocusedElement, e => e.Current.ClassName.StartsWith("native-chat-appearance"));
            if(focused == null) return result;
            chat = focused.FindFirst(TreeScope.Descendants, Chats);
            if(chat == null || !chats.Any(x => Id(x) == Id(chat))) return result;
        }
        UI pane = Ancestor(chat, e => e.Current.ClassName.StartsWith("native-chat-appearance"));
        if(pane == null) return result;
        result.Chat = Id(chat);
        result.Busy = pane.FindFirst(TreeScope.Descendants, Stop) != null;
        var clip = chat.Current.BoundingRectangle;
        foreach(UI control in chat.FindAll(TreeScope.Descendants, Actions)) {
            if(!IsCopy(control.Current.Name)) {
                if(control.Current.ControlType == ControlType.Group) result.Busy = true;
                continue;
            }
            if(control.Current.ControlType != ControlType.Button) continue;
            var body = Raw.GetParent(control);
            string css = body.Current.ClassName;
            if(!css.Contains("group relative max-w-full select-text") || !css.Contains("text-chat-foreground ")) continue;
            var reply = Raw.GetNextSibling(control);
            if(reply == null || reply.Current.ControlType != ControlType.Button) continue;
            var name = reply.Current.Name;
            if(name != "回复" && name != "Reply") continue;
            // Only a finished answer also offers "branch from this reply"; a live answer does not.
            bool finished = false;
            for(var sibling = Raw.GetNextSibling(reply); sibling != null && sibling.Current.ControlType == ControlType.Button; sibling = Raw.GetNextSibling(sibling)) {
                var label = sibling.Current.Name;
                if(label.Contains("分支") || label.ToLowerInvariant().Contains("branch")) { finished = true; break; }
            }
            var row = new Answer { Body = body, Copy = control, Key = Id(body), Bounds = Position(control, clip) };
            if(!finished) continue;
            result.Answers.Add(row);
            result.Latest = row;
        }
        return result;
    }

    sealed class Speaker : Form {
        public string Key;
        public bool Playing;
        readonly ToolTip tip = new ToolTip();
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get { var cp = base.CreateParams; cp.ExStyle |= 0x08000080; return cp; }
        }
        public Speaker(string id) {
            Key = id;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(228,240,254);
            ForeColor = Color.FromArgb(26,89,177);
            AutoScaleMode = AutoScaleMode.None;
            Cursor = Cursors.Hand;
            DoubleBuffered = true;
            AccessibleRole = AccessibleRole.PushButton;
            SetPlaying(false);
            MouseEnter += delegate { BackColor = Color.FromArgb(199,225,254); };
            MouseLeave += delegate { BackColor = Color.FromArgb(228,240,254); };
            Click += delegate { if(GetForegroundWindow() == host) Interlocked.Exchange(ref click, Key); };
        }
        public void SetPlaying(bool play) {
            Playing = play;
            AccessibleName = play ? "停止朗读" : "朗读此回复";
            tip.SetToolTip(this, AccessibleName);
            Invalidate();
        }
        protected override void OnResize(EventArgs e) {
            base.OnResize(e);
            using(var path = new GraphicsPath()) {
                path.AddEllipse(ClientRectangle);
                Region = new Region(path);
            }
        }
        protected override void OnPaint(PaintEventArgs e) {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.ScaleTransform(Width/24f, Height/24f);
            using(var brush = new SolidBrush(ForeColor)) using(var pen = new Pen(ForeColor,1.7f)) {
                if(Playing) { g.FillRectangle(brush,7,7,10,10); return; }
                g.FillPolygon(brush, new [] { new Point(5,10),new Point(8,10),new Point(12,6),new Point(12,18),new Point(8,14),new Point(5,14) });
                g.DrawArc(pen,9,8,7,8,-55,110);
                g.DrawArc(pen,7,5,12,14,-50,100);
            }
        }
        protected override void Dispose(bool disposing) { if(disposing) tip.Dispose(); base.Dispose(disposing); }
    }
    static IntPtr host;
    static volatile string playing = "";
    static string click;
    static volatile bool running = true;
    static volatile Snapshot current;
    static volatile bool automatic = false;
    static volatile bool latestRequest;
    static void Send(string message) { Console.WriteLine(message); Console.Out.Flush(); }
    static void Input() {
        string line;
        while((line = Console.ReadLine()) != null) {
            if(line.StartsWith("PLAY ")) playing = line.Substring(5);
            if(line.StartsWith("READ ")) Interlocked.Exchange(ref request, line.Substring(5));
            if(line == "AUTO 1" || line == "AUTO 0") automatic = line == "AUTO 1";
            if(line == "LATEST") latestRequest = true;
        }
        running = false;
    }
    static void Speak(Answer row, string mode) {
        string text = row.Read();
        if(text.Length > 0) Send(mode + " " + row.Key + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text)));
    }
    static void Watch() {
        string requested = null;
        int missed = 0;
        while(running) {
            try {
                var s = Scan(host);
                current = s;
                missed = 0;
                if (latestRequest) {
                    latestRequest = false;
                    string answer = s.Latest == null ? "" : s.Latest.Read();
                    Send(answer.Length > 0 ? "LATEST " + s.Latest.Key + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(answer)) : "LATEST -");
                }
                string key = Interlocked.Exchange(ref click, null);
                if(key != null && GetForegroundWindow() == host) {
                    var target = s.Answers.Find(a => a.Key == key && !a.Bounds.IsEmpty && a.Bounds.Contains(Cursor.Position));
                    if(target != null) {
                        if(key == playing) Send("STOP " + key);
                        else Speak(target, "MANUAL");
                    }
                }
                string latest = s.Latest == null ? "-" : s.Latest.Key;
                string state = (s.Chat.Length == 0 ? "-" : s.Chat) + " " + (s.Busy ? "busy" : "idle") + " " + latest;
                Send("SCAN " + state);
                requested = Interlocked.Exchange(ref request, null);
                if(automatic && requested != null && requested == latest && s.Latest != null && !s.Busy) Speak(s.Latest, "AUTO");
            } catch (Exception) {
                current = null;
                if(++missed == 5) Send("ERROR");
            }
            Thread.Sleep(current != null && current.Answers.Any(a => !a.Bounds.IsEmpty) && GetForegroundWindow() == host ? 175 : 400);
        }
    }
    static string request;
    static readonly Dictionary<string, Speaker> buttons = new Dictionary<string, Speaker>();
    static void Draw() {
        var s = current;
        var wanted = new HashSet<string>();
        if (running && s != null && GetForegroundWindow() == host && !IsIconic(host)) {
            foreach(var row in s.Answers) {
                if(row.Bounds.IsEmpty) continue;
                var point = new Point(row.Bounds.Left + row.Bounds.Width/2, row.Bounds.Top + row.Bounds.Height/2);
                var top = GetAncestor(WindowFromPoint(point), 2);
                Speaker b;
                if(!buttons.TryGetValue(row.Key, out b)) {
                    if(top != host) continue;
                    b = new Speaker(row.Key);
                    buttons.Add(row.Key, b);
                }
                if(top != host && top != b.Handle) continue;
                wanted.Add(row.Key);
                if(b.Bounds != row.Bounds) b.Bounds = row.Bounds;
                if(b.Playing != (row.Key == playing)) b.SetPlaying(row.Key == playing);
                if(!b.Visible) b.Show(new WindowOwner(host));
            }
        }
        foreach(var key in buttons.Keys.Where(k => !wanted.Contains(k)).ToList()) {
            buttons[key].Dispose(); buttons.Remove(key);
        }
    }
    class WindowOwner : IWin32Window {
        public IntPtr Handle {get; private set;}
        public WindowOwner(IntPtr handle) { Handle = handle; }
    }
    [STAThread] static int Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Console.OutputEncoding = new UTF8Encoding(false);
        var app = Process.GetProcessesByName("Orca").FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero);
        if(app == null) return 2;
        host = app.MainWindowHandle;
        if(args.Length > 0 && args[0] == "--latest") {
            var snapshot = Scan(host);
            var answer = snapshot.Latest == null ? "" : snapshot.Latest.Read();
            Console.WriteLine("LATEST {0} {1} busy={2}", answer.Length, answer.Length > 0 ? answer.Substring(0, Math.Min(40, answer.Length)) : "", snapshot.Busy);
            return answer.Length > 0 ? 0 : 1;
        }
        if(args.Length > 0 && args[0] == "--check") {
            var s = Scan(host);
            Console.WriteLine("Chat={0} Busy={1} Finished={2} Visible={3} Foreground={4}", s.Chat, s.Busy, s.Answers.Count, s.Answers.Count(a => !a.Bounds.IsEmpty), GetForegroundWindow() == host);
            foreach(var row in s.Answers) {
                var text = row.Read();
                Console.WriteLine("Chars={0} ControlsIncluded={1} Bounds={2}", text.Length, text.Contains("\n从此回复创建分支\n"), row.Bounds);
            }
            using(var speaker = new Speaker("test")) {
                speaker.Bounds = new Rectangle(0,0,26,26);
                using(var bitmap = new Bitmap(26,26)) {
                    speaker.DrawToBitmap(bitmap, speaker.ClientRectangle);
                    if(args.Length > 1) bitmap.Save(args[1], System.Drawing.Imaging.ImageFormat.Png);
                }
                Console.WriteLine("Button={0}", speaker.Size);
            }
            return s.Chat == "" ? 1 : 0;
        }
        Application.EnableVisualStyles();
        new Thread(Input) { IsBackground = true }.Start();
        new Thread(Watch) { IsBackground = true }.Start();
        var timer = new System.Windows.Forms.Timer { Interval = 75 };
        timer.Tick += delegate {
            if(!running || app.HasExited) { Application.ExitThread(); return; }
            Draw();
        };
        timer.Start();
        Application.Run();
        return 0;
    }
}
