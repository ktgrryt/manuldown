import { TranscriptMenu } from './TranscriptMenu.js';

const sourceLabels = { mic: 'Mic', system: 'System', both: 'Mixed audio', unknown: 'Unknown input' };

function timeLabel(ms = 0) {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export class TranscriptPanel {
    constructor(vscode, setTranscriptVisible, insert, reveal) {
        this.vscode = vscode;
        this.setTranscriptVisible = setTranscriptVisible;
        this.insert = insert;
        this.reveal = reveal;
        this.panel = document.getElementById('transcript-panel');
        this.list = document.getElementById('transcript-entries');
        this.status = document.getElementById('transcript-status');
        this.microphone = document.querySelector('.toolbar > [data-command="transcribe"]');
        this.toolbarRecording = document.getElementById('toolbar-recording');
        this.toolbarLabel = document.getElementById('toolbar-recording-label');
        this.clock = document.getElementById('transcript-clock');
        this.empty = document.getElementById('transcript-empty');
        this.footer = document.getElementById('transcript-selection');
        this.buttons = Object.fromEntries(Array.from(this.panel.querySelectorAll('button'), button =>
            [button.dataset.transcriptAction, button]));
        this.menu = new TranscriptMenu({
            request: (action, args) => this.request(action, args),
            reveal: () => reveal({ load: false }),
        });
        this.follow = true;
        this.rows = new Map();
        const container = this.panel.parentElement;
        new ResizeObserver(() => {
            container.inert = document.body.dataset.tocVisible !== 'true' || container.clientWidth === 0;
        }).observe(container);
        this.list.addEventListener('change', () => this.selectionControls());
        this.list.addEventListener('scroll', () => {
            if (!this.list.clientHeight) return;
            this.follow = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 18;
            this.buttons.latest.hidden = this.follow;
        });
        this.panel.addEventListener('click', event => {
            const button = event.target.closest('[data-transcript-action]');
            if (button) this.action(button.dataset.transcriptAction);
        });
        this.panel.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            this.action('close');
        });
        this.render({ phase: 'idle' });
    }

    request(action, args) { this.vscode.postMessage({ type: 'transcription', action, id: this.session?.id, ...args }); }

    onToolbarClick() {
        if (this.phase === 'recording' || this.phase === 'paused') {
            this.action('pause');
            this.reveal({ load: false, focus: false });
        } else {
            this.openRecorder();
        }
    }

    openRecorder() {
        const idle = this.phase === 'idle';
        this.reveal({ focus: !idle });
        if (!idle) return;
        const anchor = [...document.querySelectorAll('.toolbar > [data-command="transcribe"], .toolbar-overflow-toggle')]
            .find(button => button.getClientRects().length);
        this.menu.open('sources', anchor);
    }

    show(visible, load = true) {
        this.panel.hidden = !visible;
        document.getElementById('toc-content').hidden = visible;
        document.body.dataset.transcriptVisible = String(visible);
        this.setTranscriptVisible(visible);
        this.vscode.setState({ ...this.vscode.getState(), transcriptView: visible });
        if (visible && load) this.request('load');
    }

    action(action) {
        if (action === 'history' || action === 'start') {
            this.menu.open(action === 'history' ? 'history' : 'sources', this.buttons[action]);
            return;
        }
        if (action === 'close') {
            this.show(false);
            document.getElementById('editor').focus({ preventScroll: true });
            return;
        }
        if (action === 'latest') {
            this.follow = true;
            this.buttons.latest.hidden = true;
            this.list.scrollTop = this.list.scrollHeight;
            this.list.focus({ preventScroll: true });
            return;
        }
        if (action === 'insert' || action === 'copy') {
            const rows = [...this.rows.values()];
            const selected = rows.filter(row => row.check.checked);
            const included = action === 'insert' && !selected.length ? rows : selected;
            const text = included.map(({ entry, source }) =>
                `[${timeLabel(entry.startMs)}] ${sourceLabels[source]}: ${entry.text}`).join('\n\n');
            if (text && action === 'copy') this.vscode.postMessage({ type: 'writeClipboard', text });
            else if (text) this.insert(text);
            return;
        }
        this.request(action === 'pause' && this.phase === 'paused' ? 'resume' : action);
    }

    selectionControls() {
        const count = this.list.querySelectorAll('input:checked').length;
        this.footer.hidden = this.list.hidden;
        this.buttons.copy.hidden = !count;
        this.buttons.insert.textContent = count
            ? `Insert selected (${count})`
            : 'Insert all';
    }

    createRow(source) {
        const item = document.createElement('label');
        item.className = 'transcript-entry';
        item.dataset.source = source;
        const meta = document.createElement('span');
        meta.className = 'transcript-meta';
        const stamp = document.createElement('span');
        stamp.className = 'transcript-stamp';
        meta.append(stamp);
        if (this.session?.source === 'both') {
            const label = document.createElement('span');
            label.className = 'transcript-source';
            label.textContent = sourceLabels[source];
            meta.append(label);
        }
        const check = document.createElement('input');
        check.type = 'checkbox';
        const body = document.createElement('span');
        body.className = 'transcript-text';
        item.append(meta, check, body);
        return { item, check, stamp, body, source };
    }

    updateRows(entries) {
        const previous = this.rows;
        this.rows = new Map();
        for (const entry of entries) {
            const source = entry.source ?? this.session?.source ?? 'unknown';
            const key = `${source}:${entry.startMs}`;
            const row = previous.get(key) ?? this.createRow(source);
            previous.delete(key);
            if (row.entry?.text !== entry.text) row.body.textContent = entry.text;
            if (row.entry?.final !== entry.final) {
                row.stamp.textContent = timeLabel(entry.startMs) + (entry.final ? '' : ' · partial');
                row.item.classList.toggle('partial', !entry.final);
            }
            row.entry = entry;
            this.rows.set(key, row);
        }
        for (const row of previous.values()) row.item.remove();
        let nextItem = this.list.firstElementChild;
        for (const row of this.rows.values()) {
            if (row.item !== nextItem) this.list.insertBefore(row.item, nextItem);
            nextItem = row.item.nextElementSibling;
        }
    }

    render({ phase, busy, session, model }) {
        this.phase = phase;
        if (this.session?.id !== session?.id) {
            this.rows.clear();
            this.list.replaceChildren();
            this.follow = true;
        }
        this.session = session;
        const entries = session?.entries || [];
        this.updateRows(entries);

        // A new recording is being configured. Keep the previous selection in case setup is cancelled.
        const preparing = phase === 'preparing';
        const active = phase !== 'idle';
        const showRecordingControls = ['recording', 'pausing', 'paused'].includes(phase);
        const hasSpeech = !preparing && entries.length > 0;
        const labels = {
            preparing: 'Preparing', starting: 'Opening input',
            recording: 'Recording',
            pausing: 'Pausing', paused: 'Paused',
            stopping: 'Finishing',
            idle: session?.error ? 'Interrupted' :
                session && !session.completed ? 'Recovered draft' : '',
        };
        this.panel.dataset.phase = phase;
        const toolbarLabel = labels[phase] ?? '';
        const statusChanged = this.toolbarLabel.textContent !== toolbarLabel;
        if (statusChanged) {
            this.toolbarLabel.textContent = toolbarLabel;
            this.toolbarRecording.hidden = !toolbarLabel;
            this.status.textContent = toolbarLabel;
            this.status.hidden = !toolbarLabel;
            if (toolbarLabel) {
                this.microphone.dataset.recordingPhase = phase;
                this.microphone.setAttribute('aria-describedby', 'toolbar-recording');
            } else {
                delete this.microphone.dataset.recordingPhase;
                this.microphone.removeAttribute('aria-describedby');
            }
        }
        this.clock.hidden = !showRecordingControls;
        if (active) {
            this.menu.close();
            this.microphone.removeAttribute('aria-haspopup');
            this.microphone.removeAttribute('aria-expanded');
            this.microphone.setAttribute('aria-controls', 'transcript-panel');
        } else {
            this.microphone.setAttribute('aria-haspopup', 'dialog');
            if (!this.microphone.hasAttribute('aria-expanded')) this.microphone.setAttribute('aria-expanded', 'false');
            this.microphone.setAttribute('aria-controls', 'transcript-popup');
        }
        const resume = phase === 'paused';
        const pauseName = resume ? 'Resume' : 'Pause';
        let microphoneTitle = active ? 'Show recording controls' : 'Transcription';
        if (phase === 'recording' || resume) microphoneTitle = `${pauseName} recording`;
        const recordingHint = busy ? 'Transcribing…' : 'Waiting for speech…';
        this.microphone.title = phase === 'recording' && !hasSpeech
            ? `${microphoneTitle} · ${recordingHint}` : microphoneTitle;
        this.microphone.setAttribute('aria-label', microphoneTitle);
        this.tick(session?.elapsedMs);
        this.buttons.history.hidden = active;
        this.buttons.save.hidden = active || !hasSpeech;
        this.buttons.pause.hidden = !showRecordingControls;
        this.buttons.pause.disabled = phase === 'pausing';
        this.buttons.pause.title = pauseName;
        this.buttons.pause.setAttribute('aria-label', pauseName);
        this.buttons.pause.firstElementChild.className = 'md-icon md-icon--' + (resume ? 'play--filled' : 'pause');
        this.buttons.stop.hidden = !active || phase === 'stopping';
        const stopName = preparing ? 'Cancel setup' : 'Stop recording';
        this.buttons.stop.title = stopName;
        this.buttons.stop.setAttribute('aria-label', stopName);
        this.buttons.stop.firstElementChild.className = 'md-icon md-icon--' + (preparing ? 'close' : 'stop--filled');

        const error = document.getElementById('transcript-error');
        error.hidden = preparing || !session?.error;
        if (error.textContent !== (session?.error || '')) error.textContent = session?.error || '';
        this.list.hidden = !hasSpeech;
        this.list.setAttribute('aria-busy', String(Boolean(busy)));
        this.buttons.start.hidden = active || hasSpeech;
        this.buttons.start.title = model ? `Model · ${model}` : '';
        let hint = '';
        if (!active && !hasSpeech) {
            hint = session ? 'No speech captured.'
                : 'Transcribe microphone or system audio on this device.';
        }
        this.empty.hidden = !hint && this.buttons.start.hidden;
        this.empty.firstElementChild.textContent = hint;
        this.selectionControls();
        this.buttons.latest.hidden = !hasSpeech || this.follow;
        if (this.follow && !this.panel.hidden && this.list.clientHeight) this.list.scrollTop = this.list.scrollHeight;
        return statusChanged;
    }

    tick(elapsedMs) {
        if (!this.clock.hidden) this.clock.textContent = timeLabel(elapsedMs);
    }
}
