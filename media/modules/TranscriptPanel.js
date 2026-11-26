import { TranscriptMenu } from './TranscriptMenu.js';

const sourceLabels = { mic: 'Mic', system: 'System', both: 'Mixed audio', unknown: 'Unknown input' };

function timeLabel(ms = 0) {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export class TranscriptPanel {
    constructor(vscode, setTranscriptVisible, reveal) {
        this.vscode = vscode;
        this.setTranscriptVisible = setTranscriptVisible;
        this.reveal = reveal;
        this.panel = document.getElementById('transcript-panel');
        this.header = this.panel.querySelector('.transcript-header');
        this.actions = this.panel.querySelector('.transcript-actions');
        this.overflowToggle = this.panel.querySelector('.transcript-overflow-toggle');
        this.overflowMenu = document.getElementById('transcript-overflow-menu');
        this.list = document.getElementById('transcript-entries');
        this.status = document.getElementById('transcript-status');
        this.microphone = document.querySelector('.toolbar > [data-command="transcribe"]');
        this.clock = document.getElementById('transcript-clock');
        this.empty = document.getElementById('transcript-empty');
        this.footer = document.getElementById('transcript-selection');
        this.buttons = Object.fromEntries(Array.from(this.panel.querySelectorAll('button[data-transcript-action]'), button =>
            [button.dataset.transcriptAction, button]));
        this.headerActions = ['record', 'pause', 'stop', 'save', 'discard', 'history', 'close'];
        this.activeHeaderButtons = [this.buttons.history, this.buttons.close];
        this.overflowButtons = new Map();
        this.setupHeaderOverflow();
        this.menu = new TranscriptMenu({
            request: (action, args) => this.request(action, args),
            reveal: () => reveal({ load: false }),
        });
        this.follow = true;
        this.rows = new Map();
        this.copySeq = 0;
        this.copyRequestId = null;
        this.copyResetTimer = null;
        this.copyTimeoutTimer = null;
        this.selectionKey = null;
        this.selectionAnchor = null;
        this.pointerSelecting = false;
        this.autoSave = false;
        const container = this.panel.parentElement;
        const resizeObserver = new ResizeObserver(() => {
            container.inert = document.body.dataset.tocVisible !== 'true' || container.clientWidth === 0;
            this.updateMicrophoneLabel();
            this.updateHeaderOverflow();
        });
        resizeObserver.observe(container);
        resizeObserver.observe(this.header);
        this.list.addEventListener('mousedown', event => {
            if (!event.target.closest('.transcript-entry')) return;
            if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) {
                event.preventDefault();
                return;
            }
            this.pointerSelecting = true;
        });
        this.list.addEventListener('focusin', event => {
            if (this.pointerSelecting && this.list.contains(event.target)) {
                event.target.blur();
            }
        });
        const finishPointerSelect = () => {
            if (!this.pointerSelecting) return;
            this.pointerSelecting = false;
            if (this.list.contains(document.activeElement)) document.activeElement.blur();
        };
        window.addEventListener('mouseup', finishPointerSelect);
        window.addEventListener('dragend', finishPointerSelect);
        this.list.addEventListener('click', event => this.onEntryClick(event));
        this.list.addEventListener('change', () => this.selectionControls());
        this.list.addEventListener('scroll', () => {
            if (!this.list.clientHeight) return;
            this.follow = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 18;
            this.buttons.latest.hidden = this.follow;
        });
        this.panel.addEventListener('mousedown', event => {
            if (event.target.closest('.transcript-button')) event.preventDefault();
        });
        this.panel.addEventListener('click', event => {
            const button = event.target.closest('[data-transcript-action]');
            if (button) this.action(button.dataset.transcriptAction, event);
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

    isPanelOpen() {
        return !this.panel.hidden && this.panel.parentElement.clientWidth > 0;
    }

    onToolbarClick(event) {
        if (this.isPanelOpen()) {
            this.show(false);
        } else {
            this.reveal({ load: this.phase === 'idle', focus: !event || event.detail === 0 });
        }
    }

    openRecorder() {
        this.reveal({ load: this.phase === 'idle', focus: true });
    }

    setupHeaderOverflow() {
        for (const action of this.headerActions) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'toolbar-overflow-item';
            item.dataset.transcriptOverflowAction = action;
            item.setAttribute('role', 'menuitem');
            item.tabIndex = -1;
            item.hidden = true;
            item.addEventListener('mousedown', event => event.preventDefault());
            item.addEventListener('click', event => {
                event.preventDefault();
                if (item.disabled) return;
                this.closeOverflowMenu();
                this.action(action, event);
            });
            this.overflowMenu.appendChild(item);
            this.overflowButtons.set(action, item);
        }

        this.overflowToggle.addEventListener('mousedown', event => event.preventDefault());
        this.overflowToggle.addEventListener('click', event => {
            event.preventDefault();
            if (this.overflowMenu.hidden) this.openOverflowMenu(event.detail === 0);
            else this.closeOverflowMenu();
        });
        this.overflowToggle.addEventListener('keydown', event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            this.openOverflowMenu(false);
            this.focusOverflowItem(event.key === 'ArrowUp' ? -1 : 0);
        });
        this.overflowMenu.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                this.closeOverflowMenu({ focusToggle: true });
            } else if (event.key === 'Tab') {
                this.closeOverflowMenu({ focusToggle: true });
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const items = this.getEnabledOverflowItems();
                if (!items.length) return;
                const current = items.indexOf(document.activeElement);
                const index = event.key === 'Home' ? 0 : event.key === 'End' ? -1 :
                    (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                this.focusOverflowItem(index, items);
            }
        });
        const dismissOutside = event => {
            if (this.overflowMenu.hidden) return;
            if (!this.overflowMenu.contains(event.target) && !this.overflowToggle.contains(event.target)) {
                this.closeOverflowMenu();
            }
        };
        document.addEventListener('pointerdown', dismissOutside);
        document.addEventListener('focusin', dismissOutside);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || this.overflowMenu.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            this.closeOverflowMenu({ focusToggle: this.overflowMenu.contains(document.activeElement) });
        });
        window.addEventListener('blur', () => this.closeOverflowMenu());
        window.addEventListener('resize', () => this.updateHeaderOverflow());
    }

    getEnabledOverflowItems() {
        return Array.from(this.overflowMenu.children).filter(item =>
            item.tagName === 'BUTTON' && !item.hidden && !item.disabled);
    }

    focusOverflowItem(index, items = this.getEnabledOverflowItems()) {
        const item = items[index < 0 ? items.length - 1 : index];
        item?.focus({ preventScroll: true });
        item?.scrollIntoView({ block: 'nearest' });
    }

    openOverflowMenu(focusFirst = false) {
        if (this.overflowToggle.hidden || this.overflowToggle.disabled) return;
        this.updateOverflowMenuState();
        this.overflowMenu.hidden = false;
        this.overflowToggle.setAttribute('aria-expanded', 'true');
        this.positionOverflowMenu();
        if (focusFirst) this.focusOverflowItem(0);
    }

    closeOverflowMenu({ focusToggle = false } = {}) {
        if (!this.overflowMenu || this.overflowMenu.hidden) return;
        this.overflowMenu.hidden = true;
        this.overflowToggle.setAttribute('aria-expanded', 'false');
        if (focusToggle && !this.overflowToggle.hidden) {
            this.overflowToggle.focus({ preventScroll: true });
        }
    }

    positionOverflowMenu() {
        const anchor = this.overflowToggle.getBoundingClientRect();
        const gap = 4, margin = 8;
        const width = this.overflowMenu.offsetWidth;
        const height = this.overflowMenu.offsetHeight;
        const below = anchor.bottom + gap;
        const above = anchor.top - gap - height;
        const top = below + height > window.innerHeight - margin && above >= margin ? above : below;
        this.overflowMenu.style.left = `${Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin))}px`;
        this.overflowMenu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
    }

    updateOverflowMenuState() {
        const activeSet = new Set(this.activeHeaderButtons);
        for (const action of this.headerActions) {
            const button = this.buttons[action];
            const menuItem = this.overflowButtons.get(action);
            if (!button || !menuItem) continue;
            menuItem.hidden = !activeSet.has(button) || !button.hidden;
            menuItem.disabled = button.disabled;
            menuItem.title = button.title;
            menuItem.textContent = button.getAttribute('aria-label') || button.title;
        }
    }

    updateHeaderOverflow() {
        const buttons = this.activeHeaderButtons || [];
        const activeSet = new Set(buttons);
        if (!this.isPanelOpen() || !this.header.clientWidth) {
            for (const action of this.headerActions) {
                this.buttons[action].hidden = !activeSet.has(this.buttons[action]);
            }
            this.overflowToggle.hidden = true;
            delete this.actions.dataset.overflow;
            this.updateOverflowMenuState();
            this.closeOverflowMenu();
            return;
        }
        const focused = document.activeElement;
        const headerStyle = window.getComputedStyle(this.header);
        const available = this.header.clientWidth -
            (parseFloat(headerStyle.paddingLeft) || 0) - (parseFloat(headerStyle.paddingRight) || 0);
        const gap = parseFloat(window.getComputedStyle(this.actions).columnGap) || 0;
        const buttonWidth = parseFloat(window.getComputedStyle(this.overflowToggle).width) || 28;
        const fullWidth = buttons.length * buttonWidth + Math.max(0, buttons.length - 1) * gap;
        const needsOverflow = buttons.length > 1 && fullWidth > available;
        if (needsOverflow) this.actions.dataset.overflow = 'true';
        else delete this.actions.dataset.overflow;
        this.overflowToggle.hidden = !needsOverflow;

        let count = buttons.length;
        if (needsOverflow) {
            while (count > 0 && count * (buttonWidth + gap) + buttonWidth > available) {
                count--;
            }
        }
        const visibleSet = new Set(buttons.slice(0, count));
        for (const action of this.headerActions) {
            this.buttons[action].hidden = !visibleSet.has(this.buttons[action]);
        }
        this.updateOverflowMenuState();
        if (focused?.hidden && this.actions.contains(focused) && !this.overflowToggle.hidden) {
            this.overflowToggle.focus({ preventScroll: true });
        }
        if (!needsOverflow) this.closeOverflowMenu();
        else if (!this.overflowMenu.hidden) this.positionOverflowMenu();
    }

    show(visible, load = true) {
        this.panel.hidden = !visible;
        if (!visible) {
            this.closeOverflowMenu();
            this.menu.close();
        }
        document.getElementById('toc-content').hidden = visible;
        document.body.dataset.transcriptVisible = String(visible);
        this.setTranscriptVisible(visible);
        this.updateMicrophoneLabel();
        this.updateHeaderOverflow();
        this.vscode.setState({ ...this.vscode.getState(), transcriptView: visible });
        if (visible && load) this.request('load');
    }

    updateMicrophoneLabel() {
        if (!this.phase) return;
        const open = this.isPanelOpen();
        const active = this.phase !== 'idle';
        const label = open ? 'Hide transcription panel' : (active ? 'Show transcription panel' : 'Transcription');
        const hint = this.busy ? 'Transcribing…' : 'Waiting for speech…';
        const hasSpeech = this.phase !== 'preparing' && (this.session?.entries?.length || 0) > 0;
        this.microphone.setAttribute('aria-controls', 'transcript-panel');
        this.microphone.setAttribute('aria-expanded', String(open));
        this.microphone.title = this.phase === 'recording' && !hasSpeech ? `${label} · ${hint}` : label;
        this.microphone.setAttribute('aria-label', label);
    }

    action(action, event) {
        if (action === 'start' || action === 'record') {
            const anchor = action === 'record'
                ? (!this.buttons.record.hidden ? this.buttons.record : this.overflowToggle)
                : this.buttons.start;
            this.menu.open('sources', anchor, { focus: !event || event.detail === 0 });
            return;
        }
        if (action === 'history') {
            const anchor = !this.buttons.history.hidden ? this.buttons.history : this.overflowToggle;
            this.menu.open('history', anchor, { focus: !event || event.detail === 0 });
            return;
        }
        if (action === 'discard') {
            if (!this.session?.id) return;
            const anchor = !this.buttons.discard.hidden ? this.buttons.discard : this.overflowToggle;
            this.menu.open('discard', anchor, { focus: !event || event.detail === 0 });
            return;
        }
        if (action === 'close') {
            this.show(false);
            document.getElementById('editor').focus({ preventScroll: true });
            return;
        }
        if (action === 'latest') {
            const hadButtonFocus = document.activeElement === this.buttons.latest;
            this.follow = true;
            this.buttons.latest.hidden = true;
            this.list.scrollTop = this.list.scrollHeight;
            if (hadButtonFocus) this.list.focus({ preventScroll: true });
            return;
        }
        if (action === 'selectAll' || action === 'clear') {
            const hadButtonFocus = document.activeElement === this.buttons.selectAll ||
                document.activeElement === this.buttons.clear;
            const checked = action === 'selectAll';
            for (const row of this.rows.values()) row.check.checked = checked;
            if (!checked) this.selectionAnchor = null;
            this.selectionControls();
            if (hadButtonFocus) {
                (checked ? this.buttons.copy : this.buttons.selectAll).focus({ preventScroll: true });
            }
            return;
        }
        if (action === 'copy') {
            const selected = [...this.rows.values()].filter(row => row.check.checked);
            const text = selected.map(({ entry, source }) =>
                `[${timeLabel(entry.startMs)}] ${sourceLabels[source]}: ${entry.text}`).join('\n\n');
            if (!text) return;
            const requestId = `transcript-copy-${++this.copySeq}`;
            this.copyRequestId = requestId;
            clearTimeout(this.copyTimeoutTimer);
            this.setCopyState('busy');
            this.copyTimeoutTimer = setTimeout(() => {
                if (this.copyRequestId === requestId) {
                    this.copyRequestId = null;
                    this.setCopyState('error');
                }
            }, 2000);
            this.vscode.postMessage({ type: 'writeClipboard', requestId, text });
            return;
        }
        this.request(action === 'pause' && this.phase === 'paused' ? 'resume' : action);
    }

    setCopyState(state) {
        clearTimeout(this.copyResetTimer);
        this.copyResetTimer = null;
        const button = this.buttons.copy;
        button.dataset.copyState = state;
        const icon = state === 'success' ? 'checkmark' : state === 'error' ? 'close' : state === 'busy' ? 'time' : 'copy';
        button.firstElementChild.className = 'md-icon md-icon--' + icon;
        const count = this.list.querySelectorAll('input:checked').length;
        const label = state === 'success' ? 'Copied!' : state === 'error' ? 'Failed' : state === 'busy' ? 'Copying…' : `Copy (${count})`;
        button.lastElementChild.textContent = label;
        if (state === 'success' || state === 'error') {
            this.copyResetTimer = setTimeout(() => {
                if (this.buttons.copy.dataset.copyState === state) this.setCopyState('idle');
            }, 2000);
        }
    }

    clipboardResult(message) {
        if (!message?.requestId || message.requestId !== this.copyRequestId) return;
        this.copyRequestId = null;
        clearTimeout(this.copyTimeoutTimer);
        this.copyTimeoutTimer = null;
        this.setCopyState(message.success ? 'success' : 'error');
    }

    onEntryClick(event) {
        const item = event.target.closest('.transcript-entry');
        if (!item || !this.list.contains(item)) return;
        const rows = [...this.rows.values()];
        const index = rows.findIndex(row => row.item === item);
        if (index === -1) return;
        const clicked = rows[index];
        const toggleModifier = event.metaKey || event.ctrlKey;
        // Let keyboard Space on the checkbox toggle naturally.
        if (event.target === clicked.check && event.detail === 0 && !event.shiftKey && !toggleModifier) {
            this.selectionAnchor = clicked;
            return;
        }
        event.preventDefault();
        if (this.list.contains(document.activeElement)) document.activeElement.blur();
        const selection = window.getSelection();
        if (!event.shiftKey && !toggleModifier && selection && !selection.isCollapsed &&
            this.list.contains(selection.anchorNode) && selection.toString()) {
            return;
        }
        if (event.shiftKey) {
            const anchorIndex = this.selectionAnchor ? rows.indexOf(this.selectionAnchor) : -1;
            const start = anchorIndex === -1 ? index : Math.min(anchorIndex, index);
            const end = anchorIndex === -1 ? index : Math.max(anchorIndex, index);
            if (anchorIndex === -1) this.selectionAnchor = clicked;
            for (let i = 0; i < rows.length; i++) {
                if (i >= start && i <= end) rows[i].check.checked = true;
                else if (!toggleModifier) rows[i].check.checked = false;
            }
        } else if (toggleModifier) {
            clicked.check.checked = !clicked.check.checked;
            this.selectionAnchor = clicked;
        } else {
            const soleSelected = clicked.check.checked && rows.every(row => row === clicked || !row.check.checked);
            for (const row of rows) row.check.checked = !soleSelected && row === clicked;
            this.selectionAnchor = soleSelected ? null : clicked;
        }
        if (this.list.contains(document.activeElement)) document.activeElement.blur();
        this.selectionControls();
    }

    selectionControls() {
        const selectedKeys = [];
        for (const [key, row] of this.rows) {
            if (row.check.checked) selectedKeys.push(key);
        }
        const count = selectedKeys.length;
        const selectionKey = selectedKeys.join('|');
        this.footer.hidden = this.list.hidden;
        this.buttons.selectAll.hidden = count > 0;
        this.buttons.copy.hidden = !count;
        this.buttons.clear.hidden = !count;
        const changed = selectionKey !== this.selectionKey;
        this.selectionKey = selectionKey;
        if (changed || !count || this.buttons.copy.dataset.copyState === 'idle') {
            this.copyRequestId = null;
            clearTimeout(this.copyTimeoutTimer);
            this.copyTimeoutTimer = null;
            this.setCopyState('idle');
        }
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

    render({ phase, busy, session, model, autoSave }) {
        this.phase = phase;
        this.busy = Boolean(busy);
        if (typeof autoSave === 'boolean') this.autoSave = autoSave;
        if (this.session?.id !== session?.id) {
            this.rows.clear();
            this.list.replaceChildren();
            this.follow = true;
            this.selectionKey = null;
            this.selectionAnchor = null;
            if (this.menu.view === 'discard') this.menu.close();
        }
        this.session = session;
        this.menu.setActiveSession(session?.id || null);
        const entries = session?.entries || [];
        this.updateRows(entries);

        // A new recording is being configured. Keep the previous selection in case setup is cancelled.
        const preparing = phase === 'preparing';
        const active = phase !== 'idle';
        const showRecordingControls = ['recording', 'pausing', 'paused'].includes(phase);
        const hasSpeech = !preparing && entries.length > 0;
        const labels = {
            preparing: 'Preparing', starting: 'Opening input',
            recording: 'REC',
            pausing: 'Pausing', paused: 'Paused',
            stopping: 'Finishing',
            idle: session?.error ? 'Interrupted' : 'Transcription',
        };
        const heading = labels[phase] ?? 'Transcription';
        this.panel.dataset.phase = phase;
        const wasActive = this.microphone.hasAttribute('data-recording-phase');
        if (active) this.microphone.dataset.recordingPhase = phase;
        else delete this.microphone.dataset.recordingPhase;
        if (this.status.textContent !== heading) this.status.textContent = heading;
        this.clock.hidden = !showRecordingControls;
        if (active) {
            this.menu.close();
        }
        this.updateMicrophoneLabel();
        const resume = phase === 'paused';
        const pauseName = resume ? 'Resume' : 'Pause';
        this.tick(session?.elapsedMs);
        this.buttons.pause.disabled = phase === 'pausing';
        this.buttons.pause.title = pauseName;
        this.buttons.pause.setAttribute('aria-label', pauseName);
        this.buttons.pause.firstElementChild.className = 'md-icon md-icon--' + (resume ? 'play--filled' : 'pause');
        const stopName = preparing ? 'Cancel setup' : 'Stop recording';
        this.buttons.stop.title = stopName;
        this.buttons.stop.setAttribute('aria-label', stopName);
        this.buttons.stop.firstElementChild.className = 'md-icon md-icon--' + (preparing ? 'close' : 'stop--filled');
        const canDiscard = Boolean(session?.id) && (phase === 'paused' || (!active && (hasSpeech || Boolean(session?.error))));
        if (!canDiscard && this.menu.view === 'discard') this.menu.close();
        this.activeHeaderButtons = [
            ...(!active && hasSpeech ? [this.buttons.record] : []),
            ...(showRecordingControls ? [this.buttons.pause] : []),
            ...(!active || phase === 'stopping' ? [] : [this.buttons.stop]),
            ...(active || !hasSpeech || this.autoSave ? [] : [this.buttons.save]),
            ...(canDiscard ? [this.buttons.discard] : []),
            ...(!active ? [this.buttons.history] : []),
            this.buttons.close,
        ];
        this.updateHeaderOverflow();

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
        return wasActive !== active;
    }

    tick(elapsedMs) {
        if (!this.clock.hidden) this.clock.textContent = timeLabel(elapsedMs);
    }
}
