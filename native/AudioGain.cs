using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// Decode an audio file (MP3 or WAV) with Media Foundation, scale every 16-bit
// PCM sample by the gain and write a 16-bit PCM WAV file.
// Usage: AudioGain <input> <output> <gain>
static class AudioGain {
    [ComImport, Guid("44ae0fa8-ea31-4109-8d2e-4cae4997c555"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFMediaType {
        [PreserveSig] int GetItem(IntPtr a, IntPtr b);
        [PreserveSig] int GetItemType(IntPtr a, IntPtr b);
        [PreserveSig] int CompareItem(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int Compare(IntPtr a, IntPtr b, IntPtr c, IntPtr d, IntPtr e);
        [PreserveSig] int GetUINT32(ref Guid key, out uint value);
        [PreserveSig] int GetUINT64(IntPtr a, IntPtr b);
        [PreserveSig] int GetDouble(IntPtr a, IntPtr b);
        [PreserveSig] int GetGUID(ref Guid key, out Guid value);
        [PreserveSig] int GetStringLength(IntPtr a, IntPtr b);
        [PreserveSig] int GetString(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int GetAllocatedString(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int GetBlobSize(IntPtr a, IntPtr b);
        [PreserveSig] int GetBlob(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int GetAllocatedBlob(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int GetUnknown(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int SetItem(IntPtr a, IntPtr b);
        [PreserveSig] int DeleteItem(IntPtr a);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid key, uint value);
        [PreserveSig] int SetUINT64(IntPtr a, IntPtr b);
        [PreserveSig] int SetDouble(IntPtr a, IntPtr b);
        [PreserveSig] int SetGUID(ref Guid key, ref Guid value);
        [PreserveSig] int SetString(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int SetBlob(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int SetUnknown(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(IntPtr a);
        [PreserveSig] int GetItemByIndex(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int CopyAllItems(IntPtr a, IntPtr b);
        [PreserveSig] int GetMajorType(out Guid major);
        [PreserveSig] int IsCompressedFormat(out bool compressed);
        [PreserveSig] int IsEqual(IntPtr other, out uint flags);
        [PreserveSig] int GetRepresentation(Guid rep, out IntPtr value);
        [PreserveSig] int FreeRepresentation(Guid rep, IntPtr value);
    }
    [ComImport, Guid("045fa593-8799-42b8-bc8d-8968c6453507"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFMediaBuffer {
        [PreserveSig] int Lock(out IntPtr buffer, out uint maxLength, out uint currentLength);
        [PreserveSig] int Unlock();
        [PreserveSig] int GetCurrentLength(out uint length);
        [PreserveSig] int SetCurrentLength(uint length);
        [PreserveSig] int GetMaxLength(out uint length);
    }
    [ComImport, Guid("c40a00f2-b93a-4d80-ae8c-5a1c634f58e4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFSample {
        [PreserveSig] int GetItem(IntPtr a, IntPtr b);
        [PreserveSig] int GetItemType(IntPtr a, IntPtr b);
        [PreserveSig] int CompareItem(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int Compare(IntPtr a, IntPtr b, IntPtr c, IntPtr d, IntPtr e);
        [PreserveSig] int GetUINT32(ref Guid key, out uint value);
        [PreserveSig] int GetUINT64(IntPtr a, IntPtr b);
        [PreserveSig] int GetDouble(IntPtr a, IntPtr b);
        [PreserveSig] int GetGUID(ref Guid key, out Guid value);
        [PreserveSig] int GetStringLength(IntPtr a, IntPtr b);
        [PreserveSig] int GetString(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int GetAllocatedString(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int GetBlobSize(IntPtr a, IntPtr b);
        [PreserveSig] int GetBlob(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int GetAllocatedBlob(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int GetUnknown(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int SetItem(IntPtr a, IntPtr b);
        [PreserveSig] int DeleteItem(IntPtr a);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid key, uint value);
        [PreserveSig] int SetUINT64(IntPtr a, IntPtr b);
        [PreserveSig] int SetDouble(IntPtr a, IntPtr b);
        [PreserveSig] int SetGUID(ref Guid key, ref Guid value);
        [PreserveSig] int SetString(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int SetBlob(IntPtr a, IntPtr b, IntPtr c, IntPtr d);
        [PreserveSig] int SetUnknown(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(IntPtr a);
        [PreserveSig] int GetItemByIndex(IntPtr a, IntPtr b, IntPtr c);
        [PreserveSig] int CopyAllItems(IntPtr a, IntPtr b);
        [PreserveSig] int GetSampleFlags(out uint flags);
        [PreserveSig] int SetSampleFlags(uint flags);
        [PreserveSig] int GetSampleTime(out long time);
        [PreserveSig] int SetSampleTime(long time);
        [PreserveSig] int GetSampleDuration(out long duration);
        [PreserveSig] int SetSampleDuration(long duration);
        [PreserveSig] int GetBufferCount(out uint count);
        [PreserveSig] int GetBufferByIndex(uint index, out IMFMediaBuffer buffer);
        [PreserveSig] int ConvertToContiguousBuffer(out IMFMediaBuffer buffer);
    }
    [ComImport, Guid("70ae66f2-c809-4e4f-8915-bdcb406b7993"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMFSourceReader {
        [PreserveSig] int GetStreamSelection(uint streamIndex, out bool selected);
        [PreserveSig] int SetStreamSelection(uint streamIndex, bool selected);
        [PreserveSig] int GetNativeMediaType(uint streamIndex, uint mediaTypeIndex, out IMFMediaType mediaType);
        [PreserveSig] int GetCurrentMediaType(uint streamIndex, out IMFMediaType mediaType);
        [PreserveSig] int SetCurrentMediaType(uint streamIndex, IntPtr reserved, IMFMediaType mediaType);
        [PreserveSig] int SetCurrentPosition(Guid timeFormat, IntPtr position);
        [PreserveSig] int ReadSample(uint streamIndex, uint controlFlags, out uint actualStreamIndex, out uint streamFlags, out long timestamp, out IMFSample sample);
        [PreserveSig] int Flush(uint streamIndex);
        [PreserveSig] int GetServiceForStream(uint streamIndex, ref Guid service, ref Guid riid, out IntPtr obj);
        [PreserveSig] int GetPresentationAttribute(uint streamIndex, ref Guid attribute, IntPtr value);
    }

    [DllImport("mfplat.dll")] static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat.dll")] static extern int MFShutdown();
    [DllImport("mfplat.dll")] static extern int MFCreateMediaType(out IMFMediaType type);
    [DllImport("mfreadwrite.dll", CharSet = CharSet.Unicode)] static extern int MFCreateSourceReaderFromURL(string url, IntPtr attributes, out IMFSourceReader reader);

    static Guid MF_MT_MAJOR_TYPE = new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    static Guid MF_MT_SUBTYPE = new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    static Guid MFMediaType_Audio = new Guid("73647561-0000-0010-8000-00AA00389B71");
    static Guid MFAudioFormat_PCM = new Guid("00000001-0000-0010-8000-00AA00389B71");
    static Guid MF_MT_AUDIO_BITS_PER_SAMPLE = new Guid("f2deb57f-40fa-4764-aa33-ed4f2d1ff669");
    static Guid MF_MT_AUDIO_NUM_CHANNELS = new Guid("37e48bf5-645e-4c5b-89de-ada9e29b696a");
    static Guid MF_MT_AUDIO_SAMPLES_PER_SECOND = new Guid("5faeeae7-0290-4c31-9e8a-c534f68d9dba");
    static Guid MF_MT_AUDIO_BLOCK_ALIGNMENT = new Guid("322de230-9eeb-43bd-ab7a-ff412251541d");
    static Guid MF_MT_AUDIO_AVG_BYTES_PER_SECOND = new Guid("1aab75c8-cfef-451c-ab95-ac034b8e1731");
    // MF_SOURCE_READER_FIRST_AUDIO_STREAM
    const uint FIRST_AUDIO_STREAM = 0xFFFFFFFD;

    static void Check(int hr, string what) {
        if (hr < 0) throw new Exception(what + " hr=0x" + hr.ToString("X8"));
    }

    static int Main(string[] args) {
        if (args.Length > 0 && (args[0] == "--sweep" || args[0] == "--release-audio" ||
            args[0] == "--discard-build")) return Storage.Run(args);
        if (args.Length == 1 && args[0] == "--play") return Player.Run();
        if (args.Length == 1 && args[0] == "--check-protocol") return Player.CheckProtocol();
        if (args.Length < 3) {
            Console.Error.WriteLine("usage: AudioGain <input> <output> <gain>");
            return 2;
        }
        double gain;
        if (!double.TryParse(args[2], NumberStyles.Float, CultureInfo.InvariantCulture, out gain) ||
            double.IsNaN(gain) || double.IsInfinity(gain) || gain < 0) {
            Console.Error.WriteLine("invalid gain");
            return 2;
        }
        string input = Path.GetFullPath(args[0]);
        string output = Path.GetFullPath(args[1]);
        try {
            uint channels, rate;
            var data = Decode(input, gain, out channels, out rate);
            WriteWave(output, data, channels, rate);
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }

    public static byte[] Decode(string input, double gain, out uint channels, out uint rate) {
        IMFSourceReader reader = null;
        Check(MFStartup(0x00020070, 0), "MFStartup");
        try {
            Check(MFCreateSourceReaderFromURL(input, IntPtr.Zero, out reader), "SourceReader");

            channels = 1; rate = 24000;
            try {
                IMFMediaType native;
                if (reader.GetNativeMediaType(FIRST_AUDIO_STREAM, 0, out native) == 0 && native != null) {
                    uint value;
                    if (native.GetUINT32(ref MF_MT_AUDIO_NUM_CHANNELS, out value) == 0 && value > 0 && value <= 2) channels = value;
                    if (native.GetUINT32(ref MF_MT_AUDIO_SAMPLES_PER_SECOND, out value) == 0 && value >= 8000 && value <= 96000) rate = value;
                }
            } catch {
                // Use the defaults above when the container has no readable format.
            }

            IMFMediaType target;
            Check(MFCreateMediaType(out target), "CreateMediaType");
            Guid major = MFMediaType_Audio, subtype = MFAudioFormat_PCM;
            Check(target.SetGUID(ref MF_MT_MAJOR_TYPE, ref major), "SetGUID major");
            Check(target.SetGUID(ref MF_MT_SUBTYPE, ref subtype), "SetGUID subtype");
            target.SetUINT32(ref MF_MT_AUDIO_NUM_CHANNELS, channels);
            target.SetUINT32(ref MF_MT_AUDIO_SAMPLES_PER_SECOND, rate);
            target.SetUINT32(ref MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            target.SetUINT32(ref MF_MT_AUDIO_BLOCK_ALIGNMENT, channels * 2);
            target.SetUINT32(ref MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate * channels * 2);
            int hr = reader.SetCurrentMediaType(FIRST_AUDIO_STREAM, IntPtr.Zero, target);
            if (hr < 0) {
                // Some decoders reject the container's rate/channel count; fall back to common output.
                channels = 1; rate = 24000;
                target.SetUINT32(ref MF_MT_AUDIO_NUM_CHANNELS, channels);
                target.SetUINT32(ref MF_MT_AUDIO_SAMPLES_PER_SECOND, rate);
                target.SetUINT32(ref MF_MT_AUDIO_BLOCK_ALIGNMENT, channels * 2);
                target.SetUINT32(ref MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate * channels * 2);
                hr = reader.SetCurrentMediaType(FIRST_AUDIO_STREAM, IntPtr.Zero, target);
            }
            Check(hr, "SetCurrentMediaType");

            IMFMediaType current;
            Check(reader.GetCurrentMediaType(FIRST_AUDIO_STREAM, out current), "GetCurrentMediaType");
            uint bits = 0;
            Check(current.GetUINT32(ref MF_MT_AUDIO_BITS_PER_SAMPLE, out bits), "bits");
            if (bits != 16) throw new Exception("expected 16-bit PCM, got " + bits);
            current.GetUINT32(ref MF_MT_AUDIO_NUM_CHANNELS, out channels);
            current.GetUINT32(ref MF_MT_AUDIO_SAMPLES_PER_SECOND, out rate);
            if (channels == 0) channels = 1;
            if (rate == 0) rate = 24000;

            MemoryStream pcm = new MemoryStream();
            while (true) {
                uint actual, flags; long timestamp; IMFSample sample;
                Check(reader.ReadSample(FIRST_AUDIO_STREAM, 0, out actual, out flags, out timestamp, out sample), "ReadSample");
                if ((flags & 2) != 0) break; // MF_SOURCE_READERF_ENDOFSTREAM
                if (sample == null) continue;
                IMFMediaBuffer buffer;
                byte[] bytes;
                try {
                    Check(sample.ConvertToContiguousBuffer(out buffer), "Contiguous");
                    try {
                        IntPtr ptr; uint max, len;
                        Check(buffer.Lock(out ptr, out max, out len), "Lock");
                        try {
                            bytes = new byte[len];
                            Marshal.Copy(ptr, bytes, 0, (int)len);
                        } finally { buffer.Unlock(); }
                    } finally { Marshal.ReleaseComObject(buffer); }
                } finally { Marshal.ReleaseComObject(sample); }
                if (gain == 1) { pcm.Write(bytes, 0, bytes.Length); continue; }
                for (int i = 0; i + 1 < bytes.Length; i += 2) {
                    short s = (short)(bytes[i] | (bytes[i + 1] << 8));
                    double scaled = s * gain;
                    int v = scaled >= 0 ? (int)(scaled + 0.5) : (int)(scaled - 0.5);
                    if (v > 32767) v = 32767; else if (v < -32768) v = -32768;
                    bytes[i] = (byte)(v & 0xFF);
                    bytes[i + 1] = (byte)((v >> 8) & 0xFF);
                }
                pcm.Write(bytes, 0, bytes.Length);
            }

            return pcm.ToArray();
        } finally {
            if (reader != null) Marshal.ReleaseComObject(reader);
            MFShutdown();
        }
    }

    static void WriteWave(string output, byte[] data, uint channels, uint rate) {
        using (BinaryWriter writer = new BinaryWriter(File.Create(output))) {
            int blockAlign = (int)(channels * 2);
            int byteRate = (int)(rate * blockAlign);
            writer.Write(Encoding.ASCII.GetBytes("RIFF"));
            writer.Write((uint)(36 + data.Length));
            writer.Write(Encoding.ASCII.GetBytes("WAVE"));
            writer.Write(Encoding.ASCII.GetBytes("fmt "));
            writer.Write(16);
            writer.Write((short)1);
            writer.Write((short)channels);
            writer.Write((int)rate);
            writer.Write(byteRate);
            writer.Write((short)blockAlign);
            writer.Write((short)16);
            writer.Write(Encoding.ASCII.GetBytes("data"));
            writer.Write((uint)data.Length);
            writer.Write(data);
        }
    }
}
