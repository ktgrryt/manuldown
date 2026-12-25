export const sampleRate = 16000;
const frameBytes = 640; // 20 ms, signed 16-bit mono
const frameMs = 20;
const step = 200; // 4 seconds between updates
// The first update after the input starts (or starts again after a pause) comes
// sooner, so that someone who has just pressed record sees words appear and
// knows it is really listening. The updates after it are `step` apart.
const firstStep = 100; // 2 seconds
const quietRms = 105; // ~-50 dBFS
const windowCutQuietFrames = 25; // 500 ms quiet pause commits a decode window cleanly
export const SEGMENT_SILENCE_MS = 2500; // 2.5 s quiet pause starts a new transcript segment
export const SEGMENT_MAX_MS = 30000; // ~30 s max duration per transcript segment
const segmentSilenceFrames = SEGMENT_SILENCE_MS / frameMs;
const minLevelDb = -52; // just below the quiet-frame threshold (rms ~105 -> -50 dBFS)
const maxLevelDb = -8; // loud speaking voice fills the meter
export interface AudioWindow {
    startMs: number;
    endMs: number;
    final: boolean;
    pcm: Buffer;
    speechStartMs?: number;
    speechEndMs?: number;
}

export function normalizeAudioLevel(rms: number): number {
    if (!Number.isFinite(rms) || rms <= 0) { return 0; }
    const db = 20 * Math.log10(rms / 32768);
    if (db <= minLevelDb) { return 0; }
    if (db >= maxLevelDb) { return 1; }
    return (db - minLevelDb) / (maxLevelDb - minLevelDb);
}

// Pending audio is decoded again with more right-hand context. Only commit at
// a quiet interval, explicit flush, or a low-energy cut in continuous speech.
export class AudioWindows {
    private frames: Buffer[] = [];
    private energy: number[] = [];
    private remainder: Buffer = Buffer.alloc(0);
    private untilUpdate = firstStep;
    private startSample = 0;
    private bytes = 0;
    private recentRms = 0;
    private hasRecentFrame = false;
    constructor(
        private emit: (window: AudioWindow) => void,
        private onSilence?: (endMs: number) => void
    ) {}
    get elapsedMs() { return Math.floor(this.bytes * 500 / sampleRate); }
    takeLevel(): number | undefined {
        if (!this.hasRecentFrame) { return undefined; }
        const rms = this.recentRms;
        this.recentRms = 0;
        this.hasRecentFrame = false;
        return normalizeAudioLevel(rms);
    }
    push(bytes: Buffer) {
        this.bytes += bytes.length;
        const data = this.remainder.length ? Buffer.concat([this.remainder, bytes]) : bytes;
        let i = 0;
        for (; i + frameBytes <= data.length; i += frameBytes) {
            this.append(data.subarray(i, i + frameBytes));
            if (--this.untilUpdate === 0) { this.update(); }
        }
        this.remainder = data.subarray(i);
    }
    private append(frame: Buffer) {
        this.frames.push(frame);
        let sum = 0;
        for (let i = 0; i < frame.length; i += 2) { sum += frame.readInt16LE(i) ** 2; }
        const rms = Math.sqrt(sum / (frame.length / 2));
        this.energy.push(rms);
        this.hasRecentFrame = true;
        if (rms > this.recentRms) { this.recentRms = rms; }
    }
    private update() {
        // Never let a single decode window straddle a long segment-breaking silence.
        while (this.frames.length >= segmentSilenceFrames) {
            let quiet = 0;
            let longCut = 0;
            for (let i = 0; i < this.energy.length; i++) {
                if (this.energy[i] < quietRms) {
                    quiet++;
                    if (quiet >= segmentSilenceFrames) { longCut = i + 1; }
                } else {
                    if (longCut >= 50) { break; }
                    quiet = 0;
                }
            }
            if (longCut < 50) { break; }
            this.output(longCut, true);
        }
        let quiet = 0;
        let cut = 0;
        for (let i = 0; i < this.energy.length; i++) {
            quiet = this.energy[i] < quietRms ? quiet + 1 : 0;
            if (quiet >= windowCutQuietFrames) { cut = i + 1; }
        }
        if (cut < 50 && this.frames.length >= 3 * step) {
            // Limit latency/memory during uninterrupted dictation.
            let best = Infinity;
            for (let i = this.frames.length - 100; i < this.frames.length - 1; i++) {
                const level = this.energy[i - 1] + this.energy[i] + this.energy[i + 1];
                if (level <= best) { best = level; cut = i + 1; }
            }
        }
        if (cut >= 50) { this.output(cut, true); }
        if (this.frames.length >= 50) { this.output(this.frames.length, false); }
        this.untilUpdate = step;
    }
    private output(count: number, final: boolean) {
        const pcm = Buffer.concat(this.frames.slice(0, count));
        const sliceEnergy = this.energy.slice(0, count);
        const startMs = this.startSample / 16;
        const end = this.startSample + pcm.length / 2;
        const endMs = end / 16;
        if (sliceEnergy.some(rms => rms > 30)) {
            let firstActive = -1;
            let lastActive = -1;
            for (let i = 0; i < sliceEnergy.length; i++) {
                if (sliceEnergy[i] >= quietRms) {
                    if (firstActive === -1) { firstActive = i; }
                    lastActive = i;
                }
            }
            const window: AudioWindow = { startMs, endMs, pcm, final };
            if (firstActive !== -1) {
                window.speechStartMs = startMs + firstActive * frameMs;
                window.speechEndMs = Math.min(endMs, startMs + (lastActive + 1) * frameMs);
            }
            this.emit(window);
        } else if (final) {
            this.onSilence?.(endMs);
        }
        if (final) {
            this.startSample = end;
            this.frames.splice(0, count);
            this.energy.splice(0, count);
        }
    }
    flush() {
        const size = this.remainder.length & ~1;
        if (size) { this.append(this.remainder.subarray(0, size)); }
        this.remainder = Buffer.alloc(0);
        this.recentRms = 0;
        this.hasRecentFrame = false;
        if (this.frames.length) { this.output(this.frames.length, true); }
        // Recording may resume after this (pause), and then the first update is quick again.
        this.untilUpdate = firstStep;
    }
}

export function wave(pcm: Buffer) {
    // Whisper needs at least one second to reliably decode a short tail.
    const audio = Buffer.alloc(Math.max(sampleRate * 2, pcm.length) + 44);
    audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8, 4);
    audio.write('WAVEfmt ', 8); audio.writeUInt32LE(16, 16);
    audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
    audio.writeUInt32LE(sampleRate, 24); audio.writeUInt32LE(sampleRate * 2, 28);
    audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
    audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
    pcm.copy(audio, 44);
    return audio;
}
