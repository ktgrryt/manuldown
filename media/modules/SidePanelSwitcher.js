// @ts-nocheck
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

export class SidePanelSwitcher {
    constructor({ onSelect, getActiveView }) {
        this.onSelect = onSelect;
        this.getActiveView = getActiveView;
        this.menu = document.getElementById('side-panel-switcher-menu');
        this.triggers = Array.from(document.querySelectorAll('[data-side-panel-switcher]'));
        this.items = this.menu
            ? Array.from(this.menu.querySelectorAll('[data-side-panel-view]'))
            : [];
        this.anchor = null;
        this.lastKeydownCtrlNav = null;
        this.lastCommandCtrlNav = null;

        if (!this.menu) return;

        for (const trigger of this.triggers) {
            trigger.addEventListener('mousedown', event => event.preventDefault());
            trigger.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                if (!this.menu.hidden && this.anchor === trigger) {
                    this.close({ focusTrigger: event.detail === 0 });
                } else {
                    this.open(trigger, { focus: event.detail === 0 });
                }
            });
            trigger.addEventListener('keydown', event => {
                const vertical = getVerticalDirection(event);
                if (!vertical) return;
                const isCtrlNav = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
                event.preventDefault();
                event.stopPropagation();
                if (isCtrlNav && this.shouldSuppressCtrlNav(vertical, false)) return;
                this.open(trigger, { focus: false });
                this.focusItem(vertical === 'up' ? -1 : 0);
                if (isCtrlNav) this.recordCtrlNav(vertical, false);
            });
        }

        this.menu.addEventListener('mousedown', event => event.preventDefault());
        this.menu.addEventListener('click', event => {
            const item = event.target.closest('[data-side-panel-view]');
            if (!item || item.disabled) return;
            event.preventDefault();
            const view = item.dataset.sidePanelView;
            this.close();
            this.onSelect?.(view, { focus: event.detail === 0 });
        });
        this.menu.addEventListener('keydown', event => {
            if (event.isComposing) return;
            const vertical = getVerticalDirection(event);
            if (vertical) {
                const isCtrlNav = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
                event.preventDefault();
                event.stopPropagation();
                if (isCtrlNav && this.shouldSuppressCtrlNav(vertical, false)) return;
                this.moveFocus(vertical);
                if (isCtrlNav) this.recordCtrlNav(vertical, false);
                return;
            }
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                this.close({ focusTrigger: true });
            } else if (event.key === 'Tab') {
                this.close({ focusTrigger: true });
            } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                this.focusItem(event.key === 'Home' ? 0 : -1);
            }
        });

        const dismissOutside = event => {
            if (this.menu.hidden) return;
            if (!this.menu.contains(event.target) && !this.anchor?.contains(event.target)) {
                this.close();
            }
        };
        document.addEventListener('pointerdown', dismissOutside);
        document.addEventListener('focusin', dismissOutside);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.isComposing || this.menu.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            this.close({ focusTrigger: this.menu.contains(document.activeElement) });
        }, true);
        window.addEventListener('blur', () => this.close());
        window.addEventListener('resize', () => this.positionMenu());
    }

    isOpen() {
        return Boolean(this.menu && !this.menu.hidden);
    }

    shouldSuppressCtrlNav(direction, fromCommand) {
        if (!direction) return false;
        const opposite = fromCommand ? this.lastKeydownCtrlNav : this.lastCommandCtrlNav;
        if (opposite && opposite.direction === direction && Date.now() - opposite.ts < CTRL_NAV_SUPPRESS_WINDOW_MS) {
            if (fromCommand) this.lastKeydownCtrlNav = null;
            else this.lastCommandCtrlNav = null;
            return true;
        }
        return false;
    }

    recordCtrlNav(direction, fromCommand) {
        if (!direction) return;
        const entry = { direction, ts: Date.now() };
        if (fromCommand) this.lastCommandCtrlNav = entry;
        else this.lastKeydownCtrlNav = entry;
    }

    setRecordingPhase(phase) {
        const item = this.items.find(el => el.dataset.sidePanelView === 'transcription');
        if (!item) return;
        if (phase && phase !== 'idle') item.dataset.recordingPhase = phase;
        else delete item.dataset.recordingPhase;
    }

    syncCheckedState() {
        const active = this.getActiveView?.();
        for (const item of this.items) {
            const selected = item.dataset.sidePanelView === active;
            item.setAttribute('aria-checked', String(selected));
            item.classList.toggle('is-active', selected);
        }
    }

    open(trigger, { focus = false } = {}) {
        if (!this.menu || !trigger) return;
        this.close();
        this.anchor = trigger;
        this.syncCheckedState();
        this.menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        this.positionMenu();
        if (focus) {
            const activeIndex = this.items.findIndex(item => item.getAttribute('aria-checked') === 'true');
            this.focusItem(activeIndex >= 0 ? activeIndex : 0);
        }
    }

    close({ focusTrigger = false } = {}) {
        if (!this.menu || this.menu.hidden) return;
        const trigger = this.anchor;
        this.menu.hidden = true;
        trigger?.setAttribute('aria-expanded', 'false');
        this.anchor = null;
        if (focusTrigger && trigger && !trigger.hidden && trigger.getClientRects().length) {
            trigger.focus({ preventScroll: true });
        }
    }

    positionMenu() {
        if (!this.menu || this.menu.hidden || !this.anchor) return;
        const rect = this.anchor.getBoundingClientRect();
        const gap = 4;
        const margin = 8;
        const width = this.menu.offsetWidth;
        const height = this.menu.offsetHeight;
        const below = rect.bottom + gap;
        const above = rect.top - gap - height;
        const top = below + height > window.innerHeight - margin && above >= margin ? above : below;
        this.menu.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))}px`;
        this.menu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
    }

    getEnabledItems() {
        return this.items.filter(item => !item.hidden && !item.disabled);
    }

    focusItem(index) {
        const enabled = this.getEnabledItems();
        if (!enabled.length) return;
        const target = enabled[index < 0 ? enabled.length - 1 : Math.min(index, enabled.length - 1)];
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
    }

    moveFocus(direction) {
        const enabled = this.getEnabledItems();
        if (!enabled.length) return false;
        const current = enabled.indexOf(document.activeElement);
        const index = current === -1
            ? (direction === 'up' ? enabled.length - 1 : 0)
            : (current + (direction === 'down' ? 1 : -1) + enabled.length) % enabled.length;
        this.focusItem(index);
        return true;
    }

    handleCursorMove(direction) {
        if (this.isOpen()) {
            if (direction === 'up' || direction === 'down') {
                if (!this.shouldSuppressCtrlNav(direction, true)) {
                    this.recordCtrlNav(direction, true);
                    this.moveFocus(direction);
                }
            }
            return true;
        }
        if ((direction === 'up' || direction === 'down') && this.triggers.includes(document.activeElement)) {
            if (!this.shouldSuppressCtrlNav(direction, true)) {
                this.recordCtrlNav(direction, true);
                this.open(document.activeElement, { focus: false });
                this.focusItem(direction === 'up' ? -1 : 0);
            }
            return true;
        }
        return false;
    }
}
