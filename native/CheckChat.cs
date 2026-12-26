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
        <p id='selection'>选区开头。选区末句。</p>
        <p style='width:135px;margin-top:300px'>这行样例会自动换行，框选应覆盖所有文字。</p>
        <p style='margin-top:280px'>末尾段落。</p>
        <button>复制消息</button><button>回复</button><button>从此回复创建分支</button><span>12:34</span>
        </article></div></main></html>";

    [STAThread] static int Main() {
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
                    await Reader.CheckChat(window.Handle, web);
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
    static async Task<Rectangle> CheckRange(string key, int start, int length, string color) {
        HandleCommand("MARK " + key + " " + start + " " + (start + length) + " " + color);
        Snapshot snapshot = null;
        for (int i = 0; i < 12; i++) {
            snapshot = await Task.Run(() => {
                var s = Scan(host);
                LocateHighlight(s, mark);
                return s;
            });
            if (snapshot.Lines != null && snapshot.Lines.Length > 0) break;
            await Task.Delay(75);
        }
        Require(snapshot.Highlight == mark && snapshot.Lines != null && snapshot.Lines.Length > 0, "Missing lines at " + start);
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
    public static async Task CheckChat(IntPtr window, CoreWebView2 web) {
        host = window;
        HandleCommand("FILL 0");
        await web.ExecuteScriptAsync("chat.scrollTop = chat.scrollHeight");
        await Task.Delay(250);
        current = await Task.Run(() => Scan(host));
        Require(current.Answers.Count == 1, "Missing sample reply");
        var row = current.Latest;
        string text = await Task.Run(() => row.Read());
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
        var a = await CheckRange(selected.Key, 5, 5, "#FF862E");
        var b = await CheckRange(row.Key, text.IndexOf("选区末句。", StringComparison.Ordinal), 5, "#20B779");
        Require(a == b, "Selection and reply offsets disagree");
        const string wrapped = "这行样例会自动换行，框选应覆盖所有文字。";
        var multi = await CheckRange(row.Key, text.IndexOf(wrapped, StringComparison.Ordinal), wrapped.Length, "#F6C327");
        Require(multi.Height > b.Height * 2, "Wrapped sentence was clipped");
        // Moving away manually must not be undone on the very next scan of the same mark.
        await web.ExecuteScriptAsync("chat.scrollTop = 0");
        HandleCommand("FILL 1");
        // Offscreen WebView2 can publish the previous UIA rectangles after the DOM has scrolled.
        Snapshot away = null;
        for (int i = 0; i < 20; i++) {
            await Task.Delay(100);
            away = await Task.Run(() => {
                var s = Scan(host);
                LocateHighlight(s, mark);
                return s;
            });
            Require(await web.ExecuteScriptAsync("chat.scrollTop") == "0", "Fill change forced a scroll");
            if (away.Lines != null && away.Lines.Length == 0) break;
        }
        Require(away.Lines != null && away.Lines.Length == 0, "Stale lines after scrolling away");
        await Task.Delay(200);
        Require(await web.ExecuteScriptAsync("chat.scrollTop") == "0", "Repeated scan forced a scroll");
        await CheckRange(row.Key, text.IndexOf("末尾段落。", StringComparison.Ordinal), 5, "#AB75FF");
        DrawHighlight(null, Color.Empty);
        Require(!overlay.Visible, "Overlay remained on stop");
        overlay.Dispose();
        Console.WriteLine("PASS  Chromium UIA reply, repeated sentences, image, links, emoji, selection, wrapping, live fill toggle, automatic and manual scrolling, HWND bounds and hide");
    }
}
