using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

// No caller-supplied paths. Pin each ancestor without FILE_SHARE_DELETE, open
// the leaf itself (never follow a reparse point), verify and delete by handle.
static class Storage {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct Info {
        public FileAttributes Attributes;
        public long Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        public string Key { get { return (((ulong)IndexHigh << 32) | IndexLow) + "-" + Created; } }
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr sa,
        uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info data);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, ref int value, int length);

    const uint Read = 0x80000000, Delete = 0x10000, Attributes = 0x80;
    const uint OpenPoint = 0x00200000, Backup = 0x02000000;
    const string Id = @"\A[a-f0-9]{32}\z", Key = @"\A[a-f0-9]{24}\z";
    static readonly string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
    static readonly string root = Path.Combine(local ?? "", "OrcaReadAloud");
    static readonly string audio = Path.Combine(root, "audio-v1");
    static readonly string current = Path.GetDirectoryName(typeof(Storage).Assembly.Location);
    static readonly string scope = Path.GetDirectoryName(current);
    static readonly string owner = Path.GetFileName(scope);

    sealed class Pins : IDisposable {
        readonly Stack<IDisposable> handles = new Stack<IDisposable>();
        public void Dispose() { while (handles.Count > 0) handles.Pop().Dispose(); }

        public SafeFileHandle Open(string path, bool directory, bool retire, out Info info, bool read = false) {
            var handle = CreateFile(path, (read ? Read : Attributes) | (retire ? Delete : 0),
                directory ? 3u : 0u, IntPtr.Zero, 3, OpenPoint | Backup, IntPtr.Zero);
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            handles.Push(handle);
            if (!GetFileInformationByHandle(handle, out info)) throw new Win32Exception(Marshal.GetLastWin32Error());
            if ((info.Attributes & FileAttributes.ReparsePoint) != 0 ||
                ((info.Attributes & FileAttributes.Directory) != 0) != directory ||
                (!directory && info.Links != 1)) throw new InvalidDataException();
            return handle;
        }
        public SafeFileHandle Tree(string path, bool retire = false) {
            if (String.IsNullOrEmpty(local) || !Regex.IsMatch(local, @"\A[A-Za-z]:\\") ||
                Path.GetFullPath(path) != path ||
                !path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            string prefix = Path.GetPathRoot(path);
            SafeFileHandle last = null;
            Info info;
            foreach (string part in path.Substring(prefix.Length).Split('\\')) {
                if (part.Length == 0 || part.Contains(':') || part.TrimEnd('.', ' ') != part) throw new InvalidDataException();
                prefix = Path.Combine(prefix, part);
                last = Open(prefix, true, retire && prefix == path, out info);
            }
            return last;
        }
        public FileStream File(string path, out Info info) {
            var stream = new FileStream(Open(path, false, true, out info, true), FileAccess.Read);
            handles.Push(stream);
            return stream;
        }
    }

    static void Remove(SafeFileHandle handle) {
        int yes = 1;
        if (!SetFileInformationByHandle(handle, 4, ref yes, sizeof(int)))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static string Stamp(FileStream file) {
        if (file.Length > 512) throw new InvalidDataException();
        var bytes = new byte[file.Length];
        if (file.Read(bytes, 0, bytes.Length) != bytes.Length) throw new InvalidDataException();
        return Encoding.ASCII.GetString(bytes);
    }
    static bool Alive(int pid) {
        try { using (var process = Process.GetProcessById(pid)) return true; }
        catch (ArgumentException) { return false; }
    }

    static bool Audio(string id, string expected, long cutoff) {
        if (!Regex.IsMatch(id, Id)) throw new InvalidDataException();
        using (var pins = new Pins()) {
            pins.Tree(audio);
            Info meta, data;
            string stem = Path.Combine(audio, id);
            var marker = pins.File(stem + ".owner", out meta);
            var fields = Stamp(marker).Split(' ');
            int pid;
            if (fields.Length != 4 || fields[0] != "orca-audio-v1" || fields[1] != id ||
                !Int32.TryParse(fields[2], out pid) || pid < 1 || !Regex.IsMatch(fields[3], @"\A\d+-\d+\z"))
                throw new InvalidDataException();
            if (expected == null) {
                if (meta.Written >= cutoff || Alive(pid)) return false;
            } else if (expected != meta.Key + ":" + fields[3]) throw new InvalidDataException();

            SafeFileHandle file;
            try { file = pins.Open(stem + ".mp3", false, true, out data); }
            catch (Win32Exception e) {
                if (e.NativeErrorCode != 2) throw;
                // A crash can occur between deleting the audio and its marker.
                Remove(marker.SafeFileHandle);
                return true;
            }
            if (fields[3] != data.Key) throw new InvalidDataException();
            if (expected == null && data.Written >= cutoff) return false;
            Remove(file);
            file.Dispose();
            Remove(marker.SafeFileHandle);
            return true;
        }
    }

    static string Digest(FileStream stream) {
        if (stream.Length < 2 || stream.Length > 16 * 1024 * 1024) throw new InvalidDataException();
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }
    static bool Running(string dir) {
        foreach (var name in new[] { "ReplyButtons", "AudioGain" })
            foreach (var p in Process.GetProcessesByName(name))
                using (p) {
                    try {
                        if (String.Equals(Path.GetDirectoryName(p.MainModule.FileName), dir,
                            StringComparison.OrdinalIgnoreCase)) return true;
                    } catch (InvalidOperationException) { if (!p.HasExited) return true; }
                }
        return false;
    }
    static bool SameScope() {
        return Regex.IsMatch(owner, Key) && Regex.IsMatch(Path.GetFileName(current), Key) &&
            String.Equals(scope, Path.Combine(root, "native-v2", owner), StringComparison.OrdinalIgnoreCase);
    }

    // The marker is held open by each worker from before first use until
    // shutdown. Exclusive opens serialize adoption and eviction across workers.
    static bool Cache(string key, string build, long cutoff, bool inspect, out long used) {
        used = 0;
        if (!SameScope() || !Regex.IsMatch(key, Key) ||
            (build != null && !Regex.IsMatch(build, Id))) throw new InvalidDataException();
        string dir = Path.Combine(scope, build == null ? key : "build-" + build);
        if (String.Equals(dir, current, StringComparison.OrdinalIgnoreCase)) return false;
        using (var pins = new Pins()) {
            var folder = pins.Tree(dir, !inspect);
            if (Directory.GetFileSystemEntries(dir).Length != 3) return false;
            Info info, a, b;
            var stamp = pins.File(Path.Combine(dir, "cache.v1"), out info);
            if (!inspect && info.Written >= cutoff) return false;
            var fields = Stamp(stamp).Split(' ');
            if (fields.Length != 6 || fields[0] != "orca-native-v1" || fields[1] != owner ||
                fields[2] != key || !Regex.IsMatch(fields[3], Id) || (build != null && fields[3] != build))
                return false;
            var helper = pins.File(Path.Combine(dir, "ReplyButtons.exe"), out a);
            var player = pins.File(Path.Combine(dir, "AudioGain.exe"), out b);
            used = Math.Max(info.Written, Math.Max(a.Written, b.Written));
            if (Digest(helper) != fields[4] || Digest(player) != fields[5]) return false;
            if (inspect) return true;
            if (used >= cutoff || Running(dir)) return false;
            Remove(helper.SafeFileHandle);
            Remove(player.SafeFileHandle);
            Remove(stamp.SafeFileHandle);
            helper.Dispose();
            player.Dispose();
            stamp.Dispose();
            Remove(folder);
            return true;
        }
    }
    static void Sweep() {
        long audioCutoff = DateTime.UtcNow.AddDays(-1).ToFileTimeUtc();
        long cacheCutoff = DateTime.UtcNow.AddDays(-30).ToFileTimeUtc();
        int sounds = 0, caches = 0, skipped = 0;
        if (Directory.Exists(audio)) using (var pins = new Pins()) {
            pins.Tree(audio);
            foreach (var path in Directory.EnumerateFiles(audio, "*.owner")) {
                try { if (Audio(Path.GetFileNameWithoutExtension(path), null, audioCutoff)) sounds++; }
                catch (Exception) { skipped++; }
            }
        }
        if (SameScope()) using (var pins = new Pins()) {
            pins.Tree(scope);
            var candidates = new Dictionary<string, long>();
            long used;
            foreach (var path in Directory.EnumerateDirectories(scope)) {
                string key = Path.GetFileName(path);
                if (!Regex.IsMatch(key, Key) || path == current) continue;
                try { if (Cache(key, null, 0, true, out used)) candidates.Add(key, used); }
                catch (Exception) { skipped++; }
            }
            // Keep two validated rollback builds in addition to this one.
            foreach (var pair in candidates.OrderByDescending(p => p.Value).ThenBy(p => p.Key).Skip(2)) {
                if (pair.Value >= cacheCutoff) continue;
                try { if (Cache(pair.Key, null, cacheCutoff, false, out used)) caches++; }
                catch (Exception) { skipped++; }
            }
        }
        Console.WriteLine("SWEEP {0} {1} {2}", sounds, caches, skipped);
    }
    public static int Run(string[] args) {
        try {
            long used;
            if (args.Length == 1 && args[0] == "--sweep") Sweep();
            else if (args.Length == 3 && args[0] == "--discard-build") {
                if (!Cache(args[1], args[2], Int64.MaxValue, false, out used)) return 3;
            } else if (args.Length == 3 && args[0] == "--release-audio") {
                int[] waits = { 50, 150, 400, 1000, 2000 };
                for (int i = 0; ; i++) {
                    try { Audio(args[1], args[2], 0); break; }
                    catch (Win32Exception e) {
                        int code = e.NativeErrorCode;
                        if (code == 2 || code == 3) break;
                        if (i == waits.Length || (code != 32 && code != 33 && code != 5)) throw;
                        Thread.Sleep(waits[i]);
                    }
                }
            } else return 3;
            return 0;
        } catch (Win32Exception e) {
            Console.WriteLine("WIN32 " + e.NativeErrorCode);
            return 4;
        } catch (Exception) { return 3; }
    }
}
