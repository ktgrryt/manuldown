// Panel-anchored popup for selecting a recording input or browsing recording history.
const FILTER_THRESHOLD = 6;

export class TranscriptMenu {
    constructor({ request, reveal }) {
        this.request = request;
        this.reveal = reveal;
        this.popup = document.getElementById('transcript-popup');
        this.sources = document.getElementById('transcript-sources');
        this.discard = document.getElementById('transcript-discard');
        this.filterWrap = document.getElementById('transcript-history-filter');
        this.filterInput = document.getElementById('transcript-history-search');
        this.filterClear = document.getElementById('transcript-history-filter-clear');
        this.list = document.getElementById('transcript-history');
        this.requestId = 0;
        this.historyLoaded = false;
        this.historyError = false;
        this.activeSessionId = null;
        this.items = [];
        this.query = '';
        this.composing = false;

        const preventFocusSteal = event => {
            if (event.target.closest('button')) event.preventDefault();
        };
        this.popup.addEventListener('mousedown', preventFocusSteal);
        this.popup.addEventListener('click', event => this.clickPopup(event.target.closest('button')));
        this.popup.addEventListener('keydown', event => this.keydownPopup(event));

        if (this.filterInput) {
            this.filterInput.addEventListener('compositionstart', () => { this.composing = true; });
            this.filterInput.addEventListener('compositionend', () => {
                this.composing = false;
                this.applyFilter(this.filterInput.value);
            });
            this.filterInput.addEventListener('input', () => {
                if (!this.composing) this.applyFilter(this.filterInput.value);
            });
        }
        if (this.filterClear) {
            this.filterClear.addEventListener('click', () => {
                if (!this.filterInput) return;
                this.filterInput.value = '';
                this.applyFilter('');
                this.filterInput.focus({ preventScroll: true });
            });
        }

        const dismissOutside = event => {
            if (this.popup.hidden) return;
            if (!this.popup.contains(event.target) && !this.anchor?.contains(event.target)) {
                this.close();
            }
        };
        document.addEventListener('pointerdown', dismissOutside);
        document.addEventListener('focusin', dismissOutside);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.isComposing || this.popup.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            if (this.filterInput && document.activeElement === this.filterInput && this.query) {
                this.filterInput.value = '';
                this.applyFilter('');
                return;
            }
            this.close(true);
        });
        window.addEventListener('blur', () => this.close());
        window.addEventListener('resize', () => this.positionPopup());
        new ResizeObserver(() => this.positionPopup()).observe(this.popup);
    }

    setActiveSession(sessionId) {
        this.activeSessionId = sessionId || null;
        if (this.view === 'history' && !this.popup.hidden && this.historyLoaded && !this.historyError && this.items?.length) {
            for (const row of this.list.querySelectorAll('.transcript-history-row')) {
                const current = row.dataset.sessionId === this.activeSessionId;
                row.classList.toggle('is-current', current);
                const open = row.querySelector('[data-history-action="open"]');
                if (open) {
                    if (current) open.setAttribute('aria-current', 'true');
                    else open.removeAttribute('aria-current');
                }
            }
        }
    }

    open(view, anchor, { focus = true } = {}) {
        const isOpen = !this.popup.hidden && this.view === view;
        if (isOpen && this.anchor === anchor) {
            this.close(true);
            return;
        }
        this.close();
        this.anchor = anchor;
        this.trigger = anchor?.getAttribute('aria-controls') === this.popup.id ? anchor : null;
        this.trigger?.setAttribute('aria-expanded', 'true');
        this.showPopup(view, { focus });
        if (view === 'history') this.requestHistory();
    }

    showPopup(view, { focus = false } = {}) {
        this.view = view;
        this.focusSubmenu = focus;
        this.resetFilter();
        this.list.replaceChildren();
        this.popup.hidden = false;
        this.popup.dataset.view = view;
        this.popup.setAttribute('role', view === 'sources' ? 'menu' : view === 'discard' ? 'alertdialog' : 'dialog');
        this.popup.setAttribute('aria-label', view === 'sources' ? 'Record' : view === 'discard' ? 'Discard recording' : 'Recording history');
        this.sources.hidden = view !== 'sources';
        if (this.discard) this.discard.hidden = view !== 'discard';
        this.list.hidden = view !== 'history';
        if (this.filterWrap) this.filterWrap.hidden = true;
        if (view === 'history') {
            this.message('Loading…');
        } else if (view === 'discard') {
            if (focus) this.discard?.querySelector('[data-discard-action="cancel"]')?.focus({ preventScroll: true });
        } else if (focus) {
            this.sources.querySelector('button').focus({ preventScroll: true });
        }
        this.positionPopup();
    }

    resetFilter() {
        this.query = '';
        this.composing = false;
        if (this.filterInput) this.filterInput.value = '';
        if (this.filterClear) this.filterClear.hidden = true;
    }

    applyFilter(value) {
        this.query = String(value || '').trim();
        if (this.filterClear) this.filterClear.hidden = !this.filterInput?.value;
        if (this.view === 'history' && this.historyLoaded && !this.historyError) {
            this.renderRows();
            this.positionPopup();
        }
    }

    primaryPopupButtons() {
        if (this.view !== 'history') {
            return [...this.popup.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
        }
        const rows = [...this.list.querySelectorAll('.transcript-history-row')];
        if (!rows.length) {
            return [...this.list.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
        }
        const targets = [];
        for (const row of rows) {
            const primary = row.querySelector('[data-history-action="open"], [data-history-action="cancel"]');
            if (primary && !primary.disabled && primary.getClientRects().length) targets.push(primary);
        }
        return targets;
    }

    focusFirstInPopup() {
        const first = this.primaryPopupButtons()[0];
        (first || this.popup).focus({ preventScroll: true });
        first?.scrollIntoView({ block: 'nearest' });
    }

    close(restoreFocus = false) {
        if (this.popup.hidden) return;
        const anchor = this.anchor;
        this.requestId++;
        this.popup.hidden = true;
        delete this.popup.dataset.view;
        this.popup.style.maxHeight = '';
        this.resetFilter();
        if (this.filterWrap) this.filterWrap.hidden = true;
        this.trigger?.setAttribute('aria-expanded', 'false');
        this.anchor = null;
        this.trigger = null;
        this.view = null;
        this.focusSubmenu = false;
        this.items = [];
        this.historyLoaded = false;
        this.historyError = false;
        this.list.replaceChildren();
        if (restoreFocus) (anchor || document.getElementById('editor')).focus({ preventScroll: true });
    }

    positionPopup() {
        if (this.popup.hidden) return;
        const margin = 8, gap = 4;
        const historyMaxHeight = 360;
        this.popup.style.maxHeight = '';
        const rect = this.anchor?.getBoundingClientRect();
        const width = this.popup.offsetWidth;
        const height = this.popup.offsetHeight;
        const belowSpace = rect ? window.innerHeight - margin - rect.bottom - gap : window.innerHeight - margin * 2;
        const aboveSpace = rect ? rect.top - gap - margin : 0;
        const openBelow = belowSpace >= height || belowSpace >= aboveSpace;
        const availableHeight = Math.max(0, openBelow ? belowSpace : aboveSpace);
        if (this.view === 'history' && availableHeight < historyMaxHeight) {
            this.popup.style.maxHeight = `${availableHeight}px`;
        }
        const effectiveHeight = Math.min(height, this.view === 'history' ? Math.min(historyMaxHeight, availableHeight) : height);
        const top = rect
            ? (openBelow ? rect.bottom + gap : rect.top - gap - effectiveHeight)
            : margin;
        const preferredLeft = rect
            ? (this.view === 'history' || this.view === 'discard' ? rect.right - width : rect.left)
            : margin;
        this.popup.style.left = Math.max(margin, Math.min(preferredLeft, window.innerWidth - width - margin)) + 'px';
        this.popup.style.top = Math.max(margin, Math.min(top, window.innerHeight - effectiveHeight - margin)) + 'px';
    }

    keydownPopup(event) {
        if (event.isComposing || this.composing) return;
        const active = document.activeElement;

        if (this.filterInput && active === this.filterInput) {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                this.focusFirstInPopup();
            } else if (event.key === 'Enter') {
                const first = this.list.querySelector('[data-history-action="open"]');
                if (first) {
                    event.preventDefault();
                    this.clickPopup(first);
                }
            } else if (event.key === 'Tab' && !event.shiftKey) {
                const first = this.primaryPopupButtons()[0];
                if (first) {
                    event.preventDefault();
                    first.focus({ preventScroll: true });
                    first.scrollIntoView({ block: 'nearest' });
                } else {
                    this.close(true);
                }
            } else if (event.key === 'Tab' && event.shiftKey) {
                this.close(true);
            }
            return;
        }

        const activeRow = active?.closest?.('.transcript-history-row');
        if (this.view === 'history' && activeRow) {
            const action = active.dataset.historyAction;
            if (event.key === 'ArrowRight') {
                const rightTarget = action === 'open'
                    ? activeRow.querySelector('[data-history-action="discard"]')
                    : action === 'cancel'
                        ? activeRow.querySelector('[data-history-action="confirm"]')
                        : null;
                if (rightTarget) {
                    event.preventDefault();
                    rightTarget.focus({ preventScroll: true });
                    return;
                }
            }
            if (event.key === 'ArrowLeft') {
                const leftTarget = action === 'discard'
                    ? activeRow.querySelector('[data-history-action="open"]')
                    : action === 'confirm'
                        ? activeRow.querySelector('[data-history-action="cancel"]')
                        : null;
                if (leftTarget) {
                    event.preventDefault();
                    event.stopPropagation();
                    leftTarget.focus({ preventScroll: true });
                    return;
                }
            }
            if ((event.key === 'Delete' || event.key === 'Backspace') && action === 'open') {
                const discard = activeRow.querySelector('[data-history-action="discard"]');
                if (discard) {
                    event.preventDefault();
                    this.clickPopup(discard);
                    return;
                }
            }
            if (event.key === '/' && this.filterWrap && !this.filterWrap.hidden && !event.metaKey && !event.ctrlKey && !event.altKey) {
                event.preventDefault();
                this.filterInput?.focus({ preventScroll: true });
                this.filterInput?.select();
                return;
            }
        }

        if (this.view === 'history') {
            const primary = this.primaryPopupButtons();
            const rowButton = activeRow?.querySelector('[data-history-action="open"], [data-history-action="cancel"]') || active;
            const index = primary.indexOf(rowButton);
            if (event.key === 'ArrowUp' && index === 0 && this.filterWrap && !this.filterWrap.hidden) {
                event.preventDefault();
                this.filterInput?.focus({ preventScroll: true });
                return;
            }
            if (event.key === 'Tab') {
                const allButtons = [...this.popup.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
                const allIndex = allButtons.indexOf(active);
                if (!allButtons.length || (event.shiftKey ? allIndex === 0 : allIndex === allButtons.length - 1)) {
                    this.close(true);
                }
                return;
            }
            this.moveFocus(this.popup, event, primary, index);
            return;
        }

        const buttons = [...this.popup.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
        const index = buttons.indexOf(active);
        if (this.view === 'discard' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && buttons.length) {
            event.preventDefault();
            const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
            buttons[next].focus({ preventScroll: true });
            return;
        }
        if (event.key === 'Tab') {
            if (!buttons.length || (event.shiftKey ? index === 0 : index === buttons.length - 1)) {
                this.close(true);
            }
            return;
        }
        this.moveFocus(this.popup, event, buttons, index);
    }

    moveFocus(container, event, buttons, index) {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        buttons ??= [...container.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
        if (!buttons.length) return;
        event.preventDefault();
        index ??= buttons.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus({ preventScroll: true });
        buttons[next].scrollIntoView({ block: 'nearest' });
    }

    clickPopup(button) {
        if (!button || button.disabled) return;
        if (button.dataset.discardAction === 'cancel') {
            this.close(true);
            return;
        }
        if (button.dataset.discardAction === 'confirm') {
            this.close();
            this.request('discard');
            return;
        }
        if (button.dataset.recordSource) {
            this.close();
            this.reveal();
            this.request('start', { source: button.dataset.recordSource });
        } else {
            const id = button.closest('[data-session-id]')?.dataset.sessionId;
            switch (button.dataset.historyAction) {
                case 'open':
                    this.close();
                    this.reveal();
                    this.request('open', { id });
                    break;
                case 'discard':
                    this.renderRows(id);
                    this.list.querySelector('[data-history-action=cancel]').focus();
                    break;
                case 'cancel':
                    this.renderRows();
                    this.focusRow(id, 'discard');
                    break;
                case 'confirm':
                    this.pendingIndex = this.items.findIndex(item => item.id === id);
                    this.focusSubmenu = true;
                    this.historyLoaded = false;
                    this.historyError = false;
                    this.message('Discarding…');
                    this.request('discard', { id, requestId: ++this.requestId });
                    break;
                case 'retry':
                    this.focusSubmenu = true;
                    this.message('Loading…');
                    this.requestHistory();
                    break;
            }
        }
    }

    message(text) {
        const status = document.createElement('p');
        status.className = 'transcript-menu-message';
        status.setAttribute('role', 'status');
        status.textContent = text;
        this.list.replaceChildren(status);
        if (this.focusSubmenu) this.popup.focus({ preventScroll: true });
    }

    requestHistory() {
        this.pendingIndex = 0;
        this.historyLoaded = false;
        this.historyError = false;
        this.items = [];
        this.request('history', { requestId: ++this.requestId });
    }

    renderHistoryState() {
        if (this.filterWrap) this.filterWrap.hidden = true;
        if (this.historyError) {
            this.message('Could not update history.');
            const retry = this.button('retry', 'Try again');
            this.list.append(retry);
            if (this.focusSubmenu) retry.focus();
            this.positionPopup();
            return;
        }
        if (!this.items.length) {
            this.message('No recordings yet.');
            this.positionPopup();
            return;
        }
        if (this.filterWrap) {
            this.filterWrap.hidden = this.items.length < FILTER_THRESHOLD;
        }
        this.renderRows();
        this.positionPopup();
        if (this.focusSubmenu) {
            const preferredId = (this.pendingIndex === 0 && this.activeSessionId && this.items.some(item => item.id === this.activeSessionId))
                ? this.activeSessionId
                : this.items[Math.min(this.pendingIndex, this.items.length - 1)].id;
            this.focusRow(preferredId, 'open');
        } else if (this.activeSessionId) {
            const activeRow = this.list.querySelector(`.transcript-history-row[data-session-id="${CSS.escape(this.activeSessionId)}"]`);
            activeRow?.scrollIntoView({ block: 'nearest' });
        }
    }

    history({ requestId, items, error }) {
        if (this.popup.hidden || this.view !== 'history' || requestId !== this.requestId) return;
        this.historyLoaded = true;
        this.historyError = Boolean(error);
        this.items = error ? [] : items;
        this.renderHistoryState();
    }

    button(action, label) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'toolbar-overflow-item';
        button.dataset.historyAction = action;
        button.textContent = label;
        return button;
    }

    focusRow(id, action) {
        const row = Array.from(this.list.children).find(child => child.dataset.sessionId === id);
        const target = row?.querySelector('[data-history-action="' + action + '"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
    }

    renderSection(label) {
        const heading = document.createElement('div');
        heading.className = 'transcript-history-section';
        heading.setAttribute('role', 'presentation');
        heading.textContent = label;
        return heading;
    }

    formatDate(timestamp) {
        const date = new Date(timestamp);
        if (!Number.isFinite(date.getTime())) return '';
        const pad = value => String(value).padStart(2, '0');
        return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    splitDocumentLabel(label) {
        const normalized = String(label || '').replace(/\\/g, '/');
        const slash = normalized.lastIndexOf('/');
        if (slash <= 0) return { name: normalized, folder: '' };
        return { name: normalized.slice(slash + 1), folder: normalized.slice(0, slash) };
    }

    renderRows(confirmId) {
        const fragment = document.createDocumentFragment();
        const needle = this.query.toLowerCase();
        const visibleItems = needle
            ? this.items.filter(item => {
                const dateText = this.formatDate(item.created);
                const haystack = [item.preview, item.documentLabel, item.source, dateText].filter(Boolean).join(' ').toLowerCase();
                return haystack.includes(needle);
            })
            : this.items;

        if (!visibleItems.length) {
            const empty = document.createElement('p');
            empty.className = 'transcript-menu-message';
            empty.setAttribute('role', 'status');
            empty.textContent = 'No matching recordings.';
            this.list.replaceChildren(empty);
            return;
        }

        const hasProjectItems = this.items.some(item => item.scope === 'project');
        let currentScope = null;
        for (const item of visibleItems) {
            const scope = item.scope === 'project' ? 'project' : 'document';
            if (hasProjectItems && scope !== currentScope) {
                if (currentScope !== null) {
                    const sep = document.createElement('div');
                    sep.className = 'toolbar-overflow-separator';
                    sep.setAttribute('role', 'separator');
                    fragment.append(sep);
                }
                currentScope = scope;
                fragment.append(this.renderSection(scope === 'project' ? 'Project' : 'This document'));
            }
            const isCurrent = Boolean(this.activeSessionId && item.id === this.activeSessionId);
            const row = document.createElement('div');
            row.className = 'transcript-history-row' + (isCurrent ? ' is-current' : '');
            row.dataset.sessionId = item.id;
            row.dataset.scope = scope;
            const date = this.formatDate(item.created);
            if (item.id === confirmId) {
                row.classList.add('is-confirming');
                const prompt = document.createElement('span');
                prompt.className = 'transcript-discard-prompt';
                prompt.textContent = scope === 'project' && item.documentLabel
                    ? `Discard the recording from ${date} (${item.documentLabel})?`
                    : `Discard the recording from ${date}?`;
                const cancel = this.button('cancel', 'Cancel');
                cancel.className = 'transcript-history-confirm-btn';
                const confirm = this.button('confirm', 'Discard recording');
                confirm.className = 'transcript-history-confirm-btn danger';
                row.append(prompt, cancel, confirm);
            } else {
                const open = this.button('open', '');
                if (isCurrent) open.setAttribute('aria-current', 'true');

                const top = document.createElement('span');
                top.className = 'transcript-history-top';

                const lead = document.createElement('span');
                lead.className = 'transcript-history-lead';

                const dateEl = document.createElement('span');
                dateEl.className = 'transcript-history-date';
                dateEl.textContent = date;
                lead.append(dateEl);

                if (scope === 'project' && item.documentLabel) {
                    const { name, folder } = this.splitDocumentLabel(item.documentLabel);
                    const doc = document.createElement('span');
                    doc.className = 'transcript-history-doc';
                    const docIcon = document.createElement('span');
                    docIcon.className = 'md-icon md-icon--document';
                    docIcon.setAttribute('aria-hidden', 'true');
                    const docName = document.createElement('span');
                    docName.className = 'transcript-history-doc-name';
                    docName.textContent = name;
                    doc.append(docIcon, docName);
                    if (folder) {
                        const docFolder = document.createElement('span');
                        docFolder.className = 'transcript-history-doc-folder';
                        docFolder.textContent = folder;
                        doc.append(docFolder);
                    }
                    lead.append(doc);
                }

                const meta = document.createElement('small');
                meta.className = 'transcript-history-meta';
                if (item.duration) {
                    const duration = document.createElement('span');
                    duration.className = 'transcript-history-duration';
                    duration.textContent = item.duration;
                    meta.append(duration);
                }

                top.append(lead, meta);

                const preview = document.createElement('span');
                preview.className = 'transcript-history-preview';
                preview.textContent = item.preview || 'No speech preview';

                open.append(top, preview);

                open.title = [
                    scope === 'project' ? item.documentLabel : '',
                    date,
                    item.duration,
                    item.source,
                    item.model ? `Model: ${item.model}` : '',
                ].filter(Boolean).join(' · ');

                const discard = this.button('discard', '');
                const discardLabel = scope === 'project' && item.documentLabel
                    ? `Discard recording from ${date} (${item.documentLabel})`
                    : 'Discard recording from ' + date;
                discard.title = discardLabel;
                discard.setAttribute('aria-label', discardLabel);
                const icon = document.createElement('span');
                icon.className = 'md-icon md-icon--trash-can';
                icon.setAttribute('aria-hidden', 'true');
                discard.append(icon);
                row.append(open, discard);
            }
            fragment.append(row);
        }
        this.list.replaceChildren(fragment);
    }
}
