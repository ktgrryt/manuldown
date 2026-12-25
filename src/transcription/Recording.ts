import { AudioWindow, AudioWindows, SEGMENT_MAX_MS, SEGMENT_SILENCE_MS } from './Audio';
import { Capture, InputSource, Recognizer } from './Processes';
import { applyResult, Session } from './Sessions';

export type Phase = 'starting' | 'recording' | 'pausing' | 'paused' | 'stopping' | 'ended';
type CaptureFactory = (data: (bytes: Buffer) => void, failure: (message: string) => void) => Pick<Capture, 'stop' | 'dispose'>;
type DecodeJob = AudioWindow & { kind: 'decode'; source: InputSource };
type SilenceJob = { kind: 'silence'; source: InputSource; endMs: number };
type QueueJob = DecodeJob | SilenceJob;
interface OpenSegment {
    startMs: number;
    endMs: number;
    committedEndMs: number;
    lastSpeechEndMs: number;
    committedText: string;
    activeSubWindowStartMs?: number;
    pendingBreakLine: boolean;
    hasEntry: boolean;
}
const LEVEL_EMIT_INTERVAL_MS = 85;
const LEVEL_STEPS = 10;
const CJK_NO_SPACE = /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF01-\uFF60\uFF65-\uFF9F]/;
const WIDE_CHAR = /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF01-\uFF60]/;
const CLOSING_PUNCT = /[」』）】》”’"')]/;
const QUOTE_CONTINUATION = /^(?:って|など|[と、のをがはにでも]|[a-z])/;
const ENGLISH_ABBREV = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|[A-Z])$/;
const PUNCT_BREAK_MIN_WIDTH = 15; // ~8 CJK chars or 15 ASCII chars before breaking on sentence punctuation
const CJK_SPACE_BREAK_MIN_WIDTH = 36; // ~18 CJK chars before breaking on Whisper's Japanese pause space
const PAUSE_BREAK_MIN_WIDTH = 14; // ~7 CJK chars or 14 ASCII chars before breaking on an acoustic pause cut
const PAUSE_BREAK_GAP_MS = 500; // matches AudioWindows's 500 ms quiet cut

function charWidth(ch: string): number {
    return WIDE_CHAR.test(ch) ? 2 : 1;
}

function lineVisualWidth(line: string): number {
    let width = 0;
    for (const ch of line) {
        width += charWidth(ch);
    }
    return width;
}

function endsWithSentencePunct(line: string): boolean {
    const trimmed = line.replace(/[」』）】》”’"')]+$/, '');
    return /[。！？!?]$/.test(trimmed) || (trimmed.endsWith('.') && !ENGLISH_ABBREV.test(trimmed.slice(0, -1)));
}

export function formatSegmentText(raw: string): string {
    const normalized = raw.replace(/\r\n?/g, '\n').trim();
    if (!normalized) { return ''; }
    const out: string[] = [];
    let lineWidth = 0;
    let i = 0;

    const skipHorizontalSpaces = () => {
        while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) { i++; }
    };

    while (i < normalized.length) {
        const ch = normalized[i];
        if (ch === '\n') {
            while (out.length && (out[out.length - 1] === ' ' || out[out.length - 1] === '\t')) { out.pop(); }
            if (out.length && out[out.length - 1] !== '\n') { out.push('\n'); }
            lineWidth = 0;
            i++;
            skipHorizontalSpaces();
            continue;
        }

        if (ch === ' ' || ch === '\t') {
            const prev = out.length ? out[out.length - 1] : '';
            skipHorizontalSpaces();
            if (i >= normalized.length) { break; }
            const next = normalized[i];
            if (next === '\n') { continue; }
            if (lineWidth >= CJK_SPACE_BREAK_MIN_WIDTH &&
                prev && prev !== '、' && prev !== '，' && CJK_NO_SPACE.test(prev) &&
                (CJK_NO_SPACE.test(next) || /\d/.test(next))) {
                out.push('\n');
                lineWidth = 0;
            } else if (out.length && out[out.length - 1] !== '\n') {
                out.push(' ');
                lineWidth += 1;
            }
            continue;
        }

        const isCjkTerminator = ch === '。' || ch === '！' || ch === '？';
        const isAsciiBangOrQ = ch === '!' || ch === '?';
        const isPeriod = ch === '.';

        if (isCjkTerminator || isAsciiBangOrQ || isPeriod) {
            let end = i + 1;
            while (end < normalized.length && /[。！？!?.]/.test(normalized[end])) { end++; }
            while (end < normalized.length && CLOSING_PUNCT.test(normalized[end])) { end++; }

            const run = normalized.slice(i, end);
            const afterChar = normalized[end];
            let isBoundary = false;

            if (isCjkTerminator || /[。！？]/.test(run)) {
                isBoundary = true;
            } else if (isAsciiBangOrQ || /[!?]/.test(run)) {
                isBoundary = !afterChar || /\s/.test(afterChar) || CJK_NO_SPACE.test(afterChar);
            } else if (isPeriod) {
                const prevText = out.join('');
                const isSingleDot = run.startsWith('.') && !run.startsWith('..');
                isBoundary = isSingleDot && Boolean(afterChar && /\s/.test(afterChar)) && !ENGLISH_ABBREV.test(prevText);
            }

            if (isBoundary && CLOSING_PUNCT.test(run[run.length - 1])) {
                let lookahead = end;
                while (lookahead < normalized.length && (normalized[lookahead] === ' ' || normalized[lookahead] === '\t')) {
                    lookahead++;
                }
                if (QUOTE_CONTINUATION.test(normalized.slice(lookahead))) {
                    isBoundary = false;
                }
            }

            for (const c of run) {
                out.push(c);
                lineWidth += charWidth(c);
            }
            i = end;

            if (isBoundary && lineWidth >= PUNCT_BREAK_MIN_WIDTH) {
                const saved = i;
                skipHorizontalSpaces();
                if (i < normalized.length && normalized[i] !== '\n') {
                    out.push('\n');
                    lineWidth = 0;
                } else {
                    i = saved;
                }
            }
            continue;
        }

        out.push(ch);
        lineWidth += charWidth(ch);
        i++;
    }

    return out.join('').trimEnd();
}

export function joinSegmentText(existing: string, addition: string, options?: { breakLine?: boolean }): string {
    const left = formatSegmentText(existing);
    const right = formatSegmentText(addition);
    if (!left) { return right; }
    if (!right) { return left; }
    const lastLine = left.slice(left.lastIndexOf('\n') + 1);
    const lastChar = left[left.length - 1];
    const firstChar = right[0];
    if (options?.breakLine && (lineVisualWidth(lastLine) >= PAUSE_BREAK_MIN_WIDTH || endsWithSentencePunct(lastLine))) {
        return `${left}\n${right}`;
    }
    if (endsWithSentencePunct(lastLine) && lineVisualWidth(lastLine) >= PUNCT_BREAK_MIN_WIDTH) {
        return `${left}\n${right}`;
    }
    if (CJK_NO_SPACE.test(lastChar) || CJK_NO_SPACE.test(firstChar) || /^[,.;:!?)]/.test(right)) {
        return formatSegmentText(left + right);
    }
    return formatSegmentText(`${left} ${right}`);
}

export class Recording {
    phase: Phase = 'starting';
    private capture?: ReturnType<CaptureFactory>;
    private stoppingCapture?: ReturnType<CaptureFactory>;
    private audio: AudioWindows[];
    private remainder = Buffer.alloc(0);
    private queue: QueueJob[] = [];
    private segments = new Map<InputSource, OpenSegment>();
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
        this.audio = sources.map(source => new AudioWindows(
            job => this.enqueue({ ...job, kind: 'decode', source }),
            endMs => this.enqueueSilence(source, endMs)
        ));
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
    private enqueue(job: DecodeJob) {
        if (this.engineFailed || this.disposed) { return; }
        this.queue = this.queue.filter(old =>
            old.kind !== 'decode' || old.final || old.source !== job.source || old.startMs !== job.startMs
        );
        this.queue.push(job);
        // Stop accepting new capture and drain the bounded backlog without dropping final windows.
        const pendingDecodes = this.queue.reduce((count, item) => count + (item.kind === 'decode' ? 1 : 0), 0);
        if (pendingDecodes >= 8) { this.interrupt('Recognition fell behind. Try the tiny model.'); }
        this.startDrain();
    }
    private enqueueSilence(source: InputSource, endMs: number) {
        if (this.engineFailed || this.disposed) { return; }
        if (!this.processing && !this.segments.has(source)) { return; }
        for (let i = this.queue.length - 1; i >= 0; i--) {
            const item = this.queue[i];
            if (item.source !== source) { continue; }
            if (item.kind === 'silence') {
                item.endMs = Math.max(item.endMs, endMs);
                return;
            }
            break;
        }
        this.queue.push({ kind: 'silence', source, endMs });
        this.startDrain();
    }
    private startDrain() {
        if (!this.processing) {
            this.processing = this.drain().finally(() => { this.processing = undefined; this.changed(); });
            this.changed();
        }
    }
    private finalizeSegment(source: InputSource): boolean {
        const segment = this.segments.get(source);
        if (!segment) { return false; }
        this.segments.delete(source);
        if (!segment.hasEntry && !segment.committedText) { return false; }
        applyResult(this.session, {
            sessionId: this.session.id,
            source,
            startMs: segment.startMs,
            endMs: segment.endMs,
            final: true,
            text: segment.committedText,
        });
        return true;
    }
    private async finalizeOpenSegments() {
        if (this.engineFailed || this.disposed || this.segments.size === 0) { return; }
        let updated = false;
        for (const source of [...this.segments.keys()]) {
            if (this.finalizeSegment(source)) { updated = true; }
        }
        if (updated) {
            await this.save(this.session);
            this.changed();
        }
    }
    private async drain() {
        try {
            while (this.queue.length && !this.disposed) {
                const job = this.queue.shift()!;
                if (job.kind === 'silence') {
                    const segment = this.segments.get(job.source);
                    if (segment && segment.activeSubWindowStartMs === undefined &&
                        job.endMs - segment.lastSpeechEndMs >= SEGMENT_SILENCE_MS) {
                        if (this.finalizeSegment(job.source)) {
                            await this.save(this.session);
                            this.changed();
                        }
                    }
                    continue;
                }
                const text = (await this.engine.decode(job.pcm)).trim();
                if (this.disposed) { return; }

                const speechStartMs = job.speechStartMs ?? (text ? job.startMs : undefined);
                const speechEndMs = job.speechEndMs ?? (text ? job.endMs : undefined);
                let segment = this.segments.get(job.source);
                let dirty = false;

                if (segment && segment.activeSubWindowStartMs === undefined) {
                    const gapAnchorMs = speechStartMs ?? job.endMs;
                    if (gapAnchorMs - segment.lastSpeechEndMs >= SEGMENT_SILENCE_MS) {
                        dirty = this.finalizeSegment(job.source) || dirty;
                        segment = undefined;
                    }
                }

                if (!segment) {
                    if (!text) {
                        if (dirty) {
                            await this.save(this.session);
                            this.changed();
                        }
                        continue;
                    }
                    segment = {
                        startMs: job.startMs,
                        endMs: job.endMs,
                        committedEndMs: job.startMs,
                        lastSpeechEndMs: speechEndMs ?? job.endMs,
                        committedText: '',
                        activeSubWindowStartMs: job.startMs,
                        pendingBreakLine: false,
                        hasEntry: false,
                    };
                    this.segments.set(job.source, segment);
                } else if (segment.activeSubWindowStartMs === undefined) {
                    segment.activeSubWindowStartMs = job.startMs;
                    const pauseGapMs = (speechStartMs ?? job.startMs) - segment.lastSpeechEndMs;
                    segment.pendingBreakLine = Boolean(segment.committedText) && pauseGapMs >= PAUSE_BREAK_GAP_MS;
                }

                if (job.final) {
                    segment.committedText = joinSegmentText(segment.committedText, text, { breakLine: segment.pendingBreakLine });
                    segment.committedEndMs = job.endMs;
                    if (text) {
                        segment.endMs = Math.max(segment.endMs, job.endMs);
                        if (speechEndMs !== undefined) {
                            segment.lastSpeechEndMs = speechEndMs;
                        }
                    }
                    segment.activeSubWindowStartMs = undefined;
                    segment.pendingBreakLine = false;

                    const trailingQuietMs = job.endMs - segment.lastSpeechEndMs;
                    const durationMs = segment.endMs - segment.startMs;
                    const shouldFinalize = !segment.committedText ||
                        trailingQuietMs >= SEGMENT_SILENCE_MS ||
                        durationMs >= SEGMENT_MAX_MS;

                    if (shouldFinalize) {
                        this.segments.delete(job.source);
                    }
                    if (segment.hasEntry || segment.committedText) {
                        applyResult(this.session, {
                            sessionId: this.session.id,
                            source: job.source,
                            startMs: segment.startMs,
                            endMs: segment.endMs,
                            final: shouldFinalize,
                            text: segment.committedText,
                        });
                        segment.hasEntry = Boolean(segment.committedText);
                        dirty = true;
                    }
                } else {
                    const combinedText = joinSegmentText(segment.committedText, text, { breakLine: segment.pendingBreakLine });
                    if (segment.hasEntry || combinedText) {
                        applyResult(this.session, {
                            sessionId: this.session.id,
                            source: job.source,
                            startMs: segment.startMs,
                            endMs: text ? Math.max(segment.endMs, job.endMs) : segment.endMs,
                            final: false,
                            text: combinedText,
                        });
                        segment.hasEntry = Boolean(combinedText);
                        dirty = true;
                    }
                }

                if (dirty) {
                    await this.save(this.session);
                    this.changed();
                }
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
        await this.finalizeOpenSegments();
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
        this.segments.clear();
    }
}
