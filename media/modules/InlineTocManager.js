// @ts-nocheck
import {
    createMarkdownTableOfContents,
    DEFAULT_INLINE_TOC_MAX_LEVEL,
    normalizeInlineTocMaxLevel
} from './MarkdownHeadingSlug.js';

const TOC_SELECTOR = '[data-mdw-toc="true"]';
const TOC_MAX_LEVEL_ATTR = 'data-mdw-toc-max-level';
const TOC_OPTIONS_BUTTON_CLASS = 'mdw-toc-options-toggle';
const TOC_LEVEL_OPTIONS = [
    { value: 1, label: 'H1' },
    { value: 2, label: 'H1–H2' },
    { value: 3, label: 'H1–H3' },
    { value: 4, label: 'H1–H4' },
    { value: 5, label: 'H1–H5' },
    { value: 6, label: 'H1–H6' },
];
const isEmptyText = value => /^[\s\u200b\u2060\ufeff]*$/.test(value || '');
const childElements = node => Array.from(node?.childNodes || []).filter(child => child.nodeType === 1);

/** A generated, indivisible table of contents inside the editable document. */
export class InlineTocManager {
    constructor(editor, options = {}) {
        this.editor = editor;
        this.beforeChange = options.beforeChange || (() => {});
        this.onChange = options.onChange || (() => {});
        this.onNavigate = options.onNavigate || null;
        this.moveToBlockGap = options.moveToBlockGap || (() => false);
        this.placeBesideBlock = options.placeBesideBlock || (() => false);
        this.keepSelected = options.keepSelected || (() => {});
        this.removeSelected = options.removeSelected || (() => false);
        this.isComposing = options.isComposing || (() => false);
        this.getCaretRect = options.getCaretRect || (range => range.getBoundingClientRect?.());
        this.isMac = !!options.isMac;
        this.shouldSuppressKeydownNav = typeof options.shouldSuppressKeydownNav === 'function'
            ? options.shouldSuppressKeydownNav : null;
        this.recordCtrlNavHandled = typeof options.recordCtrlNavHandled === 'function'
            ? options.recordCtrlNavHandled : null;
        this.initialized = false;
        this.pointerSelecting = false;
        this.composing = false;
        this.levelPicker = null;
        this.pickerBlock = null;
        this.pickerIndex = 0;
        this.pickerMoveOption = null;
    }

    get document() { return this.editor.ownerDocument; }
    get window() { return this.document.defaultView; }

    getBlock(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const block = element?.closest?.(TOC_SELECTOR);
        return block && this.editor.contains(block) ? block : null;
    }

    getItem(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const link = element?.closest?.('a[href]');
        return link && this.getBlock(link) ? link : null;
    }

    getOptionsButton(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const button = element?.closest?.(`.${TOC_OPTIONS_BUTTON_CLASS}`);
        return button && this.getBlock(button) ? button : null;
    }

    getFocusedOptionsButton() {
        const button = this.document.activeElement;
        return button?.classList?.contains(TOC_OPTIONS_BUTTON_CLASS) && this.editor.contains(button) ? button : null;
    }

    getMaxLevel(block) {
        return normalizeInlineTocMaxLevel(block?.getAttribute?.(TOC_MAX_LEVEL_ATTR));
    }

    getMaxLevelLabel(level) {
        const normalized = normalizeInlineTocMaxLevel(level);
        return TOC_LEVEL_OPTIONS.find(option => option.value === normalized)?.label || 'H1–H3';
    }

    setBlockMaxLevelAttribute(block, maxLevel) {
        const normalized = normalizeInlineTocMaxLevel(maxLevel);
        if (normalized === DEFAULT_INLINE_TOC_MAX_LEVEL) {
            if (block.hasAttribute?.(TOC_MAX_LEVEL_ATTR)) block.removeAttribute(TOC_MAX_LEVEL_ATTR);
        } else if (block.getAttribute?.(TOC_MAX_LEVEL_ATTR) !== String(normalized)) {
            block.setAttribute(TOC_MAX_LEVEL_ATTR, String(normalized));
        }
    }

    ensureOptionsButton(block) {
        let button = childElements(block).find(child => child.classList?.contains(TOC_OPTIONS_BUTTON_CLASS));
        if (!button) {
            button = this.document.createElement('button');
            button.type = 'button';
            button.className = TOC_OPTIONS_BUTTON_CLASS;
            button.setAttribute('contenteditable', 'false');
            button.setAttribute('data-exclude-from-markdown', 'true');
            button.setAttribute('aria-haspopup', 'listbox');
            block.insertBefore(button, block.firstChild);
        }
        if (button.textContent) button.textContent = '';
        const description = `Heading levels: ${this.getMaxLevelLabel(this.getMaxLevel(block))}`;
        if (button.title !== description) button.title = description;
        if (button.getAttribute('aria-label') !== description) button.setAttribute('aria-label', description);
        const expanded = this.levelPicker && this.pickerBlock === block ? 'true' : 'false';
        if (button.getAttribute('aria-expanded') !== expanded) button.setAttribute('aria-expanded', expanded);
        return button;
    }

    focusOptionsButton(block) {
        if (!block || !this.editor.contains(block)) return false;
        const button = this.ensureOptionsButton(block);
        button.focus?.({ preventScroll: true });
        this.window.getSelection?.()?.removeAllRanges();
        this.syncSelection();
        button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        return true;
    }

    getNavDirection(event) {
        if (!event || event.shiftKey || event.metaKey || event.altKey) return null;
        if (!event.ctrlKey) {
            return {
                ArrowUp: { navDirection: 'up', isCtrlNav: false },
                ArrowDown: { navDirection: 'down', isCtrlNav: false },
                ArrowLeft: { navDirection: 'left', isCtrlNav: false },
                ArrowRight: { navDirection: 'right', isCtrlNav: false },
            }[event.key] || null;
        }
        if (!this.isMac) return null;
        const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
        const code = typeof event.code === 'string' ? event.code.toLowerCase() : '';
        const keyCode = typeof event.keyCode === 'number' ? event.keyCode
            : (typeof event.which === 'number' ? event.which : null);
        if (key === 'p' || code === 'keyp' || keyCode === 80) return { navDirection: 'up', isCtrlNav: true };
        if (key === 'n' || code === 'keyn' || keyCode === 78) return { navDirection: 'down', isCtrlNav: true };
        if (key === 'b' || code === 'keyb' || keyCode === 66) return { navDirection: 'left', isCtrlNav: true };
        if (key === 'f' || code === 'keyf' || keyCode === 70) return { navDirection: 'right', isCtrlNav: true };
        return null;
    }

    handleCursorMove(direction) {
        if (this.levelPicker) {
            if (direction === 'up' || direction === 'down') {
                this.pickerMoveOption?.(direction === 'down' ? 1 : -1);
            }
            return true;
        }
        const button = this.getFocusedOptionsButton();
        if (button) {
            const block = this.getBlock(button);
            if (!block) return false;
            if (direction === 'up' || direction === 'left') {
                this.placeBeside(block, direction);
            } else if (direction === 'down' || direction === 'right') {
                if (!this.focusItem(block, 0)) this.placeBeside(block, direction);
            }
            return true;
        }
        const item = this.getFocusedItem();
        if (item) {
            if (direction === 'up' || direction === 'left') {
                this.moveItem(item, -1, direction);
            } else if (direction === 'down' || direction === 'right') {
                this.moveItem(item, 1, direction);
            }
            return true;
        }
        return false;
    }

    handleOptionsButtonKeyDown(button, event, { stopImmediate = false } = {}) {
        const block = this.getBlock(button);
        if (!block) return false;
        const key = String(event.key || '').toLowerCase();
        const control = event.ctrlKey && this.isMac;
        const nav = this.getNavDirection(event);
        if (nav) {
            if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.navDirection)) {
                event.preventDefault();
                if (stopImmediate) event.stopImmediatePropagation();
                else event.stopPropagation();
                return true;
            }
            const moved = (nav.navDirection === 'up' || nav.navDirection === 'left')
                ? this.placeBeside(block, nav.navDirection)
                : (this.focusItem(block, 0) || this.placeBeside(block, nav.navDirection));
            if (moved) {
                event.preventDefault();
                if (nav.isCtrlNav) this.recordCtrlNavHandled?.(nav.navDirection, false);
            }
            if (stopImmediate) event.stopImmediatePropagation();
            else if (moved) event.stopPropagation();
            return moved;
        }
        if (event.ctrlKey && !(control && key === 'h')) return false;
        let handled = false;
        if (!event.shiftKey && !event.ctrlKey && (event.key === 'Enter' || event.key === ' ')) {
            handled = this.openLevelPicker(block);
        } else if (!event.shiftKey && (['Backspace', 'Delete', 'Escape'].includes(event.key) || (control && key === 'h'))) {
            handled = this.select(block);
        } else if (event.key === 'Tab' && !event.ctrlKey) {
            handled = event.shiftKey
                ? this.placeBeside(block, 'left')
                : (this.focusItem(block, 0) || this.placeBeside(block, 'right'));
        } else if (event.key === 'Home' && !event.ctrlKey) {
            handled = this.focusOptionsButton(block);
        } else if (event.key === 'End' && !event.ctrlKey) {
            handled = this.focusItem(block, Number.MAX_SAFE_INTEGER) || this.focusOptionsButton(block);
        } else if (!event.ctrlKey) {
            handled = true;
        }
        if (handled) {
            event.preventDefault();
            if (stopImmediate) event.stopImmediatePropagation();
            else event.stopPropagation();
        }
        return handled;
    }

    changeMaxLevel(block, nextLevel) {
        if (!block || !this.editor.contains(block) || this.composing || this.isComposing()) return false;
        const normalized = normalizeInlineTocMaxLevel(nextLevel);
        if (this.getMaxLevel(block) === normalized) return false;
        this.beforeChange();
        this.setBlockMaxLevelAttribute(block, normalized);
        this.renderBlock(block, this.getHeadings());
        this.onChange();
        return true;
    }

    openLevelPicker(block) {
        if (!block || !this.editor.contains(block) || this.composing || this.isComposing()) return false;
        if (!this.focusOptionsButton(block)) return false;
        this.closeLevelPicker(false);
        const currentLevel = this.getMaxLevel(block);
        const picker = this.document.createElement('div');
        picker.className = 'mdw-toc-level-picker';
        picker.setAttribute('role', 'listbox');
        picker.setAttribute('aria-label', 'Table of contents heading level');
        this.levelPicker = picker;
        this.pickerBlock = block;
        const choose = value => {
            this.changeMaxLevel(block, value);
            this.closeLevelPicker(true);
        };
        this.pickerIndex = Math.max(0, TOC_LEVEL_OPTIONS.findIndex(option => option.value === currentLevel));
        const activateOption = (index, focus = false) => {
            this.pickerIndex = index;
            const optionList = childElements(picker);
            optionList.forEach((option, position) => option.classList.toggle('active', position === index));
            if (focus && this.document.activeElement !== optionList[index]) optionList[index]?.focus?.();
        };
        TOC_LEVEL_OPTIONS.forEach(({ value, label }, index) => {
            const option = this.document.createElement('button');
            option.type = 'button';
            option.className = 'mdw-toc-level-option';
            option.textContent = label;
            option.setAttribute('role', 'option');
            option.setAttribute('data-toc-max-level', String(value));
            option.setAttribute('aria-selected', value === currentLevel ? 'true' : 'false');
            option.addEventListener('mousedown', event => event.preventDefault());
            option.addEventListener('click', event => { event.preventDefault(); choose(value); });
            option.addEventListener('focus', () => activateOption(index));
            option.addEventListener('mouseenter', () => activateOption(index, true));
            option.addEventListener('mousemove', () => activateOption(index, true));
            picker.appendChild(option);
        });
        this.pickerMoveOption = (delta) => {
            const options = childElements(picker);
            if (!options.length) return;
            const focused = options.indexOf(this.document.activeElement);
            const current = focused < 0 ? this.pickerIndex : focused;
            const index = (Math.max(0, current) + delta + options.length) % options.length;
            activateOption(index, true);
        };
        picker.addEventListener('keydown', event => {
            if (event.isComposing || event.keyCode === 229) return;
            const options = childElements(picker);
            const focused = options.indexOf(this.document.activeElement);
            const current = focused < 0 ? this.pickerIndex : focused;
            const nav = this.getNavDirection(event);
            if (event.key === 'Escape') {
                event.preventDefault(); event.stopPropagation();
                this.closeLevelPicker(true);
            } else if (nav && (nav.navDirection === 'up' || nav.navDirection === 'down')) {
                event.preventDefault(); event.stopPropagation();
                if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.navDirection)) return;
                this.pickerMoveOption(nav.navDirection === 'down' ? 1 : -1);
                if (nav.isCtrlNav) this.recordCtrlNavHandled?.(nav.navDirection, false);
            } else if (nav && nav.isCtrlNav) {
                event.preventDefault(); event.stopPropagation();
                this.recordCtrlNavHandled?.(nav.navDirection, false);
            } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault(); event.stopPropagation();
                activateOption(event.key === 'Home' ? 0 : options.length - 1, true);
            } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault(); event.stopPropagation();
                const option = options[Math.max(0, current)];
                if (option) choose(Number(option.getAttribute('data-toc-max-level')));
            } else if (event.key === 'Tab') {
                event.preventDefault(); event.stopPropagation();
                this.closeLevelPicker(false);
                if (event.shiftKey) this.focusOptionsButton(block);
                else if (!this.focusItem(block, 0)) this.placeBeside(block, 'right');
            }
        });
        this.document.body.appendChild(picker);
        const anchor = this.ensureOptionsButton(block);
        const rect = anchor?.getBoundingClientRect?.();
        const view = this.document.defaultView;
        if (rect) {
            const viewportWidth = view.innerWidth || 800;
            const viewportHeight = view.innerHeight || 600;
            const measured = picker.getBoundingClientRect?.();
            const width = measured?.width || 120;
            const height = measured?.height || Math.min(220, TOC_LEVEL_OPTIONS.length * 28 + 10);
            const below = rect.bottom + 4;
            const top = below + height <= viewportHeight - 8 ? below : rect.top - height - 4;
            picker.style.left = `${Math.max(8, Math.min(rect.right - width, viewportWidth - width - 8))}px`;
            picker.style.top = `${Math.max(8, Math.min(top, viewportHeight - height - 8))}px`;
        }
        this.ensureOptionsButton(block);
        activateOption(this.pickerIndex, true);
        return true;
    }

    closeLevelPicker(restoreFocus = true) {
        if (!this.levelPicker) return false;
        const block = this.pickerBlock;
        this.levelPicker.remove();
        this.levelPicker = null;
        this.pickerBlock = null;
        this.pickerMoveOption = null;
        if (block && this.editor.contains(block)) {
            this.ensureOptionsButton(block);
            if (restoreFocus) this.focusOptionsButton(block);
        }
        return true;
    }

    getFocusedItem() {
        const range = this.getRange();
        if (range && !range.collapsed) return null;
        const focused = this.getItem(this.document.activeElement);
        if (focused) return focused;
        return range?.collapsed ? this.getItem(range.startContainer) : null;
    }

    focusItem(block, index = 0) {
        const items = Array.from(block.querySelectorAll('a[href]'));
        const item = items[Math.max(0, Math.min(index, items.length - 1))];
        if (!item || !this.editor.contains(block)) return false;
        items.forEach(link => link.setAttribute('tabindex', link === item ? '0' : '-1'));
        item.focus?.({ preventScroll: true });
        const selection = this.window.getSelection?.();
        if (selection) {
            const range = this.document.createRange();
            range.selectNodeContents(item);
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
        }
        this.syncSelection();
        item.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        return true;
    }

    activateItem(item) {
        const href = item.getAttribute('href') || '';
        if (this.onNavigate) this.onNavigate(href);
        else {
            let id = href.slice(1);
            try { id = decodeURIComponent(id); } catch (_error) { /* Preserve literal fragments. */ }
            const headings = this.getHeadings();
            let heading = id
                ? headings.find(item => (item.getAttribute?.('data-mdw-heading-id') || item.id) === id)
                : null;
            if (!heading && id) {
                const candidate = this.document.getElementById(id);
                if (candidate && candidate !== this.editor && this.editor.contains(candidate)) {
                    heading = candidate;
                }
            }
            if (heading && this.editor.contains(heading)) {
                this.editor.focus?.({ preventScroll: true });
                const range = this.document.createRange();
                range.selectNodeContents(heading);
                range.collapse(true);
                const selection = this.window.getSelection?.();
                selection?.removeAllRanges();
                selection?.addRange(range);
                heading.scrollIntoView?.({ block: 'start' });
            }
        }
        this.syncSelection();
        return true;
    }

    moveItem(item, step, direction = step < 0 ? 'left' : 'right') {
        const block = this.getBlock(item);
        const items = Array.from(block.querySelectorAll('a[href]'));
        const index = items.indexOf(item) + step;
        if (index < 0) return this.focusOptionsButton(block);
        if (index >= items.length) return this.placeBeside(block, direction);
        return this.focusItem(block, index);
    }

    createBlock(options = {}) {
        const block = this.document.createElement('div');
        this.prepareBlock(block);
        if (Object.prototype.hasOwnProperty.call(options || {}, 'maxLevel')) {
            this.setBlockMaxLevelAttribute(block, options.maxLevel);
        }
        this.renderBlock(block, this.getHeadings());
        return block;
    }

    prepareBlock(block) {
        const attributes = {
            'data-mdw-toc': 'true', contenteditable: 'false', tabindex: '0',
            role: 'group', 'aria-label': 'Table of contents'
        };
        for (const [name, value] of Object.entries(attributes)) {
            if (block.getAttribute(name) !== value) block.setAttribute(name, value);
        }
        if (!block.classList.contains('mdw-toc-block')) block.classList.add('mdw-toc-block');
    }

    getHeadings() {
        return Array.from(this.editor.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter(heading =>
            !heading.closest(`${TOC_SELECTOR}, [data-mdw-opaque-source], [data-exclude-from-markdown="true"]`));
    }

    renderBlock(block, headings) {
        const button = this.ensureOptionsButton(block);
        const activeItem = this.getFocusedItem();
        const activeIndex = activeItem && block.contains(activeItem)
            ? Array.from(block.querySelectorAll('a[href]')).indexOf(activeItem) : -1;
        const activeHref = activeIndex >= 0 ? activeItem.getAttribute('href') : null;
        const maxLevel = this.getMaxLevel(block);
        let contents = createMarkdownTableOfContents(headings, this.document, { maxLevel });
        if (!contents) {
            contents = this.document.createElement('p');
            contents.className = 'mdw-toc-empty';
            contents.textContent = 'No headings yet';
        }
        Array.from(contents.querySelectorAll('a[href]')).forEach(item => item.setAttribute('tabindex', '-1'));
        const comparable = this.document.createElement('div');
        for (const child of Array.from(block.childNodes)) {
            if (child === button) continue;
            comparable.appendChild(child.cloneNode(true));
        }
        Array.from(comparable.querySelectorAll('a[href]')).forEach(item => item.setAttribute('tabindex', '-1'));
        if (comparable.innerHTML === contents.outerHTML) return false;
        // The selection stays on the object's outer boundaries; replacing its
        // derived list does not change the caret or create an undo step.
        for (const child of Array.from(block.childNodes)) {
            if (child !== button) child.remove();
        }
        block.appendChild(contents);
        if (activeIndex >= 0) {
            const nextIndex = Array.from(block.querySelectorAll('a[href]'))
                .findIndex(item => item.getAttribute('href') === activeHref);
            if (!this.focusItem(block, nextIndex >= 0 ? nextIndex : activeIndex)) this.select(block);
        }
        return true;
    }

    refresh() {
        if (this.levelPicker && !this.editor.contains(this.pickerBlock)) {
            this.closeLevelPicker(false);
        }
        const headings = this.getHeadings();
        let changed = false;
        for (const block of Array.from(this.editor.querySelectorAll(TOC_SELECTOR))) {
            if (block.closest('[data-mdw-opaque-source]')) continue;
            this.prepareBlock(block);
            changed = this.renderBlock(block, headings) || changed;
        }
        return changed;
    }

    setup() {
        if (this.initialized) return;
        this.initialized = true;
        this.editor.addEventListener('mousedown', event => {
            const button = this.getOptionsButton(event.target);
            if (button && event.button === 0) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            if (event.button === 0) this.pointerSelecting = true;
            const block = this.getBlock(event.target);
            if (!block || event.button !== 0 || event.shiftKey) return;
            // The general text-selection handler must not place a caret in the
            // generated list. Links still activate in the delegated click below.
            event.preventDefault();
            event.stopImmediatePropagation();
            const item = this.getItem(event.target);
            if (item) this.focusItem(block, Array.from(block.querySelectorAll('a[href]')).indexOf(item));
            else this.select(block);
        }, true);
        this.editor.addEventListener('click', event => {
            const button = this.getOptionsButton(event.target);
            if (button) {
                event.preventDefault();
                event.stopImmediatePropagation();
                const targetBlock = this.getBlock(button);
                if (this.levelPicker && this.pickerBlock === targetBlock) this.closeLevelPicker(true);
                else this.openLevelPicker(targetBlock);
                return;
            }
            const block = this.getBlock(event.target);
            if (!block) return;
            const link = event.target.closest?.('a[href]');
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.shiftKey) {
                this.normalizeSelection();
                this.syncSelection();
                return;
            }
            if (link && block.contains(link)) {
                if (event.metaKey || event.ctrlKey) this.activateItem(link);
                else this.focusItem(block, Array.from(block.querySelectorAll('a[href]')).indexOf(link));
            } else this.select(block);
        }, true);
        this.editor.addEventListener('keydown', event => {
            const button = this.getFocusedOptionsButton();
            if (!button || event.isComposing || event.keyCode === 229 || this.composing || this.isComposing() ||
                event.metaKey || event.altKey) return;
            this.handleOptionsButtonKeyDown(button, event, { stopImmediate: true });
        }, true);
        this.editor.addEventListener('focusin', event => {
            if (this.getOptionsButton(event.target)) return;
            if (event.target.matches?.(TOC_SELECTOR)) {
                if (!this.focusOptionsButton(event.target)) this.select(event.target);
            } else {
                const item = this.getItem(event.target);
                const range = this.getRange();
                if (item && (!range?.collapsed || this.getItem(range.startContainer) !== item)) {
                    const block = this.getBlock(item);
                    this.focusItem(block, Array.from(block.querySelectorAll('a[href]')).indexOf(item));
                }
            }
        });
        for (const type of ['paste', 'cut', 'drop']) {
            this.editor.addEventListener(type, event => {
                if (!this.getFocusedItem() && !this.getFocusedOptionsButton() &&
                    !(type === 'drop' && (this.getItem(event.target) || this.getOptionsButton(event.target)))) return;
                event.preventDefault();
                event.stopImmediatePropagation();
            }, true);
        }
        this.document.addEventListener('mousedown', event => {
            if (this.levelPicker && !this.levelPicker.contains(event.target) &&
                !this.getOptionsButton(event.target)) {
                this.closeLevelPicker(false);
            }
        });
        this.editor.addEventListener('scroll', () => {
            if (this.levelPicker) this.closeLevelPicker(false);
        }, { passive: true });
        const endPointerSelection = () => {
            if (!this.pointerSelecting) return;
            this.pointerSelecting = false;
            if (!this.composing) this.normalizeSelection();
            this.syncSelection();
        };
        this.document.addEventListener('mouseup', () => {
            this.pointerSelecting = false;
            if (!this.composing) this.normalizeSelection();
            this.syncSelection();
        }, true);
        this.document.addEventListener('pointercancel', endPointerSelection, true);
        this.document.addEventListener('dragstart', endPointerSelection, true);
        this.document.addEventListener('visibilitychange', () => {
            if (this.document.visibilityState === 'hidden') endPointerSelection();
        });
        this.window.addEventListener?.('blur', endPointerSelection);
        this.editor.addEventListener('compositionstart', () => { this.composing = true; });
        this.editor.addEventListener('compositionend', () => { this.composing = false; });
        this.document.addEventListener('selectionchange', () => {
            // Let native drag selection grow normally, then snap its endpoints
            // to object boundaries on release. Keyboard selection snaps at once.
            if (!this.pointerSelecting && !this.composing) this.normalizeSelection();
            this.syncSelection();
        });
        this.refresh();
    }

    getRange() {
        const selection = this.window.getSelection?.();
        return selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    }

    normalizeSelection() {
        const selection = this.window.getSelection?.();
        const range = this.getRange();
        if (!range || !this.editor.contains(range.startContainer) ||
            !this.editor.contains(range.endContainer)) return false;
        // A collapsed range is the navigation cursor, never an editable range.
        if (range.collapsed && this.getItem(range.startContainer)) {
            const item = this.getItem(range.startContainer);
            // Generic browser navigation can land inside a read-only link
            // without focusing it, leaving no visible navigation cursor.
            if (this.document.activeElement === item) return false;
            const block = this.getBlock(item);
            return this.focusItem(block, Array.from(block.querySelectorAll('a[href]')).indexOf(item));
        }
        const startBlock = this.getBlock(range.startContainer);
        const endBlock = this.getBlock(range.endContainer);
        if (!startBlock && !endBlock) return false;
        const backward = !range.collapsed && selection.anchorNode === range.endContainer &&
            selection.anchorOffset === range.endOffset;
        const expanded = range.cloneRange();
        if (startBlock) expanded.setStartBefore(startBlock);
        if (endBlock) expanded.setEndAfter(endBlock);
        // Only expand the endpoint that entered an object: surrounding selected
        // text remains part of the native replacement/delete operation.
        if (typeof selection.setBaseAndExtent === 'function') {
            selection.setBaseAndExtent(
                backward ? expanded.endContainer : expanded.startContainer,
                backward ? expanded.endOffset : expanded.startOffset,
                backward ? expanded.startContainer : expanded.endContainer,
                backward ? expanded.startOffset : expanded.endOffset
            );
        } else {
            selection.removeAllRanges();
            selection.addRange(expanded);
        }
        return true;
    }

    getSelectedBlock(range = this.getRange()) {
        if (!range || range.collapsed || !this.editor.contains(range.startContainer) ||
            !this.editor.contains(range.endContainer)) return null;
        const inside = this.getBlock(range.startContainer);
        if (inside && inside === this.getBlock(range.endContainer)) return inside;
        if (range.startContainer === range.endContainer && range.startContainer.nodeType === 1) {
            const nodes = Array.from(range.startContainer.childNodes).slice(range.startOffset, range.endOffset)
                .filter(node => node.nodeType !== 3 || !isEmptyText(node.textContent));
            if (nodes.length === 1 && nodes[0].nodeType === 1 && nodes[0].matches(TOC_SELECTOR)) return nodes[0];
        }
        return null;
    }

    syncSelection() {
        const selected = this.getSelectedBlock();
        const range = this.getRange();
        for (const block of Array.from(this.editor.querySelectorAll(TOC_SELECTOR))) {
            const index = Array.from(block.parentNode.childNodes).indexOf(block);
            const covered = !range?.collapsed && typeof range?.isPointInRange === 'function' &&
                range.isPointInRange(block.parentNode, index) && range.isPointInRange(block.parentNode, index + 1);
            block.classList.toggle('md-block-whole-selected', block === selected || !!covered);
        }
    }

    select(block) {
        const selection = this.window.getSelection?.();
        if (!selection || !this.editor.contains(block)) return false;
        // A mouse click may originate in another input. Focus the editor before
        // setting its range, but preserve the object's own native Tab focus.
        this.editor.focus?.({ preventScroll: true });
        const range = this.document.createRange();
        range.selectNode(block);
        selection.removeAllRanges();
        selection.addRange(range);
        this.keepSelected(block);
        this.syncSelection();
        return true;
    }

    /** Deleting at the edge of a list item changes the item, but the caret can move on from there. */
    getAdjacentBlock(range, direction, { leavesListItem = false } = {}) {
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return null;
        const inside = this.getBlock(range.startContainer);
        if (inside) return inside;
        const backward = direction === 'backward';
        let container = range.startContainer;
        let candidate;
        if (container.nodeType === 3) {
            const remainder = backward ? container.textContent.slice(0, range.startOffset)
                : container.textContent.slice(range.startOffset);
            if (remainder.replace(/[\u200b\u2060\ufeff]/g, '') !== '') return null;
            candidate = backward ? container.previousSibling : container.nextSibling;
        } else {
            candidate = container.childNodes[range.startOffset + (backward ? -1 : 0)];
        }
        while (container && this.editor.contains(container)) {
            if (!candidate) {
                if (container === this.editor || /^(?:TD|TH|PRE|CODE)$/.test(container.tagName || '') ||
                    (container.tagName === 'LI' && !leavesListItem)) return null;
                candidate = backward ? container.previousSibling : container.nextSibling;
                container = container.parentNode;
                continue;
            }
            if ((candidate.nodeType === 3 && isEmptyText(candidate.textContent)) ||
                (candidate.nodeType === 1 && candidate.tagName === 'BR')) {
                candidate = backward ? candidate.previousSibling : candidate.nextSibling;
                continue;
            }
            return candidate.nodeType === 1 && candidate.matches(TOC_SELECTOR) ? candidate : null;
        }
        return null;
    }

    getVerticalAdjacentBlock(range, direction, onInteriorLine = null) {
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return null;
        const element = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        if (element?.closest('td, th, pre, [contenteditable="false"]')) return null;
        if (range.startContainer === this.editor) return this.getAdjacentBlock(range, direction);
        const backward = direction === 'backward';
        let block = element?.closest('p, h1, h2, h3, h4, h5, h6, li, div, blockquote');
        if (block === this.editor) block = range.startContainer;
        if (!block) return null;
        let boundary = block;
        let adjacent = null;
        while (boundary && boundary !== this.editor) {
            let sibling = backward ? boundary.previousSibling : boundary.nextSibling;
            while (sibling && ((sibling.nodeType === 3 && isEmptyText(sibling.textContent)) ||
                (sibling.nodeType === 1 && sibling.getAttribute('data-exclude-from-markdown') === 'true'))) {
                sibling = backward ? sibling.previousSibling : sibling.nextSibling;
            }
            if (sibling) {
                if (sibling.nodeType === 1 && sibling.matches(TOC_SELECTOR)) adjacent = sibling;
                break;
            }
            boundary = boundary.parentNode;
        }
        if (!adjacent) return null;

        const contents = range.cloneRange();
        contents.selectNodeContents(block);
        // A collapsed P/DIV boundary often has a zero rectangle in Chromium.
        // Measure the rendered text and BRs instead, including empty last lines.
        const rects = Array.from(contents.getClientRects?.() || []).filter(rect => rect.height > 0);
        const caretRect = this.getNavigationCaretRect(range);
        if (caretRect?.height && rects.length) {
            const top = caretRect.top;
            const bottom = caretRect.bottom ?? top + caretRect.height;
            const otherLine = rects.some(rect => backward
                ? (rect.bottom ?? rect.top + rect.height) < top - 1
                : rect.top > bottom + 1);
            if (otherLine) {
                onInteriorLine?.(block, adjacent);
                return null;
            }
            return adjacent;
        }
        // Geometry may be unavailable in an empty/offscreen document. Retain
        // logical boundaries only when they cannot skip an explicit blank line.
        const breaks = block.nodeType === 1 && block.querySelector('br');
        if (breaks && !isEmptyText(block.textContent)) return null;
        return this.getAdjacentBlock(range, direction) === adjacent ? adjacent : null;
    }

    getNavigationCaretRect(range) {
        const direct = range.getBoundingClientRect?.();
        if (direct?.height > 0) return direct;
        const probe = range.cloneRange();
        const measure = (node, atEnd) => {
            if (node.nodeType === 3) {
                const length = node.textContent.length;
                if (!length) return null;
                probe.setStart(node, atEnd ? length - 1 : 0);
                probe.setEnd(node, atEnd ? length : 1);
                const rect = probe.getBoundingClientRect?.();
                return rect?.height > 0 ? rect : null;
            }
            if (node.nodeType !== 1 || node.getAttribute('data-exclude-from-markdown') === 'true') return null;
            if (node.tagName === 'BR' || node.getAttribute('contenteditable') === 'false' || node.tagName === 'IMG') {
                const rect = node.getBoundingClientRect?.();
                return rect?.height > 0 ? rect : null;
            }
            const children = Array.from(node.childNodes);
            if (atEnd) children.reverse();
            for (const child of children) {
                const rect = measure(child, atEnd);
                if (rect) return rect;
            }
            return null;
        };
        const container = range.startContainer;
        if (container.nodeType === 3) return this.getCaretRect(range);
        // Never use the paragraph's bounding box for an element-boundary caret:
        // it covers every wrapped line and would jump over intervening lines.
        for (let index = range.startOffset; index < container.childNodes.length; index++) {
            const rect = measure(container.childNodes[index], false);
            if (rect) return rect;
        }
        for (let index = range.startOffset - 1; index >= 0; index--) {
            const rect = measure(container.childNodes[index], true);
            if (rect) return rect;
        }
        return null;
    }

    moveWithinNeighboringBlock(block, toc, direction) {
        const selection = this.window.getSelection?.();
        if (typeof selection?.modify !== 'function') return false;
        selection.modify('move', direction, 'line');
        const after = this.getRange();
        if (after?.collapsed && (after.startContainer === block || block.contains(after.startContainer))) return true;
        // Read-only blocks can be skipped by native navigation too. If the
        // browser crosses the boundary, stop on the TOC rather than past it.
        return this.enter(toc, direction === 'backward' ? 'up' : 'down');
    }

    /** Enters the table of contents from the block beside it. */
    enter(block, direction) {
        if (!block?.matches(TOC_SELECTOR)) return false;
        if (direction === 'left' || direction === 'right') return this.select(block);
        return (direction === 'up' && this.focusItem(block, Number.MAX_SAFE_INTEGER)) || this.focusOptionsButton(block);
    }

    /** Leaves the table of contents. Between two blocks without a line of their own the caret would not be visible. */
    placeBeside(block, direction) {
        const selection = this.window.getSelection?.();
        if (!selection) return false;
        const before = direction === 'up' || direction === 'left';
        this.editor.focus?.({ preventScroll: true });
        if (this.moveToBlockGap(block, before ? 'up' : 'down', selection, true) ||
            this.placeBesideBlock(block, direction, selection)) {
            this.syncSelection();
            return true;
        }
        const range = this.document.createRange();
        const sibling = before ? block.previousElementSibling : block.nextElementSibling;
        if (sibling && /^(?:P|H[1-6])$/.test(sibling.tagName) &&
            sibling.getAttribute('contenteditable') !== 'false') {
            range.selectNodeContents(sibling);
            range.collapse(!before);
        } else {
            if (before) range.setStartBefore(block);
            else range.setStartAfter(block);
            range.collapse(true);
        }
        selection.removeAllRanges();
        selection.addRange(range);
        this.syncSelection();
        return true;
    }

    moveAcross(selection, direction) {
        const button = this.getFocusedOptionsButton();
        if (button) {
            const block = this.getBlock(button);
            if (!block) return false;
            return direction === 'backward'
                ? this.placeBeside(block, 'left')
                : (this.focusItem(block, 0) || this.placeBeside(block, 'right'));
        }
        if (selection?.rangeCount !== 1) return false;
        const item = this.getFocusedItem();
        if (item) return this.moveItem(item, direction === 'backward' ? -1 : 1);
        const range = selection.getRangeAt(0);
        const selected = this.getSelectedBlock(range);
        if (selected) return this.placeBeside(selected, direction === 'backward' ? 'left' : 'right');
        const adjacent = this.getAdjacentBlock(range, direction, { leavesListItem: true });
        return adjacent ? this.select(adjacent) : false;
    }

    removeBlock(block) {
        if (!this.editor.contains(block)) return false;
        if (this.pickerBlock === block) this.closeLevelPicker(false);
        this.beforeChange();
        if (this.removeSelected(block, this.window.getSelection?.())) {
            this.syncSelection();
            this.onChange();
            return true;
        }
        const range = this.document.createRange();
        range.setStartBefore(block);
        range.collapse(true);
        block.remove();
        if (!this.editor.firstChild) {
            const paragraph = this.document.createElement('p');
            paragraph.appendChild(this.document.createElement('br'));
            this.editor.appendChild(paragraph);
            range.setStart(paragraph, 0);
        }
        const selection = this.window.getSelection?.();
        selection?.removeAllRanges();
        selection?.addRange(range);
        this.syncSelection();
        this.onChange();
        return true;
    }

    insertParagraphAfter(block) {
        let paragraph = block.nextElementSibling;
        let changed = false;
        if (!paragraph || paragraph.tagName !== 'P' || paragraph.getAttribute('data-mdw-code-gap') === 'true') {
            this.beforeChange();
            paragraph = this.document.createElement('p');
            paragraph.appendChild(this.document.createElement('br'));
            block.parentNode.insertBefore(paragraph, block.nextSibling);
            changed = true;
        }
        const handled = this.placeBeside(block, 'right');
        if (changed) this.onChange();
        return handled;
    }

    handleKeyDown(event) {
        if (event.defaultPrevented || event.isComposing || this.composing || this.isComposing() || event.keyCode === 229 ||
            event.metaKey || event.altKey || this.editor.getAttribute('contenteditable') === 'false') return false;
        if (this.levelPicker) return false;
        const focusedButton = this.getFocusedOptionsButton();
        if (focusedButton) return this.handleOptionsButtonKeyDown(focusedButton, event);
        const key = String(event.key || '').toLowerCase();
        const control = event.ctrlKey && this.isMac;
        const focusedItem = this.getFocusedItem();
        if (focusedItem) {
            let handled = false;
            const backward = (!event.ctrlKey && ['ArrowLeft', 'ArrowUp'].includes(event.key)) ||
                (control && ['b', 'p'].includes(key));
            const forward = (!event.ctrlKey && ['ArrowRight', 'ArrowDown'].includes(event.key)) ||
                (control && ['f', 'n'].includes(key));
            const isVertical = ['ArrowUp', 'ArrowDown'].includes(event.key) || (control && ['p', 'n'].includes(key));
            if (!event.shiftKey && (backward || forward)) {
                handled = this.moveItem(focusedItem, backward ? -1 : 1,
                    isVertical ? (backward ? 'up' : 'down') : (backward ? 'left' : 'right'));
            }
            else if (event.key === 'Tab' && !event.ctrlKey) handled = this.moveItem(focusedItem, event.shiftKey ? -1 : 1);
            else if (event.key === 'Enter' && !event.ctrlKey) handled = this.activateItem(focusedItem);
            else if (event.key === 'Home' || event.key === 'End') {
                handled = this.focusItem(this.getBlock(focusedItem), event.key === 'Home' ? 0 : Number.MAX_SAFE_INTEGER);
            } else if (['Backspace', 'Delete', 'Escape'].includes(event.key) || (control && key === 'h')) {
                handled = this.select(this.getBlock(focusedItem));
            } else if (!event.ctrlKey) {
                // Read-only item navigation must not reach the generic list or
                // text-editing handlers, including Shift+arrow and IME startup.
                handled = true;
            }
            if (handled) { event.preventDefault(); event.stopPropagation(); }
            return handled;
        }
        if (event.key === 'Backspace' || event.key === 'Delete' || (control && key === 'h')) {
            this.normalizeSelection();
        }
        const direction = !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowLeft') || (control && key === 'b'))
            ? 'backward' : !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowRight') || (control && key === 'f'))
                ? 'forward' : null;
        const selection = this.window.getSelection?.();
        const selected = this.getSelectedBlock();
        let handled = false;
        if (direction) handled = this.moveAcross(selection, direction);
        else if (selected && !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowUp') || (control && key === 'p'))) {
            handled = this.focusItem(selected, Number.MAX_SAFE_INTEGER) || this.focusOptionsButton(selected);
        } else if (selected && !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowDown') || (control && key === 'n'))) {
            handled = this.focusOptionsButton(selected);
        } else if (selected && event.key === 'Enter' && !event.ctrlKey) {
            handled = this.focusItem(selected) || this.insertParagraphAfter(selected);
        } else if (!event.shiftKey && ((!event.ctrlKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) ||
            (control && ['p', 'n'].includes(key)))) {
            const backward = event.key === 'ArrowUp' || key === 'p';
            const direction = backward ? 'backward' : 'forward';
            const adjacent = this.getVerticalAdjacentBlock(this.getRange(), direction, (block, toc) => {
                handled = this.moveWithinNeighboringBlock(block, toc, direction);
            });
            if (adjacent) handled = this.enter(adjacent, backward ? 'up' : 'down');
        }
        else if (!event.ctrlKey || (control && key === 'h')) {
            const deletion = event.key === 'Backspace' || (control && key === 'h') ? 'backward'
                : event.key === 'Delete' ? 'forward' : null;
            if (deletion) {
                if (selected) handled = this.removeBlock(selected);
                else {
                    const adjacent = this.getAdjacentBlock(this.getRange(), deletion);
                    if (adjacent) handled = this.select(adjacent);
                }
            }
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
        return handled;
    }

    handleBeforeInput(event) {
        if (event.defaultPrevented || event.isComposing || this.composing || this.isComposing() || this.editor.getAttribute('contenteditable') === 'false') return false;
        if (this.getFocusedItem() || this.getFocusedOptionsButton()) {
            event.preventDefault();
            event.stopPropagation();
            return true;
        }
        this.normalizeSelection();
        const range = this.getRange();
        const selected = this.getSelectedBlock(range);
        if (event.inputType?.startsWith('delete')) {
            if (selected) {
                event.preventDefault();
                event.stopPropagation();
                return this.removeBlock(selected);
            }
            const direction = /Backward$/.test(event.inputType)
                ? 'backward'
                : (/Forward$/.test(event.inputType) ? 'forward' : null);
            if (!direction) return false;
            const target = this.getAdjacentBlock(range, direction);
            if (!target) return false;
            event.preventDefault();
            event.stopPropagation();
            return this.select(target);
        }
        return false;
    }
}
