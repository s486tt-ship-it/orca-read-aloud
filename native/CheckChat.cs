// Separate test entry point, never included in ReplyButtons.exe. Only the
// offscreen WebView2 fixture below is passed to the production scanner.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

sealed class ChatFixture : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    const string Html = @"<!doctype html><html lang='zh-CN'><meta charset='utf-8'>
        <style>body{font:16px/30px sans-serif}button{height:26px}</style>
        <main class='native-chat-appearance' aria-label='sample'>
        <div class='scrollbar-sleek' role='region' aria-label='对话' style='height:280px;overflow:auto' id='chat'>
        <article class='select-text text-chat-foreground' aria-label='answer'>
        <p>第一段样例。接下来是<b>加粗</b>文字。重复的句子。重复的句子。</p>
        <p><img width='24' height='24' alt='样例' src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='></p>
        <p>第二段落，含有🟢图标和一个<a href='#'>链接</a>。最后一句。</p>
        <p id='selection'>选区开头。<span id='selectedEnd'>选区末句。</span></p>
        <p style='width:135px;margin-top:300px'>这行样例会自动换行，框选应覆盖所有文字。</p>
        <p style='margin-top:280px'>末尾段落。</p>
        <p>图后重复句。</p>
        <div id='gallery'></div>
        <p><span id='target'>图后重复句。</span><span id='next'>新的位置。</span></p>
        <p id='inline'>行内图片前<img width='120' height='64' alt='样例' src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='>行内图片后。</p>
        <p style='margin-top:500px'>最后一行。</p>
        <button>复制消息</button><button>回复</button><button>从此回复创建分支</button><span>12:34</span>
        </article></div></main>
        <script>
        function addImages(n) {
          for (let i=0; i<n; i++) {
            const image=document.querySelector('img').cloneNode();
            image.style.display='block';
            image.height=60;
            gallery.appendChild(image);
          }
        }
        addImages(12);
        </script></html>";

    [STAThread] static int Main(string[] args) {
        if (!Environment.Is64BitProcess) throw new PlatformNotSupportedException("WebView2 requires the x64 test process");
        int result = 1;
        Application.EnableVisualStyles();
        using (var window = new ChatFixture { ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None,
            StartPosition = FormStartPosition.Manual, Bounds = new Rectangle(-24000, 80, 800, 630) }) {
            window.Shown += async delegate {
                CoreWebView2Controller controller = null;
                try {
                    var options = new CoreWebView2EnvironmentOptions("--force-renderer-accessibility=complete --disable-background-networking");
                    var env = await CoreWebView2Environment.CreateAsync(null, Path.GetFullPath("profile"), options);
                    controller = await env.CreateCoreWebView2ControllerAsync(window.Handle);
                    controller.Bounds = window.ClientRectangle;
                    var web = controller.CoreWebView2;
                    var loaded = new TaskCompletionSource<bool>();
                    web.NavigationCompleted += (sender, e) => loaded.TrySetResult(e.IsSuccess);
                    web.NavigateToString(Html);
                    if (!await loaded.Task) throw new Exception("Fixture navigation failed");
                    await Reader.CheckChat(window.Handle, web, args);
                    result = 0;
                } catch (Exception error) {
                    Console.Error.WriteLine(error);
                } finally {
                    if (controller != null) controller.Close();
                    window.Close();
                }
            };
            Application.Run(window);
        }
        return result;
    }
}

static partial class Reader {
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rectangle edges);
    static void Require(bool ok, string step) {
        if (!ok) throw new InvalidOperationException(step);
    }
    static readonly HighlightTracker tracker = new HighlightTracker();
    static string replyText;
    static Task<HighlightFrame> Sample() {
        return Task.Run(() => {
            current = Scan(host);
            return tracker.Sample(current, mark);
        });
    }
    static void SetRange(string key, int start, int length, string color, string selectionText = null) {
        var text = selectionText ?? replyText;
        string plain = new string(text.Where(c => !Mark.Layout(c)).ToArray());
        int from = text.Take(start).Count(c => !Mark.Layout(c));
        int to = text.Take(start + length).Count(c => !Mark.Layout(c));
        HandleCommand("MARK " + key + " " + start + " " + (start + length) + " " + color +
            " " + from + " " + to + " " + Mark.Fingerprint(plain));
        Require(mark != null, "Invalid mark");
    }
    static Task<Rectangle> CheckRange(string key, int start, int length, string color, string selectionText = null) {
        SetRange(key, start, length, color, selectionText);
        return CheckCurrent();
    }
    static HighlightFrame highlightForCheck;
    static async Task<Rectangle> CheckCurrent() {
        HighlightFrame snapshot = null;
        for (int i = 0; i < 20; i++) {
            snapshot = await Sample();
            if (snapshot != null && snapshot.Lines.Length > 0) break;
            DrawHighlight(null, Color.Empty);
            Require(overlay == null || !overlay.Visible, "Stale overlay while locating");
            await Task.Delay(55);
        }
        Require(snapshot != null && snapshot.Current(current, mark) && snapshot.Lines.Length > 0, "Missing lines at " + mark.Start);
        highlightForCheck = snapshot;
        DrawHighlight(snapshot.Lines, mark.Tint);
        Require(overlay.Visible, "Hidden overlay");
        Require(overlay.Filled == trackingFill, "Incorrect initial fill");
        var original = mark;
        foreach (bool filled in new[] { true, false }) {
            HandleCommand(filled ? "FILL 1" : "FILL 0");
            DrawHighlight(snapshot.Lines, mark.Tint);
            Require(mark == original && overlay.Visible && overlay.Filled == filled, "Fill change failed on a stationary range");
        }
        Rectangle edges;
        Require(GetWindowRect(overlay.Handle, out edges), "Missing HWND");
        var bounds = Rectangle.FromLTRB(edges.Left, edges.Top, edges.Width, edges.Height);
        Require(bounds == snapshot.Lines.Aggregate(Rectangle.Union), "Misaligned overlay");
        Require((GetWindowLong(overlay.Handle, -20) & 0x08080020) == 0x08080020, "Expected click-through non-activating layer");
        return bounds;
    }
    static async Task CheckBounds(CoreWebView2 web, Rectangle box, string element, string substring = null) {
        string target = substring == null ? "el" : "(function(){const r=document.createRange(), i=el.textContent.indexOf('" +
            substring + "'); r.setStart(el.firstChild,i); r.setEnd(el.firstChild,i+" + substring.Length + "); return r})()";
        var values = await web.ExecuteScriptAsync("(() => { const c=chat.getBoundingClientRect(), el=document.getElementById('" +
            element + "'), r=" + target + ".getBoundingClientRect(); return [r.left-c.left,r.top-c.top,r.right-c.left,r.bottom-c.top,c.width,c.height].map(Math.round) })()");
        var rect = values.Trim('[', ']').Split(',').Select(Int32.Parse).ToArray();
        var clip = current.Clip;
        double x = clip.Width / rect[4], y = clip.Height / rect[5];
        Require(Math.Abs(box.Left - (clip.Left + x * rect[0])) <= 4 && Math.Abs(box.Top - (clip.Top + y * rect[1])) <= 4 &&
            Math.Abs(box.Right - (clip.Left + x * rect[2])) <= 4 && Math.Abs(box.Bottom - (clip.Top + y * rect[3])) <= 4,
            "Overlay did not match " + element + " " + box + " vs " + values);
    }
    static async Task CheckLongReply(CoreWebView2 web) {
        await web.ExecuteScriptAsync(@"const article=document.querySelector('article');
            article.insertAdjacentHTML('afterbegin','<p><span id=lead>这是朗读开头。</span></p><p id=longRun style=width:275px></p>');
            longRun.textContent='这个段落用于追踪超长的一段话，超过一个屏幕。'.repeat(35)+'中间检验定位。'+'English words with different widths. '.repeat(48);
            chat.scrollTop=chat.scrollHeight");
        await Task.Delay(280);
        current = await Task.Run(() => Scan(host));
        var row = current.Latest;
        replyText = await Task.Run(() => row.Read());
        const string start = "这是朗读开头。", middle = "中间检验定位。";
        int first = replyText.IndexOf(start, StringComparison.Ordinal);
        int mid = replyText.IndexOf(middle, StringComparison.Ordinal);
        Require(first >= 0 && mid > 700, "Missing long reply");
        // A virtual list can restore its old offset while measuring new rows.
        SetRange(row.Key, first, start.Length, "#20B779");
        await Sample();
        await Task.Delay(125);
        Require(await web.ExecuteScriptAsync("chat.scrollTop < 300") == "true", "Opening scroll did not run");
        await web.ExecuteScriptAsync("chat.scrollTop=chat.scrollHeight");
        await Task.Delay(250);
        await CheckBounds(web, await CheckCurrent(), "lead");
        Console.WriteLine("PASS  outline recovered after the initial scroll was displaced");
        await CheckBounds(web, await CheckRange(row.Key, mid, middle.Length, "#20B779"), "longRun", middle);
        foreach (string away in new[] { "0", "chat.scrollHeight" }) {
            await web.ExecuteScriptAsync("chat.scrollTop=" + away);
            await Task.Delay(250);
            await Sample();
            HandleCommand("REVEAL");
            await CheckBounds(web, await CheckCurrent(), "longRun", middle);
        }
        Console.WriteLine("PASS  automatic and repeated explicit reveal within a multi-screen text run");
        // A long conversation after this run must not affect its line count.
        await web.ExecuteScriptAsync(@"const tail=document.createElement('div');
            tail.style.whiteSpace='pre';tail.textContent='a\n'.repeat(530);
            chat.appendChild(tail);chat.scrollTop=chat.scrollHeight");
        await Task.Delay(250);
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "longRun", middle);
        await web.ExecuteScriptAsync("tail.remove()");
        Console.WriteLine("PASS  mixed-width run followed by over 512 lines of conversation");
        // A lazy block elsewhere in the same reply may change its accessible
        // label after scrolling. Never apply a stale offset to the new text.
        await web.ExecuteScriptAsync("lead.textContent+='延迟出现的说明。';chat.scrollTop=0");
        await Task.Delay(250);
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "longRun", middle);
        await web.ExecuteScriptAsync("window.originalRun=longRun.textContent;longRun.textContent+=originalRun;chat.scrollTop=0");
        await Task.Delay(250);
        HandleCommand("REVEAL");
        Require(await Sample() == null && await Sample() == null && await web.ExecuteScriptAsync("chat.scrollTop") == "0",
            "Revealed an ambiguous match");
        await web.ExecuteScriptAsync("longRun.textContent=originalRun");
        await web.ExecuteScriptAsync("longRun.textContent=longRun.textContent.replace('中间检验定位。','内容已被更改。'); chat.scrollTop=0");
        await Task.Delay(250);
        HandleCommand("REVEAL");
        Require(await Sample() == null && await Sample() == null && await web.ExecuteScriptAsync("chat.scrollTop") == "0",
            "Revealed a changed sentence");
        await web.ExecuteScriptAsync("lead.textContent='这是朗读开头。';longRun.textContent=longRun.textContent.replace('内容已被更改。','中间检验定位。')");
        await Task.Delay(250);
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "longRun", middle);
        Console.WriteLine("PASS  live reply reflow and changed sentence guard");
        // The missing reply can leave a gap or be replaced by another row.
        // Only the saved viewport hint can bring the original back.
        foreach (bool occupied in new[] { false, true }) {
            var previousKey = current.Latest.Key;
            await web.ExecuteScriptAsync(@"(occupied => {
                const live=document.querySelector('article');
                const placeholder=occupied ? live.cloneNode(true) : document.createElement('div');
                if(occupied) placeholder.querySelector('#longRun').textContent='临时的其他回复。'.repeat(300);
                else placeholder.style.height=chat.scrollHeight+'px';
                live.replaceWith(placeholder);
                chat.scrollTop=chat.scrollHeight;
                chat.onscroll=()=>{
                    if(chat.scrollTop<chat.scrollHeight/2){
                        chat.onscroll=null;
                        placeholder.replaceWith(live.cloneNode(true));
                    }
                };
            })(" + (occupied ? "true" : "false") + ")");
            await Task.Delay(250);
            Require(await Sample() == null && await Sample() == null && current.Answers.Count == (occupied ? 1 : 0) &&
                await web.ExecuteScriptAsync("chat.scrollTop>chat.scrollHeight/2") == "true", "Followed or outlined a missing reply");
            HandleCommand("REVEAL");
            var otherChat = await Task.Run(() => Scan(host));
            otherChat.Chat = "different";
            Require(await Task.Run(() => tracker.Sample(otherChat, mark)) == null &&
                await web.ExecuteScriptAsync("chat.scrollTop>chat.scrollHeight/2") == "true", "Scrolled a different conversation");
            await CheckBounds(web, await CheckCurrent(), "longRun", middle);
            Require(current.Latest.Key != previousKey && current.Latest.Key != row.Key, "Expected a newly mounted reply");
        }
        Console.WriteLine("PASS  explicit return to an unmounted reply with an empty or reused slot");
    }

    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    static Rectangle WindowBounds() {
        if (overlay == null || !IsWindowVisible(overlay.Handle)) return Rectangle.Empty;
        Rectangle edges;
        Require(GetWindowRect(overlay.Handle, out edges), "Missing highlight window");
        return Rectangle.FromLTRB(edges.Left, edges.Top, edges.Width, edges.Height);
    }
    [ThreadStatic] static int longReadLimit, longReads;
    static partial void TextMeasured(int length) {
        if (longReadLimit > 0 && length >= longReadLimit) ++longReads;
    }

    // 重扫同一句只需读一次完整正文。单独检查实际 UIA 读取量，不依赖机器负载。
    static async Task CheckRefresh(string key, int start, int length) {
        SetRange(key, start, length, "#348BFF");
        var reader = new HighlightTracker();
        var frame = await Task.Run(() => {
            reader.Sample(Scan(host), mark);
            current = Scan(host);
            longReadLimit = start / 2;
            longReads = 0;
            try {
                var fresh = reader.Sample(current, mark);
                Require(longReads == 1, "Repeated long read during a single cue refresh");
                return fresh;
            } finally { longReadLimit = 0; }
        });
        Require(frame != null && !Present(frame, frame.Current(current, mark)).IsEmpty, "Missing refreshed outline");
        await Task.Delay(220);
        Require(!frame.Current(current, mark) && Present(frame, frame.Current(current, mark)).IsEmpty,
            "Expired geometry stayed visible");
        var renewed = await Task.Run(() => reader.Sample(current, mark));
        Require(renewed != null && !Present(renewed, renewed.Current(current, mark)).IsEmpty, "Failed to remeasure");
        HandleCommand("MARK -");
        Require(mark == null && Present(renewed, renewed.Current(current, mark)).IsEmpty, "Outline survived stop");
        Console.WriteLine("PASS  stop clear after refresh and expiry");
    }

    static int paints;
    static bool measuring;
    static Bitmap firstLayer;
    static partial void LayerUpdated(Bitmap bitmap) {
        if (measuring && ++paints == 1) firstLayer = (Bitmap)bitmap.Clone();
    }
    static Rectangle Present(HighlightFrame frame, bool valid) {
        DrawHighlight(valid ? frame.Lines : null, valid ? frame.Target.Tint : Color.Empty);
        var bounds = WindowBounds();
        if (!bounds.IsEmpty)
            Require(valid && frame.Lines.Aggregate(Rectangle.Union) == bounds, "Stale highlight window");
        return bounds;
    }

    // 首次亮起后才计时。跟踪线程、重扫和绘制分别按生产间隔运行。
    // 记录窗口实际显隐与外框，隐藏时不将空矩形计作位移。
    static async Task CheckFlicker(CoreWebView2 web) {
        await web.ExecuteScriptAsync(@"const p=document.createElement('p');p.style.width='275px';
            p.textContent='这个固定长句用于连续观察选框定位，包含不同宽度的 English words and symbols 🟢。'.repeat(350);
            p.insertAdjacentHTML('beforeend','<br><span id=probe>中间检验定位。</span><span id=subsequent>后一句。</span>');
            const article=document.querySelector('article');article.insertBefore(p,article.querySelector('button'));chat.scrollTop=chat.scrollHeight");
        await Task.Delay(250);
        current = await Task.Run(() => Scan(host));
        Require(current.Answers.Count == 1, "Missing flicker sample reply");
        var row = current.Latest;
        replyText = await Task.Run(() => row.Read());
        int start = replyText.IndexOf("中间检验定位。", StringComparison.Ordinal);
        int next = replyText.LastIndexOf("后一句。", StringComparison.Ordinal);
        Require(start >= 0 && next > start, "Missing flicker sample sentence");
        HandleCommand("SESSION 77 0");
        SetRange(row.Key, start, "中间检验定位。".Length, "#348BFF");
        HandleCommand("REVEAL");
        measuring = true;
        running = true;
        var producer = Task.Run(async () => {
            while (running) {
                current = Scan(host);
                await Task.Delay(175);
            }
        });
        var trackerThread = Task.Run(new Action(TrackHighlight));
        var samples = new List<string> { "ms,shown,ageMs,x,y,width,height,paints,phase" };
        int hidden = 0, gaps = 0, moved = 0, expired = 0, mismatch = 0, missing = 0, phase = 0;
        bool shifted = false, returned = false, wasVisible = false;
        Rectangle home = Rectangle.Empty, last = Rectangle.Empty;
        HighlightFrame displayed = null;
        var clock = Stopwatch.StartNew();
        try {
            while (home.IsEmpty || clock.ElapsedMilliseconds < 5000) {
                Require(clock.ElapsedMilliseconds < 9000, "Highlight never became visible");
                if (!home.IsEmpty && phase == 0 && clock.ElapsedMilliseconds >= 1700) {
                    await web.ExecuteScriptAsync("window.flickerScroll=chat.scrollTop;chat.scrollTop=flickerScroll-1");
                    phase = 1;
                } else if (phase == 1 && clock.ElapsedMilliseconds >= 3250) {
                    await web.ExecuteScriptAsync("chat.scrollTop=window.flickerScroll");
                    phase = 2;
                }
                var frame = highlight;
                bool valid = frame != null && frame.Current(current, mark);
                long age = frame == null ? -1 : (Stopwatch.GetTimestamp() - frame.Measured) * 1000 / Stopwatch.Frequency;
                var now = Present(frame, valid);
                bool shown = !now.IsEmpty;
                if (home.IsEmpty && shown) {
                    home = now;
                    clock.Restart();
                }
                if (!home.IsEmpty) {
                    if (frame == null) missing++;
                    else if (!valid && age >= 200) expired++;
                    else if (!valid) mismatch++;
                    if (!shown) {
                        hidden++;
                        if (wasVisible) gaps++;
                    } else {
                        if (!last.IsEmpty && now != last) moved++;
                        last = now;
                        displayed = frame;
                        if (phase == 1 && now.X == home.X && now.Y == home.Y + 1 && now.Size == home.Size) shifted = true;
                        if (phase == 2 && shifted && now == home) returned = true;
                    }
                    wasVisible = shown;
                    samples.Add(String.Join(",", clock.ElapsedMilliseconds, shown ? 1 : 0, age,
                        now.X, now.Y, now.Width, now.Height, paints, phase));
                }
                await Task.Delay(75);
            }
            int count = samples.Count - 1;
            Console.WriteLine("FLICKER ms={0} samples={1} hidden={2} gaps={3} expired={4} missing={5} moves={6} paints={7} shifted={8} returned={9} mismatch={10}",
                clock.ElapsedMilliseconds, count, hidden, gaps, expired, missing, moved, paints, shifted, returned, mismatch);
            var sampleLog = Environment.GetEnvironmentVariable("READALOUD_FLICKER_LOG");
            if (!String.IsNullOrEmpty(sampleLog)) {
                File.WriteAllLines(sampleLog, samples);
                firstLayer.Save(sampleLog + ".png", System.Drawing.Imaging.ImageFormat.Png);
                using (var stream = File.Create(sampleLog + ".view.png"))
                    await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
            }
            Require(count >= 30 && hidden == 0 && expired == 0 && moved == 2 && paints == 3 && shifted && returned,
                "Outline was not continuously visible through a one-pixel roundtrip");
            Require(firstLayer.GetPixel(home.Width / 2, 1).A > 120, "Missing border pixels");
            await CheckBounds(web, home, "probe");
            SetRange(row.Key, next, "后一句。".Length, "#348BFF");
            Require(!displayed.Current(current, mark), "Old cue survived a sentence change");
            var nextBox = Rectangle.Empty;
            clock.Restart();
            while (nextBox.IsEmpty && clock.ElapsedMilliseconds < 2500) {
                await Task.Delay(75);
                var frame = highlight;
                nextBox = Present(frame, frame != null && frame.Current(current, mark));
                if (!nextBox.IsEmpty) displayed = frame;
            }
            Require(!nextBox.IsEmpty && nextBox != home, "Next sentence was not shown");
            await CheckBounds(web, nextBox, "subsequent");
            Console.WriteLine("PASS  next cue in {0}ms", clock.ElapsedMilliseconds);
            HandleCommand("SESSION 78 0");
            Require(Present(displayed, displayed.Current(current, mark)).IsEmpty, "Old outline survived a session change");
            running = false;
            await Task.WhenAll(producer, trackerThread);
            measuring = false;
            await CheckRefresh(row.Key, start, "中间检验定位。".Length);
        } finally {
            running = false;
            measuring = false;
            if (firstLayer != null) firstLayer.Dispose();
            if (overlay != null) overlay.Dispose();
        }
        await Task.WhenAll(producer, trackerThread);
    }
    static async Task Gesture(CoreWebView2 web, string destination) {
        // Simulate the input signal, not the viewport. Observe the real UIA
        // scroll percentage before and after the WebView moves its contents.
        scrollInput = (s, moved) => true;
        await Sample();
        await web.ExecuteScriptAsync("chat.scrollTop=" + destination);
        await Task.Delay(85);
        await Sample();
        scrollInput = (s, moved) => false;
    }
    static async Task HoldPosition(CoreWebView2 web, string step) {
        string position = await web.ExecuteScriptAsync("chat.scrollTop");
        for (int i = 0; i < 8; i++) {
            await Sample();
            await Task.Delay(85);
            Require(await web.ExecuteScriptAsync("chat.scrollTop") == position, "Viewport moved during " + step);
        }
        Require(follow.Detached, "Did not detach during " + step);
        Console.WriteLine("PASS  {0} scrollTop={1} cue={2}", step, position, mark.Start);
    }
    static async Task<string> CaptureSelection(int sessionId) {
        SelectionAnchor anchor = null;
        var text = await Task.Run(() => { string id; return ReadSelection(out id, out anchor); });
        Require(anchor != null, "Missing selection anchor");
        pendingSelection = anchor;
        HandleCommand("SESSION " + sessionId + " 0");
        HandleCommand("BIND " + sessionId + " " + anchor.Key);
        Require(selected == anchor, "Wrong session anchor");
        return text;
    }

    static async Task CheckFollow(CoreWebView2 web) {
        current = await Task.Run(() => Scan(host));
        var input = new ChatInput();
        var clip = current.Clip;
        var point = new POINT { X = (int)clip.Right - 80, Y = (int)clip.Top + 60 };
        Require(!input.Intent(clip, 1, point, false, true, true, false, () => false), "Initial sample");
        Require(input.Intent(clip, 2, point, false, true, true, false, () => false), "Wheel or touchpad");
        Require(!input.Intent(clip, 2, point, false, true, true, true, () => false), "Stale input");
        Require(!input.Intent(clip, 3, point, false, false, true, true, () => true), "Inactive host");
        Require(!input.Intent(clip, 4, point, false, true, false, true, () => false), "Other pane");
        Require(input.Intent(clip, 5, point, false, true, false, true, () => true), "Focused navigation");
        point.X = (int)clip.Right - 5;
        Require(input.Intent(clip, 6, point, true, true, true, false, () => false), "Scrollbar press");
        point.X += 40;
        Require(input.Intent(clip, 7, point, true, true, false, true, () => false), "Drag outside");
        Require(!input.Intent(clip, 8, point, false, true, false, false, () => false), "Drag release");
        Console.WriteLine("PASS  simulated wheel, touchpad, focused key, scrollbar drag and unrelated input");
        var row = current.Latest;
        replyText = await Task.Run(() => row.Read());
        int top = replyText.IndexOf("选区末句。", StringComparison.Ordinal);
        int end = replyText.IndexOf("新的位置。", StringComparison.Ordinal);
        int middle = replyText.IndexOf("末尾段落。", StringComparison.Ordinal);
        const string color = "#348BFF";
        HandleCommand("SESSION 1 0");
        await CheckBounds(web, await CheckRange(row.Key, end, 5, color), "next");
        await Gesture(web, "chat.scrollTop-3");
        await Task.Delay(380);
        await Sample();
        Require(!follow.Detached, "Detached on jitter");
        chatActive = () => false;
        Require(!follow.CanScroll(current, mark), "Scrolled in an inactive window");
        chatActive = () => true;
        var another = await Task.Run(() => Scan(host));
        another.Chat = "unrelated";
        Require(!follow.CanScroll(another, mark), "Scrolled in another chat");
        await Gesture(web, "(gallery.style.paddingTop='120px',chat.scrollTop-100)");
        Require(!follow.Detached, "Detached on layout change");
        await Task.Delay(380);
        await Sample();
        await Gesture(web, "0");
        var old = mark;
        SetRange(row.Key, middle, 5, color);
        Require(!follow.CanScroll(current, old), "A queued old range can scroll");
        await HoldPosition(web, "up / paragraph");
        await web.ExecuteScriptAsync("chat.scrollTop=0");
        await CheckBounds(web, await CheckRange(row.Key, top, 5, color), "selectedEnd");
        HandleCommand("MARK -");
        await Sample();
        SetRange(row.Key, end, 5, "#20B779");
        await HoldPosition(web, "nearby / clear / recolor");
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "next");
        Console.WriteLine("PASS  return scrollTop={0} cue={1}", await web.ExecuteScriptAsync("chat.scrollTop"), mark.Start);
        await CheckBounds(web, await CheckRange(row.Key, top, 5, color), "selectedEnd");
        Console.WriteLine("PASS  continued following scrollTop={0} cue={1}", await web.ExecuteScriptAsync("chat.scrollTop"), mark.Start);
        await Gesture(web, "chat.scrollHeight");
        SetRange(row.Key, middle, 5, color);
        await HoldPosition(web, "down again");
        HandleCommand("SESSION 2 0");
        SetRange(row.Key, top, 5, color);
        await Sample();
        await Task.Delay(160);
        Require(await web.ExecuteScriptAsync("chat.scrollTop < 300") == "true", "Replaying the same row did not follow");
        await Gesture(web, "chat.scrollHeight");
        await HoldPosition(web, "before first stable frame / pending retry");
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "selectedEnd");
        await web.ExecuteScriptAsync("window.getSelection().selectAllChildren(document.getElementById('selection'))");
        current = await Task.Run(() => Scan(host));
        string selectionText = await CaptureSelection(3);
        await CheckRange(selected.Key, 0, 5, color, selectionText);
        await Gesture(web, "chat.scrollHeight");
        await web.ExecuteScriptAsync("const p=document.getElementById('selection');p.replaceWith(p.cloneNode(true));window.getSelection().removeAllRanges()");
        SetRange(selected.Key, 5, 5, color, selectionText);
        await HoldPosition(web, "Ctrl selection remount");
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "selectedEnd");
        HandleCommand("MARK -");
        await Sample();
        const string remount = "chat.replaceWith(chat.cloneNode(true));chat.scrollTop=0";
        await web.ExecuteScriptAsync(remount);
        await Task.Delay(260);
        HandleCommand("SESSION 3 1");
        HandleCommand("RESTORE 3");
        SetRange(selected.Key, 5, 5, color, selectionText);
        await HoldPosition(web, "Ctrl selection after workspace return");
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "selectedEnd");

        var first = selected;
        // 底部还有 500px 留白，直接滚到底会把第二个选区移出可见范围。
        Require(await web.ExecuteScriptAsync(@"(() => {
            const target = document.getElementById('next');
            target.scrollIntoView({block:'center'});
            window.getSelection().selectAllChildren(target);
            const rect = target.getBoundingClientRect(), pane = chat.getBoundingClientRect();
            return rect.top >= pane.top && rect.bottom <= pane.bottom;
        })()") == "true", "Second selection outside the sample viewport");
        await Task.Delay(250);
        current = await Task.Run(() => Scan(host));
        var secondText = await CaptureSelection(9);
        var second = selected;
        Require(secondText == "新的位置。" && second != first, "Missing second selection");
        foreach (int session in new[] { 3, 9, 3, 9 }) {
            HandleCommand("MARK -");
            await Sample();
            await web.ExecuteScriptAsync(remount);
            await Task.Delay(260);
            HandleCommand("SESSION " + session + " 0");
            HandleCommand("RESTORE " + session);
            Require(selected == (session == 3 ? first : second), "Swapped selection");
            SetRange(selected.Key, session == 3 ? 5 : 0, 5, color, session == 3 ? selectionText : secondText);
            HandleCommand("REVEAL " + session + " 1");
            await CheckBounds(web, await CheckCurrent(), session == 3 ? "selectedEnd" : "next");
            Require(LocationResult(highlightForCheck, 0) == "LOCATED " + session + " 1", "Missing location receipt");
        }
        HandleCommand("RELEASE 3");
        HandleCommand("RELEASE 9");
        Require(selected == null && selections.Count == 0, "Retained stopped selection");
        Console.WriteLine("PASS  two selections after four remounts, stable receipts and release");
        HandleCommand("SESSION 4 0");
        string source = current.Latest.Key;
        await CheckBounds(web, await CheckRange(source, end, 5, color), "next");
        foreach (bool detached in new[] { false, true }) {
            if (detached) await Gesture(web, "0");
            var oldView = current;
            HandleCommand("MARK -");
            Require(await Sample() == null, "Left an outline in another workspace");
            await web.ExecuteScriptAsync(remount);
            await Task.Delay(260);
            HandleCommand(detached ? "SESSION 4 1" : "SESSION 4 0");
            HandleCommand("RESTORE 4");
            SetRange(source, end, 5, color);
            if (detached) {
                await HoldPosition(web, "workspace return while browsing");
                HandleCommand("REVEAL");
            }
            await CheckBounds(web, await CheckCurrent(), "next");
            Require(current.Chat != oldView.Chat && current.Latest.Key != oldView.Latest.Key &&
                follow.RowKey(current, source) == current.Latest.Key, "Workspace return lost the playing row");
            Require(!follow.CanScroll(oldView, mark), "Old pane retained scroll permission");
            await CheckBounds(web, await CheckRange(source, top, 5, color), "selectedEnd");
            await CheckBounds(web, await CheckRange(source, end, 5, color), "next");
        }
        HandleCommand("MARK -");
        Console.WriteLine("PASS  repeated workspace return, selection, browsing, reveal and next cue");
    }
    public static async Task CheckChat(IntPtr window, CoreWebView2 web, string[] args) {
        host = window;
        chatActive = () => true;
        scrollInput = (snap, changed) => false;
        HandleCommand("FILL 0");
        if (args.Contains("--flicker")) {
            await CheckFlicker(web);
            return;
        }
        if (args.Contains("--long") || args.Contains("--follow")) {
            if (args.Contains("--long")) await CheckLongReply(web);
            else await CheckFollow(web);
            overlay.Dispose();
            return;
        }
        await web.ExecuteScriptAsync("chat.scrollTop = chat.scrollHeight");
        await Task.Delay(250);
        current = await Task.Run(() => Scan(host));
        Require(current.Answers.Count == 1, "Missing sample reply");
        var row = current.Latest;
        string text = replyText = await Task.Run(() => row.Read());
        Require(text.Contains("\uFFFC"), "Missing UI Automation image placeholder");
        int cursor = 0;
        Rectangle previous = Rectangle.Empty;
        foreach (var sample in new[] { "第一段样例。", "接下来是加粗文字。", "重复的句子。", "重复的句子。",
            "第二段落，含有🟢图标和一个链接。", "最后一句。" }) {
            int start = text.IndexOf(sample, cursor, StringComparison.Ordinal);
            Require(start >= 0, "Sample not in range");
            Rectangle rect = await CheckRange(row.Key, start, sample.Length, "#348BFF");
            Require(rect.Top > previous.Top || rect.Left > previous.Left, "Reading did not advance");
            previous = rect;
            cursor = start + sample.Length;
        }
        await web.ExecuteScriptAsync("window.getSelection().selectAllChildren(document.getElementById('selection'))");
        current = await Task.Run(() => Scan(host));
        string selectionText = await CaptureSelection(5);
        Require(selectionText == "选区开头。选区末句。", "Missing Ctrl selection");
        await CheckBounds(web, await CheckRange(selected.Key, 5, 5, "#FF862E", selectionText), "selectedEnd");
        await web.ExecuteScriptAsync("const sel=document.getElementById('selection'); sel.replaceWith(sel.cloneNode(true)); window.getSelection().removeAllRanges()");
        await Task.Delay(260);
        var rebuilt = await Sample();
        if (rebuilt == null) rebuilt = await Sample();
        Console.WriteLine("Ctrl selection after DOM replacement: " + (rebuilt == null ? 0 : rebuilt.Lines.Length) + " lines");
        await web.ExecuteScriptAsync("chat.scrollTop=chat.scrollHeight");
        await Task.Delay(260);
        HandleCommand("REVEAL");
        var a = await CheckCurrent();
        await CheckBounds(web, a, "selectedEnd");
        Require(rebuilt != null && rebuilt.Lines.Length > 0, "Lost selection during DOM replacement");
        Console.WriteLine("PASS  Ctrl selection survives DOM replacement and explicit reveal");
        var b = await CheckRange(row.Key, text.IndexOf("选区末句。", StringComparison.Ordinal), 5, "#20B779");
        Require(a == b, "Selection and reply offsets disagree");
        await CheckBounds(web, b, "selectedEnd");
        const string wrapped = "这行样例会自动换行，框选应覆盖所有文字。";
        var multi = await CheckRange(row.Key, text.IndexOf(wrapped, StringComparison.Ordinal), wrapped.Length, "#F6C327");
        Require(multi.Height > b.Height * 2, "Wrapped sentence was clipped");
        // Moving away manually must not be undone on the very next scan of the same mark.
        await web.ExecuteScriptAsync("chat.scrollTop = 0");
        HandleCommand("FILL 1");
        // Offscreen WebView2 can publish the previous UIA rectangles after the DOM has scrolled.
        HighlightFrame away = null;
        for (int i = 0; i < 20; i++) {
            await Task.Delay(100);
            away = await Sample();
            Require(await web.ExecuteScriptAsync("chat.scrollTop") == "0", "Fill change forced a scroll");
            if (away != null && away.Lines.Length == 0) break;
        }
        Require(away != null && away.Lines.Length == 0, "Stale lines after scrolling away");
        await Task.Delay(200);
        Require(await web.ExecuteScriptAsync("chat.scrollTop") == "0", "Repeated scan forced a scroll");
        await CheckRange(row.Key, text.IndexOf("末尾段落。", StringComparison.Ordinal), 5, "#AB75FF");
        int afterImages = text.LastIndexOf("图后重复句。", StringComparison.Ordinal);
        Require(text.Count(c => c == '\uFFFC') >= 13 && afterImages > text.IndexOf("图后重复句。", StringComparison.Ordinal), "Missing gallery");
        var imageLine = await CheckRange(row.Key, afterImages, 6, "#348BFF");
        await CheckBounds(web, imageLine, "target");
        await web.ExecuteScriptAsync("addImages(5); chat.scrollTop=0");
        await Task.Delay(350);
        var newLine = await CheckRange(row.Key, afterImages + 6, 5, "#348BFF");
        await CheckBounds(web, newLine, "next");
        // The fast path samples the same scan between toolbar updates. The
        // first moved frame must hide the previous HWND, even on a short scroll.
        await web.ExecuteScriptAsync("chat.scrollTop+=48");
        bool suppressed = false;
        for (int i = 0; i < 20; i++) {
            await Task.Delay(40);
            var moved = await Task.Run(() => tracker.Sample(current, mark));
            if (moved == null) { suppressed = true; break; }
            Require(moved.Lines.Length > 0 && moved.Lines.Aggregate(Rectangle.Union) == newLine, "Published a moving frame");
        }
        Require(suppressed, "Movement did not invalidate the previous frame");
        var movedLine = await CheckCurrent();
        Require(movedLine.Top < newLine.Top, "Scroll did not move the outline");
        await CheckBounds(web, movedLine, "next");
        var oldMark = mark;
        for (int i = 0; i < 12; i++) {
            await web.ExecuteScriptAsync("gallery.children[" + i + "].height=90+" + i + ";chat.scrollTop=" + (i%2 == 0 ? "chat.scrollHeight" : "0"));
            await Task.Delay(20);
            away = await Sample();
        }
        for (int i = 0; i < 20; i++) {
            away = await Sample();
            if (away != null && away.Lines.Length == 0) break;
            await Task.Delay(50);
        }
        Require(away != null && away.Lines.Length == 0 && await web.ExecuteScriptAsync("chat.scrollTop") == "0", "Manual scroll was undone");
        HandleCommand("REVEAL");
        Require(mark != oldMark && mark.Start == oldMark.Start && mark.Source == oldMark.Source && mark.Tint == oldMark.Tint,
            "Revisit lost the current sentence");
        await CheckBounds(web, await CheckCurrent(), "next");
        await web.ExecuteScriptAsync("gallery.replaceChildren();addImages(3);chat.scrollTop=chat.scrollHeight");
        await Task.Delay(250);
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "next");
        int inlineStart = text.IndexOf("行内图片前", StringComparison.Ordinal);
        int inlineEnd = text.IndexOf("行内图片后。", StringComparison.Ordinal) + 6;
        await CheckRange(row.Key, inlineStart, inlineEnd - inlineStart, "#348BFF");
        var split = await Sample();
        Require(split != null && split.Lines.Length == 2 && split.Lines[0].Right < split.Lines[1].Left - 50,
            "Inline image was included in the text outline");
        SetRange(row.Key, afterImages, 6, "#348BFF");
        await Sample();
        SetRange(row.Key, afterImages + 6, 5, "#348BFF");
        Require(!split.Current(current, mark), "A superseded frame survived a cue change");
        await CheckBounds(web, await CheckCurrent(), "next");
        await web.ExecuteScriptAsync("next.textContent='替换文本。'");
        await Task.Delay(350);
        await Sample();
        Require(await Sample() == null, "Changed text was highlighted at stale offsets");
        await web.ExecuteScriptAsync("next.textContent='新的位置。'; chat.scrollTop=0");
        await Task.Delay(300);
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "next");
        await web.ExecuteScriptAsync("const old=document.querySelector('article');old.replaceWith(old.cloneNode(true)); chat.scrollTop=0");
        await Task.Delay(300);
        HandleCommand("REVEAL");
        await CheckBounds(web, await CheckCurrent(), "next");
        Require(current.Latest.Key != row.Key, "Reply was not remounted");
        var otherChat = await Task.Run(() => Scan(host));
        otherChat.Chat = "other";
        Require(await Task.Run(() => tracker.Sample(otherChat, mark)) == null &&
                await Task.Run(() => tracker.Sample(otherChat, mark)) == null, "Remount crossed chat boundaries");
        HandleCommand("MARK -");
        HandleCommand("REVEAL");
        Require(mark == null && await Sample() == null, "Revisit restored a stopped mark");
        DrawHighlight(null, Color.Empty);
        Require(!overlay.Visible, "Overlay remained on stop");
        overlay.Dispose();
        Console.WriteLine("PASS  Chromium UIA reply, repeated sentences, image reflow, links, emoji, selection, wrapping, live fill, manual scrolling, reveal, DOM and HWND bounds, stop");
    }
}
