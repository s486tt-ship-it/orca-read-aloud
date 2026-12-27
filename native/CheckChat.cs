// Separate test entry point, never included in ReplyButtons.exe. Only the
// offscreen WebView2 fixture below is passed to the production scanner.
using System;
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
                    await Reader.CheckChat(window.Handle, web, args.Contains("--long"));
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
    public static async Task CheckChat(IntPtr window, CoreWebView2 web, bool longReply) {
        host = window;
        HandleCommand("FILL 0");
        if (longReply) {
            await CheckLongReply(web);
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
        string selectionText = await Task.Run(() => { string id; return ReadSelection(out id); });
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
