const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { AudioWindows, normalizeAudioLevel, wave } = require('../out/transcription/Audio');
const {
    applyResult,
    discardWorkspaceTranscript,
    formatTranscriptRecord,
    formatTranscriptTimestamp,
    parseTranscriptRecord,
    saveMarkdown,
    saveWorkspaceTranscript,
    scanWorkspaceTranscripts,
    SessionStore,
    transcriptText,
} = require('../out/transcription/Sessions');
const { Recording } = require('../out/transcription/Recording');
const { recognizerArgs } = require('../out/transcription/Processes');
const { Assets, trustedDownload, writeRuntimeManifest } = require('../out/transcription/Assets');

const draft = document => ({ id: randomUUID(), document, created: Date.now(), elapsedMs: 0,
    source: 'mic', model: 'base', completed: false, entries: [] });
const settle = () => new Promise(resolve => setImmediate(resolve));
const tone = ms => {
    const samples = Buffer.alloc(ms * 32);
    for (let i = 0; i < samples.length; i += 2) samples.writeInt16LE(Math.round(1500 * Math.sin(i * 0.13)), i);
    return samples;
};
async function temp(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-audio-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
}

test('normalizeAudioLevel and Recording level streaming track peak volume across single and dual sources', async () => {
    assert.equal(normalizeAudioLevel(0), 0);
    assert.equal(normalizeAudioLevel(-5), 0);
    assert.equal(normalizeAudioLevel(Number.NaN), 0);
    assert.equal(normalizeAudioLevel(70), 0);
    const soft = normalizeAudioLevel(300);
    const normal = normalizeAudioLevel(1500);
    const loud = normalizeAudioLevel(8000);
    assert.ok(soft > 0 && soft < normal && normal < loud && loud < 1,
        `expected strictly increasing levels: ${soft}, ${normal}, ${loud}`);
    assert.equal(normalizeAudioLevel(20000), 1);

    const stream = new AudioWindows(() => {});
    // Partial chunk under 20 ms (640 bytes) has no complete frame yet.
    stream.push(tone(10));
    assert.equal(stream.takeLevel(), undefined);
    stream.push(tone(10));
    const firstLevel = stream.takeLevel();
    assert.ok(typeof firstLevel === 'number' && firstLevel > 0.3 && firstLevel < 0.8);
    assert.equal(stream.takeLevel(), undefined);
    stream.push(Buffer.alloc(20 * 32));
    assert.equal(stream.takeLevel(), 0);
    stream.push(tone(20));
    stream.flush();
    assert.equal(stream.takeLevel(), undefined);

    // Stereo ('both') emits the louder track's level, throttles rapid chunks, and emits 0 on silence.
    const session = { ...draft('file:///meter.md'), source: 'both' };
    const stereo = (mic, system) => {
        const frames = Buffer.alloc(mic.length * 2);
        for (let i = 0; i < mic.length; i += 2) {
            frames.writeInt16LE(mic.readInt16LE(i), i * 2);
            frames.writeInt16LE(system.readInt16LE(i), i * 2 + 2);
        }
        return frames;
    };
    const emitted = [];
    let feed;
    const origNow = Date.now;
    let fakeNow = 1000;
    Date.now = () => fakeNow;
    try {
        const recorder = new Recording(
            session,
            { async decode() { return ''; }, dispose() {} },
            send => { feed = send; return { async stop() {}, dispose() {} }; },
            async () => {},
            () => {},
            level => emitted.push(level)
        );
        recorder.resume();
        // Mic silent, system active -> emits quantized step level.
        feed(stereo(Buffer.alloc(40 * 32), tone(40)));
        assert.equal(emitted.length, 1);
        assert.ok(emitted[0] > 0 && emitted[0] <= 1 && Math.abs(emitted[0] * 10 - Math.round(emitted[0] * 10)) < 1e-9);

        // Within throttle window (50 ms < 85 ms) -> suppressed.
        fakeNow += 50;
        feed(stereo(Buffer.alloc(40 * 32), Buffer.alloc(40 * 32)));
        assert.equal(emitted.length, 1);

        // Past throttle window with silence -> emits 0 once, then suppresses repeated 0s.
        fakeNow += 50;
        feed(stereo(Buffer.alloc(40 * 32), Buffer.alloc(40 * 32)));
        assert.equal(emitted.at(-1), 0);
        const countAtZero = emitted.length;
        fakeNow += 100;
        feed(stereo(Buffer.alloc(40 * 32), Buffer.alloc(40 * 32)));
        assert.equal(emitted.length, countAtZero);

        await recorder.stop();
    } finally {
        Date.now = origNow;
    }
});

test('continuous speech is visible before stop and every input sample belongs to exactly one final window', () => {
    const source = tone(17531);
    const jobs = [];
    const stream = new AudioWindows(job => jobs.push(job));
    // Exercise split Int16 samples and 20 ms frames at pipe boundaries.
    for (let i = 0; i < source.length; i += 2503) stream.push(source.subarray(i, i + 2503));
    assert.equal(jobs[0].final, false);
    assert.equal(jobs[0].endMs, 2000);
    assert.equal(jobs[1].endMs, 6000);
    assert.ok(jobs.some(job => job.final));
    stream.flush();
    assert.equal(stream.elapsedMs, 17531);
    const finals = jobs.filter(job => job.final);
    assert.deepEqual(Buffer.concat(finals.map(job => job.pcm)), source);
    assert.equal(finals.at(-1).endMs, 17531);
});

test('the first words appear after 2 seconds, then the text is updated every 4 seconds', () => {
    const jobs = [];
    const stream = new AudioWindows(job => jobs.push(job));
    const second = tone(1000);
    const until = seconds => { while (stream.elapsedMs < seconds * 1000) stream.push(second); };
    until(1);
    assert.equal(jobs.length, 0, 'nothing in the first second');
    until(2);
    // 2 s of speech: the quick first update, a partial that starts at 0.
    assert.deepEqual(jobs.map(j => [j.startMs, j.endMs, j.final]), [[0, 2000, false]]);
    until(5);
    assert.equal(jobs.length, 1, 'nothing between 2 s and 6 s');
    until(6);
    assert.deepEqual(jobs.map(j => j.endMs), [2000, 6000]);
    until(9);
    assert.deepEqual(jobs.map(j => j.endMs), [2000, 6000]);
    until(10);
    assert.deepEqual(jobs.map(j => j.endMs), [2000, 6000, 10000]);
    assert.ok(jobs.every(j => j.startMs === 0 && !j.final), 'one growing partial, never committed early');
});

test('the quick first update is for the start of an input only, not for every pause of speech', () => {
    const jobs = [];
    const stream = new AudioWindows(job => jobs.push(job));
    stream.push(Buffer.concat([tone(1500), Buffer.alloc(500 * 32)]));
    // The first update is at 2 s, and it finds a pause long enough to commit.
    assert.deepEqual(jobs.map(j => [j.startMs, j.endMs, j.final]), [[0, 2000, true]]);
    stream.push(tone(3000));
    assert.equal(jobs.length, 1, 'the next update is 4 s after the first, not 2');
    stream.push(tone(1000));
    assert.deepEqual(jobs.map(j => [j.startMs, j.endMs, j.final]), [[0, 2000, true], [2000, 6000, false]]);
});

test('after a pause the first update is quick again', () => {
    const jobs = [];
    const stream = new AudioWindows(job => jobs.push(job));
    stream.push(tone(5000));
    stream.flush();
    jobs.length = 0;
    stream.push(tone(1900));
    assert.equal(jobs.length, 0);
    stream.push(tone(100));
    assert.deepEqual(jobs.map(j => [j.startMs, j.endMs, j.final]), [[5000, 7000, false]]);
});

test('a quiet boundary finalizes speech, silence advances the timeline and tail WAV is padded just for inference', () => {
    const jobs = [];
    const stream = new AudioWindows(job => jobs.push(job));
    stream.push(Buffer.alloc(2000 * 32));
    stream.push(Buffer.concat([tone(3500), Buffer.alloc(500 * 32)]));
    stream.push(tone(120));
    stream.flush();
    assert.deepEqual(jobs.map(j => [j.startMs, j.endMs, j.final]), [[2000, 6000, true], [6000, 6120, true]]);
    const wav = wave(jobs[1].pcm);
    assert.equal(wav.readUInt32LE(24), 16000);
    assert.equal(wav.readUInt32LE(40), 32000);
    assert.deepEqual(wav.subarray(44, 44 + jobs[1].pcm.length), jobs[1].pcm);
});

test('only a partial result can be revised, including a final empty hypothesis', () => {
    const session = draft('file:///report.md');
    const entry = { sessionId: session.id, startMs: 0, endMs: 4000, text: 'first', final: false };
    applyResult(session, entry);
    applyResult(session, { ...entry, endMs: 6000, text: 'finished', final: true });
    assert.equal(transcriptText(session), '[0:00] Mic: finished');
    assert.throws(() => applyResult(session, entry));
    applyResult(session, { ...entry, startMs: 6000, endMs: 6200 });
    applyResult(session, { ...entry, startMs: 6000, endMs: 6200, text: '', final: true });
    assert.equal(session.entries.length, 1);
});

test('speech from different inputs can overlap and revisions affect only their own input', () => {
    const session = { ...draft('file:///meeting.md'), source: 'both' };
    const entry = { sessionId: session.id, startMs: 2000, endMs: 6000, final: false };
    applyResult(session, { ...entry, source: 'system', text: 'remote draft' });
    applyResult(session, { ...entry, source: 'mic', startMs: 1000, text: 'local draft' });
    applyResult(session, { ...entry, source: 'system', final: true, text: 'remote' });
    applyResult(session, { ...entry, source: 'mic', startMs: 1000, final: true, text: '' });
    assert.equal(transcriptText(session), '[0:02] System: remote');
    assert.throws(() => applyResult(session, { ...entry, source: 'system', startMs: 3000 }), /committed speech/);
    assert.equal(transcriptText({ ...session, entries: [{ ...entry, text: 'legacy mix' }] }), '[0:02] Mixed audio: legacy mix');
});

test('stereo capture preserves both inputs through partial recognition, pause, resume and Markdown export', async t => {
    const session = { ...draft('file:///meeting.md'), source: 'both' };
    const stereo = (mic, system) => {
        assert.equal(mic.length, system.length);
        const frames = Buffer.alloc(mic.length * 2);
        for (let i = 0; i < mic.length; i += 2) {
            frames.writeInt16LE(mic.readInt16LE(i), i * 2);
            frames.writeInt16LE(system.readInt16LE(i), i * 2 + 2);
        }
        return frames;
    };
    const mic = tone(4000);
    const system = Buffer.from(mic);
    for (let i = 0; i < system.length; i += 2) system.writeInt16LE(-mic.readInt16LE(i), i);
    let feed;
    const recorder = new Recording(session, {
        async decode(pcm) {
            if (pcm.equals(mic)) return 'local';
            if (pcm.equals(system)) return 'remote';
            // The quick first update (the first 2 s of each input); the final window replaces it.
            if (pcm.length === 2000 * 32) return 'quick';
            assert.deepEqual(pcm, tone(500));
            return 'remote after pause';
        },
        dispose() {},
    }, send => { feed = send; return { async stop() {}, dispose() {} }; }, async () => {}, () => {});
    recorder.resume();
    const pcm = stereo(mic, system);
    for (let i = 0; i < pcm.length; i += 2503) feed(pcm.subarray(i, i + 2503));
    await settle();
    assert.deepEqual(session.entries.map(e => [e.source, e.final]), [['mic', false], ['system', false]]);
    await recorder.pause();
    assert.equal(session.elapsedMs, 4000);
    recorder.resume();
    feed(stereo(Buffer.alloc(500 * 32), tone(500)));
    await recorder.stop();
    assert.equal(session.elapsedMs, 4500);
    assert.equal(session.completed, true);
    assert.deepEqual(session.entries.map(e => [e.source, e.startMs, e.final]),
        [['mic', 0, true], ['system', 0, true], ['system', 4000, true]]);
    const file = path.join(await temp(t), 'meeting.md');
    await saveMarkdown(session, file);
    assert.equal(await fs.readFile(file, 'utf8'),
        '[0:00] Mic: local\n\n[0:00] System: remote\n\n[0:04] System: remote after pause\n');
});

test('drafts recover independently by document and UUID and discarding preserves other recordings', async t => {
    const root = await temp(t);
    const store = new SessionStore(root);
    const doc = 'file:///workspace/notes.md';
    const first = draft(doc), newer = draft(doc), other = draft('file:///other/notes.md');
    newer.created += 1;
    first.savedFile = 'file:///export.md';
    await Promise.all([first, newer, other].map(s => store.write(s)));
    const recovered = new SessionStore(root);
    assert.deepEqual(await recovered.history(doc), [newer, first]);
    await recovered.discard(newer);
    assert.deepEqual(await store.history(doc), [first]);
    assert.deepEqual(await store.history(other.document), [other]);
});

test('capture stop drains trailing buffers and pause/resume keeps one monotonic timeline', async () => {
    const session = draft('file:///one.md');
    let feed, releases = 0, destroyed = 0;
    const history = [];
    const recorder = new Recording(session, { decode: async pcm => String(pcm.length), dispose() { destroyed++; } },
        send => { feed = send; return { async stop() { releases++; feed(tone(75)); }, dispose() {} }; },
        async s => { history.push(structuredClone(s)); }, () => {});
    recorder.resume();
    feed(tone(4000));
    await settle();
    assert.equal(session.entries[0].final, false);
    assert.equal(recorder.phase, 'recording');
    await recorder.pause();
    assert.equal(recorder.phase, 'paused');
    assert.equal(session.entries[0].endMs, 4075);
    assert.equal(session.entries[0].final, true);
    recorder.resume();
    feed(tone(300));
    await recorder.stop();
    assert.equal(releases, 2);
    assert.equal(destroyed, 1);
    assert.equal(session.completed, true);
    assert.equal(session.entries[1].startMs, 4075);
    assert.equal(session.entries[1].endMs, 4450);
    assert.equal(history.at(-1).completed, true);
});

test('an inference failure stops capture and preserves the last durable hypothesis', async () => {
    const session = draft('file:///one.md');
    let feed, closed = false, calls = 0;
    const recorder = new Recording(session, { async decode() { if (++calls > 1) throw Error('engine error'); return 'draft'; }, dispose() {} },
        send => { feed = send; return { async stop() { closed = true; }, dispose() {} }; }, async () => {}, () => {});
    recorder.resume();
    feed(tone(4000)); await settle();
    feed(tone(4000)); await settle(); await settle();
    assert.equal(recorder.phase, 'ended');
    assert.equal(session.completed, false);
    assert.equal(session.error, 'engine error');
    assert.equal(session.entries[0].text, 'draft');
    assert.ok(closed);
});

test('pause failure interrupts cleanly instead of stranding the recording in pausing phase', async () => {
    const session = draft('file:///one.md');
    let feed;
    let disposed = 0;
    const recorder = new Recording(
        session,
        { async decode() { return 'ok'; }, dispose() { disposed++; } },
        send => {
            feed = send;
            return {
                async stop() { throw new Error('capture stop failed'); },
                dispose() {},
            };
        },
        async () => {},
        () => {}
    );
    recorder.resume();
    feed(tone(200));
    assert.equal(recorder.phase, 'recording');
    await recorder.pause();
    await settle();
    await settle();
    assert.equal(recorder.phase, 'ended');
    assert.equal(session.error, 'capture stop failed');
    assert.equal(disposed, 1);
});

test('rejects untrusted redirects, credentials and altered cached models before launching inference', async t => {
    for (const url of ['http://github.com/x', 'https://github.com.example.org', 'https://github.com:444',
        'https://user@huggingface.co/a', 'https://localhost/a', 'https://evil-hf.co/a']) assert.equal(trustedDownload(new URL(url)), false, url);
    assert.ok(trustedDownload(new URL('https://cas-bridge.xethub.hf.co/x')));
    const assets = new Assets(await temp(t), '');
    await fs.mkdir(path.dirname(assets.modelPath('base')));
    await fs.writeFile(assets.modelPath('base'), 'corrupt');
    await assert.rejects(assets.model('base', new AbortController().signal, () => {}), /Invalid base model/);
});

test('verified downloads publish atomically and a digest mismatch leaves the old file and no partials', async t => {
    const { Readable } = require('node:stream');
    const { EventEmitter } = require('node:events');
    const { createHash } = require('node:crypto');
    const https = require('node:https');
    const { download } = require('../out/transcription/Assets');
    const dir = await temp(t), target = path.join(dir, 'asset');
    const content = Buffer.from('model fixture');
    const hash = createHash('sha256').update(content).digest('hex');
    const signal = new AbortController().signal;
    t.mock.method(https, 'get', (_url, _options, callback) => {
        const response = Object.assign(Readable.from([content]), { statusCode: 200, headers: {} });
        queueMicrotask(() => callback(response));
        return Object.assign(new EventEmitter(), { setTimeout() {} });
    });
    const url = 'https://huggingface.co/model';
    await download(url, target, hash, content.length, signal, () => {});
    assert.deepEqual(await fs.readFile(target), content);
    for (const [badHash, limit, error] of [['00', content.length, /verification/], [hash, 2, /limit/]]) {
        await assert.rejects(download(url, target, badHash, limit, signal, () => {}), error);
        assert.deepEqual(await fs.readdir(dir), ['asset']);
        assert.deepEqual(await fs.readFile(target), content);
    }
});

test('simultaneous Markdown exports never replace a previous export', async t => {
    const target = path.join(await temp(t), 'meeting.md');
    const recordings = ['one', 'two'].map(text => {
        const s = draft('file:///meeting.md');
        applyResult(s, { sessionId: s.id, startMs: 2000, endMs: 3500, text, final: true });
        return s;
    });
    const results = await Promise.allSettled(recordings.map(s => saveMarkdown(s, target)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'EEXIST');
    const saved = await fs.readFile(target, 'utf8');
    assert.match(saved, /^\[0:02\] Mic: (one|two)\n$/);
    await assert.rejects(saveMarkdown(recordings[0], target), { code: 'EEXIST' });
    assert.equal(await fs.readFile(target, 'utf8'), saved);
});

test('transcription controls use the chosen input, document history and model setting', async t => {
    const Module = require('node:module');
    const original = Module._load;
    const errors = [], captures = [];
    const fileDecorations = new Set();
    const statusItems = [];
    let configured = 'tiny';
    const config = {
        get: (key, fallback) => {
            if (key === 'autoSave') return autoSave;
            if (key === 'directory') return configuredDir;
            if (key === 'showRecordingNotice') return showRecordingNotice;
            if (key === 'dateFormat') return configuredDateFormat;
            if (key === 'reminderMinutes') return reminderMinutes;
            return configured || fallback || 'base';
        },
        inspect: (key) => {
            if (key === 'autoSave') return { globalValue: autoSave };
            if (key === 'directory') return { globalValue: configuredDir };
            if (key === 'showRecordingNotice') return { globalValue: showRecordingNotice };
            if (key === 'dateFormat') return { globalValue: configuredDateFormat };
            if (key === 'reminderMinutes') return { globalValue: reminderMinutes };
            return { globalValue: configured };
        },
        async update(_key, value) { configured = value; },
    };
    let autoSave = true;
    let configuredDir = 'transcripts/${documentName}';
    let showRecordingNotice = true;
    let configuredDateFormat = 'YYYYMMDD';
    let reminderMinutes = 120;
    let confirmChoice = 'Start Recording';
    const saveDialogs = [];
    let saveDialogResult = undefined;
    const warnings = [];
    let workspaceFolders = [];
    const fileUri = fsPath => {
        const normalized = fsPath.replace(/\\/g, '/');
        const url = normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
        return { scheme: 'file', fsPath, path: new URL(url).pathname, toString: () => url };
    };
    const vscode = {
        UIKind: { Desktop: 1 }, ExtensionKind: { UI: 1 }, ConfigurationTarget: { Global: 1 },
        ProgressLocation: { Notification: 15 }, StatusBarAlignment: { Left: 1 },
        Uri: {
            parse: str => {
                const parsed = new URL(str);
                const scheme = parsed.protocol.slice(0, -1);
                return { scheme, fsPath: scheme === 'file' ? decodeURIComponent(parsed.pathname) : str, path: parsed.pathname, toString: () => str };
            },
            file: fileUri,
        },
        env: { language: 'ja', uiKind: 1 },
        EventEmitter: class {
            listeners = [];
            event = listener => this.listeners.push(listener);
            fire(uri) { for (const listener of this.listeners) listener(uri); }
            dispose() { this.listeners = []; }
        },
        FileDecoration: class {
            constructor(badge, tooltip) { Object.assign(this, { badge, tooltip }); }
        },
        workspace: {
            isTrusted: true,
            getConfiguration: () => config,
            getWorkspaceFolder: uri => workspaceFolders.find(folder => {
                const rel = path.relative(folder.uri.fsPath, uri.fsPath);
                return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
            }),
        },
        commands: { registerCommand: () => ({ dispose() {} }) },
        window: {
            withProgress: (_options, work) => work({ report() {} }, { onCancellationRequested: () => ({ dispose() {} }) }),
            showErrorMessage: msg => errors.push(msg),
            showWarningMessage: async (msg, options, ...items) => {
                warnings.push({ msg, options, items });
                return confirmChoice;
            },
            showInformationMessage() {},
            showSaveDialog: async options => {
                saveDialogs.push(options);
                return saveDialogResult;
            },
            registerFileDecorationProvider(provider) {
                fileDecorations.add(provider);
                return { dispose: () => fileDecorations.delete(provider) };
            },
            createStatusBarItem() {
                const status = { hide() {}, dispose() {}, show() {} };
                statusItems.push(status);
                return status;
            },
        },
    };
    Module._load = function (id, ...args) { return id === 'vscode' ? vscode : original.call(this, id, ...args); };
    let Controller, migrate;
    try {
        const module = require('../out/transcription/Controller');
        Controller = module.TranscriptionController;
        migrate = module.migrateTranscriptionModel;
    } finally { Module._load = original; }
    t.mock.method(Assets.prototype, 'runtime', async () => ({}));
    t.mock.method(require('../out/transcription/Processes'), 'captureCommand', async (_runtime, source) => {
        captures.push(source);
        return {};
    });
    const models = [];
    t.mock.method(Assets.prototype, 'model', async model => { models.push(model); return 'fixture'; });
    t.mock.method(Recording.prototype, 'resume', function () {
        this.phase = 'recording';
        this.changed();
    });
    const fixture = async (t, scheme = 'file', host = 1) => {
        const root = await temp(t);
        const states = [];
        const storage = { scheme, fsPath: root, with: () => ({ scheme: 'file', fsPath: root }) };
        const controller = new Controller({ globalStorageUri: storage, extension: { extensionKind: host }, asAbsolutePath: v => v },
            (_doc, state) => states.push(state), async () => {});
        t.after(() => controller.dispose());
        return { controller, states, root, decorations: [...fileDecorations].at(-1) };
    };

    await t.test('migrates the previous choice and respects an explicit setting', async () => {
        let previous = 'small';
        const context = { globalState: { get: () => previous, update: (_key, value) => { previous = value; } } };
        await migrate(context);
        assert.equal(configured, 'tiny');
        assert.equal(previous, undefined);
        previous = 'small'; configured = undefined;
        await migrate(context);
        assert.equal(configured, 'small');
        assert.equal(previous, undefined);
        configured = 'tiny';
    });

    for (const [label, scheme, ui, host, error] of [
        ['local file profile', 'file', 1, 1], ['local desktop profile', 'vscode-userdata', 1, 1],
        ['remote workspace host', 'file', 1, 2, /remote host/], ['web client', 'file', 2, 1, /desktop app/],
        ['virtual storage', 'memfs', 1, 1, /filesystem directory/],
    ]) {
        await t.test(label, async t => {
            const { controller, states } = await fixture(t, scheme, host);
            vscode.env.uiKind = ui;
            errors.length = captures.length = models.length = 0;
            const doc = 'file:///private.md';
            await controller.handle(doc, 'start', undefined, 'invalid');
            assert.deepEqual(captures, []);
            await controller.handle(doc, 'start', undefined, 'both');
            if (error) {
                assert.match(errors[0], error);
                assert.deepEqual(captures, []);
                return;
            }
            assert.deepEqual(errors, []);
            assert.deepEqual(captures, ['both']);
            assert.equal(states.at(-1).session.source, 'both');
            assert.deepEqual(models, ['tiny']);
            await controller.handle(doc, 'stop');
            assert.equal(states.at(-1).phase, 'idle');
            configured = 'medium';
            await controller.manageConfiguredModel('download');
            assert.equal(models.at(-1), 'medium');
            configured = 'tiny';
        });
    }

    await t.test('shows the recording confirmation notice by default and respects security.showRecordingNotice', async t => {
        const { controller, states } = await fixture(t);
        t.after(() => { showRecordingNotice = true; confirmChoice = 'Start Recording'; });
        const doc = 'file:///notice-check.md';

        // Default (showRecordingNotice = true): cancelling the notice aborts before starting capture.
        warnings.length = captures.length = 0;
        showRecordingNotice = true;
        confirmChoice = undefined;
        await controller.handle(doc, 'start', undefined, 'mic');
        assert.equal(warnings.length, 1);
        assert.equal(warnings[0].options?.modal, true);
        assert.match(warnings[0].msg, /Notify participants/i);
        assert.deepEqual(captures, []);
        assert.equal(states.at(-1).phase, 'idle');

        // Confirming starts recording as expected.
        confirmChoice = 'Start Recording';
        await controller.handle(doc, 'start', undefined, 'mic');
        assert.equal(warnings.length, 2);
        assert.deepEqual(captures, ['mic']);
        await controller.handle(doc, 'stop');

        // Disabling security.showRecordingNotice skips the prompt.
        warnings.length = captures.length = 0;
        showRecordingNotice = false;
        await controller.handle(doc, 'start', undefined, 'system');
        assert.equal(warnings.length, 0);
        assert.deepEqual(captures, ['system']);
        await controller.handle(doc, 'stop');
    });

    await t.test('the recording document keeps its tab decoration while other editors are open', async t => {
        const { controller, decorations } = await fixture(t);
        const doc = 'file:///workspace/meeting.md';
        const uri = vscode.Uri.parse(doc);
        const other = vscode.Uri.parse('file:///workspace/other.md');
        const updates = [];
        decorations.onDidChangeFileDecorations(changed => {
            updates.push([changed.toString(), decorations.provideFileDecoration(changed)?.badge]);
        });
        await controller.handle(doc, 'start', undefined, 'mic');
        assert.equal(decorations.provideFileDecoration(uri)?.badge, '🔴');
        assert.equal(decorations.provideFileDecoration(uri)?.tooltip, 'Recording');
        assert.equal(decorations.provideFileDecoration(other), undefined);
        assert.match(statusItems.at(-1).text, /Recording 0:00 · meeting\.md/);
        await controller.handle(other.toString(), 'load');
        assert.deepEqual(updates, [[doc, '🔴']]);
        await controller.handle(doc, 'pause');
        assert.equal(decorations.provideFileDecoration(uri)?.badge, 'Ⅱ');
        assert.equal(decorations.provideFileDecoration(uri)?.tooltip, 'Paused');
        await controller.handle(doc, 'resume');
        assert.equal(decorations.provideFileDecoration(uri)?.badge, '🔴');
        await controller.handle(doc, 'stop');
        assert.equal(decorations.provideFileDecoration(uri), undefined);
        assert.deepEqual(updates.at(-1), [doc, undefined]);
        assert.ok(updates.every(([changed]) => changed === doc));
    });

    await t.test('history discards only the identified document record and keeps the current selection when possible', async t => {
        const { controller, states, root, decorations } = await fixture(t);
        const doc = 'file:///notes.md';
        const store = new SessionStore(path.join(root, 'transcription'));
        const a = draft(doc), b = draft(doc), other = draft('file:///other.md');
        await Promise.all([a, b, other].map(s => store.write(s)));
        await controller.handle(doc, 'open', a.id);
        await controller.handle(doc, 'discard', other.id, undefined, 1);
        assert.deepEqual((await store.history(other.document)).map(s => s.id), [other.id]);
        await Promise.all([controller.handle(doc, 'discard', b.id, undefined, 2),
            controller.handle(doc, 'history', undefined, undefined, 4)]);
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).session.id, a.id);
        assert.deepEqual(states.find(m => m.requestId === 2).items.map(s => s.id), [a.id]);
        assert.deepEqual(states.find(m => m.requestId === 4).items.map(s => s.id), [a.id]);
        await controller.handle(doc, 'discard', a.id, undefined, 3);
        assert.equal(states.at(-1).session, undefined);
        assert.deepEqual(states.find(m => m.requestId === 3).items, []);

        // Discarding the currently shown recording returns to the empty state instead of auto-opening another recording.
        const keep = draft(doc), shown = draft(doc);
        shown.created += 1;
        await Promise.all([keep, shown].map(s => store.write(s)));
        await controller.handle(doc, 'open', shown.id);
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).session?.id, shown.id);
        await controller.handle(doc, 'discard', shown.id, undefined, 5);
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).session, undefined);
        assert.deepEqual(states.find(m => m.requestId === 5).items.map(s => s.id), [keep.id]);

        // Panel-header discard (without requestId) does not emit a redundant transcriptionHistory payload.
        const historyCountBefore = states.filter(m => m.type === 'transcriptionHistory').length;
        await controller.handle(doc, 'open', keep.id);
        await controller.handle(doc, 'discard', keep.id);
        assert.equal(states.filter(m => m.type === 'transcriptionHistory').length, historyCountBefore);
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).session, undefined);
    });

    await t.test('disconnecting while recording notice is open cancels start and blocks concurrent model ops', async t => {
        const { controller } = await fixture(t);
        const doc = 'file:///closing-tab.md';
        const originalWarn = vscode.window.showWarningMessage;
        let resolvePrompt;
        vscode.window.showWarningMessage = () => new Promise(resolve => { resolvePrompt = resolve; });
        t.after(() => { vscode.window.showWarningMessage = originalWarn; showRecordingNotice = true; });
        showRecordingNotice = true;
        captures.length = errors.length = 0;

        const starting = controller.handle(doc, 'start', undefined, 'mic');
        await new Promise(resolve => setImmediate(resolve));
        // Concurrent model management must be rejected while confirmation is pending.
        await controller.manageConfiguredModel('download');
        assert.match(errors.at(-1), /Finish the current recording or download first/);
        // Closing the tab before confirming must prevent capture from starting.
        controller.disconnect(doc);
        resolvePrompt('Start Recording');
        await starting;
        assert.deepEqual(captures, []);
    });

    await t.test('a synchronous resume failure cleans up active state so subsequent recordings can start', async t => {
        const { controller } = await fixture(t);
        const doc = 'file:///resume-failure.md';
        showRecordingNotice = false;
        t.after(() => { showRecordingNotice = true; });
        const origResume = Recording.prototype.resume;
        let failOnce = true;
        Recording.prototype.resume = function () {
            if (failOnce) {
                failOnce = false;
                throw new Error('spawn failed');
            }
            return origResume.call(this);
        };
        t.after(() => { Recording.prototype.resume = origResume; });
        errors.length = 0;
        await controller.handle(doc, 'start', undefined, 'mic');
        assert.match(errors.at(-1), /spawn failed/);

        // Subsequent start must succeed instead of failing with "Another recording or download is in progress."
        errors.length = 0;
        await controller.handle(doc, 'start', undefined, 'mic');
        assert.deepEqual(errors, []);
        await controller.handle(doc, 'stop');
    });

    await t.test('auto-saves completed recordings to transcripts/<doc>/YYYYMMDD-HHmmss.md as the workspace source of truth', async t => {
        const wsRoot = await temp(t);
        const otherWsRoot = await temp(t);
        const docsDir = path.join(wsRoot, 'docs');
        await fs.mkdir(docsDir, { recursive: true });
        const notesFs = path.join(wsRoot, 'notes.md');
        const otherFs = path.join(docsDir, 'other.md');
        const outsideFs = path.join(otherWsRoot, 'secret.md');
        await Promise.all([
            fs.writeFile(notesFs, '# Notes\n'),
            fs.writeFile(otherFs, '# Other\n'),
            fs.writeFile(outsideFs, '# Secret\n'),
        ]);

        const prevFolders = workspaceFolders;
        workspaceFolders = [{ uri: fileUri(wsRoot) }, { uri: fileUri(otherWsRoot) }];
        t.after(() => { workspaceFolders = prevFolders; autoSave = true; configuredDir = 'transcripts/${documentName}'; });

        const { controller, states, root, decorations } = await fixture(t);
        const store = new SessionStore(path.join(root, 'transcription'));
        const notesDoc = fileUri(notesFs).toString();
        const otherDoc = fileUri(otherFs).toString();
        const outsideDoc = fileUri(outsideFs).toString();

        // Recording with no speech creates no transcripts folder and leaves no stale draft.
        await controller.handle(notesDoc, 'start', undefined, 'mic');
        await controller.handle(notesDoc, 'stop');
        await assert.rejects(fs.stat(path.join(wsRoot, 'transcripts')), { code: 'ENOENT' });
        assert.deepEqual(await store.history(notesDoc, fileUri(wsRoot).toString()), []);

        // Recording with speech auto-saves to transcripts/<doc>/YYYYMMDD-HHmmss.md and removes the temporary draft.
        await controller.handle(notesDoc, 'start', undefined, 'both');
        const liveSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        applyResult(liveSession, { sessionId: liveSession.id, source: 'mic', startMs: 0, endMs: 4000, final: true, text: 'Hello notes' });
        applyResult(liveSession, { sessionId: liveSession.id, source: 'system', startMs: 4000, endMs: 8000, final: true, text: 'Reply line' });
        liveSession.elapsedMs = 8000;
        await controller.handle(notesDoc, 'stop');

        const notesTranscriptDir = path.join(wsRoot, 'transcripts', 'notes');
        const savedNames = await fs.readdir(notesTranscriptDir);
        assert.equal(savedNames.length, 1);
        assert.match(savedNames[0], /^\d{8}-\d{6}\.md$/);
        assert.deepEqual(await store.history(notesDoc, fileUri(wsRoot).toString()), [], 'Temporary draft is removed after workspace save');

        // Another document in the same project and a document in a separate workspace.
        const otherSession = {
            ...draft(otherDoc),
            created: liveSession.created - 5000,
            elapsedMs: 3000,
            completed: true,
            documentPath: 'docs/other.md',
            entries: [{ sessionId: '', startMs: 0, endMs: 3000, final: true, text: 'Other project speech' }],
        };
        otherSession.entries[0].sessionId = otherSession.id;
        const otherSaved = await saveWorkspaceTranscript(otherSession, otherFs, 'docs/other.md');
        assert.equal(path.dirname(otherSaved), path.join(docsDir, 'transcripts', 'other'));

        const outsideSession = {
            ...draft(outsideDoc),
            created: liveSession.created - 10000,
            elapsedMs: 2000,
            completed: true,
            entries: [{ sessionId: '', startMs: 0, endMs: 2000, final: true, text: 'Outside workspace' }],
        };
        outsideSession.entries[0].sessionId = outsideSession.id;
        await saveWorkspaceTranscript(outsideSession, outsideFs, 'secret.md');

        // Hybrid history returns this document first, then other project documents, excluding other workspaces.
        await controller.handle(notesDoc, 'history', undefined, undefined, 10);
        const historyReply = states.find(m => m.requestId === 10);
        assert.deepEqual(historyReply.items.map(item => [item.id, item.scope, item.documentLabel]), [
            [liveSession.id, 'document', 'notes.md'],
            [otherSession.id, 'project', 'docs/other.md'],
        ]);

        // Opening another document in the project loads nothing by default if it has no own recordings,
        // but can still open project recordings from history (e.g. after renaming a file).
        const renamedFs = path.join(wsRoot, 'renamed.md');
        await fs.writeFile(renamedFs, '# Renamed\n');
        const renamedDoc = fileUri(renamedFs).toString();
        await controller.handle(renamedDoc, 'load');
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).session, undefined);
        await controller.handle(renamedDoc, 'open', liveSession.id);
        const opened = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        assert.equal(opened.id, liveSession.id);
        assert.deepEqual(opened.entries.map(e => [e.source, e.text]), [['mic', 'Hello notes'], ['system', 'Reply line']]);

        // Discard cannot remove recordings from another workspace.
        await controller.handle(notesDoc, 'discard', outsideSession.id, undefined, 11);
        assert.ok((await fs.readdir(path.join(otherWsRoot, 'transcripts', 'secret'))).length === 1);

        // Discarding removes the workspace transcript file and cleans up empty transcript folders.
        await controller.handle(notesDoc, 'discard', otherSession.id, undefined, 12);
        await assert.rejects(fs.stat(otherSaved), { code: 'ENOENT' });
        await assert.rejects(fs.stat(path.join(docsDir, 'transcripts')), { code: 'ENOENT' });
        assert.deepEqual(states.find(m => m.requestId === 12).items.map(item => item.id), [liveSession.id]);

        // With autoSave disabled, completed recordings stay in project-scoped extension storage only.
        autoSave = false;
        await controller.handle(otherDoc, 'start', undefined, 'mic');
        const draftOnly = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        applyResult(draftOnly, { sessionId: draftOnly.id, startMs: 0, endMs: 2000, final: true, text: 'Draft only' });
        draftOnly.elapsedMs = 2000;
        await controller.handle(otherDoc, 'stop');
        await assert.rejects(fs.stat(path.join(docsDir, 'transcripts')), { code: 'ENOENT' });
        await controller.handle(notesDoc, 'history', undefined, undefined, 13);
        assert.deepEqual(states.find(m => m.requestId === 13).items.map(item => [item.id, item.scope]), [
            [liveSession.id, 'document'],
            [draftOnly.id, 'project'],
        ]);
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).autoSave, false);

        // Custom transcription.directory (including ${workspaceFolder}) saves and scans from the configured path.
        autoSave = true;
        configuredDir = '${workspaceFolder}/audio-logs/${documentName}';
        await controller.handle(otherDoc, 'start', undefined, 'mic');
        const customSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        applyResult(customSession, { sessionId: customSession.id, source: 'mic', startMs: 0, endMs: 3000, final: true, text: 'Custom dir speech' });
        customSession.elapsedMs = 3000;
        await controller.handle(otherDoc, 'stop');
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).autoSave, true);
        const customFiles = await fs.readdir(path.join(wsRoot, 'audio-logs', 'other'));
        assert.equal(customFiles.length, 1);
        await controller.handle(otherDoc, 'history', undefined, undefined, 14);
        assert.equal(states.find(m => m.requestId === 14).items[0].id, customSession.id);
        assert.equal(states.find(m => m.requestId === 14).items[0].scope, 'document');

        // Discarding while paused abandons the recording without saving a workspace transcript or draft.
        await controller.handle(notesDoc, 'start', undefined, 'mic');
        const pausedSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        applyResult(pausedSession, { sessionId: pausedSession.id, source: 'mic', startMs: 0, endMs: 2000, final: true, text: 'Throwaway speech' });
        pausedSession.elapsedMs = 2000;
        await controller.handle(notesDoc, 'pause');
        await controller.handle(notesDoc, 'discard', pausedSession.id);
        const afterPausedDiscard = states.filter(m => m.type === 'transcriptionState').at(-1);
        assert.equal(afterPausedDiscard.phase, 'idle');
        assert.equal(afterPausedDiscard.session, undefined);
        assert.equal(decorations.provideFileDecoration(vscode.Uri.parse(notesDoc)), undefined);
        await assert.rejects(fs.stat(path.join(wsRoot, 'audio-logs', 'notes')), { code: 'ENOENT' });
        assert.equal((await store.history(notesDoc, fileUri(wsRoot).toString())).some(s => s.id === pausedSession.id), false);
    });

    await t.test('respects manulDown.dateFormat for auto-saved and manually exported transcript filenames', async t => {
        const wsRoot = await temp(t);
        const notesFs = path.join(wsRoot, 'notes.md');
        await fs.writeFile(notesFs, '# Notes\n');
        const prevFolders = workspaceFolders;
        workspaceFolders = [{ uri: fileUri(wsRoot) }];
        t.after(() => {
            workspaceFolders = prevFolders;
            autoSave = true;
            configuredDir = 'transcripts/${documentName}';
            configuredDateFormat = 'YYYYMMDD';
            saveDialogResult = undefined;
            saveDialogs.length = 0;
        });

        const { controller, states } = await fixture(t);
        const notesDoc = fileUri(notesFs).toString();
        const sampleTime = new Date(2026, 0, 5, 9, 8, 7).getTime(); // 2026-01-05 09:08:07 local

        configuredDateFormat = 'DDMMYYYY';
        await controller.handle(notesDoc, 'start', undefined, 'mic');
        const ddSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        ddSession.created = sampleTime;
        applyResult(ddSession, { sessionId: ddSession.id, source: 'mic', startMs: 0, endMs: 2000, final: true, text: 'DDMMYYYY entry' });
        ddSession.elapsedMs = 2000;
        await controller.handle(notesDoc, 'stop');

        const savedNames = await fs.readdir(path.join(wsRoot, 'transcripts', 'notes'));
        assert.deepEqual(savedNames, ['05012026-090807.md']);

        // Manual export suggests a filename matching the configured dateFormat.
        configuredDateFormat = 'MMDDYYYY';
        saveDialogs.length = 0;
        saveDialogResult = undefined;
        await controller.handle(notesDoc, 'save', ddSession.id);
        assert.equal(saveDialogs.length, 1);
        assert.equal(
            path.basename(saveDialogs[0].defaultUri.fsPath),
            `notes-01052026-090807-${ddSession.id.slice(0, 8)}.md`
        );
    });

    await t.test('shows a modal reminder after configured recording duration, supports stop/continue/disable and guards stale dialogs', async t => {
        const { controller, states } = await fixture(t);
        const doc = 'file:///workspace/long-meeting.md';
        const originalWarn = vscode.window.showWarningMessage;
        let nextReminderResolver;
        const reminderPrompts = [];
        vscode.window.showWarningMessage = (msg, options, ...items) => {
            reminderPrompts.push({ msg, options, items });
            return new Promise(resolve => { nextReminderResolver = resolve; });
        };
        t.after(() => {
            vscode.window.showWarningMessage = originalWarn;
            showRecordingNotice = true;
            reminderMinutes = 120;
        });
        showRecordingNotice = false;
        reminderMinutes = 120;

        await controller.handle(doc, 'start', undefined, 'mic');
        const liveSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;

        // Just under 120 minutes: no reminder yet.
        liveSession.elapsedMs = 120 * 60_000 - 1000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 0);

        // Reaching 120 minutes triggers a modal warning with Stop and Continue buttons.
        liveSession.elapsedMs = 120 * 60_000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 1);
        assert.equal(reminderPrompts[0].options?.modal, true);
        assert.match(reminderPrompts[0].msg, /2 hours/);
        assert.match(reminderPrompts[0].options?.detail, /long-meeting\.md/);
        assert.match(reminderPrompts[0].options?.detail, /manulDown\.transcription\.reminderMinutes/);
        assert.deepEqual(reminderPrompts[0].items, [
            { title: 'Stop Recording' },
            { title: 'Continue Recording', isCloseAffordance: true },
        ]);

        // Repeated status ticks while the modal is open must not open duplicate modals.
        liveSession.elapsedMs = 120 * 60_000 + 5000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 1);

        // Choosing Continue Recording keeps recording active and schedules the next reminder after another full interval.
        nextReminderResolver(reminderPrompts[0].items[1]);
        await settle();
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).phase, 'recording');

        liveSession.elapsedMs = 240 * 60_000 + 4000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 1);

        liveSession.elapsedMs = 240 * 60_000 + 5000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 2);
        assert.match(reminderPrompts[1].msg, /4 hours/);

        // Choosing Stop Recording stops the active recording.
        nextReminderResolver(reminderPrompts[1].items[0]);
        for (let i = 0; i < 50 && states.filter(m => m.type === 'transcriptionState').at(-1).phase !== 'idle'; i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).phase, 'idle');

        // Setting reminderMinutes to 0 disables reminders completely.
        reminderPrompts.length = 0;
        reminderMinutes = 0;
        await controller.handle(doc, 'start', undefined, 'mic');
        const disabledSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        disabledSession.elapsedMs = 300 * 60_000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 0);
        await controller.handle(doc, 'stop');

        // Custom duration works and paused recordings do not trigger a reminder.
        reminderMinutes = 90;
        await controller.handle(doc, 'start', undefined, 'mic');
        const pausedSession = states.filter(m => m.type === 'transcriptionState').at(-1).session;
        await controller.handle(doc, 'pause');
        pausedSession.elapsedMs = 90 * 60_000;
        controller.refreshStatus();
        assert.equal(reminderPrompts.length, 0);
        await controller.handle(doc, 'resume');
        assert.equal(reminderPrompts.length, 1);
        assert.match(reminderPrompts[0].msg, /1 hour 30 minutes/);

        // A stale reminder from a stopped recording must never stop a newly started recording.
        const staleResolver = nextReminderResolver;
        const staleStopButton = reminderPrompts[0].items[0];
        await controller.handle(doc, 'stop');
        await controller.handle(doc, 'start', undefined, 'mic');
        staleResolver(staleStopButton);
        await settle();
        await settle();
        assert.equal(states.filter(m => m.type === 'transcriptionState').at(-1).phase, 'recording');
        await controller.handle(doc, 'stop');
    });
});

test('workspace transcript files round-trip metadata, handle filename collisions and ignore unrelated or symlinked files', async t => {
    const wsRoot = await temp(t);
    const docFs = path.join(wsRoot, 'meeting.md');
    await fs.writeFile(docFs, '# Meeting\n');

    const created = Date.UTC(2026, 10, 25, 12, 34, 56);
    const session = {
        ...draft('file://' + docFs),
        created,
        source: 'both',
        model: 'small',
        elapsedMs: 125000,
        completed: true,
        entries: [
            { sessionId: '', startMs: 0, endMs: 4000, final: true, source: 'mic', text: 'Line one\ncontinued' },
            { sessionId: '', startMs: 65000, endMs: 125000, final: true, source: 'system', text: 'Second line' },
        ],
    };
    session.entries.forEach(entry => { entry.sessionId = session.id; });

    const firstFile = await saveWorkspaceTranscript(session, docFs, 'meeting.md');
    const secondSession = { ...session, id: randomUUID() };
    secondSession.entries = session.entries.map(entry => ({ ...entry, sessionId: secondSession.id }));
    const secondFile = await saveWorkspaceTranscript(secondSession, docFs, 'meeting.md');
    const stamp = formatTranscriptTimestamp(created);
    assert.equal(firstFile, path.join(wsRoot, 'transcripts', 'meeting', `${stamp}.md`));
    assert.equal(secondFile, path.join(wsRoot, 'transcripts', 'meeting', `${stamp}-2.md`));

    // Transcripts saved under different dateFormat settings coexist and scan in chronological order.
    const ddmmyyyySession = { ...session, id: randomUUID(), created: created + 1000 };
    ddmmyyyySession.entries = session.entries.map(entry => ({ ...entry, sessionId: ddmmyyyySession.id }));
    const ddmmyyyyFile = await saveWorkspaceTranscript(ddmmyyyySession, docFs, {
        documentLabel: 'meeting.md',
        dateFormat: 'DDMMYYYY',
    });
    assert.equal(
        path.basename(ddmmyyyyFile),
        `${formatTranscriptTimestamp(ddmmyyyySession.created, 'DDMMYYYY')}.md`
    );

    // Unrelated markdown in transcripts/ and inside node_modules/ must be ignored.
    const unrelated = path.join(wsRoot, 'transcripts', 'meeting', 'notes.md');
    await fs.writeFile(unrelated, '# Ordinary notes\n');
    const nmTranscript = path.join(wsRoot, 'node_modules', 'pkg', 'transcripts', 'x');
    await fs.mkdir(nmTranscript, { recursive: true });
    await fs.writeFile(path.join(nmTranscript, `${stamp}.md`), formatTranscriptRecord(session, 'x.md'));

    // Symlinked transcript file pointing outside the workspace must be ignored.
    const outsideDir = await temp(t);
    const outsideFile = path.join(outsideDir, 'leak.md');
    await fs.writeFile(outsideFile, formatTranscriptRecord({ ...session, id: randomUUID() }, 'leak.md'));
    await fs.symlink(outsideFile, path.join(wsRoot, 'transcripts', 'meeting', 'symlink.md'));

    const scanned = await scanWorkspaceTranscripts(wsRoot);
    assert.deepEqual(new Set(scanned.map(s => s.id)), new Set([session.id, secondSession.id, ddmmyyyySession.id]));
    assert.equal(scanned[0].id, ddmmyyyySession.id);
    const restored = parseTranscriptRecord(await fs.readFile(firstFile, 'utf8'), firstFile);
    assert.equal(restored.id, session.id);
    assert.equal(restored.documentPath, 'meeting.md');
    assert.equal(restored.source, 'both');
    assert.equal(restored.model, 'small');
    assert.equal(restored.elapsedMs, 125000);
    assert.deepEqual(restored.entries.map(e => [e.startMs, e.source, e.text]), [
        [0, 'mic', 'Line one\ncontinued'],
        [65000, 'system', 'Second line'],
    ]);

    // Unrelated markdown cannot be deleted via discardWorkspaceTranscript.
    assert.equal(await discardWorkspaceTranscript(unrelated, wsRoot), false);
    assert.ok(await fs.stat(unrelated));
    assert.equal(await discardWorkspaceTranscript(firstFile, wsRoot), true);
    await assert.rejects(fs.stat(firstFile), { code: 'ENOENT' });

    // Dot-prefixed configured directory (.transcripts/${documentName}) is still discovered while .git/ stays skipped.
    const dotSession = { ...session, id: randomUUID() };
    dotSession.entries = session.entries.map(entry => ({ ...entry, sessionId: dotSession.id }));
    await saveWorkspaceTranscript(dotSession, docFs, {
        documentLabel: 'meeting.md',
        directorySetting: '.transcripts/${documentName}',
        workspaceFsPath: wsRoot,
    });
    const gitTranscript = path.join(wsRoot, '.git', '.transcripts', 'x');
    await fs.mkdir(gitTranscript, { recursive: true });
    await fs.writeFile(path.join(gitTranscript, `${stamp}.md`), formatTranscriptRecord({ ...session, id: randomUUID() }, 'x.md'));
    const dotScanned = await scanWorkspaceTranscripts(wsRoot, {
        directorySetting: '.transcripts/${documentName}',
        workspaceFsPath: wsRoot,
    });
    assert.ok(dotScanned.some(s => s.id === dotSession.id));
    assert.equal(dotScanned.some(s => s.documentPath === 'x.md'), false);

    // Fixed directory configured via ${workspaceFolder} must not traverse intermediate symlinks outside wsRoot.
    if (process.platform !== 'win32') {
        const outsideFixedRoot = await temp(t);
        const outsideNested = path.join(outsideFixedRoot, 'sub', 'meeting');
        await fs.mkdir(outsideNested, { recursive: true });
        const escapedSession = { ...session, id: randomUUID() };
        await fs.writeFile(
            path.join(outsideNested, `${stamp}.md`),
            formatTranscriptRecord(escapedSession, 'escaped.md')
        );
        await fs.symlink(outsideFixedRoot, path.join(wsRoot, 'linked-audio'));
        const symlinkScanned = await scanWorkspaceTranscripts(wsRoot, {
            directorySetting: '${workspaceFolder}/linked-audio/sub/${documentName}',
            workspaceFsPath: wsRoot,
        });
        assert.equal(symlinkScanned.some(s => s.id === escapedSession.id), false);
    }

    // Corrupt JSON draft in SessionStore is skipped instead of breaking history().
    const storeRoot = await temp(t);
    const store = new SessionStore(storeRoot);
    const valid = draft('file:///ok.md');
    await store.write(valid);
    await fs.writeFile(path.join(store.directory('file:///ok.md'), `${randomUUID()}.json`), '{corrupt');
    const loaded = await store.history('file:///ok.md');
    assert.deepEqual(loaded.map(s => s.id), [valid.id]);
});

test('the macOS recognizer asks for the GPU (Metal), falls back to the CPU, and a recognizer built before that is not reused', async t => {
    const cpp = await fs.readFile(path.join(__dirname, '../native/transcription/recognize.cpp'), 'utf8');
    const source = await fs.readFile(path.join(__dirname, '../src/transcription/Assets.ts'), 'utf8');
    // The first attempt uses the GPU; only a failed start is retried without it (a machine with no usable Metal).
    const first = cpp.indexOf('whisper_init_from_file_with_params');
    const retry = cpp.indexOf('whisper_init_from_file_with_params', first + 1);
    assert.ok(first > 0 && retry > first, 'the context is created twice: once with the GPU, once as a retry');
    assert.match(cpp.slice(0, first), /options\.use_gpu = true;/);
    assert.match(cpp.slice(first, retry + 40), /if \(!context\)\s*\{[^}]*?options\.use_gpu = false;\s*context = whisper_init_from_file_with_params/);
    assert.equal(cpp.split('use_gpu = true').length - 1, 1);

    // The folder of a recognizer built with the old setting must not be taken for the new one.
    const release = /const release = '([^']+)'/.exec(source)[1];
    const root = await temp(t);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const arch = Object.getOwnPropertyDescriptor(process, 'arch');
    const place = async version => {
        const dir = path.join(root, 'runtime', `${release}-${version}-darwin-arm64`);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'recognize'), '');
        await fs.writeFile(path.join(dir, 'capture'), '');
        return dir;
    };
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    try {
        const assets = new Assets(root, '');
        const aborted = AbortSignal.abort();
        // The runtime requires a valid SHA-256 manifest, and older captureVersion folders must not be reused.
        for (const old of [1, 2, 3, 4]) {
            const oldDir = await place(old);
            await writeRuntimeManifest(oldDir);
        }
        // Nothing but old folders: it has to prepare a new one (here the attempt is cancelled before any download).
        await assert.rejects(assets.runtime(aborted, () => {}));
        const current = await place(5);
        await writeRuntimeManifest(current);
        const found = await assets.runtime(new AbortController().signal, () => {});
        assert.equal(found.executable, path.join(current, 'recognize'));
        assert.equal(found.capture, path.join(current, 'capture'));
    } finally {
        Object.defineProperty(process, 'platform', platform);
        Object.defineProperty(process, 'arch', arch);
    }
});

test('WebviewMessageRouter forwards numeric transcription requestId values untouched', async () => {
    const Module = require('node:module');
    const origLoad = Module._load;
    const mockVscode = {
        Uri: { file: p => ({ fsPath: p, path: p, scheme: 'file', toString: () => `file://${p}` }) },
    };
    let routeWebviewMessage;
    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') return mockVscode;
        return origLoad.apply(this, arguments);
    };
    try {
        ({ routeWebviewMessage } = require('../out/editor/WebviewMessageRouter'));
    } finally {
        Module._load = origLoad;
    }

    const calls = [];
    const ctx = {
        vscodeApi: mockVscode,
        document: { uri: mockVscode.Uri.file('/workspace/notes.md') },
        documentKey: 'file:///workspace/notes.md',
        webviewPanel: { active: true, webview: { postMessage() {} } },
        isEditorDisposed: () => false,
        isCurrentPanel: () => true,
        isActiveCurrentEditor: () => true,
        getTranscriptionController: () => ({
            handle: async (...args) => { calls.push(args); },
        }),
    };

    await routeWebviewMessage(
        { type: 'transcription', action: 'history', requestId: 7 },
        ctx
    );
    await routeWebviewMessage(
        { type: 'transcription', action: 'discard', id: 'rec-1', requestId: 8 },
        ctx
    );

    assert.deepEqual(calls, [
        ['file:///workspace/notes.md', 'history', undefined, undefined, 7],
        ['file:///workspace/notes.md', 'discard', 'rec-1', undefined, 8],
    ]);
});

test('whisper-cli is given an output name other than "-" so that it prints the text on stdout (Windows and Linux)', () => {
    // whisper.cpp's cli.cpp names the output after the input, and the input is "-" (stdin), so without `-of` the output name is "-" too, which
    // means stdout and switches the per-segment printing off: the run ends with exit code 0 and prints nothing, and every recording came back empty.
    for (const platform of ['win32', 'linux']) {
        const args = recognizerArgs('model.bin', platform);
        const at = args.indexOf('-of');
        assert.notEqual(at, -1, platform + ': -of is given');
        assert.notEqual(args[at + 1], '-', platform + ': the output name is not stdout');
        assert.equal(args[at + 1], platform === 'win32' ? 'NUL' : '/dev/null');
        assert.equal(args[args.length - 1], '-', platform + ': the audio still comes from stdin');
        assert.equal(args[at + 1].startsWith('-'), false, platform + ': the output name is not read as an option');
        // Nothing may ask for an output file: with `-of` only a name is set, and the files are written by --output-txt and the like.
        assert.equal(args.some(arg => /^(-otxt|-ovtt|-osrt|-owts|-ocsv|-oj|-ojf|-olrc|-ls|--output-.*)$/.test(arg)), false, platform + ': no output file is requested');
        assert.deepEqual(args.slice(0, 2), ['-m', 'model.bin']);
    }
    // macOS runs the bundled recognizer, which takes the model path only.
    assert.deepEqual(recognizerArgs('model.bin', 'darwin'), ['model.bin']);
});
