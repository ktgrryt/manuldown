// The input picker and recording history share the toolbar's floating surface.
export class TranscriptMenu {
    constructor({ request, reveal }) {
        this.request = request;
        this.reveal = reveal;
        this.popup = document.getElementById('transcript-popup');
        this.title = document.getElementById('transcript-popup-title');
        this.sources = document.getElementById('transcript-sources');
        this.list = document.getElementById('transcript-history');
        this.requestId = 0;
        this.popup.addEventListener('click', event => this.click(event.target.closest('button')));
        this.popup.addEventListener('keydown', event => this.keydown(event));
        const dismissOutside = event => {
            if (!this.popup.hidden && !this.popup.contains(event.target) && !this.trigger?.contains(event.target)) this.close();
        };
        document.addEventListener('pointerdown', dismissOutside);
        document.addEventListener('focusin', dismissOutside);
        window.addEventListener('blur', () => this.close());
        window.addEventListener('resize', () => this.position());
        new ResizeObserver(() => this.position()).observe(this.popup);
    }

    open(view, anchor) {
        if (!this.popup.hidden && this.view === view && this.anchor === anchor) {
            this.close(true);
            return;
        }
        this.close();
        this.anchor = anchor;
        this.trigger = anchor?.getAttribute('aria-controls') === this.popup.id ? anchor : null;
        this.trigger?.setAttribute('aria-expanded', 'true');
        this.popup.hidden = false;
        this.view = view;
        this.sources.hidden = view !== 'sources';
        this.list.hidden = view !== 'history';
        if (view === 'history') {
            this.title.textContent = 'Recording history';
            this.loadHistory();
        } else {
            this.title.textContent = 'Start recording from';
            this.sources.querySelector('button').focus({ preventScroll: true });
        }
        this.position();
    }

    close(restoreFocus = false) {
        if (this.popup.hidden) return;
        this.popup.hidden = true;
        this.trigger?.setAttribute('aria-expanded', 'false');
        if (restoreFocus) (this.anchor || document.getElementById('editor')).focus({ preventScroll: true });
        this.anchor = null;
        this.trigger = null;
        this.view = null;
        this.items = [];
        this.list.replaceChildren();
    }

    position() {
        if (this.popup.hidden) return;
        const rect = this.anchor?.getBoundingClientRect();
        const gap = 4, margin = 8;
        const height = this.popup.offsetHeight;
        const below = rect ? rect.bottom + gap : margin;
        const above = rect ? rect.top - gap - height : margin;
        const top = below + height > window.innerHeight - margin && above >= margin ? above : below;
        this.popup.style.left = Math.max(margin, Math.min(rect?.left ?? margin, window.innerWidth - this.popup.offsetWidth - margin)) + 'px';
        this.popup.style.top = Math.max(margin, Math.min(top, window.innerHeight - height - margin)) + 'px';
    }

    keydown(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.close(true);
            return;
        }
        const buttons = [...this.popup.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
        const index = buttons.indexOf(document.activeElement);
        if (event.key === 'Tab') {
            if (!buttons.length || (event.shiftKey ? index === 0 : index === buttons.length - 1)) this.close(true);
        } else if (buttons.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
                (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
            buttons[next].focus();
        }
    }

    click(button) {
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
                    this.message('Discarding…');
                    this.request('discard', { id, requestId: ++this.requestId });
                    break;
                case 'retry':
                    this.loadHistory();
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
        this.popup.focus({ preventScroll: true });
    }

    loadHistory() {
        this.pendingIndex = 0;
        this.message('Loading…');
        this.request('history', { requestId: ++this.requestId });
    }

    history({ requestId, items, error }) {
        if (this.view !== 'history' || requestId !== this.requestId) return;
        if (error) {
            this.message('Could not update history.');
            const retry = this.button('retry', 'Try again');
            this.list.append(retry);
            retry.focus();
            return;
        }
        this.items = items;
        if (!items.length) {
            this.message('No recordings for this document.');
            return;
        }
        this.renderRows();
        this.focusRow(items[Math.min(this.pendingIndex, items.length - 1)].id, 'open');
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
                const discard = this.button('discard', 'Discard…');
                discard.setAttribute('aria-label', 'Discard recording from ' + date);
                row.append(open, discard);
            }
            fragment.append(row);
        }
        this.list.replaceChildren(fragment);
    }
}
