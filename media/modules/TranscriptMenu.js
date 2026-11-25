// The toolbar transcription menu and its Record / History flyout mirror the overflow and Export menus.
export class TranscriptMenu {
    constructor({ request, reveal }) {
        this.request = request;
        this.reveal = reveal;
        this.menu = document.getElementById('transcript-menu');
        this.historyButton = this.menu.querySelector('[data-transcript-view="history"]');
        this.popup = document.getElementById('transcript-popup');
        this.sources = document.getElementById('transcript-sources');
        this.list = document.getElementById('transcript-history');
        this.requestId = 0;
        this.closeTimer = null;
        this.hasHistory = false;
        this.historyLoaded = false;
        this.historyError = false;

        const preventFocusSteal = event => {
            if (event.target.closest('button')) event.preventDefault();
        };
        this.menu.addEventListener('mousedown', preventFocusSteal);
        this.popup.addEventListener('mousedown', preventFocusSteal);
        this.menu.addEventListener('click', event => this.clickMenu(event.target.closest('button')));
        this.popup.addEventListener('click', event => this.clickPopup(event.target.closest('button')));
        this.menu.addEventListener('keydown', event => this.keydownMenu(event));
        this.popup.addEventListener('keydown', event => this.keydownPopup(event));

        const scheduleSubmenuClose = event => {
            if (event.pointerType === 'touch' || this.popup.hidden || this.menu.hidden) return;
            clearTimeout(this.closeTimer);
            this.closeTimer = setTimeout(() => {
                if (!this.popup.contains(document.activeElement)) this.closeSubmenu();
            }, 150);
        };
        for (const item of this.menu.querySelectorAll('[data-transcript-view]')) {
            item.addEventListener('pointerenter', event => {
                if (event.pointerType !== 'touch' && !this.menu.hidden && !item.disabled) {
                    this.openSubmenu(item.dataset.transcriptView, { focus: false });
                }
            });
            item.addEventListener('pointerleave', scheduleSubmenuClose);
        }
        this.popup.addEventListener('pointerenter', () => clearTimeout(this.closeTimer));
        this.popup.addEventListener('pointerleave', scheduleSubmenuClose);

        const dismissOutside = event => {
            if (this.menu.hidden && this.popup.hidden) return;
            if (!this.menu.contains(event.target) && !this.popup.contains(event.target) && !this.trigger?.contains(event.target)) {
                this.close();
            }
        };
        document.addEventListener('pointerdown', dismissOutside);
        document.addEventListener('focusin', dismissOutside);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || (this.menu.hidden && this.popup.hidden)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!this.popup.hidden && !this.menu.hidden && this.popup.contains(document.activeElement)) {
                this.closeSubmenu({ focus: true });
            } else {
                this.close(true);
            }
        });
        window.addEventListener('blur', () => this.close());
        window.addEventListener('resize', () => this.position());
        new ResizeObserver(() => this.position()).observe(this.menu);
        new ResizeObserver(() => this.positionPopup()).observe(this.popup);
    }

    setHasHistory(available) {
        this.hasHistory = Boolean(available);
        this.historyButton.disabled = !this.hasHistory;
    }

    open(view, anchor, { focus = true } = {}) {
        const isOpen = view === 'menu' ? !this.menu.hidden : (!this.popup.hidden && this.menu.hidden && this.view === view);
        if (isOpen && this.anchor === anchor) {
            this.close(true);
            return;
        }
        this.close();
        this.anchor = anchor;
        const targetId = view === 'menu' ? this.menu.id : this.popup.id;
        this.trigger = anchor?.getAttribute('aria-controls') === targetId ? anchor : null;
        this.trigger?.setAttribute('aria-expanded', 'true');
        if (view === 'menu') {
            this.historyButton.disabled = !this.hasHistory;
            this.menu.hidden = false;
            this.position();
            if (focus) this.menu.querySelector('button').focus({ preventScroll: true });
            this.requestHistory();
        } else {
            this.showPopup(view, { focus });
        }
    }

    openSubmenu(view, { focus = false } = {}) {
        clearTimeout(this.closeTimer);
        const item = this.menu.querySelector(`[data-transcript-view="${view}"]`);
        if (!item || item.disabled) return;
        for (const button of this.menu.querySelectorAll('[data-transcript-view]')) {
            button.setAttribute('aria-expanded', String(button === item));
        }
        this.subTrigger = item;
        if (!this.popup.hidden && this.view === view) {
            this.focusSubmenu = focus;
            this.positionPopup();
            if (focus) this.focusFirstInPopup();
            return;
        }
        this.showPopup(view, { focus });
    }

    showPopup(view, { focus = false } = {}) {
        this.view = view;
        this.focusSubmenu = focus;
        this.list.replaceChildren();
        this.popup.hidden = false;
        this.popup.setAttribute('role', view === 'sources' ? 'menu' : 'dialog');
        this.popup.setAttribute('aria-label', view === 'sources' ? 'Record' : 'Recording history');
        this.sources.hidden = view !== 'sources';
        this.list.hidden = view !== 'history';
        if (view === 'history') {
            if (this.historyLoaded) this.renderHistoryState();
            else this.message('Loading…');
        } else if (focus) {
            this.sources.querySelector('button').focus({ preventScroll: true });
        }
        this.positionPopup();
    }

    focusFirstInPopup() {
        const first = [...this.popup.querySelectorAll('button')].find(b => !b.disabled && b.getClientRects().length);
        (first || this.popup).focus({ preventScroll: true });
    }

    closeSubmenu({ focus = false } = {}) {
        clearTimeout(this.closeTimer);
        if (this.popup.hidden) return;
        const trigger = this.subTrigger;
        this.popup.hidden = true;
        this.popup.style.maxHeight = '';
        for (const button of this.menu.querySelectorAll('[data-transcript-view]')) {
            button.setAttribute('aria-expanded', 'false');
        }
        this.subTrigger = null;
        this.view = null;
        this.focusSubmenu = false;
        this.list.replaceChildren();
        if (focus && !this.menu.hidden) {
            const target = trigger && !trigger.disabled ? trigger : this.menu.querySelector('button:not(:disabled)');
            target?.focus({ preventScroll: true });
        }
    }

    close(restoreFocus = false) {
        clearTimeout(this.closeTimer);
        if (this.menu.hidden && this.popup.hidden) return;
        const anchor = this.anchor;
        this.requestId++;
        this.closeSubmenu();
        this.menu.hidden = true;
        this.trigger?.setAttribute('aria-expanded', 'false');
        this.anchor = null;
        this.trigger = null;
        this.items = [];
        this.historyLoaded = false;
        this.historyError = false;
        if (restoreFocus) (anchor || document.getElementById('editor')).focus({ preventScroll: true });
    }

    position() {
        if (!this.menu.hidden) {
            const rect = this.anchor?.getBoundingClientRect();
            const gap = 4, margin = 8;
            const width = this.menu.offsetWidth;
            const height = this.menu.offsetHeight;
            const below = rect ? rect.bottom + gap : margin;
            const above = rect ? rect.top - gap - height : margin;
            const top = below + height > window.innerHeight - margin && above >= margin ? above : below;
            this.menu.style.left = Math.max(margin, Math.min(rect?.left ?? margin, window.innerWidth - width - margin)) + 'px';
            this.menu.style.top = Math.max(margin, Math.min(top, window.innerHeight - height - margin)) + 'px';
        }
        this.positionPopup();
    }

    positionPopup() {
        if (this.popup.hidden) return;
        const margin = 8, gap = 4;
        this.popup.style.maxHeight = '';
        if (!this.menu.hidden && this.subTrigger) {
            const parent = this.menu.getBoundingClientRect();
            const anchor = this.subTrigger.getBoundingClientRect();
            const overlap = 6;
            const { width, height } = this.popup.getBoundingClientRect();
            const right = parent.right - overlap;
            let left = right + width <= window.innerWidth - margin ? right : parent.left + overlap - width;
            let top = Math.min(Math.max(parent.top, anchor.top), window.innerHeight - margin - height);
            if (left < margin) {
                left = anchor.left;
                const below = window.innerHeight - margin - anchor.bottom - gap;
                const above = anchor.top - gap - margin;
                const openBelow = below >= height || below >= above;
                const availableHeight = Math.max(0, openBelow ? below : above);
                this.popup.style.maxHeight = `${availableHeight}px`;
                top = openBelow ? anchor.bottom + gap : anchor.top - gap - Math.min(height, availableHeight);
            }
            this.popup.style.left = Math.max(margin, Math.min(left, window.innerWidth - margin - width)) + 'px';
            this.popup.style.top = Math.max(margin, top) + 'px';
            return;
        }
        const rect = this.anchor?.getBoundingClientRect();
        const height = this.popup.offsetHeight;
        const below = rect ? rect.bottom + gap : margin;
        const above = rect ? rect.top - gap - height : margin;
        const top = below + height > window.innerHeight - margin && above >= margin ? above : below;
        this.popup.style.left = Math.max(margin, Math.min(rect?.left ?? margin, window.innerWidth - this.popup.offsetWidth - margin)) + 'px';
        this.popup.style.top = Math.max(margin, Math.min(top, window.innerHeight - height - margin)) + 'px';
    }

    keydownMenu(event) {
        if (event.key === 'ArrowRight' && document.activeElement?.dataset.transcriptView) {
            event.preventDefault();
            this.openSubmenu(document.activeElement.dataset.transcriptView, { focus: true });
            return;
        }
        if (event.key === 'Tab') {
            this.close(true);
            return;
        }
        this.moveFocus(this.menu, event);
    }

    keydownPopup(event) {
        if (event.key === 'ArrowLeft' && !this.menu.hidden) {
            event.preventDefault();
            event.stopPropagation();
            this.closeSubmenu({ focus: true });
            return;
        }
        const buttons = [...this.popup.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
        const index = buttons.indexOf(document.activeElement);
        if (event.key === 'Tab') {
            if (!this.menu.hidden || !buttons.length || (event.shiftKey ? index === 0 : index === buttons.length - 1)) {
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
    }

    clickMenu(button) {
        if (!button || button.disabled || !button.dataset.transcriptView) return;
        const view = button.dataset.transcriptView;
        const open = this.popup.hidden || this.view !== view || !this.popup.contains(document.activeElement);
        if (open) this.openSubmenu(view, { focus: true });
        else this.closeSubmenu({ focus: true });
    }

    clickPopup(button) {
        if (!button || button.disabled) return;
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
        if (this.historyError) {
            this.message('Could not update history.');
            const retry = this.button('retry', 'Try again');
            this.list.append(retry);
            if (this.focusSubmenu) retry.focus();
            this.positionPopup();
            return;
        }
        if (!this.items.length) {
            if (!this.menu.hidden) {
                this.closeSubmenu({ focus: this.popup.contains(document.activeElement) });
            } else {
                this.message('No recordings for this document.');
                this.positionPopup();
            }
            return;
        }
        this.renderRows();
        this.positionPopup();
        if (this.focusSubmenu) {
            this.focusRow(this.items[Math.min(this.pendingIndex, this.items.length - 1)].id, 'open');
        }
    }

    history({ requestId, items, error }) {
        if ((this.menu.hidden && this.popup.hidden) || requestId !== this.requestId) return;
        this.historyLoaded = true;
        this.historyError = Boolean(error);
        this.items = error ? [] : items;
        this.hasHistory = !error && this.items.length > 0;
        this.historyButton.disabled = !error && this.items.length === 0;
        if (this.view === 'history') this.renderHistoryState();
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
        row?.querySelector('[data-history-action="' + action + '"]')?.focus();
    }

    renderRows(confirmId) {
        const fragment = document.createDocumentFragment();
        const dates = new Intl.DateTimeFormat(document.documentElement.lang,
            { dateStyle: 'short', timeStyle: 'short' });
        for (const item of this.items) {
            const row = document.createElement('div');
            row.className = 'transcript-history-row';
            row.dataset.sessionId = item.id;
            const date = dates.format(item.created);
            if (item.id === confirmId) {
                const prompt = document.createElement('span');
                prompt.className = 'transcript-discard-prompt';
                prompt.textContent = `Discard the recording from ${date}?`;
                row.append(prompt, this.button('cancel', 'Cancel'), this.button('confirm', 'Discard recording'));
            } else {
                const open = this.button('open', item.preview || 'Recording');
                const detail = document.createElement('small');
                detail.textContent = [item.source, date, item.duration, item.model].filter(Boolean).join(' · ');
                open.title = detail.textContent;
                open.append(detail);
                const discard = this.button('discard', '');
                const discardLabel = 'Discard recording from ' + date;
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
