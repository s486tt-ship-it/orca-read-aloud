using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;
using UI = System.Windows.Automation.AutomationElement;
using Rect = System.Windows.Rect;

// Reads completed answers and explicit Ctrl selections without clicking Orca controls.
// Set READALOUD_LOG to a file path to record what the helper sees and does.
static partial class Reader {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, int flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    struct POINT { public int X, Y; }
    static readonly TreeWalker Raw = TreeWalker.RawViewWalker;
    // Match the accessibility names of Orca's native chat, independently of the reading language.
    sealed class ChatLabels {
        public readonly string Locale, Chat, Copy, Responding, Stop, Reply, Fork, Read, StopReading;
        public ChatLabels(string locale, string chat, string copy, string responding, string stop,
                          string reply, string fork, string read, string stopReading) {
            Locale = locale; Chat = chat; Copy = copy; Responding = responding; Stop = stop;
            Reply = reply; Fork = fork; Read = read; StopReading = stopReading;
        }
        public bool IsFork(string name) {
            return name == Fork || (Locale == "en" && name.IndexOf("branch", StringComparison.OrdinalIgnoreCase) >= 0)
                || (Locale == "zh" && name.Contains("分支"));
        }
    }
    static readonly ChatLabels[] Languages = {
        new ChatLabels("en", "Conversation", "Copy message", "Agent is responding", "Stop the agent", "Reply", "Fork from this response", "Read this reply", "Stop reading"),
        new ChatLabels("de", "Unterhaltung", "Nachricht kopieren", "Der Agent antwortet", "Agenten stoppen", "Antworten", "Ab dieser Antwort abzweigen", "Antwort vorlesen", "Vorlesen beenden"),
        new ChatLabels("es", "Conversación", "Copiar mensaje", "El agente está respondiendo", "Detener el agente", "Responder", "Crear una rama desde esta respuesta", "Leer esta respuesta", "Detener lectura"),
        new ChatLabels("fr", "Conversation", "Copier le message", "L'agent répond", "Arrêter l'agent", "Répondre", "Créer une branche à partir de cette réponse", "Lire cette réponse", "Arrêter la lecture"),
        new ChatLabels("ja", "会話", "メッセージをコピーする", "Agent が応答中です", "Agent を停止", "返信", "この応答から分岐", "この返信を読み上げる", "読み上げを停止"),
        new ChatLabels("ko", "대화", "메시지 복사", "에이전트가 응답 중", "에이전트 중지", "답장", "이 응답에서 분기", "이 답변 읽기", "읽기 중지"),
        new ChatLabels("pt", "Conversa", "Copiar mensagem", "O agente está respondendo", "Parar o agente", "Responder", "Criar ramificação a partir desta resposta", "Ler esta resposta", "Parar leitura"),
        new ChatLabels("ru", "Разговор", "Копировать сообщение", "Агент отвечает", "Остановить агента", "Ответить", "Создать ответвление от этого ответа", "Прочитать ответ", "Остановить чтение"),
        new ChatLabels("tr", "Sohbet", "Mesajı kopyala", "Ajan yanıt veriyor", "Ajanı durdur", "Yanıtla", "Bu yanıttan çatalla", "Bu yanıtı oku", "Okumayı durdur"),
        new ChatLabels("zh", "对话", "复制消息", "智能体正在回复", "停止智能体", "回复", "从此回复创建分支", "朗读此回复", "停止朗读"),
        new ChatLabels("zh-Hant", "對話", "複製訊息", "代理程式正在回覆", "停止代理程式", "回覆", "從此回覆建立分支", "朗讀此回覆", "停止朗讀")
    };
    static readonly Condition Chats = Names(Languages.Select(l => l.Chat).Distinct().ToArray());
    static readonly Condition Actions = Names(Languages.SelectMany(l => new[] { l.Copy, l.Responding }).ToArray());
    static readonly Condition Stop = Names(Languages.Select(l => l.Stop).Concat(new[] { "Stop agent" }).ToArray());
    static readonly uint SelfPid = (uint)Process.GetCurrentProcess().Id;
    static Condition Names(params string[] names) {
        return new OrCondition(names.Select(n => (Condition)new PropertyCondition(UI.NameProperty, n)).ToArray());
    }
    static string Id(UI e) { return String.Join("-", e.GetRuntimeId()); }
    static ChatLabels CopyLabels(string name) { return Languages.FirstOrDefault(l => l.Copy == name); }
    static UI Ancestor(UI e, Func<UI,bool> matches) {
        for(int i = 0; i < 96 && e != null; ++i, e = Raw.GetParent(e)) if(matches(e)) return e;
        return null;
    }
    // Our own overlay windows are allowed to cover the chat while scanning.
    static bool Ours(IntPtr h) {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return pid == SelfPid;
    }

    static string logPath = Environment.GetEnvironmentVariable("READALOUD_LOG");
    static readonly object logLock = new object();
    static void Log(string message) {
        if(String.IsNullOrEmpty(logPath)) return;
        try {
            lock(logLock) {
                var file = new FileInfo(logPath);
                if(file.Exists && file.Length > 1024 * 1024) file.Delete();
                var dir = Path.GetDirectoryName(logPath);
                if(!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff ") + message + "\r\n", new UTF8Encoding(false));
            }
        } catch(Exception) {
            // A failed log write must never break reading.
        }
    }

    class Answer {
        public string Key;
        public string StampPair, Identity, Version;
        public UI Body, Copy;
        public Rectangle Bounds;
        public string Row = "";
        public string Read() {
            // UIA can briefly answer with an empty range right after a message finishes.
            for(int attempt = 0; attempt < 2; ++attempt) {
                string text = ReadOnce();
                if(text.Length > 0) return text;
                if(attempt == 0) Thread.Sleep(120);
            }
            return "";
        }
        public string ReadOnce() {
            try {
                string text;
                TextRange(out text);
                return text;
            } catch(Exception) {
                return "";
            }
        }
        public TextPatternRange TextRange(out string text) {
            string raw;
            return TextRange(out text, out raw);
        }
        // 同一次定位保留未裁剪的本轮文本，避免再次跨进程读取整篇回复。
        public TextPatternRange TextRange(out string text, out string raw) {
            text = raw = "";
            var doc = Ancestor(Body, e => e.Current.ControlType == ControlType.Document);
            if(doc == null || CopyLabels(Copy.Current.Name) == null || Id(Raw.GetParent(Copy)) != Id(Body)) return null;
            var pattern = (TextPattern)doc.GetCurrentPattern(TextPattern.Pattern);
            var range = pattern.RangeFromChild(Body);
            try {
                range.MoveEndpointByRange(TextPatternRangeEndpoint.End, pattern.RangeFromChild(Copy), TextPatternRangeEndpoint.Start);
                raw = ReadRangeText(range);
                text = raw.Trim();
            } catch(InvalidOperationException) { }
            if(text.Length == 0) {
                range = pattern.RangeFromChild(Body);
                raw = ReadRangeText(range);
                text = TrimToolbar(raw).Trim();
            }
            return range;
        }
    }
    static readonly HashSet<string> Toolbar = new HashSet<string>(Languages.SelectMany(l =>
        new[] { l.Copy, l.Reply, l.Fork, l.Read, l.StopReading })) { "Branch from this reply" };
    static string TrimToolbar(string text) {
        // Keep the original CRLF offsets for the UI Automation range.
        var lines = text.Split('\n').ToList();
        while(lines.Count > 0 && (String.IsNullOrWhiteSpace(lines[lines.Count - 1]) || Toolbar.Contains(lines[lines.Count - 1].Trim()))) {
            lines.RemoveAt(lines.Count - 1);
        }
        return String.Join("\n", lines);
    }
    class Snapshot {
        public IntPtr Window;
        public string Origin;
        public string Chat = "";
        public UI ChatPane;
        public ChatLabels Labels;
        public bool Busy;
        public Rect Clip;
        public List<Answer> Answers = new List<Answer>();
        public Answer Latest;
    }
    static Rectangle Position(UI copy, Rect clip) {
        Rect r = copy.Current.BoundingRectangle;
        if (r.IsEmpty || r.Height < 10 || r.Right <= clip.Left || r.Left >= clip.Right || r.Bottom <= clip.Top || r.Top >= clip.Bottom) return Rectangle.Empty;
        double right = r.Right;
        bool timestamp = false;
        for(UI item = Raw.GetNextSibling(copy); item != null; item = Raw.GetNextSibling(item)) {
            Rect box = item.Current.BoundingRectangle;
            if (box.IsEmpty || Math.Abs(box.Top + box.Height/2 - r.Top - r.Height/2) > r.Height/2) break;
            right = Math.Max(right, box.Right);
            if (item.Current.ControlType == ControlType.Text) timestamp = true;
        }
        int side = Math.Max(22, Math.Min(28, (int)Math.Round(r.Height)));
        int x = (int)Math.Ceiling(right + side * 0.25);
        if (!timestamp) return Rectangle.Empty;
        int clipLeft = (int)Math.Ceiling(clip.Left);
        int clipTop = (int)Math.Ceiling(clip.Top);
        int clipRight = (int)Math.Floor(clip.Right);
        int clipBottom = (int)Math.Floor(clip.Bottom);
        if (x + side > clipRight - 4) x = clipRight - side - 4;
        if (x < clipLeft + 4 || clipBottom - clipTop < side + 8) return Rectangle.Empty;
        int y = (int)Math.Round(r.Top);
        y = Math.Max(clipTop + 4, Math.Min(y, clipBottom - side - 4));
        return new Rectangle(x, y, side, side);
    }
    static Snapshot Scan(IntPtr handle, bool diagnostics = false) {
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
        result.ChatPane = chat;
        // English and French share “Conversation”. A button or busy indicator disambiguates them.
        var chatName = chat.Current.Name;
        if (chatName != "Conversation") result.Labels = Languages.FirstOrDefault(l => l.Chat == chatName);
        result.Busy = pane.FindFirst(TreeScope.Descendants, Stop) != null;
        var clip = chat.Current.BoundingRectangle;
        result.Clip = clip;
        string prompt = null;
        foreach(UI control in chat.FindAll(TreeScope.Descendants, Actions)) {
            string action = control.Current.Name;
            var labels = CopyLabels(action);
            if(labels == null) {
                if(control.Current.ControlType == ControlType.Group) {
                    result.Busy = true;
                    result.Labels = Languages.FirstOrDefault(l => l.Responding == action) ?? result.Labels;
                }
                continue;
            }
            if(control.Current.ControlType != ControlType.Button) continue;
            var body = Raw.GetParent(control);
            string css = body.Current.ClassName;
            var classes = new HashSet<string>(css.Split(' '));
            bool assistant = classes.Contains("select-text") && classes.Contains("text-chat-foreground");
            var reply = Raw.GetNextSibling(control);
            if(reply == null || reply.Current.ControlType != ControlType.Button) continue;
            var name = reply.Current.Name;
            if(name != labels.Reply) continue;
            string stamp = ToolbarStamp(reply);
            if (!assistant) {
                prompt = stamp;
                if (result.Origin == null) result.Origin = prompt;
                continue;
            }
            result.Labels = labels;
            // Only a finished answer also offers "branch from this reply"; a live answer does not.
            bool finished = false;
            for(var sibling = Raw.GetNextSibling(reply); sibling != null && sibling.Current.ControlType == ControlType.Button; sibling = Raw.GetNextSibling(sibling)) {
                var label = sibling.Current.Name;
                if(labels.IsFork(label)) { finished = true; break; }
            }
            if(!finished) continue;
            var row = new Answer { Body = body, Copy = control, Key = Id(body), Bounds = Position(control, clip) };
            if (prompt != null && stamp != null) row.StampPair = prompt + stamp;
            result.Answers.Add(row);
            result.Latest = row;
            if(!diagnostics) continue;
            var parts = new List<string>();
            for(var sib = control; sib != null; sib = Raw.GetNextSibling(sib)) {
                var box = sib.Current.BoundingRectangle;
                parts.Add(sib.Current.Name + "={" + (int)box.X + "," + (int)box.Y + " " + (int)box.Width + "x" + (int)box.Height + "}");
                if(parts.Count >= 10) break;
            }
            row.Row = String.Join(" | ", parts);
        }
        return result;
    }

    sealed class Speaker : Form {
        public string Key;
        public bool Playing;
        public DateTime HoldUntil = DateTime.MinValue;
        DateTime ignoreUntil = DateTime.MinValue;
        bool hovered, pressed;
        readonly ToolTip tip = new ToolTip();
        public delegate void Clicked(string key);
        public static Clicked OnClicked;
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get { var cp = base.CreateParams; cp.ExStyle |= 0x08000080; return cp; }
        }
        protected override void WndProc(ref Message m) {
            // A click must not make the speaker the foreground window: that would
            // hide Orca's focus and make the draw loop tear the button down.
            if(m.Msg == 0x0021) { m.Result = (IntPtr)3; return; } // WM_MOUSEACTIVATE -> MA_NOACTIVATE
            base.WndProc(ref m);
        }
        public Speaker(string id) {
            Key = id;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(248,250,252);
            ForeColor = Color.FromArgb(100,116,139);
            AutoScaleMode = AutoScaleMode.None;
            Cursor = Cursors.Hand;
            DoubleBuffered = true;
            AccessibleRole = AccessibleRole.PushButton;
            SetPlaying(false);
            MouseEnter += delegate { hovered = true; RefreshColors(); Log("hover " + Key); };
            MouseLeave += delegate { hovered = pressed = false; RefreshColors(); Log("leave " + Key); };
            MouseDown += delegate { pressed = true; RefreshColors(); Log("down " + Key + " button=" + MouseButtons); };
            MouseUp += delegate { pressed = false; RefreshColors(); Log("up " + Key); };
            // Click, not MouseDown: a click that started on the chat row should not speak.
            Click += delegate {
                Log("click " + Key + " playing=" + Playing + " foreground=" + (GetForegroundWindow() == host));
                try {
                    if(DateTime.UtcNow < ignoreUntil) { Log("click ignored: debounce"); return; }
                    ignoreUntil = DateTime.UtcNow.AddMilliseconds(350);
                    // Optimistic feedback; the worker corrects it with PLAY/STOP.
                    bool start = !Playing;
                    SetPlaying(start);
                    HoldUntil = DateTime.UtcNow.AddSeconds(3);
                    var onClicked = OnClicked;
                    if(onClicked != null) onClicked(Key);
                    // If this click did focus the overlay, hand focus back to Orca.
                    if(Ours(GetForegroundWindow())) {
                        Log("restore focus to host");
                        SetForegroundWindow(host);
                    }
                } catch(Exception error) {
                    Log("click handler error: " + error.GetType().Name + " " + error.Message);
                }
            };
        }
        public void SetPlaying(bool play) {
            Playing = play;
            var labels = current == null ? null : current.Labels;
            if (labels == null) labels = Languages[0];
            AccessibleName = play ? labels.StopReading : labels.Read;
            tip.SetToolTip(this, AccessibleName);
            RefreshColors();
            Invalidate();
        }
        void RefreshColors() {
            if (Playing) {
                BackColor = pressed ? Color.FromArgb(191,219,254) : hovered ? Color.FromArgb(219,234,254) : Color.FromArgb(239,246,255);
                ForeColor = Color.FromArgb(37,99,235);
            } else {
                BackColor = pressed ? Color.FromArgb(226,232,240) : hovered ? Color.FromArgb(241,245,249) : Color.FromArgb(248,250,252);
                ForeColor = Color.FromArgb(100,116,139);
            }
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
            using(var background = new SolidBrush(BackColor)) using(var border = new Pen(Color.FromArgb(226,232,240), 1f))
            using(var brush = new SolidBrush(ForeColor)) using(var pen = new Pen(ForeColor,1.7f)) {
                g.FillEllipse(background, 1, 1, 22, 22);
                g.DrawEllipse(border, 1, 1, 22, 22);
                if(Playing) { g.FillRectangle(brush,7,7,10,10); return; }
                g.FillPolygon(brush, new [] { new Point(5,10),new Point(8,10),new Point(12,6),new Point(12,18),new Point(8,14),new Point(5,14) });
                g.DrawArc(pen,9,8,7,8,-55,110);
                g.DrawArc(pen,7,5,12,14,-50,100);
            }
        }
        protected override void Dispose(bool disposing) { if(disposing) tip.Dispose(); base.Dispose(disposing); }
    }
    static bool Overlaps(Rect a, Rect b) {
        return !a.IsEmpty && !b.IsEmpty && a.Left < b.Right && a.Right > b.Left && a.Top < b.Bottom && a.Bottom > b.Top;
    }
    // The user selected text in the chat document with Ctrl + left drag. Chromium exposes
    // the selection through the document's TextPattern; keep only a range that lies in the chat pane.
    static string ReadSelection(out string answerId, out SelectionAnchor captured) {
        captured = null;
        answerId = "-";
        var snap = current;
        if(snap == null || snap.Clip.IsEmpty) return "";
        try {
            var root = UI.FromHandle(host);
            var docs = root.FindAll(TreeScope.Descendants, new PropertyCondition(UI.ControlTypeProperty, ControlType.Document));
            foreach(UI doc in docs) {
                TextPattern pattern;
                try { pattern = doc.GetCurrentPattern(TextPattern.Pattern) as TextPattern; } catch(Exception) { continue; }
                if(pattern == null) continue;
                TextPatternRange[] ranges;
                try { ranges = pattern.GetSelection(); } catch(Exception) { continue; }
                foreach(var range in ranges) {
                    string text;
                    try { text = range.GetText(-1); } catch(Exception) { continue; }
                    if(String.IsNullOrWhiteSpace(text)) continue;
                    Rect first = Rect.Empty;
                    try {
                        foreach(var r in range.GetBoundingRectangles()) {
                            if(r.IsEmpty || r.Width <= 0 || r.Height <= 0) continue;
                            if(Overlaps(r, snap.Clip)) { first = r; break; }
                        }
                    } catch(Exception) { continue; }
                    if(first.IsEmpty) continue;
                    string id = "-";
                    var anchor = new SelectionAnchor { Chat = snap.Chat, Range = range.Clone() };
                    foreach(var row in snap.Answers) {
                        try {
                            if(Overlaps(first, row.Body.Current.BoundingRectangle)) {
                                id = row.Key;
                                anchor.Remember(row, text.Trim());
                                break;
                            }
                        } catch(Exception) { }
                    }
                    answerId = id;
                    captured = anchor;
                    return text.Trim();
                }
            }
        } catch(Exception) { }
        return "";
    }
    // Poll Ctrl + left drag in the chat pane; on release read the selection and hand it to the worker.
    static void SelectionWatch() {
        bool down = false, ctrl = false, moved = false, inChat = false;
        int epoch = 0;
        POINT start = new POINT();
        while(running) {
            try {
                if(!selection || GetForegroundWindow() != host || IsIconic(host)) {
                    down = false;
                    Thread.Sleep(120);
                    continue;
                }
                bool pressed = (GetAsyncKeyState(0x01) & 0x8000) != 0;
                bool ctrlDown = (GetAsyncKeyState(0x11) & 0x8000) != 0;
                POINT point;
                GetCursorPos(out point);
                if(!down) {
                    if(pressed) {
                        epoch = workspaceEpoch;
                        down = true;
                        ctrl = ctrlDown;
                        moved = false;
                        start = point;
                        var snap = current;
                        inChat = snap != null && !snap.Clip.IsEmpty && point.X >= snap.Clip.Left && point.X <= snap.Clip.Right && point.Y >= snap.Clip.Top && point.Y <= snap.Clip.Bottom;
                    }
                } else if(pressed) {
                    if(Math.Abs(point.X - start.X) > 3 || Math.Abs(point.Y - start.Y) > 3) moved = true;
                } else {
                    down = false;
                    bool fire = ctrl && moved && inChat && GetForegroundWindow() == host && !IsIconic(host);
                    ctrl = moved = inChat = false;
                    if(fire) {
                        Thread.Sleep(70);
                        if(GetForegroundWindow() == host && !IsIconic(host)) {
                            string id = "-";
                            string text = "";
                            SelectionAnchor captured = null;
                            for(int attempt = 0; attempt < 3 && text.Length == 0; ++attempt) {
                                if(attempt > 0) Thread.Sleep(60);
                                text = ReadSelection(out id, out captured);
                            }
                            if(text.Length > 0 && captured != null) {
                                lock (locationGate) {
                                    if (epoch != workspaceEpoch || !selection) continue;
                                    pendingSelection = captured;
                                    Log("select " + id + " chars=" + text.Length);
                                    Send("SELECT " + id + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text)) + " " + captured.Key + " " + epoch);
                                }
                            } else {
                                Log("select empty");
                            }
                        }
                    }
                }
            } catch(Exception error) {
                Log("select watch error: " + error.GetType().Name + " " + error.Message);
            }
            Thread.Sleep(15);
        }
    }
    static IntPtr host;
    static volatile string playing = "";
    static string click;
    static volatile bool running = true;
    static volatile Snapshot current;
    static volatile bool automatic = false;
    static volatile bool selection = true;
    static string latestRequest;
    static void Send(string message) { Console.WriteLine(message); Console.Out.Flush(); }
    static readonly object locationGate = new object();
    static string pendingLocation;
    static long locateUntil;
    static bool previouslyDetached;

    static void CancelLocation() {
        if (pendingLocation != null && previouslyDetached) follow.Detached = true;
        pendingLocation = null;
    }
    // A command is an intent. Only a fresh, stable frame of that exact target
    // can acknowledge it. A manual scroll takes precedence over either result.
    static string LocationResult(HighlightFrame frame, long now) {
        lock (locationGate) {
            if (pendingLocation == null) return null;
            if (follow.Detached) { pendingLocation = null; return null; }
            bool visible = frame != null && frame.Lines.Length > 0 && frame.Current(current, mark);
            if (!visible && now < locateUntil) return null;
            string result = (visible ? "LOCATED " : "MISSING ") + pendingLocation;
            if (!visible) CancelLocation();
            pendingLocation = null;
            return result;
        }
    }
    static void HandleCommand(string line) {
        lock (locationGate) ApplyCommand(line);
    }
    static void ApplyCommand(string line) {
        if(line.StartsWith("PLAY ")) playing = line.Substring(5);
        if (line.StartsWith("WORKSPACE ")) {
            int epoch;
            if (Int32.TryParse(line.Substring(10), out epoch) && epoch > workspaceEpoch) {
                workspaceEpoch = epoch;
                pendingSelection = null;
            }
        }
        if (line.StartsWith("BIND ") || line.StartsWith("RELEASE ")) BindSelection(line);
        if(line.StartsWith("SESSION ")) {
            var fields = line.Split(' ');
            int id;
            if (fields.Length == 3 && Int32.TryParse(fields[1], out id) && id > 0 &&
                (fields[2] == "0" || fields[2] == "1")) {
                CancelLocation();
                mark = null;
                SelectionAnchor anchor;
                selected = selections.TryGetValue(id, out anchor) ? anchor : null;
                follow = new FollowSession(id, fields[2] == "1" || (follow.Id == id && follow.Detached));
                markChanged.Set();
            }
        }
        if(line == "RESTORE " + follow.Id && follow.Id > 0 && mark == null) {
            follow = new FollowSession(follow.Id, follow.Detached, null, new WorkspaceReturn(current));
        }
        if(line.StartsWith("MARK ")) {
            CancelLocation();
            mark = Mark.Parse(line);
            markChanged.Set();
        }
        if (pendingLocation != null && line == "CANCEL " + pendingLocation) CancelLocation();
        if ((line == "REVEAL" || line.StartsWith("REVEAL ")) && mark != null) {
            if (line != "REVEAL") {
                int serial;
                string[] fields = line.Split(' ');
                if (fields.Length != 3 || follow.Id <= 0 || fields[1] != follow.Id.ToString() ||
                    !Int32.TryParse(fields[2], out serial) || serial <= 0) return;
                CancelLocation();
                previouslyDetached = follow.Detached;
                pendingLocation = fields[1] + " " + fields[2];
                locateUntil = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 3;
            }
            mark = mark.Revisit();
            follow = follow.Resume();
            markChanged.Set();
            Log("tracking reveal");
        }
        // Styling alone must not invalidate the UIA range or repeat its scroll request.
        if(line == "FILL 0" || line == "FILL 1") trackingFill = line == "FILL 1";
        if(line.StartsWith("READ ")) Interlocked.Exchange(ref request, line.Substring(5));
        if(line.StartsWith("PICK ")) Interlocked.Exchange(ref pick, line.Substring(5));
        if(line == "AUTO 1" || line == "AUTO 0") automatic = line == "AUTO 1";
        if(line.StartsWith("SELECT ")) {
            selection = line == "SELECT 1";
            if (!selection) pendingSelection = null;
        }
        if(line.StartsWith("LATEST ")) Interlocked.Exchange(ref latestRequest, line.Substring(7));
    }
    static void Input() {
        string line;
        while((line = Console.ReadLine()) != null) HandleCommand(line);
        running = false;
    }
    static void Speak(Answer row, string mode) {
        string text;
        try { text = row.Read(); } catch(Exception) { text = ""; }
        if(text.Length > 0) {
            Log(mode + " " + row.Key + " chars=" + text.Length);
            Send(mode + " " + row.Key + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text)));
        } else {
            Log(mode + " " + row.Key + " empty");
            Send("EMPTY " + row.Key);
        }
    }
    static void Clicked(string key) {
        // Hand the click to the watch loop, which owns the snapshot.
        Interlocked.Exchange(ref click, key);
    }
    static void Watch(Func<Snapshot> scan) {
        string requested = null;
        int missed = 0;
        string lastState = null;
        var catalog = new Catalog();
        while(running) {
            try {
                int epoch = workspaceEpoch;
                var s = scan();
                current = s;
                missed = 0;
                string state = (s.Chat.Length == 0 ? "-" : s.Chat) + " " + (s.Busy ? "busy" : "idle") + " " +
                    (s.Latest == null ? "-" : s.Latest.Key) + " n=" + s.Answers.Count +
                    (s.Labels == null ? "" : " locale=" + s.Labels.Locale);
                if(state != lastState) { lastState = state; Log("scan " + state); }
                // The worker counts consecutive scans, including identical idle frames.
                string book = catalog.Describe(s, epoch);
                if (epoch != workspaceEpoch) continue;
                Send("SCAN " + state + book);
                string selectionRequest = Interlocked.Exchange(ref pick, null);
                if (selectionRequest != null) Send(Pick(s, epoch, selectionRequest));
                string ticket = Interlocked.Exchange(ref latestRequest, null);
                if (ticket != null) {
                    string answer = s.Latest == null ? "" : s.Latest.Read();
                    string payload = answer.Length > 0 ? Convert.ToBase64String(Encoding.UTF8.GetBytes(answer)) + " " + s.Latest.Key : "-";
                    Send("LATEST " + ticket + " " + payload);
                }
                string key = Interlocked.Exchange(ref click, null);
                if(key != null) {
                    var foreground = GetForegroundWindow();
                    if(foreground == host || Ours(foreground)) {
                        var target = s.Answers.Find(a => a.Key == key);
                        if(target != null) {
                            string original = playing;
                            if(key == follow.RowKey(s, original)) { Log("stop " + key); Send("STOP " + original); }
                            else Speak(target, "MANUAL");
                        } else {
                            Log("click " + key + " not in snapshot (" + s.Answers.Count + " rows)");
                            Send("MISS " + key);
                        }
                    } else {
                        Log("click " + key + " ignored: Orca is not the foreground window");
                    }
                }
                requested = Interlocked.Exchange(ref request, null);
                if(automatic && requested != null && requested == (s.Latest == null ? "-" : s.Latest.Key) && s.Latest != null && !s.Busy) Speak(s.Latest, "AUTO");
            } catch (Exception error) {
                current = null;
                Log("scan error: " + error.GetType().Name + " " + error.Message);
                if(++missed == 5) Send("ERROR");
            }
            if (host == IntPtr.Zero) continue;
            var fg = GetForegroundWindow();
            bool visible = current != null && current.Chat.Length > 0 && (fg == host || Ours(fg));
            Thread.Sleep(visible ? 175 : IsIconic(host) ? 1000 : 450);
        }
    }
    static string request;
    static readonly Dictionary<string, Speaker> buttons = new Dictionary<string, Speaker>();
    static IntPtr lastForeground;
    static HashSet<string> covered = new HashSet<string>();
    static void Draw() {
        var s = current;
        var wanted = new HashSet<string>();
        var blocked = new HashSet<string>();
        var foreground = GetForegroundWindow();
        if(foreground != lastForeground) {
            lastForeground = foreground;
            Log("foreground=" + foreground + " host=" + host + " rows=" + (s == null ? -1 : s.Answers.Count));
        }
        // Our own speaker may hold the foreground for a moment while it is clicked.
        bool visible = running && s != null && (foreground == host || Ours(foreground)) && !IsIconic(host);
        var frame = highlight;
        if (visible && frame != null && frame.Current(s, mark)) DrawHighlight(frame.Lines, frame.Target.Tint);
        else DrawHighlight(null, Color.Empty);
        if (visible) {
            foreach(var row in s.Answers) {
                Speaker existing;
                buttons.TryGetValue(row.Key, out existing);
                if(row.Bounds.IsEmpty) {
                    wanted.Add(row.Key);
                    if(existing != null && existing.Visible) {
                        existing.Hide();
                        Log("hide " + row.Key + " empty bounds");
                    }
                    continue;
                }
                var point = new Point(row.Bounds.Left + row.Bounds.Width/2, row.Bounds.Top + row.Bounds.Height/2);
                // Our own windows (a tooltip, an earlier button) may cover the point.
                var top = GetAncestor(WindowFromPoint(point), 2);
                if(top != host && !Ours(top)) {
                    blocked.Add(row.Key);
                    if (!covered.Contains(row.Key)) Log("skip " + row.Key + " covered by " + top);
                    continue;
                }
                Speaker b = existing;
                if(b == null) {
                    b = new Speaker(row.Key);
                    buttons.Add(row.Key, b);
                    Log("create " + row.Key + " bounds=" + row.Bounds);
                }
                wanted.Add(row.Key);
                if(b.Bounds != row.Bounds) { Log("move " + row.Key + " " + b.Bounds + " -> " + row.Bounds); b.Bounds = row.Bounds; }
                bool isPlaying = row.Key == follow.RowKey(s, playing);
                if(b.Playing == isPlaying) b.HoldUntil = DateTime.MinValue;
                else if(DateTime.UtcNow > b.HoldUntil) b.SetPlaying(isPlaying);
                if(!b.Visible) { b.Show(new WindowOwner(host)); Log("show " + row.Key + " bounds=" + row.Bounds + " handle=" + b.Handle); }
            }
        }
        covered = blocked;
        foreach(var key in buttons.Keys.Where(k => !wanted.Contains(k)).ToList()) {
            Log("dispose " + key);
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
        if(args.Length > 0 && args[0] == "--check-history") return CheckHistory() ? 0 : 1;
        if(args.Length > 0 && args[0] == "--check-protocol") {
            if (!CheckHighlight()) return 1;
            foreach (var labels in Languages) {
                if (CopyLabels(labels.Copy) != labels || !labels.IsFork(labels.Fork) || labels.IsFork(labels.Reply)) return 1;
                if (TrimToolbar("sample\n" + labels.Copy + "\n" + labels.Reply + "\n" + labels.Fork) != "sample") return 1;
            }
            // Exercise the production scan publisher without reading a real conversation.
            int frame = 0;
            Watch(delegate {
                frame++;
                running = frame < 4;
                return new Snapshot { Chat = "sample", Busy = frame == 1, Labels = CopyLabels("Copy message"),
                    Latest = new Answer { Key = frame == 1 ? "old" : "new" } };
            });
            return 0;
        }
        Speaker.OnClicked = Clicked;
        var app = Process.GetProcessesByName("Orca").FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero);
        if(app == null) return 2;
        host = app.MainWindowHandle;
        Log("start pid=" + SelfPid + " host=" + host);
        if(args.Length > 0 && args[0] == "--latest") {
            var snapshot = Scan(host);
            var answer = snapshot.Latest == null ? "" : snapshot.Latest.Read();
            Console.WriteLine("LATEST {0} {1} busy={2}", answer.Length, answer.Length > 0 ? answer.Substring(0, Math.Min(40, answer.Length)) : "", snapshot.Busy);
            return answer.Length > 0 ? 0 : 1;
        }
        if(args.Length > 0 && args[0] == "--check") {
            var s = Scan(host, true);
            Console.WriteLine("Chat={0} Busy={1} Finished={2} Visible={3} Foreground={4}", s.Chat, s.Busy, s.Answers.Count, s.Answers.Count(a => !a.Bounds.IsEmpty), GetForegroundWindow() == host);
            Console.WriteLine("Clip={0}", s.Clip);
            foreach(var row in s.Answers) {
                var text = row.Read();
                Console.WriteLine("Chars={0} ControlsIncluded={1} Bounds={2}", text.Length, text.Contains("\n从此回复创建分支\n"), row.Bounds);
                Console.WriteLine("Row: " + row.Row);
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
        new Thread(() => Watch(() => Scan(host))) { IsBackground = true }.Start();
        new Thread(TrackHighlight) { IsBackground = true }.Start();
        new Thread(SelectionWatch) { IsBackground = true }.Start();
        var timer = new System.Windows.Forms.Timer { Interval = 75 };
        timer.Tick += delegate {
            if(!running || app.HasExited) { Application.ExitThread(); return; }
            Draw();
        };
        timer.Start();
        Application.Run();
        if (overlay != null) overlay.Dispose();
        return 0;
    }
}
