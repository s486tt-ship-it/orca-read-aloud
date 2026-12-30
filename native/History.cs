using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using UI = System.Windows.Automation.AutomationElement;

static partial class Reader {
    // 只取回复工具栏的完整日期时间，不读取提问正文，也不把时间写入日志。
    static string Fingerprint(string value) {
        using (var sha = SHA256.Create()) {
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value)), 0, 12)
                .Replace("-", "").ToLowerInvariant();
        }
    }
    static string ToolbarStamp(UI reply) {
        for (var item = Raw.GetNextSibling(reply); item != null; item = Raw.GetNextSibling(item)) {
            if (item.Current.ControlType == ControlType.Button) continue;
            if (item.Current.ControlType != ControlType.Text) break;
            var text = item.Current.Name;
            if (text != null && text.Length <= 128 && Regex.IsMatch(text, @"\b20[0-9]{2}|20[0-9]{2}年")
                && Regex.IsMatch(text, @"\d{1,2}:\d{2}:\d{2}")) return Fingerprint(text);
            break;
        }
        return null;
    }
    static string VersionOf(string text) {
        if (String.IsNullOrEmpty(text)) return null;
        return Fingerprint(text.Replace("\uFFFC", "").Replace("\r\n", "\n").Replace('\r', '\n').Trim());
    }

    // 仅缓存最近一屏的摘要。重建后重新核对，尾条按轮询更新，取文时再核对一次。
    sealed class Catalog {
        readonly Dictionary<string, string> versions = new Dictionary<string, string>();
        Dictionary<string, int> positions = new Dictionary<string, int>();
        int cursor;
        // 先保留仍挂载行的序号，再按显示顺序给同秒新行分配空位。UIA 键只活在相邻扫描之间。
        void AssignRows(List<Answer> answers) {
            var next = new Dictionary<string, int>();
            foreach (var group in answers.Where(r => r.StampPair != null).GroupBy(r => r.StampPair)) {
                var used = new HashSet<int>();
                foreach (var row in group) {
                    int previous;
                    if (positions.TryGetValue(group.Key + row.Key, out previous)) used.Add(previous);
                }
                int cursor = 0;
                foreach (var row in group) {
                    string key = group.Key + row.Key;
                    int index;
                    if (!positions.TryGetValue(key, out index)) {
                        while (used.Contains(cursor)) cursor++;
                        index = cursor;
                    }
                    next[key] = index;
                    cursor = index + 1;
                    used.Add(index);
                    row.Identity = Fingerprint(group.Key + "/" + index);
                }
            }
            positions = next;
        }
        public string Describe(Snapshot snapshot, int epoch, Func<Answer, string> read = null) {
            if (snapshot.Origin == null || snapshot.Chat == "") return "";
            AssignRows(snapshot.Answers);
            var rows = snapshot.Answers.Skip(Math.Max(0, snapshot.Answers.Count - 48)).ToArray();
            var currentKeys = new HashSet<string>();
            var parts = new List<string>();
            int refresh = rows.Length == 0 ? -1 : cursor++ % rows.Length;
            for (int i = 0; i < rows.Length; i++) {
                var row = rows[i];
                if (row.Identity == null) continue;
                string key = row.Key + ":" + row.Identity;
                currentKeys.Add(key);
                string version;
                if (!versions.TryGetValue(key, out version) || (!snapshot.Busy && (i == refresh || row == snapshot.Latest))) {
                    version = VersionOf(read == null ? row.ReadOnce() : read(row));
                    if (version != null) versions[key] = version;
                    else versions.Remove(key);
                }
                row.Version = version;
                parts.Add(row.Key + "." + row.Identity + "." + (version ?? "-"));
            }
            foreach (var key in versions.Keys.Where(k => !currentKeys.Contains(k)).ToArray()) versions.Remove(key);
            return " book=" + epoch + ":" + snapshot.Origin + ":" + String.Join(",", parts);
        }
    }

    static string pick;
    static string Pick(Snapshot snapshot, int epoch, string request, Func<Answer, string> read = null) {
        var f = request.Split(' ');
        if (f.Length != 6) return "PICKED - -";
        string result = "PICKED " + f[0] + " -";
        if (automatic && !snapshot.Busy && epoch == workspaceEpoch && f[1] == epoch.ToString() &&
            snapshot.Chat == f[2] && f[3] == snapshot.Origin) {
            var row = snapshot.Answers.Find(a => a.Key == f[4] && a.Identity + "." + a.Version == f[5]);
            if (row != null) {
                string text = read == null ? row.ReadOnce() : read(row);
                if (row.Version != null && VersionOf(text) == row.Version && epoch == workspaceEpoch)
                    result = "PICKED " + f[0] + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text));
            }
        }
        return result;
    }
    // 独立协议自检只使用样例，不访问前台聊天。
    static bool CheckHistory() {
        string origin = Fingerprint("prompt"), stamp = Fingerprint("time");
        var a = new Answer { Key = "one", StampPair = origin + stamp };
        var b = new Answer { Key = "two", StampPair = origin + stamp };
        var sample = new Snapshot { Chat = "page", Origin = origin, Latest = b };
        sample.Answers.Add(a);
        sample.Answers.Add(b);
        Func<Answer, string> text = row => "固定\r\n\uFFFC示例。";
        var catalog = new Catalog();
        string book = catalog.Describe(sample, 0, text);
        if (a.Identity == null || b.Identity == null || a.Identity == b.Identity) return false;
        if (a.Version != VersionOf("固定\n示例。") || a.Version != b.Version || a.Version == VersionOf("固定 示例。")) return false;
        string request = "1 0 page " + origin + " one " + a.Identity + "." + a.Version;
        HandleCommand("AUTO 1");
        HandleCommand("PICK " + request);
        string response = Pick(sample, 0, Interlocked.Exchange(ref pick, null), text);
        if (response != "PICKED 1 " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text(a)))) return false;
        if (Pick(sample, 0, request, row => "变更") != "PICKED 1 -") return false;
        sample.Busy = true;
        if (Pick(sample, 0, request, text) != "PICKED 1 -") return false;
        sample.Busy = false;
        if (Pick(sample, 1, request, text) != "PICKED 1 -") return false;
        sample.Chat = "other";
        if (Pick(sample, 0, request, text) != "PICKED 1 -") return false;
        sample.Chat = "page";
        var remaining = new Answer { Key = b.Key, StampPair = origin + stamp };
        sample.Answers.Clear();
        sample.Answers.Add(remaining);
        sample.Latest = remaining;
        catalog.Describe(sample, 0, text);
        if (remaining.Identity != b.Identity) {
            Console.Error.WriteLine("同秒首行卸载后，保留行的标识发生变化");
            return false;
        }
        string second = "2 0 page " + origin + " two " + b.Identity + "." + b.Version;
        if (Pick(sample, 0, second, text) != "PICKED 2 " + Convert.ToBase64String(Encoding.UTF8.GetBytes(text(b)))) return false;
        if (Pick(sample, 0, request, text) != "PICKED 1 -") return false;
        Send("SCAN page idle two n=2 locale=zh" + book);
        Send(response);
        return true;
    }
}
