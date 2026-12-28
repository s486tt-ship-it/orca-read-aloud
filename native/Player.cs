using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;

// One process per reading. All text crosses stdin in UTF-8 base64, never command arguments.
static class Player {
    // System.Speech 对部分符号正常返回，但没有写入任何采样。此时播放器仍可用。
    const int EmptyLocalAudio = 13;
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format {
        public ushort Tag, Channels;
        public uint Rate, BytesPerSecond;
        public ushort Block, Bits, Extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        public IntPtr Data;
        public int Length, Recorded;
        public IntPtr User;
        public uint Flags, Loops;
        public IntPtr Next, Reserved;
    }
    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr device, uint id, ref Format format, IntPtr callback, IntPtr instance, uint flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutPause(IntPtr device);
    [DllImport("winmm.dll")] static extern int waveOutRestart(IntPtr device);
    [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr device);
    [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr device);

    static readonly int size = Marshal.SizeOf(typeof(Header));
    static readonly int flagsOffset = (int)Marshal.OffsetOf(typeof(Header), "Flags");
    static volatile int volume = 100;
    static int ClampVolume(int value) { return Math.Max(0, Math.Min(300, value)); }
    static short Scale(short sample, int level) {
        int value = sample * level / 100;
        return (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, value));
    }
    static volatile bool paused, stopped;
    static int seek = -1;
    static void Check(int result) {
        if (result != 0) throw new InvalidOperationException("waveOut " + result);
    }

    // Keep at most three 40 ms buffers in the device, so gain changes take effect quickly.
    sealed class Block : IDisposable {
        readonly IntPtr device, data, header;
        readonly short[] samples;
        public int Length;
        public Block(IntPtr output, int capacity) {
            device = output;
            samples = new short[capacity / 2];
            data = Marshal.AllocHGlobal(capacity);
            header = Marshal.AllocHGlobal(size);
            Marshal.StructureToPtr(new Header { Data = data, Length = capacity }, header, false);
            int result = waveOutPrepareHeader(device, header, size);
            if (result != 0) {
                Marshal.FreeHGlobal(header);
                Marshal.FreeHGlobal(data);
                Check(result);
            }
        }
        public bool Ready { get { return Length == 0 || (Marshal.ReadInt32(header, flagsOffset) & 1) != 0; } }
        public void Submit(byte[] pcm, int offset) {
            Length = Math.Min(samples.Length * 2, pcm.Length - offset);
            Buffer.BlockCopy(pcm, offset, samples, 0, Length);
            int level = volume;
            for (int i = 0; i < Length / 2; i++) samples[i] = Scale(samples[i], level);
            Marshal.Copy(samples, 0, data, Length / 2);
            Marshal.WriteInt32(header, IntPtr.Size, Length);
            Check(waveOutWrite(device, header, size));
        }
        public void Dispose() {
            if (waveOutUnprepareHeader(device, header, size) == 0) {
                Marshal.FreeHGlobal(header);
                Marshal.FreeHGlobal(data);
            }
        }
    }
    static int ByteOffset(int length, int align, int start) {
        int fraction = Math.Max(0, Math.Min(9999, start));
        return (int)((long)(length / align) * fraction / 10000) * align;
    }
    static void Play(byte[] pcm, uint channels, uint rate, int start) {
        if (pcm.Length == 0 || channels == 0 || rate == 0) throw new InvalidDataException();
        int align = (int)channels * 2;
        int perSecond = (int)rate * align;
        int offset = ByteOffset(pcm.Length, align, start);
        var format = new Format { Tag = 1, Channels = (ushort)channels, Rate = rate,
            BytesPerSecond = (uint)perSecond, Block = (ushort)align, Bits = 16 };
        IntPtr device;
        Check(waveOutOpen(out device, UInt32.MaxValue, ref format, IntPtr.Zero, IntPtr.Zero, 0));
        var blocks = new Block[3];
        try {
            for (int i = 0; i < blocks.Length; i++) blocks[i] = new Block(device, (int)(rate / 25) * align);
            int position = offset, nextReport = offset, index = 0;
            bool held = false;
            while (!stopped && position < pcm.Length) {
                int target = Interlocked.Exchange(ref seek, -1);
                if (target >= 0) {
                    Check(waveOutReset(device));
                    foreach (var queued in blocks) queued.Length = 0;
                    position = offset = nextReport = ByteOffset(pcm.Length, align, target);
                    index = 0;
                    held = false;
                }
                if (position >= nextReport) {
                    Console.WriteLine("POS {0} {1}", position * 1000L / perSecond, pcm.Length * 1000L / perSecond);
                    nextReport = position + perSecond / 3;
                }
                if (paused != held) {
                    held = paused;
                    Check(held ? waveOutPause(device) : waveOutRestart(device));
                }
                var block = blocks[index];
                if (held || !block.Ready) { Thread.Sleep(10); continue; }
                position += block.Length;
                block.Length = 0;
                if (offset < pcm.Length) {
                    block.Submit(pcm, offset);
                    offset += block.Length;
                }
                index = (index + 1) % blocks.Length;
            }
        } finally {
            waveOutReset(device);
            foreach (var block in blocks) if (block != null) block.Dispose();
            waveOutClose(device);
        }
    }

    static bool MatchesLanguage(string installed, string requested) {
        // A Mandarin voice is not a Cantonese substitute.
        if (requested.StartsWith("zh-", StringComparison.OrdinalIgnoreCase))
            return String.Equals(installed, requested, StringComparison.OrdinalIgnoreCase);
        return String.Equals(installed.Split('-')[0], requested.Split('-')[0], StringComparison.OrdinalIgnoreCase);
    }
    static bool SelectVoice(SpeechSynthesizer synth, string locale) {
        var voice = synth.GetInstalledVoices().Where(v => v.Enabled)
            .Select(v => v.VoiceInfo)
            .Where(v => MatchesLanguage(v.Culture.Name, locale))
            .OrderByDescending(v => String.Equals(v.Culture.Name, locale, StringComparison.OrdinalIgnoreCase))
            .FirstOrDefault();
        if (voice == null) return false;
        synth.SelectVoice(voice.Name);
        return true;
    }
    public static int CheckProtocol() {
        if (ClampVolume(-1) != 0 || ClampVolume(301) != 300 || Scale(8000, ClampVolume(300)) != 24000 ||
            Scale(-8000, ClampVolume(250)) != -20000 || Scale(12000, 300) != short.MaxValue ||
            Scale(-12000, 300) != short.MinValue || Scale(30000, 0) != 0) return 1;
        if (!MatchesLanguage("en-US", "en-GB") || MatchesLanguage("zh-CN", "zh-HK") ||
            MatchesLanguage("en-US", "ja-JP")) return 1;
        using (var synth = new SpeechSynthesizer()) {
            foreach (var voice in synth.GetInstalledVoices().Where(v => v.Enabled))
                Console.WriteLine("VOICE " + voice.VoiceInfo.Culture.Name);
        }
        Console.WriteLine("GAIN 300");
        Console.WriteLine("EMPTY_LOCAL " + EmptyLocalAudio);
        return 0;
    }
    static int Segment(string[] fields, ref SpeechSynthesizer synth, ref string language) {
        int start = Int32.Parse(fields[1]);
        string value = Encoding.UTF8.GetString(Convert.FromBase64String(fields[3]));
        const uint localRate = 24000;
        uint rate = localRate, channels = 1;
        byte[] pcm;
        if (fields[0] == "FILE") {
            pcm = AudioGain.Decode(value, 1, out channels, out rate);
        } else {
            string locale = fields.Length > 4 ? fields[4] : "zh-CN";
            if (synth == null) {
                synth = new SpeechSynthesizer();
                // Framework System.Speech converts byte offsets to AudioPosition
                // at 16 kHz even when SetOutputToAudioStream requests 24 kHz PCM.
                synth.SpeakProgress += delegate(object sender, SpeakProgressEventArgs progress) {
                    long ms = (long)(progress.AudioPosition.TotalMilliseconds * 16000 / localRate);
                    Console.WriteLine("CUE {0} {1}", ms, progress.CharacterPosition);
                };
            }
            if (language != locale) {
                if (!SelectVoice(synth, locale)) return 12;
                language = locale;
            }
            using (var stream = new MemoryStream()) {
                synth.Rate = Int32.Parse(fields[2]);
                synth.SetOutputToAudioStream(stream, new SpeechAudioFormatInfo((int)rate, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
                synth.Speak(value);
                synth.SetOutputToNull();
                pcm = stream.ToArray();
            }
            if (pcm.Length == 0) return EmptyLocalAudio;
        }
        Play(pcm, channels, rate, start);
        return 0;
    }

    public static int Run() {
        var jobs = new System.Collections.Concurrent.BlockingCollection<string[]>();
        new Thread(delegate() {
            string line;
            while ((line = Console.ReadLine()) != null) {
                string[] fields = line.Split(' ');
                if (fields.Length < 2) continue;
                int value;
                if (fields[0] == "VOL" && Int32.TryParse(fields[1], out value)) volume = ClampVolume(value);
                else if (fields[0] == "PAUSE") paused = fields[1] == "1";
                else if (fields[0] == "SEEK" && Int32.TryParse(fields[1], out value)) Interlocked.Exchange(ref seek, value);
                else if (fields[0] == "FILE" || fields[0] == "LOCAL") {
                    // A seek received at the very end of the previous segment must expire here.
                    Interlocked.Exchange(ref seek, -1);
                    jobs.Add(fields);
                }
            }
            stopped = true;
            jobs.CompleteAdding();
        }) { IsBackground = true }.Start();
        SpeechSynthesizer synth = null;
        string language = null;
        try {
            foreach (var item in jobs.GetConsumingEnumerable()) {
                if (stopped) break;
                int code = Segment(item, ref synth, ref language);
                Console.WriteLine("END " + code);
                if (code != 0 && code != EmptyLocalAudio) return code;
            }
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.GetType().Name);
            return 2;
        } finally {
            if (synth != null) synth.Dispose();
        }
    }
}
