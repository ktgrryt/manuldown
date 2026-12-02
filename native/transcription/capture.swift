import AVFoundation
import ScreenCaptureKit

// All sample callbacks and the writer use one serial queue. The loopback stream can
// be silent when nothing is playing. Advance both tracks on the same capture clock.
@available(macOS 13.0, *)
final class Recorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, SCStreamOutput, SCStreamDelegate {
    let queue = DispatchQueue(label: "manuldown.audio")
    let mic = AVCaptureSession()
    var stream: SCStream?
    var timer: DispatchSourceTimer?
    var micPCM = Data(), systemPCM = Data()
    let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    var converters: [Bool: AVAudioConverter] = [:]
    let source: String
    var framesWritten = 0
    var startTime = DispatchTime.now()
    var lastMicSample = DispatchTime.now()
    init(_ source: String) { self.source = source }

    func start() async throws {
        if source != "system" {
            guard await AVCaptureDevice.requestAccess(for: .audio),
                  let device = AVCaptureDevice.default(for: .audio) else {
                throw failure("Allow Microphone access in Privacy & Security and connect an input device.")
            }
            let input = try AVCaptureDeviceInput(device: device)
            let output = AVCaptureAudioDataOutput()
            guard mic.canAddInput(input), mic.canAddOutput(output) else { throw failure("Microphone unavailable.") }
            mic.addInput(input)
            mic.addOutput(output)
            output.setSampleBufferDelegate(self, queue: queue)
            NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: mic, queue: nil) { _ in
                die("Microphone capture interrupted. Check the selected input device.")
            }
            NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: device, queue: nil) { _ in
                die("Microphone disconnected.")
            }
        }
        if source != "mic" {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first else { throw failure("No display available for system audio.") }
            let config = SCStreamConfiguration()
            config.capturesAudio = true
            config.excludesCurrentProcessAudio = true
            config.sampleRate = 16000
            config.channelCount = 1
            config.width = 2
            config.height = 2
            config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
            let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
            let sc = SCStream(filter: filter, configuration: config, delegate: self)
            try sc.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
            stream = sc
            try await sc.startCapture()
        }
        if source != "system" {
            mic.startRunning()
            guard mic.isRunning else { throw failure("Microphone did not start. Check Privacy & Security and the input device.") }
        }
        queue.sync {
            micPCM.removeAll()
            systemPCM.removeAll()
            startTime = .now()
            lastMicSample = startTime
            let clock = DispatchSource.makeTimerSource(queue: queue)
            clock.schedule(deadline: .now() + .milliseconds(150), repeating: .milliseconds(50))
            clock.setEventHandler { self.pump(finishing: false) }
            timer = clock
            clock.resume()
        }
    }
    func pump(finishing: Bool) {
        let now = DispatchTime.now().uptimeNanoseconds
        if !finishing && source != "system" && now - lastMicSample.uptimeNanoseconds > 10_000_000_000 {
            die("The microphone stopped delivering audio. Check the device and microphone permissions.")
        }
        let elapsed = now - startTime.uptimeNanoseconds
        let target = Int(elapsed / 62500) - (finishing ? 0 : 1600)
        let available = max(micPCM.count, systemPCM.count) / 2
        let count = finishing ? available : max(0, target - framesWritten)
        guard count > 0 else { return }
        if count > 80000 { die("Audio capture fell behind. Restart the recording.") }
        // Mono for one input, interleaved microphone then system audio for both.
        let tracks = source == "both" ? [micPCM, systemPCM] : [source == "mic" ? micPCM : systemPCM]
        var pcm = [Int16](repeating: 0, count: count * tracks.count)
        for (channel, data) in tracks.enumerated() {
            data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
                for i in 0..<min(count, bytes.count / 2) {
                    pcm[i * tracks.count + channel] = bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)
                }
            }
        }
        micPCM.removeFirst(min(micPCM.count, count * 2))
        systemPCM.removeFirst(min(systemPCM.count, count * 2))
        pcm.withUnsafeBytes { FileHandle.standardOutput.write(Data($0)) }
        framesWritten += count
    }
    func append(_ sample: CMSampleBuffer, system: Bool) {
        guard let desc = sample.formatDescription, sample.numSamples > 0 else { return }
        let inputFormat = AVAudioFormat(cmAudioFormatDescription: desc)
        guard inputFormat.sampleRate > 0 && inputFormat.sampleRate.isFinite else { return }
        guard let input = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: AVAudioFrameCount(sample.numSamples)) else { return }
        input.frameLength = input.frameCapacity
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(input.frameLength),
                                                          into: input.mutableAudioBufferList) == noErr else { die("Invalid audio format.") }
        if converters[system]?.inputFormat != inputFormat {
            converters[system] = AVAudioConverter(from: inputFormat, to: format)
        }
        guard let converter = converters[system], let out = AVAudioPCMBuffer(pcmFormat: format,
            frameCapacity: AVAudioFrameCount(ceil(Double(input.frameLength) * 16000 / inputFormat.sampleRate)) + 32)
        else { die("Cannot convert the audio device format.") }
        var consumed = false
        var err: NSError?
        converter.convert(to: out, error: &err) { _, status in
            if consumed { status.pointee = .noDataNow; return nil }
            consumed = true
            status.pointee = .haveData
            return input
        }
        if let err = err { die(err.localizedDescription) }
        if let ptr = out.int16ChannelData?[0] {
            let bytes = Data(bytes: ptr, count: Int(out.frameLength) * 2)
            if system { systemPCM.append(bytes) } else { micPCM.append(bytes) }
        }
        if max(micPCM.count, systemPCM.count) > 160000 { die("Audio buffer overflow.") }
    }
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        lastMicSample = .now()
        append(sampleBuffer, system: false)
    }
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        if type == .audio { append(sampleBuffer, system: true) }
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { die(error.localizedDescription) }
    func stop() async {
        if mic.isRunning { mic.stopRunning() }
        try? await stream?.stopCapture()
        queue.sync { timer?.cancel(); pump(finishing: true) }
    }
}

func failure(_ message: String) -> NSError {
    NSError(domain: "ManulDown", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}
func die(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
@main struct Capture {
    static func main() async {
        guard #available(macOS 13.0, *) else { die("macOS 13 or later is required.") }
        guard CommandLine.arguments.count == 2 else { die("Usage: capture <mic|system|both>") }
        let source = CommandLine.arguments[1]
        guard source == "mic" || source == "system" || source == "both" else {
            die("Invalid audio source.")
        }
        let recorder = Recorder(source)
        // EOF also releases the devices if the extension host disappears.
        let stop = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            if FileHandle.standardInput.readData(ofLength: 1).isEmpty { exit(0) }
            stop.signal()
        }
        do {
            try await recorder.start()
            await withCheckedContinuation { continuation in
                DispatchQueue.global().async { stop.wait(); continuation.resume() }
            }
            await recorder.stop()
        } catch { die(error.localizedDescription) }
    }
}
