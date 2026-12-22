// @ts-nocheck
const FILTER_THRESHOLD = 6;
const CTRL_NAV_SUPPRESS_WINDOW_MS = 200;

function getVerticalDirection(event) {
    if (!event || event.metaKey || event.altKey || event.shiftKey) return null;
    if (!event.ctrlKey) {
        if (event.key === 'ArrowDown') return 'down';
        if (event.key === 'ArrowUp') return 'up';
        return null;
    }
    const key = String(event.key || '').toLowerCase();
    if (key === 'n') return 'down';
    if (key === 'p') return 'up';
    return null;
}

function getHorizontalDirection(event) {
    if (!event || event.metaKey || event.altKey || event.shiftKey) return null;
    if (!event.ctrlKey) {
        if (event.key === 'ArrowRight') return 'right';
        if (event.key === 'ArrowLeft') return 'left';
        return null;
    }
    const key = String(event.key || '').toLowerCase();
    if (key === 'f') return 'right';
    if (key === 'b') return 'left';
    if (key === 'a') return 'first';
    if (key === 'e') return 'last';
    return null;
}

export class BacklinksPanel {
    constructor(vscode, onVisibilityChange, reveal, focusEditor, { isSwitcherOpen, closeSwitcher, onAvailabilityChange } = {}) {
        this.vscode = vscode;
        this.onVisibilityChange = onVisibilityChange;
        this.reveal = reveal;
        this.focusEditor = focusEditor || (() => document.getElementById('editor')?.focus({ preventScroll: true }));
        this.isSwitcherOpen = isSwitcherOpen || (() => false);
        this.closeSwitcher = closeSwitcher || (() => {});
        this.onAvailabilityChange = onAvailabilityChange || null;

        this.panel = document.getElementById('backlinks-panel');
        this.header = this.panel?.querySelector('.backlinks-header');
        this.switcherButton = this.header?.querySelector('[data-side-panel-switcher]') || null;
        this.actions = this.panel?.querySelector('.backlinks-actions');
        this.countEl = document.getElementById('backlinks-count');
        this.filterWrap = document.getElementById('backlinks-filter');
        this.filterInput = document.getElementById('backlinks-search');
        this.filterClear = document.getElementById('backlinks-filter-clear');
        this.errorEl = document.getElementById('backlinks-error');
        this.emptyEl = document.getElementById('backlinks-empty');
        this.listEl = document.getElementById('backlinks-list');
        this.noteEl = document.getElementById('backlinks-note');
        this.toolbarButton = document.querySelector('.toolbar > [data-command="backlinks"]');
        this.buttons = this.panel
            ? Object.fromEntries(Array.from(this.panel.querySelectorAll('button[data-backlinks-action]'), button =>
                [button.dataset.backlinksAction, button]))
            : {};

        this.requestId = 0;
        this.loading = false;
        this.status = 'idle';
        this.items = [];
        this.totalLinks = 0;
        this.truncated = false;
        this.errorMessage = '';
        this.query = '';
        this.composing = false;
        this.lastKeydownCtrlNav = new Map();
        this.lastCommandCtrlNav = new Map();

        if (!this.panel) return;

        const container = this.panel.parentElement;
        if (typeof ResizeObserver === 'function' && container) {
            new ResizeObserver(() => {
                this.updateToolbarButton();
            }).observe(container);
        }

        this.panel.addEventListener('mousedown', event => {
            if (event.target.closest('.transcript-button, #backlinks-title, .backlinks-open-btn')) {
                event.preventDefault();
            }
        });
        this.panel.addEventListener('click', event => {
            const actionButton = event.target.closest('[data-backlinks-action]');
            if (actionButton) {
                this.action(actionButton.dataset.backlinksAction);
                return;
            }
            const openButton = event.target.closest('[data-backlink-id]');
            if (openButton) {
                const id = openButton.dataset.backlinkId;
                if (id) {
                    this.vscode.postMessage({
                        type: 'backlinks',
                        action: 'open',
                        id,
                    });
                }
            }
        });
        this.panel.addEventListener('keydown', event => this.keydownPanel(event));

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
            this.filterClear.addEventListener('mousedown', event => event.preventDefault());
            this.filterClear.addEventListener('click', () => {
                if (!this.filterInput) return;
                this.filterInput.value = '';
                this.applyFilter('');
                this.filterInput.focus({ preventScroll: true });
            });
        }

        this.renderState();
        this.updateToolbarButton();
    }

    isPanelOpen() {
        return Boolean(this.panel && !this.panel.hidden && this.panel.parentElement.clientWidth > 0);
    }

    hasBacklinks() {
        return this.status === 'ok' && this.items.length > 0;
    }

    shouldSuppressCtrlNav(direction, fromCommand) {
        if (!direction) return false;
        const opposite = fromCommand ? this.lastKeydownCtrlNav : this.lastCommandCtrlNav;
        const ts = opposite.get(direction);
        if (ts !== undefined && Date.now() - ts < CTRL_NAV_SUPPRESS_WINDOW_MS) {
            opposite.delete(direction);
            return true;
        }
        return false;
    }

    recordCtrlNav(direction, fromCommand) {
        if (!direction) return;
        const target = fromCommand ? this.lastCommandCtrlNav : this.lastKeydownCtrlNav;
        target.set(direction, Date.now());
    }

    onToolbarClick(event) {
        if (this.isPanelOpen()) {
            this.show(false);
        } else if (this.hasBacklinks()) {
            this.reveal({ load: true, focus: !event || event.detail === 0 });
        }
    }

    isPanelFocused() {
        const active = document.activeElement;
        return Boolean(active && this.panel?.contains(active));
    }

    togglePanel() {
        if (!this.isPanelOpen()) {
            this.reveal({ load: true, focus: true });
            return;
        }
        const editor = document.getElementById('editor');
        const isEditorFocused = Boolean(editor && document.activeElement && editor.contains(document.activeElement));
        if (isEditorFocused) {
            this.focusPanel();
        } else {
            this.closeSwitcher();
            this.focusEditor();
        }
    }

    focusPanel() {
        if (!this.panel) return;
        const firstButton = this.getFocusableListButtons()[0];
        if (firstButton) {
            firstButton.focus({ preventScroll: true });
            firstButton.scrollIntoView({ block: 'nearest' });
            return;
        }
        const retryButton = this.buttons.retry;
        if (retryButton && !retryButton.hidden && !retryButton.disabled && retryButton.getClientRects().length) {
            retryButton.focus({ preventScroll: true });
            return;
        }
        this.panel.focus({ preventScroll: true });
    }

    show(visible, { load = true, notify = true } = {}) {
        if (!this.panel) return;
        const wasVisible = !this.panel.hidden;
        this.panel.hidden = !visible;
        if (!visible) {
            if (wasVisible) {
                this.requestId++;
                this.loading = false;
                this.vscode.postMessage({ type: 'backlinks', action: 'close' });
            }
        }
        if (notify) {
            this.onVisibilityChange?.(visible);
        }
        this.updateToolbarButton();
        if (visible && load) {
            this.requestLoad();
        }
    }

    updateToolbarButton() {
        if (!this.toolbarButton) return;
        const open = this.isPanelOpen();
        this.toolbarButton.setAttribute('aria-controls', 'backlinks-panel');
        this.toolbarButton.setAttribute('aria-expanded', String(open));
        if (this.status === 'no-workspace') {
            this.toolbarButton.title = 'Backlinks (Open a workspace folder)';
        } else if (this.hasBacklinks()) {
            this.toolbarButton.title = `Backlinks (${this.items.length})`;
        } else {
            this.toolbarButton.title = 'No backlinks';
        }
    }

    requestLoad() {
        const hadPanelFocus = this.isPanelOpen() && this.isPanelFocused();
        this.loading = true;
        this.errorMessage = '';
        const requestId = ++this.requestId;
        if (this.status === 'idle' || this.status === 'error') {
            this.renderState();
            if (hadPanelFocus) {
                const current = document.activeElement;
                if (!current || !this.panel.contains(current) || current.hidden || !current.getClientRects().length) {
                    this.panel.focus({ preventScroll: true });
                }
            }
        }
        this.updateRefreshButtonState();
        this.vscode.postMessage({ type: 'backlinks', action: 'load', requestId });
    }

    updateRefreshButtonState() {
        const refreshButton = this.buttons.refresh;
        if (!refreshButton) return;
        refreshButton.classList.toggle('is-loading', this.loading);
        refreshButton.setAttribute('aria-busy', String(this.loading));
    }

    render(message) {
        if (!message || typeof message !== 'object') return;
        if (message.requestId !== undefined && message.requestId !== this.requestId) return;
        const activeEl = document.activeElement;
        const hadPanelFocus = this.isPanelOpen() && Boolean(activeEl && this.panel.contains(activeEl));
        const wasPanelContainerFocused = activeEl === this.panel;
        const wasFilterFocused = Boolean(this.filterInput && activeEl === this.filterInput);
        const focusedItemId = activeEl?.matches?.('button.backlinks-open-btn')
            ? (activeEl.dataset.backlinkId || '')
            : '';
        this.loading = false;
        this.status = message.status || 'ok';
        this.items = Array.isArray(message.items) ? message.items : [];
        this.totalLinks = Number.isFinite(message.totalLinks) ? message.totalLinks : 0;
        this.truncated = Boolean(message.truncated);
        this.errorMessage = typeof message.message === 'string' ? message.message : '';
        this.updateRefreshButtonState();
        this.renderState();
        if (hadPanelFocus) {
            this.restoreFocusAfterRender({ wasPanelContainerFocused, wasFilterFocused, focusedItemId });
        }
        this.updateToolbarButton();
        this.onAvailabilityChange?.();
    }

    restoreFocusAfterRender({ wasPanelContainerFocused, wasFilterFocused, focusedItemId }) {
        if (wasFilterFocused && this.filterWrap && !this.filterWrap.hidden && this.filterInput) {
            return;
        }
        if (focusedItemId) {
            const target = this.getFocusableListButtons().find(button =>
                (button.dataset.backlinkId || '') === focusedItemId
            );
            if (target) {
                target.focus({ preventScroll: true });
                target.scrollIntoView({ block: 'nearest' });
                return;
            }
            this.focusPanel();
            return;
        }
        const current = document.activeElement;
        if (wasPanelContainerFocused || !current || !this.panel.contains(current) || current.hidden || !current.getClientRects().length) {
            this.focusPanel();
        }
    }

    applyFilter(value) {
        this.query = String(value || '').trim();
        if (this.filterClear) this.filterClear.hidden = !this.filterInput?.value;
        if (this.status === 'ok') {
            this.renderList();
        }
    }

    renderState() {
        if (!this.panel) return;
        this.updateRefreshButtonState();

        const hasItems = this.status === 'ok' && this.items.length > 0;
        if (this.countEl) {
            this.countEl.hidden = !hasItems;
            this.countEl.textContent = hasItems ? String(this.items.length) : '';
        }

        if (this.errorEl) {
            this.errorEl.hidden = true;
            this.errorEl.textContent = '';
        }
        if (this.buttons.retry) {
            this.buttons.retry.hidden = true;
        }
        if (this.noteEl) {
            this.noteEl.hidden = true;
            this.noteEl.textContent = '';
        }

        if (this.loading && this.status !== 'ok') {
            if (this.filterWrap) this.filterWrap.hidden = true;
            this.listEl.hidden = true;
            this.emptyEl.hidden = false;
            this.emptyEl.firstElementChild.textContent = 'Scanning workspace…';
            return;
        }

        if (this.status === 'no-workspace') {
            if (this.filterWrap) this.filterWrap.hidden = true;
            this.listEl.hidden = true;
            this.emptyEl.hidden = false;
            this.emptyEl.firstElementChild.textContent = 'Open a workspace folder to find backlinks.';
            return;
        }

        if (this.status === 'error') {
            if (this.filterWrap) this.filterWrap.hidden = true;
            this.listEl.hidden = true;
            if (this.errorEl) {
                this.errorEl.hidden = false;
                this.errorEl.textContent = this.errorMessage || 'Could not scan workspace backlinks.';
            }
            this.emptyEl.hidden = false;
            this.emptyEl.firstElementChild.textContent = '';
            if (this.buttons.retry) this.buttons.retry.hidden = false;
            return;
        }

        if (!hasItems) {
            if (this.filterWrap) this.filterWrap.hidden = true;
            this.listEl.hidden = true;
            this.emptyEl.hidden = false;
            this.emptyEl.firstElementChild.textContent = this.status === 'ok'
                ? 'No backlinks found.'
                : 'Scanning workspace…';
            if (this.noteEl && this.truncated) {
                this.noteEl.hidden = false;
                this.noteEl.textContent = 'Showing first results; workspace scan limit reached.';
            }
            return;
        }

        if (this.filterWrap) {
            const hideFilter = this.items.length < FILTER_THRESHOLD;
            this.filterWrap.hidden = hideFilter;
            if (hideFilter && this.query) {
                this.query = '';
                if (this.filterInput) this.filterInput.value = '';
                if (this.filterClear) this.filterClear.hidden = true;
            }
        }

        this.renderList();

        if (this.noteEl && this.truncated) {
            this.noteEl.hidden = false;
            this.noteEl.textContent = 'Showing first results; workspace scan limit reached.';
        }
    }

    renderList() {
        const needle = this.query.toLowerCase();
        const visibleItems = needle
            ? this.items.filter(item => {
                const matchText = (item.matches || []).map(match => match.snippet).join(' ');
                const haystack = [item.fileName, item.folderPath, item.relativePath, matchText]
                    .filter(Boolean)
                    .join(' ')
                    .toLowerCase();
                return haystack.includes(needle);
            })
            : this.items;

        if (!visibleItems.length) {
            this.listEl.hidden = true;
            this.emptyEl.hidden = false;
            this.emptyEl.firstElementChild.textContent = 'No matching backlinks.';
            return;
        }

        const fragment = document.createDocumentFragment();
        for (const item of visibleItems) {
            const group = document.createElement('div');
            group.className = 'backlinks-item';
            group.setAttribute('role', 'listitem');

            const cardButton = document.createElement('button');
            cardButton.type = 'button';
            cardButton.className = 'backlinks-open-btn backlinks-card';
            cardButton.dataset.backlinkId = item.id;
            cardButton.title = item.relativePath;

            const fileHeader = document.createElement('span');
            fileHeader.className = 'backlinks-file';

            const fileRow = document.createElement('span');
            fileRow.className = 'backlinks-file-row';

            const fileIcon = document.createElement('span');
            fileIcon.className = 'md-icon md-icon--document';
            fileIcon.setAttribute('aria-hidden', 'true');

            const fileName = document.createElement('span');
            fileName.className = 'backlinks-file-name';
            fileName.textContent = item.fileName;

            fileRow.append(fileIcon, fileName);

            if (item.count > 1) {
                const badge = document.createElement('span');
                badge.className = 'backlinks-file-badge';
                badge.textContent = String(item.count);
                badge.title = `${item.count} links`;
                fileRow.append(badge);
            }

            fileHeader.append(fileRow);

            if (item.folderPath) {
                const folder = document.createElement('span');
                folder.className = 'backlinks-file-folder';
                folder.textContent = item.folderPath;
                fileHeader.append(folder);
            }

            cardButton.append(fileHeader);

            const matches = Array.isArray(item.matches) ? item.matches : [];
            if (matches.length > 0) {
                const matchList = document.createElement('span');
                matchList.className = 'backlinks-matches';
                for (const match of matches) {
                    const matchRow = document.createElement('span');
                    matchRow.className = 'backlinks-match';

                    const lineLabel = document.createElement('span');
                    lineLabel.className = 'backlinks-match-line';
                    lineLabel.textContent = `L${match.line}`;

                    const snippet = document.createElement('span');
                    snippet.className = 'backlinks-match-snippet';
                    snippet.textContent = match.snippet;

                    matchRow.append(lineLabel, snippet);
                    matchList.append(matchRow);
                }
                if (item.count > matches.length) {
                    const more = document.createElement('span');
                    more.className = 'backlinks-more';
                    more.textContent = `+${item.count - matches.length} more`;
                    matchList.append(more);
                }
                cardButton.append(matchList);
            }

            group.append(cardButton);
            fragment.append(group);
        }

        this.listEl.replaceChildren(fragment);
        this.emptyEl.hidden = true;
        this.listEl.hidden = false;
    }

    action(actionName) {
        if (actionName === 'close') {
            this.show(false);
            this.focusEditor();
            return;
        }
        if (actionName === 'refresh' || actionName === 'retry') {
            this.requestLoad();
        }
    }

    visibleHeaderButtons() {
        const buttons = [];
        if (this.switcherButton && !this.switcherButton.hidden && !this.switcherButton.disabled &&
            this.switcherButton.getClientRects().length) {
            buttons.push(this.switcherButton);
        }
        if (this.actions) {
            buttons.push(...[...this.actions.querySelectorAll('button')].filter(button =>
                !button.hidden && !button.disabled && button.getClientRects().length
            ));
        }
        return buttons;
    }

    getFocusableListButtons() {
        if (!this.listEl || this.listEl.hidden) return [];
        return [...this.listEl.querySelectorAll('button.backlinks-open-btn')].filter(button =>
            !button.hidden && !button.disabled && button.getClientRects().length
        );
    }

    moveHeaderFocus(direction) {
        const buttons = this.visibleHeaderButtons();
        if (!buttons.length) return false;
        const current = buttons.indexOf(document.activeElement);
        let target;
        if (direction === 'first') target = 0;
        else if (direction === 'last') target = buttons.length - 1;
        else if (current === -1) target = direction === 'left' ? buttons.length - 1 : 0;
        else target = (current + (direction === 'right' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[target].focus({ preventScroll: true });
        return true;
    }

    moveListFocus(direction) {
        const buttons = this.getFocusableListButtons();
        if (!buttons.length) return false;
        const current = buttons.indexOf(document.activeElement);
        if (direction === 'up' && current === 0) {
            if (this.filterWrap && !this.filterWrap.hidden && this.filterInput) {
                this.filterInput.focus({ preventScroll: true });
                return true;
            }
            return this.moveHeaderFocus('first');
        }
        let target;
        if (direction === 'first') target = 0;
        else if (direction === 'last') target = buttons.length - 1;
        else if (direction === 'down') target = current === -1 ? 0 : Math.min(buttons.length - 1, current + 1);
        else target = current === -1 ? buttons.length - 1 : Math.max(0, current - 1);
        buttons[target].focus({ preventScroll: true });
        buttons[target].scrollIntoView({ block: 'nearest' });
        return true;
    }

    moveVerticalInPanel(direction, target) {
        if (this.filterWrap?.contains(target)) {
            if (direction === 'down') return this.moveListFocus('first');
            if (direction === 'up') return this.moveHeaderFocus('first');
            return false;
        }
        if (this.listEl?.contains(target)) {
            return this.moveListFocus(direction);
        }
        if (this.buttons.retry && target === this.buttons.retry) {
            if (direction === 'up') return this.moveHeaderFocus('first');
            return false;
        }
        if (direction === 'down') {
            if (this.filterWrap && !this.filterWrap.hidden && this.filterInput) {
                this.filterInput.focus({ preventScroll: true });
                return true;
            }
            if (this.moveListFocus('first')) return true;
            const retryButton = this.buttons.retry;
            if (retryButton && !retryButton.hidden && !retryButton.disabled && retryButton.getClientRects().length) {
                retryButton.focus({ preventScroll: true });
                return true;
            }
        }
        return false;
    }

    handleCursorMove(direction) {
        if (!this.isPanelOpen() || !this.panel.contains(document.activeElement)) return false;
        if (direction === 'right' && this.filterInput && document.activeElement === this.filterInput) {
            const offset = Math.min(this.filterInput.value.length, (this.filterInput.selectionEnd ?? 0) + 1);
            this.filterInput.setSelectionRange(offset, offset);
            return true;
        }
        if (direction === 'up' || direction === 'down') {
            if (!this.shouldSuppressCtrlNav(direction, true)) {
                this.recordCtrlNav(direction, true);
                this.moveVerticalInPanel(direction, document.activeElement);
            }
        } else if (direction === 'left' || direction === 'right') {
            if (!this.shouldSuppressCtrlNav(direction, true)) {
                this.recordCtrlNav(direction, true);
                if (this.actions?.contains(document.activeElement) ||
                    document.activeElement === this.switcherButton ||
                    document.activeElement === this.panel) {
                    this.moveHeaderFocus(direction);
                } else if (direction === 'left' && this.filterClear && document.activeElement === this.filterClear) {
                    this.filterInput?.focus({ preventScroll: true });
                }
            }
        }
        return true;
    }

    keydownPanel(event) {
        if (event.isComposing || this.composing) return;
        if (this.isSwitcherOpen()) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (this.filterInput && document.activeElement === this.filterInput && this.filterInput.value) {
                this.filterInput.value = '';
                this.applyFilter('');
                return;
            }
            this.action('close');
            return;
        }

        const vertical = getVerticalDirection(event);
        if (vertical && !event.target.closest('[data-side-panel-switcher]')) {
            const isCtrlNav = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
            if (isCtrlNav && this.shouldSuppressCtrlNav(vertical, false)) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (this.moveVerticalInPanel(vertical, event.target)) {
                event.preventDefault();
                event.stopPropagation();
                if (isCtrlNav) this.recordCtrlNav(vertical, false);
                return;
            }
            if (isCtrlNav) {
                event.preventDefault();
                event.stopPropagation();
                this.recordCtrlNav(vertical, false);
                return;
            }
        }

        if (this.filterInput && event.target === this.filterInput) {
            const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || '');
            if (isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
                String(event.key || '').toLowerCase() === 'f') {
                event.preventDefault();
                return;
            }
            if (event.key === 'Enter') {
                const first = this.getFocusableListButtons()[0];
                if (first) {
                    event.preventDefault();
                    first.click();
                }
            }
            return;
        }

        const horizontal = getHorizontalDirection(event);
        if (horizontal) {
            const isCtrlNav = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
            if (isCtrlNav && this.shouldSuppressCtrlNav(horizontal, false)) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (this.actions?.contains(event.target) || event.target === this.switcherButton || event.target === this.panel) {
                event.preventDefault();
                event.stopPropagation();
                this.moveHeaderFocus(horizontal);
                if (isCtrlNav) this.recordCtrlNav(horizontal, false);
                return;
            }
            if ((horizontal === 'left' || horizontal === 'first') && this.filterClear && event.target === this.filterClear) {
                event.preventDefault();
                event.stopPropagation();
                this.filterInput?.focus({ preventScroll: true });
                if (isCtrlNav) this.recordCtrlNav(horizontal, false);
                return;
            }
            if (isCtrlNav) {
                event.preventDefault();
                event.stopPropagation();
                this.recordCtrlNav(horizontal, false);
                return;
            }
        }

        if ((event.key === 'Home' || event.key === 'End') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
            this.listEl?.contains(event.target)) {
            event.preventDefault();
            event.stopPropagation();
            this.moveListFocus(event.key === 'Home' ? 'first' : 'last');
            return;
        }

        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (event.target.closest('input, textarea, select')) return;

        const key = String(event.key || '').toLowerCase();
        if (key === 'r') {
            event.preventDefault();
            event.stopPropagation();
            this.action('refresh');
        } else if (event.key === '/' && this.filterWrap && !this.filterWrap.hidden && this.filterInput) {
            event.preventDefault();
            event.stopPropagation();
            this.filterInput.focus({ preventScroll: true });
            this.filterInput.select();
        }
    }
}
