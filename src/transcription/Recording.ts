import { AudioWindow, AudioWindows } from './Audio';
import { Capture, InputSource, Recognizer } from './Processes';
import { applyResult, Session } from './Sessions';

export type Phase = 'starting' | 'recording' | 'pausing' | 'paused' | 'stopping' | 'ended';
type CaptureFactory = (data: (bytes: Buffer) => void, failure: (message: string) => void) => Pick<Capture, 'stop' | 'dispose'>;
type TrackWindow = AudioWindow & { source: InputSource };
const LEVEL_EMIT_INTERVAL_MS = 85;
const LEVEL_STEPS = 10;

export class Recording {
    phase: Phase = 'starting';
    private capture?: ReturnType<CaptureFactory>;
    private stoppingCapture?: ReturnType<CaptureFactory>;
    private audio: AudioWindows[];
    private remainder = Buffer.alloc(0);
    private queue: TrackWindow[] = [];
    private processing?: Promise<void>;
    private transition?: Promise<void>;
    private engineFailed = false;
    private disposed = false;
    private lastLevelEmit = 0;
    private lastEmittedLevel = 0;
    get busy() { return !!this.processing; }
    constructor(readonly session: Session, private engine: Pick<Recognizer, 'decode' | 'dispose'>,
        private open: CaptureFactory, private save: (session: Session) => Promise<void>, private changed: () => void,
        private onLevel?: (level: number) => void) {
        const sources: InputSource[] = session.source === 'both' ? ['mic', 'system'] : [session.source];
        this.audio = sources.map(source => new AudioWindows(job => this.enqueue({ ...job, source })));
    }
    resume() {
        if (this.disposed || (this.phase !== 'starting' && this.phase !== 'paused') || this.capture) { return; }
        const previousPhase = this.phase;
        this.phase = 'starting';
        this.lastLevelEmit = 0;
        this.lastEmittedLevel = 0;
        this.changed();
        try {
            this.capture = this.open(bytes => {
                if (this.disposed) { return; }
                this.receive(bytes);
                this.session.elapsedMs = this.audio[0].elapsedMs;
                if (this.phase === 'starting') { this.phase = 'recording'; this.changed(); }
                this.emitLevel();
            }, message => this.interrupt(message));
        } catch (error) {
            this.phase = previousPhase;
            this.changed();
            throw error;
        }
    }
    private emitLevel() {
        if (!this.onLevel || this.disposed || this.phase !== 'recording') { return; }
        const now = Date.now();
        if (this.lastLevelEmit !== 0 && now - this.lastLevelEmit < LEVEL_EMIT_INTERVAL_MS) { return; }
        let peak = -1;
        for (const track of this.audio) {
            const level = track.takeLevel();
            if (level !== undefined && level > peak) { peak = level; }
        }
        if (peak < 0) { return; }
        const quantized = peak <= 0 ? 0 : Math.min(1, Math.ceil(peak * LEVEL_STEPS) / LEVEL_STEPS);
        this.lastLevelEmit = now;
        if (quantized === this.lastEmittedLevel) { return; }
        this.lastEmittedLevel = quantized;
        this.onLevel(quantized);
    }
    private receive(bytes: Buffer) {
        if (this.audio.length === 1) {
            this.audio[0].push(bytes);
            return;
        }
        // Pipes can split an interleaved stereo frame between chunks.
        const pcm = this.remainder.length ? Buffer.concat([this.remainder, bytes]) : bytes;
        const completeBytes = pcm.length - pcm.length % 4;
        this.remainder = Buffer.from(pcm.subarray(completeBytes));
        const mic = Buffer.allocUnsafe(completeBytes / 2);
        const system = Buffer.allocUnsafe(completeBytes / 2);
        for (let i = 0; i < completeBytes; i += 4) {
            mic.writeInt16LE(pcm.readInt16LE(i), i / 2);
            system.writeInt16LE(pcm.readInt16LE(i + 2), i / 2);
        }
        this.audio[0].push(mic);
        this.audio[1].push(system);
    }
    private interrupt(message: string) {
        if (this.disposed) { return; }
        this.session.error ??= message;
        // Capture callbacks may currently be inside AudioWindows.push().
        setImmediate(() => { if (!this.disposed) { void this.stop(); } });
    }
    private enqueue(job: TrackWindow) {
        if (this.engineFailed || this.disposed) { return; }
        this.queue = this.queue.filter(old => old.final || old.source !== job.source || old.startMs !== job.startMs);
        this.queue.push(job);
        // Stop accepting new capture and drain the bounded backlog without dropping final windows.
        if (this.queue.length >= 8) { this.interrupt('Recognition fell behind. Try the tiny model.'); }
        if (!this.processing) {
            this.processing = this.drain().finally(() => { this.processing = undefined; this.changed(); });
            this.changed();
        }
    }
    private async drain() {
        try {
            while (this.queue.length && !this.disposed) {
                const job = this.queue.shift()!;
                const text = await this.engine.decode(job.pcm);
                if (this.disposed) { return; }
                applyResult(this.session, { sessionId: this.session.id, source: job.source,
                    startMs: job.startMs, endMs: job.endMs, final: job.final, text });
                await this.save(this.session);
                this.changed();
            }
        } catch (error) {
            this.engineFailed = true;
            this.queue = [];
            this.interrupt(error instanceof Error ? error.message : String(error));
        }
    }
    pause() {
        if (this.phase !== 'recording') { return this.transition; }
        this.phase = 'pausing';
        this.transition = this.releaseInput().then(() => {
            if (this.phase === 'pausing') { this.phase = 'paused'; this.changed(); }
        }, error => {
            this.interrupt(error instanceof Error ? error.message : String(error));
        });
        this.changed();
        return this.transition;
    }
    private async releaseInput() {
        const capture = this.capture;
        this.capture = undefined;
        this.stoppingCapture = capture;
        try {
            await capture?.stop();
        } finally {
            if (this.stoppingCapture === capture) {
                this.stoppingCapture = undefined;
            }
        }
        this.remainder = Buffer.alloc(0);
        this.lastLevelEmit = 0;
        this.lastEmittedLevel = 0;
        for (const audio of this.audio) { audio.flush(); }
        await this.processing;
    }
    stop() {
        if (this.phase === 'ended' || this.phase === 'stopping') { return this.transition; }
        const previous = this.transition;
        this.phase = 'stopping';
        this.transition = (async () => {
            try {
                await previous;
                await this.releaseInput();
                if (this.disposed) { return; }
                delete this.session.ownerPid;
                this.session.completed = !this.session.error;
                await this.save(this.session);
            } catch (error) {
                this.session.error = error instanceof Error ? error.message : String(error);
                this.session.completed = false;
            } finally {
                this.engine.dispose();
                this.phase = 'ended';
                if (!this.disposed) {
                    this.changed();
                }
            }
        })();
        this.changed();
        return this.transition;
    }
    dispose() {
        this.disposed = true;
        this.capture?.dispose();
        this.stoppingCapture?.dispose();
        this.capture = undefined;
        this.stoppingCapture = undefined;
        this.engine.dispose();
        this.queue = [];
    }
}
