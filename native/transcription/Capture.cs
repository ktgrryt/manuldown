// Compile with Windows' .NET Framework compiler against the pinned NAudio DLL.
using System;
using System.IO;
using System.Threading;
using System.Collections.Generic;
using System.Diagnostics;
using NAudio.CoreAudioApi;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

class Capture {
    sealed class Track : IDisposable {
        readonly WasapiCapture device;
        readonly BufferedWaveProvider buffer;
        readonly ISampleProvider samples;
        readonly int channels;
        readonly ManualResetEvent stopped = new ManualResetEvent(false);
        readonly object stopLock = new object();
        bool disposed;
        public Track(bool loopback) {
            device = loopback ? new WasapiLoopbackCapture() : new WasapiCapture();
            if (device.WaveFormat.SampleRate <= 0 || device.WaveFormat.Channels <= 0) {
                device.Dispose();
                throw new InvalidOperationException("Invalid audio device format.");
            }
            buffer = new BufferedWaveProvider(device.WaveFormat);
            buffer.BufferDuration = TimeSpan.FromSeconds(5);
            samples = new WdlResamplingSampleProvider(buffer.ToSampleProvider(), 16000);
            channels = samples.WaveFormat.Channels;
            device.DataAvailable += (s, e) => {
                try { buffer.AddSamples(e.Buffer, 0, e.BytesRecorded); }
                catch (Exception ex) { Fail(ex.Message); }
            };
            device.RecordingStopped += (s, e) => {
                lock (stopLock) {
                    if (!disposed) stopped.Set();
                }
                if (!stopping) Fail(e.Exception == null ? "Audio device disconnected." : e.Exception.Message);
            };
        }
        public void Start() { device.StartRecording(); }
        public void Stop() {
            device.StopRecording();
            lock (stopLock) {
                if (disposed) return;
            }
            stopped.WaitOne(1000);
        }
        public int Pending {
            get { return (int)(buffer.BufferedDuration.TotalSeconds * 16000); }
        }
        public void Write(byte[] pcm, int frames, int stride, int offset) {
            var values = new float[frames * channels];
            int read = samples.Read(values, 0, values.Length);
            for (int i = 0; i < read; i += channels) {
                float mono = 0;
                for (int channel = 0; channel < channels && i + channel < read; channel++)
                    mono += values[i + channel] / channels;
                short value = (short)(32767 * Math.Max(-1, Math.Min(1, mono)));
                pcm[offset] = (byte)value;
                pcm[offset + 1] = (byte)(value >> 8);
                offset += stride;
            }
        }
        public void Dispose() {
            device.Dispose();
            lock (stopLock) {
                if (!disposed) {
                    disposed = true;
                    stopped.Dispose();
                }
            }
        }
    }

    static volatile bool stopping;
    static void Fail(string message) { Console.Error.WriteLine(message); Environment.Exit(1); }
    static void Write(Stream output, List<Track> tracks, int frames) {
        // Match the pipe format used by the other platforms.
        int stride = tracks.Count * 2;
        var pcm = new byte[frames * stride];
        for (int channel = 0; channel < tracks.Count; ++channel)
            tracks[channel].Write(pcm, frames, stride, channel * 2);
        output.Write(pcm, 0, pcm.Length);
        output.Flush();
    }
    [MTAThread]
    static int Main(string[] args) {
        var tracks = new List<Track>();
        try {
            if (args.Length != 1) throw new ArgumentException("Usage: capture <mic|system|both>");
            var source = args[0];
            if (source != "mic" && source != "system" && source != "both")
                throw new ArgumentException("Invalid audio source.");
            if (source != "system") tracks.Add(new Track(false));
            if (source != "mic") tracks.Add(new Track(true));
            var end = new ManualResetEvent(false);
            var reader = new Thread(() => { if (Console.OpenStandardInput().ReadByte() < 0) Environment.Exit(0); end.Set(); });
            reader.IsBackground = true;
            reader.Start();
            foreach (var track in tracks) track.Start();
            var clock = Stopwatch.StartNew();
            var output = Console.OpenStandardOutput();
            long written = 0;
            while (!end.WaitOne(50)) {
                // Loopback sends no samples during silence. Keep time independently.
                double pending = clock.Elapsed.TotalSeconds * 16000 - written - 1600;
                if (pending > 32000) throw new IOException("Audio capture fell behind.");
                if (pending > 0) {
                    int frames = (int)pending;
                    if (frames > 0) { Write(output, tracks, frames); written += frames; }
                }
            }
            stopping = true;
            foreach (var track in tracks) track.Stop();
            int tail = 0;
            foreach (var track in tracks) tail = Math.Max(tail, track.Pending);
            Write(output, tracks, tail + 32);
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.Message);
            return 1;
        } finally {
            stopping = true;
            foreach (var track in tracks) track.Dispose();
        }
    }
}
