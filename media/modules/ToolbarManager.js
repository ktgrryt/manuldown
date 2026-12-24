// @ts-nocheck
/**
 * ツールバー管理モジュール
 * ツールバーボタンのイベント処理とコマンド実行を担当
 */
import { execEditorCommand } from './ExecCommandHelper.js';

const exportFormats = new Map([
    ['exportPdf', 'PDF'],
    ['exportHtml', 'HTML'],
    ['exportWord', 'DOCX'],
    ['exportMarkdownZip', 'Markdown (ZIP)'],
]);
const documentCommands = new Set(['settings', 'transcribe', 'backlinks', 'export', 'cleanupImages', ...exportFormats.keys()]);

function shouldRefocusEditor(command) {
    return command !== 'table' && command !== 'link' && command !== 'image' && command !== 'footnote' &&
        command !== 'math' && !documentCommands.has(command);
}

export class ToolbarManager {
    constructor(editor, stateManager, options = {}) {
        this.editor = editor;
        this.stateManager = stateManager;
        this.isMacOption = typeof options.isMac === 'boolean' ? options.isMac : null;
        this.shortcutModifier = options.isMac ? 'Cmd' : 'Ctrl';
        this.shouldSuppressKeydownNav = typeof options.shouldSuppressKeydownNav === 'function'
            ? options.shouldSuppressKeydownNav : null;
        this.recordCtrlNavHandled = typeof options.recordCtrlNavHandled === 'function'
            ? options.recordCtrlNavHandled : null;
        this.onInsertTable = options.onInsertTable || null;
        this.onInsertQuote = options.onInsertQuote || null;
        this.onInsertCodeBlock = options.onInsertCodeBlock || null;
        this.onInsertCheckbox = options.onInsertCheckbox || null;
        this.onInsertLink = options.onInsertLink || null;
        this.onInsertImage = options.onInsertImage || null;
        this.onInsertFootnote = options.onInsertFootnote || null;
        this.canInsertFootnote = options.canInsertFootnote || (() => true);
        this.onInsertMath = options.onInsertMath || null;
        this.canInsertMath = options.canInsertMath || (() => true);
        this.onInsertMathBlock = options.onInsertMathBlock || null;
        this.onTranscribe = options.onTranscribe;
        this.onBacklinks = options.onBacklinks || null;
        this.canOpenBacklinks = options.canOpenBacklinks || (() => true);
        this.onOpenSettings = options.onOpenSettings || null;
        this.onCleanupImages = options.onCleanupImages || null;
        this.onExportHtml = options.onExportHtml || null;
        this.onExportWord = options.onExportWord || null;
        this.onExportMarkdownZip = options.onExportMarkdownZip || null;
        this.onExportPdf = options.onExportPdf || null;
        this.onFormatSelectedCells = options.onFormatSelectedCells || null;
        this.onToggleStrikethrough = options.onToggleStrikethrough || null;
        this.onInsertAtCaret = options.onInsertAtCaret || null;
        this.blockFormatting = options.blockFormatting || null;
        this.getSelectedCellFormatState = options.getSelectedCellFormatState || (() => null);
        this.toolbarItemVisibility = options.toolbarItems || {};
        this.commandButtons = new Map();
        this.overflowButtons = new Map();
        this.overflowSelection = null;
        this.focusedFootnoteNumber = null;
        this.focusedTocBlock = null;
        this.focusedFrontMatterBlock = null;
        this.overflowLayoutFrame = null;
        this.exportMenuCloseTimer = null;
        this.activeStateCommands = new Map([
            ['bold', 'bold'],
            ['italic', 'italic'],
            ['strikethrough', 'strikeThrough'],
        ]);
        this.contextStateCommands = new Set([
            'inlinecode',
            'ul',
            'ol',
            'checkbox',
            'quote',
            'codeblock',
            'table',
        ]);
        this.headingLevelCommands = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
        this.tableCellRestrictedCommands = new Set([
            ...this.headingLevelCommands,
            'ul',
            'ol',
            'checkbox',
            'quote',
            'codeblock',
            'mathblock',
            'table',
        ]);
        this.listRestrictedCommands = new Set([
            ...this.headingLevelCommands,
            'quote',
            'codeblock',
            'mathblock',
            'table',
        ]);
    }

    /**
     * ツールバーをセットアップ
     */
    setup() {
        const buttons = document.querySelectorAll('.toolbar > .toolbar-btn');
        Array.from(buttons).forEach(button => {
            const command = button.getAttribute('data-command');
            if (!command) return;
            const shortcutKey = button.getAttribute('data-shortcut-key');
            const fullShortcut = button.getAttribute(this.shortcutModifier === 'Cmd'
                ? 'data-shortcut-mac' : 'data-shortcut-other');
            if (fullShortcut) {
                button.title = `${button.title} (${fullShortcut})`;
            } else if (shortcutKey) {
                button.title = `${button.title} (${this.shortcutModifier}+${shortcutKey})`;
            }
            this.commandButtons.set(command, button);
            if (this.activeStateCommands.has(command) || this.contextStateCommands.has(command)) {
                button.setAttribute('aria-pressed', 'false');
            }
            // Keep caret/selection in the editor when clicking toolbar buttons.
            button.addEventListener('mousedown', (e) => {
                e.preventDefault();
            });
            button.addEventListener('click', (e) => {
                e.preventDefault();
                if (button.disabled) return;
                const command = button.getAttribute('data-command');
                this.executeCommand(command, e);
                // ダイアログを開くコマンドはダイアログ側でフォーカスを管理するため、ここではスキップ
                if (shouldRefocusEditor(command)) this.refocusEditor();
            });
        });

        this.setupOverflow();

        const updateAvailability = () => {
            this.updateCommandAvailability();
            this.updateCommandContextStates();
            this.updateCommandActiveStates();
            this.updateOverflowMenuState();
        };
        const updateToolbarState = () => this.updateToolbarState();
        document.addEventListener('selectionchange', updateAvailability);
        this.editor.addEventListener('keyup', updateToolbarState);
        this.editor.addEventListener('mouseup', updateToolbarState);
        this.editor.addEventListener('input', updateToolbarState);
        this.editor.addEventListener('focus', updateToolbarState);
        this.editor.addEventListener('focusin', (event) => {
            this.focusedFootnoteNumber = this.getFootnoteNumber(event.target);
            this.focusedTocBlock = this.getTocBlock(event.target);
            this.focusedFrontMatterBlock = this.getFrontMatterBlock(event.target);
            this.updateToolbarState();
        });
        this.editor.addEventListener('blur', updateToolbarState);

        this.updateToolbarState();
    }

    setupOverflow() {
        this.toolbar = document.querySelector('.toolbar');
        this.overflowToggle = this.toolbar?.querySelector('.toolbar-overflow-toggle');
        this.overflowMenu = this.toolbar?.querySelector('.toolbar-overflow-menu');
        if (!this.overflowToggle || !this.overflowMenu) return;

        this.toolbarItems = Array.from(this.toolbar.children).filter((item) =>
            item.hasAttribute('data-command') || item.classList.contains('toolbar-separator')
        );
        this.overflowSeparators = new Map();
        this.toolbarItems.forEach((item) => {
            if (item.classList.contains('toolbar-separator')) {
                const separator = document.createElement('div');
                separator.className = 'toolbar-overflow-separator';
                separator.setAttribute('role', 'separator');
                this.overflowMenu.appendChild(separator);
                this.overflowSeparators.set(item, separator);
                return;
            }
            const command = item.getAttribute('data-command');
            const menuItem = this.createOverflowItem(command);
            this.overflowMenu.appendChild(menuItem);
            this.overflowButtons.set(command, menuItem);
            if (command === 'export') {
                this.exportMenu = document.createElement('div');
                this.exportMenu.id = 'toolbar-export-menu';
                this.exportMenu.className = 'toolbar-export-menu';
                this.exportMenu.setAttribute('role', 'menu');
                this.exportMenu.setAttribute('aria-label', 'Export format');
                this.exportMenu.hidden = true;
                for (const trigger of [item, menuItem]) {
                    trigger.setAttribute('aria-haspopup', 'menu');
                    trigger.setAttribute('aria-controls', this.exportMenu.id);
                    trigger.setAttribute('aria-expanded', 'false');
                }
                for (const [format, label] of exportFormats) {
                    this.exportMenu.appendChild(this.createOverflowItem(format, label));
                }
                this.overflowMenu.appendChild(this.exportMenu);

                const scheduleClose = (event) => {
                    if (event.pointerType === 'touch' || this.exportMenu.hidden || this.isExportOnToolbarBar()) return;
                    // Give the pointer time to cross the menu edges.
                    clearTimeout(this.exportMenuCloseTimer);
                    this.exportMenuCloseTimer = setTimeout(() => {
                        if (!this.exportMenu.contains(document.activeElement)) this.setExportMenuOpen(false);
                    }, 150);
                };
                item.addEventListener('keydown', (event) => {
                    const nav = this.getMenuNavDirection(event);
                    if (!nav || (nav.direction !== 'down' && nav.direction !== 'up')) return;
                    if (item.hidden || item.disabled) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) return;
                    this.closeOverflowMenu();
                    this.setExportMenuOpen(true);
                    this.focusOverflowItem(
                        nav.direction === 'up' ? -1 : 0,
                        this.getEnabledOverflowItems(this.exportMenu)
                    );
                    if (nav.isCtrlNav) this.recordCtrlNavHandled?.(nav.direction, false);
                });
                menuItem.addEventListener('pointerenter', (event) => {
                    if (event.pointerType !== 'touch' && !menuItem.disabled) this.setExportMenuOpen(true);
                });
                menuItem.addEventListener('pointerleave', scheduleClose);
                this.exportMenu.addEventListener('pointerenter', () => clearTimeout(this.exportMenuCloseTimer));
                this.exportMenu.addEventListener('pointerleave', scheduleClose);
                this.exportMenu.addEventListener('keydown', (event) => {
                    if (!this.isExportOnToolbarBar()) return;
                    const nav = this.getMenuNavDirection(event);
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        this.setExportMenuOpen(false, { focus: true });
                    } else if (event.key === 'Tab') {
                        this.setExportMenuOpen(false, { focus: true });
                    } else if ((nav && (nav.direction === 'down' || nav.direction === 'up')) || event.key === 'Home' || event.key === 'End') {
                        event.preventDefault();
                        event.stopPropagation();
                        if (nav?.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) return;
                        const items = this.getEnabledOverflowItems(this.exportMenu);
                        const current = items.indexOf(document.activeElement);
                        const index = event.key === 'Home' ? 0 : event.key === 'End' ? -1 :
                            (current + (nav.direction === 'down' ? 1 : -1) + items.length) % items.length;
                        this.focusOverflowItem(index, items);
                        if (nav?.isCtrlNav) this.recordCtrlNavHandled?.(nav.direction, false);
                    } else if (nav?.isCtrlNav) {
                        event.preventDefault();
                        event.stopPropagation();
                        this.recordCtrlNavHandled?.(nav.direction, false);
                    }
                });
            }
        });

        this.overflowToggle.addEventListener('mousedown', (event) => event.preventDefault());
        this.overflowToggle.addEventListener('click', (event) => {
            event.preventDefault();
            if (this.overflowMenu.hidden) this.openOverflowMenu(event.detail === 0);
            else this.closeOverflowMenu();
        });
        this.overflowToggle.addEventListener('keydown', (event) => {
            const nav = this.getMenuNavDirection(event);
            if (!nav || (nav.direction !== 'down' && nav.direction !== 'up')) return;
            event.preventDefault();
            event.stopPropagation();
            if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) return;
            this.openOverflowMenu(false);
            this.focusOverflowItem(nav.direction === 'up' ? -1 : 0);
            if (nav.isCtrlNav) this.recordCtrlNavHandled?.(nav.direction, false);
        });
        this.overflowMenu.addEventListener('keydown', (event) => {
            const inExportMenu = this.exportMenu?.contains(event.target);
            const nav = this.getMenuNavDirection(event);
            if (nav?.direction === 'right' && event.target === this.overflowButtons.get('export')) {
                event.preventDefault();
                event.stopPropagation();
                if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.('right')) return;
                this.setExportMenuOpen(true, { focus: true });
                if (nav.isCtrlNav) this.recordCtrlNavHandled?.('right', false);
            } else if (inExportMenu && (nav?.direction === 'left' || event.key === 'Escape')) {
                event.preventDefault();
                event.stopPropagation();
                if (nav?.isCtrlNav && this.shouldSuppressKeydownNav?.('left')) return;
                this.setExportMenuOpen(false, { focus: true });
                if (nav?.isCtrlNav) this.recordCtrlNavHandled?.('left', false);
            } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                this.closeOverflowMenu({ restoreSelection: true, focusToggle: true });
            } else if (event.key === 'Tab') {
                this.closeOverflowMenu({ focusToggle: true });
            } else if ((nav && (nav.direction === 'down' || nav.direction === 'up')) || event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                event.stopPropagation();
                if (nav?.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) return;
                const items = this.getEnabledOverflowItems(inExportMenu ? this.exportMenu : this.overflowMenu);
                const current = items.indexOf(document.activeElement);
                const index = event.key === 'Home' ? 0 : event.key === 'End' ? -1 :
                    (current + (nav.direction === 'down' ? 1 : -1) + items.length) % items.length;
                this.focusOverflowItem(index, items);
                if (nav?.isCtrlNav) this.recordCtrlNavHandled?.(nav.direction, false);
            } else if (nav?.isCtrlNav) {
                event.preventDefault();
                event.stopPropagation();
                this.recordCtrlNavHandled?.(nav.direction, false);
            }
        });
        this.overflowMenu.addEventListener('scroll', () => this.positionExportMenu());
        document.addEventListener('mousedown', (event) => {
            if (!this.overflowMenu.hidden && !this.overflowMenu.contains(event.target) &&
                !this.overflowToggle.contains(event.target)) {
                this.closeOverflowMenu();
            }
            if (this.exportMenu && !this.exportMenu.hidden && this.isExportOnToolbarBar() &&
                !this.exportMenu.contains(event.target) && !this.commandButtons.get('export')?.contains(event.target)) {
                this.setExportMenuOpen(false);
            }
        });
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            if (!this.overflowMenu.hidden) {
                event.preventDefault();
                this.closeOverflowMenu({ restoreSelection: true, focusToggle: true });
            } else if (this.exportMenu && !this.exportMenu.hidden) {
                event.preventDefault();
                this.setExportMenuOpen(false, { focus: true });
            }
        });

        const scheduleLayout = () => {
            if (this.overflowLayoutFrame !== null) return;
            this.overflowLayoutFrame = requestAnimationFrame(() => {
                this.overflowLayoutFrame = null;
                this.updateOverflowLayout();
            });
        };
        if (typeof ResizeObserver === 'function') {
            this.overflowResizeObserver = new ResizeObserver(scheduleLayout);
            this.overflowResizeObserver.observe(this.toolbar);
            const microphone = this.commandButtons.get('transcribe');
            if (microphone) this.overflowResizeObserver.observe(microphone);
        }
        window.addEventListener('resize', scheduleLayout);
        this.updateOverflowLayout();
    }

    isMacPlatform() {
        if (this.isMacOption !== null) return this.isMacOption;
        return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || '');
    }

    getMenuNavDirection(event) {
        if (!event || event.isComposing || event.shiftKey || event.metaKey || event.altKey) return null;
        if (!event.ctrlKey) {
            if (event.key === 'ArrowDown') return { direction: 'down', isCtrlNav: false };
            if (event.key === 'ArrowUp') return { direction: 'up', isCtrlNav: false };
            if (event.key === 'ArrowLeft') return { direction: 'left', isCtrlNav: false };
            if (event.key === 'ArrowRight') return { direction: 'right', isCtrlNav: false };
            return null;
        }
        if (!this.isMacPlatform()) return null;
        const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
        const code = typeof event.code === 'string' ? event.code.toLowerCase() : '';
        const keyCode = typeof event.keyCode === 'number' ? event.keyCode
            : (typeof event.which === 'number' ? event.which : null);
        if (key === 'p' || code === 'keyp' || keyCode === 80) return { direction: 'up', isCtrlNav: true };
        if (key === 'n' || code === 'keyn' || keyCode === 78) return { direction: 'down', isCtrlNav: true };
        if (key === 'b' || code === 'keyb' || keyCode === 66) return { direction: 'left', isCtrlNav: true };
        if (key === 'f' || code === 'keyf' || keyCode === 70) return { direction: 'right', isCtrlNav: true };
        return null;
    }

    handleCursorMove(direction) {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        if (this.overflowMenu && !this.overflowMenu.hidden) {
            const inExportMenu = !!(this.exportMenu && !this.exportMenu.hidden && this.exportMenu.contains(active));
            if (direction === 'right' && active === this.overflowButtons.get('export')) {
                this.setExportMenuOpen(true, { focus: true });
                return true;
            }
            if (direction === 'left' && inExportMenu) {
                this.setExportMenuOpen(false, { focus: true });
                return true;
            }
            if (direction === 'up' || direction === 'down') {
                const items = this.getEnabledOverflowItems(inExportMenu ? this.exportMenu : this.overflowMenu);
                const current = items.indexOf(active);
                const index = current < 0
                    ? (direction === 'up' ? -1 : 0)
                    : (current + (direction === 'down' ? 1 : -1) + items.length) % items.length;
                this.focusOverflowItem(index, items);
            }
            return true;
        }
        if (this.exportMenu && !this.exportMenu.hidden && this.isExportOnToolbarBar()) {
            if (direction === 'up' || direction === 'down') {
                const items = this.getEnabledOverflowItems(this.exportMenu);
                const current = items.indexOf(active);
                const index = current < 0
                    ? (direction === 'up' ? -1 : 0)
                    : (current + (direction === 'down' ? 1 : -1) + items.length) % items.length;
                this.focusOverflowItem(index, items);
            }
            return true;
        }
        if ((direction === 'up' || direction === 'down') && active) {
            if (active === this.overflowToggle && !this.overflowToggle.hidden) {
                this.openOverflowMenu(false);
                this.focusOverflowItem(direction === 'up' ? -1 : 0);
                return true;
            }
            const exportButton = this.commandButtons.get('export');
            if (exportButton && active === exportButton && !exportButton.hidden && !exportButton.disabled && this.exportMenu) {
                this.closeOverflowMenu();
                this.setExportMenuOpen(true);
                this.focusOverflowItem(direction === 'up' ? -1 : 0, this.getEnabledOverflowItems(this.exportMenu));
                return true;
            }
        }
        return false;
    }

    createOverflowItem(command, label = '') {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'toolbar-overflow-item';
        item.setAttribute('data-command', command);
        item.setAttribute('role', 'menuitem');
        item.tabIndex = -1;
        item.textContent = label;
        item.addEventListener('mousedown', event => event.preventDefault());
        item.addEventListener('click', event => {
            event.preventDefault();
            if (item.disabled) return;
            if (command !== 'export') {
                this.setExportMenuOpen(false);
                this.closeOverflowMenu({ restoreSelection: true });
            }
            this.executeCommand(command, event);
            if (shouldRefocusEditor(command)) this.refocusEditor();
        });
        return item;
    }

    refocusEditor() {
        setTimeout(() => {
            // A new code block may have opened the field for its language by now.
            const active = this.editor.ownerDocument.activeElement;
            if (active === this.editor || !this.editor.contains(active)) this.editor.focus();
        }, 0);
    }

    getToolbarItemPlacement(command) {
        if (exportFormats.has(command)) {
            return this.getToolbarItemPlacement('export') === 'hidden' ? 'hidden' : 'menu';
        }
        const visibility = this.toolbarItemVisibility;
        if (visibility && Object.prototype.hasOwnProperty.call(visibility, command)) {
            const value = visibility[command];
            if (value === 'toolbar' || value === 'menu' || value === 'hidden') return value;
            if (typeof value === 'boolean') return value ? 'toolbar' : 'hidden';
        }
        const button = this.commandButtons.get(command);
        return button?.hasAttribute('data-overflow-only') ? 'menu' : 'toolbar';
    }

    hasConfiguredVisibleItems() {
        return (this.toolbarItems || []).some((item) =>
            item.hasAttribute('data-command') &&
            this.getToolbarItemPlacement(item.getAttribute('data-command')) !== 'hidden'
        );
    }

    isToolbarCommandEnabled(command) {
        if (exportFormats.has(command)) return this.getToolbarItemPlacement('export') !== 'hidden';
        if (command === 'transcribe' && this.commandButtons.get('transcribe')?.hasAttribute('data-recording-phase')) {
            return this.hasConfiguredVisibleItems();
        }
        return this.getToolbarItemPlacement(command) !== 'hidden';
    }

    isToolbarCommandOverflowOnly(command) {
        if (command === 'transcribe' && this.commandButtons.get('transcribe')?.hasAttribute('data-recording-phase')) {
            return false;
        }
        return this.getToolbarItemPlacement(command) === 'menu';
    }

    isExportOnToolbarBar() {
        const button = this.commandButtons.get('export');
        return Boolean(button && !button.hidden);
    }

    syncExportMenuHost() {
        if (!this.exportMenu) return;
        if (this.isExportOnToolbarBar()) {
            if (this.exportMenu.parentNode !== this.toolbar) {
                this.setExportMenuOpen(false);
                this.toolbar.appendChild(this.exportMenu);
            }
            return;
        }
        const overflowTrigger = this.overflowButtons.get('export');
        if (overflowTrigger && overflowTrigger.nextElementSibling !== this.exportMenu) {
            this.setExportMenuOpen(false);
            this.overflowMenu.insertBefore(this.exportMenu, overflowTrigger.nextSibling);
        }
    }

    setToolbarItems(visibility) {
        this.toolbarItemVisibility = visibility && typeof visibility === 'object' && !Array.isArray(visibility)
            ? visibility : {};
        const focused = document.activeElement;
        this.updateOverflowLayout();
        if (focused && this.toolbar?.contains(focused) && (focused.hidden || !this.hasConfiguredVisibleItems())) {
            if (!this.hasConfiguredVisibleItems()) {
                this.closeOverflowMenu();
                this.setExportMenuOpen(false);
                this.editor?.focus?.({ preventScroll: true });
            } else {
                this.closeOverflowMenu({ focusToggle: true });
            }
        }
    }

    getGroupedToolbarItems(buttons) {
        const visible = new Set(buttons);
        const items = [];
        let separator = null;
        for (const item of this.toolbarItems || []) {
            if (item.classList.contains('toolbar-separator')) {
                if (items.length) separator = item;
            } else if (visible.has(item)) {
                if (separator) items.push(separator);
                items.push(item);
                separator = null;
            }
        }
        return items;
    }

    getVisibleToolbarItems(buttonCount) {
        return this.getGroupedToolbarItems(this.toolbarButtons.slice(0, buttonCount));
    }

    updateOverflowLayout() {
        if (!this.overflowToggle) return;
        const toolbarVisible = this.hasConfiguredVisibleItems();
        document.body?.setAttribute('data-toolbar-visible', toolbarVisible ? 'true' : 'false');
        if (!toolbarVisible) {
            this.toolbarButtons = [];
            this.toolbarItems.forEach((item) => { item.hidden = true; });
            this.overflowToggle.hidden = true;
            this.syncExportMenuHost();
            this.updateOverflowMenuState();
            this.closeOverflowMenu();
            this.setExportMenuOpen(false);
            return;
        }
        this.toolbarButtons = this.toolbarItems.filter((item) => {
            if (!item.hasAttribute('data-command')) return false;
            const command = item.getAttribute('data-command');
            return !this.isToolbarCommandOverflowOnly(command) && this.isToolbarCommandEnabled(command);
        });
        // Give the live recording readout space before moving other tools into the menu.
        // getGroupedToolbarItems still lays out the chosen buttons in their original order.
        const microphone = this.commandButtons.get('transcribe');
        if (microphone?.hasAttribute('data-recording-phase')) {
            this.toolbarButtons = [microphone, ...this.toolbarButtons.filter(button => button !== microphone)];
        }
        const hasOverflowOnlyCommands = this.toolbarItems.some((item) => {
            if (!item.hasAttribute('data-command')) return false;
            const command = item.getAttribute('data-command');
            return this.isToolbarCommandOverflowOnly(command) && this.isToolbarCommandEnabled(command);
        });
        if (this.toolbar.clientWidth === 0) {
            this.closeOverflowMenu();
            this.setExportMenuOpen(false);
            return;
        }
        const style = window.getComputedStyle(this.toolbar);
        const available = this.toolbar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const gap = parseFloat(style.columnGap) || 0;
        const widths = new Map();
        this.toolbarItems.forEach((item) => {
            const command = item.getAttribute('data-command');
            item.hidden = Boolean(command) &&
                (this.isToolbarCommandOverflowOnly(command) || !this.isToolbarCommandEnabled(command));
            if (item.hidden) return;
            const itemStyle = window.getComputedStyle(item);
            widths.set(item, item.getBoundingClientRect().width +
                (parseFloat(itemStyle.marginLeft) || 0) + (parseFloat(itemStyle.marginRight) || 0));
        });
        const widthOf = (items) => items.reduce((width, item) => width + widths.get(item), 0) +
            Math.max(0, items.length - 1) * gap;
        const needsOverflow = hasOverflowOnlyCommands ||
            widthOf(this.getVisibleToolbarItems(this.toolbarButtons.length)) > available;
        this.overflowToggle.hidden = !needsOverflow;
        let count = this.toolbarButtons.length;
        if (needsOverflow) {
            const toggleWidth = this.overflowToggle.getBoundingClientRect().width;
            while (count > 0 && widthOf(this.getVisibleToolbarItems(count)) + gap + toggleWidth > available) {
                count--;
            }
        }
        const visible = new Set(this.getVisibleToolbarItems(count));
        this.toolbarItems.forEach((item) => { item.hidden = !visible.has(item); });
        this.syncExportMenuHost();
        this.updateOverflowMenuState();
        if (!needsOverflow) this.closeOverflowMenu({ restoreSelection: !this.overflowMenu.hidden });
        else if (!this.overflowMenu.hidden) this.positionOverflowMenu();
        if (this.exportMenu && !this.exportMenu.hidden) {
            if (!this.isToolbarCommandEnabled('export')) this.setExportMenuOpen(false);
            else if (this.isExportOnToolbarBar()) this.positionExportMenu();
        }
    }

    updateOverflowMenuState() {
        let hasCheckableItems = false;
        const overflowButtons = [];
        this.overflowButtons.forEach((menuItem, command) => {
            const button = this.commandButtons.get(command);
            if (!button) return;
            menuItem.hidden = !button.hidden || !this.isToolbarCommandEnabled(command);
            if (!menuItem.hidden) overflowButtons.push(button);
            menuItem.disabled = button.disabled;
            menuItem.title = button.title;
            menuItem.textContent = (button.getAttribute('aria-label') || button.title || button.textContent.trim())
                .replace(/^Insert\s+/, '').replace(/\s+\([^)]*\)$/, '');
            const pressed = button.getAttribute('aria-pressed');
            if (!menuItem.hidden && pressed !== null) hasCheckableItems = true;
            menuItem.setAttribute('role', pressed === null ? 'menuitem' : 'menuitemcheckbox');
            menuItem.classList.toggle('is-active', pressed === 'true');
            if (pressed === null) menuItem.removeAttribute('aria-checked');
            else menuItem.setAttribute('aria-checked', pressed);
        });
        this.overflowMenu?.classList.toggle('has-checkable-items', hasCheckableItems);
        const visibleItems = new Set(this.getGroupedToolbarItems(overflowButtons));
        this.overflowSeparators?.forEach((separator, original) => {
            separator.hidden = !visibleItems.has(original);
        });
    }

    openOverflowMenu(focusFirst = false) {
        if (this.overflowToggle.hidden || this.overflowToggle.disabled) return;
        this.setExportMenuOpen(false);
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        this.overflowSelection = range && this.editor.contains(range.startContainer) &&
            this.editor.contains(range.endContainer) ? range.cloneRange() : null;
        this.updateToolbarState();
        this.overflowMenu.hidden = false;
        this.overflowToggle.setAttribute('aria-expanded', 'true');
        this.positionOverflowMenu();
        if (focusFirst) this.focusOverflowItem(0);
    }

    closeOverflowMenu({ restoreSelection = false, focusToggle = false } = {}) {
        if (!this.overflowMenu) return;
        if (!this.isExportOnToolbarBar()) this.setExportMenuOpen(false);
        this.overflowMenu.hidden = true;
        this.overflowToggle.setAttribute('aria-expanded', 'false');
        const range = this.overflowSelection;
        this.overflowSelection = null;
        if (restoreSelection && range && this.editor.contains(range.startContainer) && this.editor.contains(range.endContainer)) {
            this.editor.focus({ preventScroll: true });
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }
        if (focusToggle && !this.overflowToggle.hidden) this.overflowToggle.focus({ preventScroll: true });
    }

    positionOverflowMenu() {
        const anchor = this.overflowToggle.getBoundingClientRect();
        const width = this.overflowMenu.getBoundingClientRect().width;
        const top = Math.min(anchor.bottom + 4, window.innerHeight - 60);
        this.overflowMenu.style.left = `${Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))}px`;
        this.overflowMenu.style.top = `${Math.max(8, top)}px`;
        this.overflowMenu.style.maxHeight = `${Math.max(40, window.innerHeight - Math.max(8, top) - 8)}px`;
        this.positionExportMenu();
    }

    positionExportMenu() {
        const menu = this.exportMenu;
        if (!menu || menu.hidden) return;

        const margin = 8;
        menu.style.maxHeight = '';
        const { width, height } = menu.getBoundingClientRect();
        if (this.isExportOnToolbarBar()) {
            const anchor = this.commandButtons.get('export').getBoundingClientRect();
            const gap = 4;
            const below = window.innerHeight - margin - anchor.bottom - gap;
            const above = anchor.top - gap - margin;
            const openBelow = below >= height || below >= above;
            const availableHeight = Math.max(0, openBelow ? below : above);
            menu.style.maxHeight = `${availableHeight}px`;
            const top = openBelow ? anchor.bottom + gap : anchor.top - gap - Math.min(height, availableHeight);
            const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - margin - width));
            menu.style.left = `${left}px`;
            menu.style.top = `${Math.max(margin, top)}px`;
            return;
        }

        const parent = this.overflowMenu.getBoundingClientRect();
        const anchor = this.overflowButtons.get('export').getBoundingClientRect();
        if (anchor.bottom <= parent.top || anchor.top >= parent.bottom) {
            this.setExportMenuOpen(false, { focus: menu.contains(document.activeElement) });
            return;
        }

        const overlap = 6;
        const right = parent.right - overlap;
        let left = right + width <= window.innerWidth - margin ? right : parent.left + overlap - width;
        let top = Math.min(Math.max(parent.top, anchor.top), window.innerHeight - margin - height);

        if (left < margin) {
            const gap = 4;
            left = anchor.left;
            const below = window.innerHeight - margin - anchor.bottom - gap;
            const above = anchor.top - gap - margin;
            const openBelow = below >= height || below >= above;
            const availableHeight = Math.max(0, openBelow ? below : above);
            menu.style.maxHeight = `${availableHeight}px`;
            top = openBelow ? anchor.bottom + gap : anchor.top - gap - Math.min(height, availableHeight);
        }

        menu.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - margin - width))}px`;
        menu.style.top = `${Math.max(margin, top)}px`;
    }

    setExportMenuOpen(open, { focus = false } = {}) {
        if (!this.exportMenu) return;
        clearTimeout(this.exportMenuCloseTimer);
        const onBar = this.isExportOnToolbarBar();
        const toolbarTrigger = this.commandButtons.get('export');
        const overflowTrigger = this.overflowButtons.get('export');
        const trigger = onBar ? toolbarTrigger : overflowTrigger;
        toolbarTrigger?.setAttribute('aria-expanded', String(onBar && open));
        overflowTrigger?.setAttribute('aria-expanded', String(!onBar && open));
        this.exportMenu.hidden = !open;
        if (open) {
            if (focus && !onBar) trigger?.scrollIntoView({ block: 'nearest' });
            this.positionExportMenu();
        }
        if (focus) {
            const target = this.exportMenu.hidden ? trigger : this.exportMenu.firstElementChild;
            target?.focus({ preventScroll: true });
        }
    }

    getEnabledOverflowItems(menu = this.overflowMenu) {
        return Array.from(menu.children).filter(item => item.tagName === 'BUTTON' && !item.hidden && !item.disabled);
    }

    focusOverflowItem(index, items = this.getEnabledOverflowItems()) {
        const item = items[index < 0 ? items.length - 1 : index];
        item?.focus({ preventScroll: true });
        item?.scrollIntoView({ block: 'nearest' });
    }

    /**
     * フォーマットコマンドを実行
     * @param {string} command - 実行するコマンド
     */
    executeCommand(command, event) {
        if (command === 'export') {
            if (this.isExportOnToolbarBar()) {
                this.closeOverflowMenu();
                const open = this.exportMenu?.hidden;
                this.setExportMenuOpen(open, { focus: open });
                return;
            }
            if (this.overflowMenu?.hidden) this.openOverflowMenu();
            // Clicking Export moves focus into the submenu if it opened on hover.
            const open = this.exportMenu?.hidden || !this.exportMenu?.contains(document.activeElement);
            this.setExportMenuOpen(open, { focus: true });
            return;
        }
        if (command === 'exportHtml') {
            if (this.onExportHtml) this.onExportHtml();
            return;
        }
        if (command === 'exportWord') {
            this.onExportWord?.();
            return;
        }
        if (command === 'exportMarkdownZip') {
            this.onExportMarkdownZip?.();
            return;
        }
        if (command === 'exportPdf') {
            if (this.onExportPdf) this.onExportPdf();
            return;
        }
        if (command === 'transcribe') {
            this.onTranscribe?.(event);
            return;
        }
        if (command === 'backlinks') {
            this.onBacklinks?.(event);
            return;
        }
        if (command === 'settings') {
            if (this.onOpenSettings) this.onOpenSettings();
            return;
        }
        if (command === 'cleanupImages') {
            this.onCleanupImages?.();
            return;
        }

        // Check before focusing the editor: read-only objects and front matter
        // must reject all formatting/block commands before mutating DOM or focus.
        if (this.isSelectionOnReadOnlyObject() || this.isSelectionOnFrontMatter()) {
            this.updateToolbarState();
            return;
        }

        // Cell and row/column selections are independent of the native text
        // range. Format that selection before focus can create a new caret.
        if (this.onFormatSelectedCells?.(command)) {
            this.updateToolbarState();
            return;
        }

        this.editor.focus();

        if (['footnote', 'math', 'inlinecode', 'bold', 'italic', 'strikethrough', 'link', 'image'].includes(command)) {
            this.onInsertAtCaret?.();
        }

        if (command === 'footnote') {
            if (this.canInsertFootnote() && this.onInsertFootnote) this.onInsertFootnote();
            this.updateToolbarState();
            return;
        }

        if (command === 'math') {
            if (this.canInsertMath() && this.onInsertMath) this.onInsertMath();
            this.updateToolbarState();
            return;
        }

        if (command === 'inlinecode') {
            this.toggleInlineCode();
            this.updateToolbarState();
            return;
        }

        const isTableCellRestrictedCommand =
            !!command && this.tableCellRestrictedCommands.has(command);
        if (isTableCellRestrictedCommand && this.isSelectionInTableCellContext()) {
            return;
        }

        if (command === 'bold' && this.isSelectionInHeadingContext()) {
            this.updateToolbarState();
            return;
        }

        if (this.listRestrictedCommands.has(command) && this.isSelectionInListContext()) {
            this.updateToolbarState();
            return;
        }

        if ((command === 'codeblock' || command === 'mathblock' || command === 'table' ||
            command === 'checkbox' || command === 'ul' || command === 'ol' ||
            command === 'bold' || command === 'italic' || command === 'strikethrough' ||
            command === 'link' ||
            this.headingLevelCommands.has(command)) && this.isSelectionInCodeBlockContext()) {
            this.updateToolbarState();
            return;
        }

        if (command === 'image' && (this.isSelectionInCodeBlockContext() || this.isSelectionTouchingInlineCode())) {
            this.updateToolbarState();
            return;
        }

        if (command === 'table' && this.onInsertTable) {
            this.onInsertTable();
            return;
        }

        if (command === 'quote' && this.onInsertQuote) {
            this.onInsertQuote();
            return;
        }

        if (command === 'codeblock' && this.onInsertCodeBlock) {
            this.onInsertCodeBlock();
            return;
        }

        if (command === 'mathblock' && this.onInsertMathBlock) {
            this.onInsertMathBlock();
            return;
        }

        if (this._formatSelectedBlocks(command)) {
            this.updateToolbarState();
            return;
        }

        if (command === 'checkbox' && this.onInsertCheckbox) {
            this.onInsertCheckbox();
            return;
        }

        if (command === 'link' && this.onInsertLink) {
            this.onInsertLink();
            return;
        }

        if (command === 'image' && this.onInsertImage) {
            this.onInsertImage();
            return;
        }

        // Formatting cannot start inside inline code that has no text yet.
        if (['bold', 'italic', 'strikethrough'].includes(command) && this._isCaretInEmptyInlineCode()) {
            this.updateToolbarState();
            return;
        }

        if ((command === 'bold' || command === 'italic') && !this.normalizeEmphasisSelection(command)) {
            this.updateToolbarState();
            return;
        }

        // コマンド実行前に状態を保存
        this.stateManager.saveState();
        this._clearTransientInlineCodeAnchorsBeforeExecCommand();

        switch (command) {
            case 'bold':
                execEditorCommand('bold', null);
                break;
            case 'italic':
                execEditorCommand('italic', null);
                break;
            case 'strikethrough':
                this.onToggleStrikethrough?.();
                this.blockFormatting?.prepareStrikethrough();
                execEditorCommand('strikeThrough', null);
                break;
            case 'h1':
            case 'h2':
            case 'h3':
            case 'h4':
            case 'h5':
            case 'h6':
                this.formatBlock(this.getActiveHeadingCommand() === command ? 'p' : command);
                break;
            case 'ul':
                this._executeListCommand('ul');
                break;
            case 'ol':
                this._executeListCommand('ol');
                break;
        }

        this.updateToolbarState();
    }

    /** Headings and lists where the browser's commands would change the text. */
    _formatSelectedBlocks(command) {
        const isHeading = this.headingLevelCommands.has(command);
        if (!this.blockFormatting || (!isHeading && !['ul', 'ol', 'checkbox'].includes(command))) return false;
        const getRange = () => command === 'checkbox' ? this.blockFormatting.getRangeAcrossBlocks()
            : this.blockFormatting.getRange() || (isHeading ? null : this.blockFormatting.getRangeInItemBody());
        if (!getRange()) return false;

        this.stateManager.saveState();
        this._clearTransientInlineCodeAnchorsBeforeExecCommand();
        const range = getRange();
        if (isHeading) {
            this.blockFormatting.setTag(range, this.getActiveHeadingCommand() === command ? 'p' : command);
        } else if (!this.blockFormatting.toggleList(range, command)) {
            return false;
        }
        this._dispatchEditorInputEvent();
        return true;
    }

    _executeListCommand(command) {
        if (this.isSelectionInHeadingContext()) {
            this.formatBlock('p');
        }
        if (!this.convertCheckboxListItemToListType(command)) {
            const marker = this._placeCollapsedCaretMarker();
            execEditorCommand(command === 'ol' ? 'insertOrderedList' : 'insertUnorderedList', null);
            this._restoreCollapsedCaretMarker(marker);
            const didUnwrap = this._unwrapListsFromParagraphs();
            if (this._wrapBareLineAtCaret() || didUnwrap) {
                this._dispatchEditorInputEvent();
            }
        }
    }

    /** Leaving a list, the browser can put the text of an empty item outside of any block. */
    _wrapBareLineAtCaret() {
        const doc = this.editor.ownerDocument;
        const selection = doc?.defaultView?.getSelection?.();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return false;
        const isContainer = (node) => node === this.editor || node?.nodeName === 'BLOCKQUOTE' ||
            !!node?.matches?.('.mdw-callout-content, .mdw-footnote-content');
        const isInline = (node) => node && (node.nodeType === 3 || /^(?:A|B|BR|CODE|DEL|EM|I|IMG|S|SPAN|STRIKE|STRONG|SUP)$/.test(node.nodeName));
        let node = range.startContainer;
        if (isContainer(node)) node = node.childNodes[range.startOffset] || node.lastChild;
        while (node && !isContainer(node.parentNode)) node = node.parentNode;
        if (!isInline(node) || node.nodeName === 'BR') return false;
        while (isInline(node.previousSibling) && node.previousSibling.nodeName !== 'BR') node = node.previousSibling;
        const line = [];
        for (let next = node; isInline(next) && line[line.length - 1]?.nodeName !== 'BR'; next = next.nextSibling) line.push(next);
        const text = line.map(item => item.textContent).join('');
        if (text.trim() === '' && !text.includes('\u00a0')) return false;
        const { startContainer, startOffset } = range;
        const paragraph = doc.createElement('p');
        node.before(paragraph);
        paragraph.append(...line);
        if (paragraph.lastChild.nodeName === 'BR') paragraph.lastChild.remove();
        const isEmpty = text.trim() === '' && !paragraph.querySelector('img, span, sup, code');
        if (isEmpty) paragraph.replaceChildren(doc.createElement('br'));
        if (!isEmpty && paragraph.contains(startContainer)) selection.collapse(startContainer, startOffset);
        else selection.collapse(paragraph, isEmpty ? 0 : paragraph.childNodes.length);
        return true;
    }

    /**
     * Remove non-editable inline-code caret anchors and temporary caret-anchor
     * text controls before native execCommand runs. Chromium breaks list and
     * block conversions when a leading inline code starts with an atomic
     * contenteditable="false" span, and cloning text nodes drops mdwCaretAnchor
     * provenance so temporary FEFF/ZWSP anchors leak into Markdown.
     */
    _clearTransientInlineCodeAnchorsBeforeExecCommand() {
        if (!this.editor || typeof this.editor.querySelectorAll !== 'function') return;

        const doc = this.editor.ownerDocument || document;
        const win = doc?.defaultView || window;
        const selection = typeof win?.getSelection === 'function' ? win.getSelection() : null;
        const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const hasEditorRange = !!(
            range &&
            range.startContainer &&
            range.endContainer &&
            typeof this.editor.contains === 'function' &&
            this.editor.contains(range.startContainer) &&
            this.editor.contains(range.endContainer)
        );
        const start = hasEditorRange ? { container: range.startContainer, offset: range.startOffset } : null;
        const end = hasEditorRange ? { container: range.endContainer, offset: range.endOffset } : null;
        const isBackward = !!(
            hasEditorRange &&
            !range.collapsed &&
            selection.anchorNode === range.endContainer &&
            selection.anchorOffset === range.endOffset &&
            selection.focusNode === range.startContainer &&
            selection.focusOffset === range.startOffset
        );
        const endpoints = [start, end].filter(Boolean);

        const childIndex = (node) => {
            const parent = node?.parentNode;
            if (!parent?.childNodes) return -1;
            return Array.prototype.indexOf.call(parent.childNodes, node);
        };
        const adjustForNodeRemoval = (node) => {
            const parent = node?.parentNode;
            const index = childIndex(node);
            if (!parent || index < 0) return;
            for (const endpoint of endpoints) {
                if (endpoint.container === node || (typeof node.contains === 'function' && node.contains(endpoint.container))) {
                    endpoint.container = parent;
                    endpoint.offset = index;
                } else if (endpoint.container === parent && endpoint.offset > index) {
                    endpoint.offset -= 1;
                }
            }
        };

        let changed = false;

        const leftMarkers = Array.from(this.editor.querySelectorAll('code [data-inline-code-left-caret-anchor="true"]'));
        for (const marker of leftMarkers) {
            if (marker.closest?.('pre')) continue;
            adjustForNodeRemoval(marker);
            marker.remove();
            changed = true;
        }

        if (typeof doc?.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
            const walker = doc.createTreeWalker(this.editor, NodeFilter.SHOW_TEXT);
            const textNodes = [];
            let current;
            while ((current = walker.nextNode())) {
                if (current.mdwCaretAnchor) {
                    textNodes.push(current);
                }
            }
            for (const textNode of textNodes) {
                const raw = textNode.textContent || '';
                const anchor = textNode.mdwCaretAnchor;
                const character = typeof anchor === 'string' ? anchor : anchor?.character;
                const anchorOffset = typeof anchor === 'string'
                    ? raw.indexOf(character)
                    : (typeof anchor?.offset === 'number' && raw[anchor.offset] === character ? anchor.offset : -1);
                if (anchorOffset < 0) {
                    delete textNode.mdwCaretAnchor;
                    continue;
                }
                const newInlineCode = textNode.parentElement?.closest?.('code[data-is-new="true"]');
                if (newInlineCode && !newInlineCode.closest?.('pre') && raw.length === 1) {
                    continue;
                }
                for (const endpoint of endpoints) {
                    if (endpoint.container === textNode && endpoint.offset > anchorOffset) {
                        endpoint.offset -= 1;
                    }
                }
                const nextText = raw.slice(0, anchorOffset) + raw.slice(anchorOffset + 1);
                delete textNode.mdwCaretAnchor;
                if (nextText === '') {
                    adjustForNodeRemoval(textNode);
                    textNode.remove();
                } else {
                    textNode.textContent = nextText;
                }
                changed = true;
            }
        }

        if (changed && hasEditorRange && selection && start.container?.isConnected && end.container?.isConnected) {
            const clamp = (endpoint) => {
                const max = endpoint.container.nodeType === Node.TEXT_NODE
                    ? (endpoint.container.textContent || '').length
                    : (endpoint.container.childNodes ? endpoint.container.childNodes.length : 0);
                return Math.max(0, Math.min(endpoint.offset, max));
            };
            const startOffset = clamp(start);
            const endOffset = clamp(end);
            try {
                if (isBackward && typeof selection.setBaseAndExtent === 'function') {
                    selection.setBaseAndExtent(end.container, endOffset, start.container, startOffset);
                } else if (typeof doc?.createRange === 'function') {
                    const restored = doc.createRange();
                    restored.setStart(start.container, startOffset);
                    restored.setEnd(end.container, endOffset);
                    selection.removeAllRanges();
                    selection.addRange(restored);
                }
            } catch (_error) {
                // Keep browser selection if boundary normalization rejected the range.
            }
        }
    }

    /**
     * Unwrap lists nested directly inside <p> elements (e.g. <p><ol>...</ol></p>),
     * which Chromium produces when execCommand('insertOrderedList'/'insertUnorderedList')
     * converts paragraphs and which serialize with spurious blank lines.
     */
    _unwrapListsFromParagraphs() {
        if (!this.editor || typeof this.editor.querySelectorAll !== 'function') return false;
        const nestedLists = Array.from(this.editor.querySelectorAll('p > ul, p > ol')).filter(
            (list) => !list.closest?.('pre')
        );
        if (nestedLists.length === 0) return false;

        const doc = this.editor.ownerDocument || document;
        const win = doc?.defaultView || window;
        const selection = typeof win?.getSelection === 'function' ? win.getSelection() : null;
        const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const saved = range && this.editor.contains(range.startContainer) && this.editor.contains(range.endContainer)
            ? {
                startContainer: range.startContainer,
                startOffset: range.startOffset,
                endContainer: range.endContainer,
                endOffset: range.endOffset,
                isBackward: !range.collapsed &&
                    selection.anchorNode === range.endContainer &&
                    selection.anchorOffset === range.endOffset &&
                    selection.focusNode === range.startContainer &&
                    selection.focusOffset === range.startOffset
            }
            : null;

        const isMeaningfulSegment = (nodes) => nodes.some((node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                return (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '').trim() !== '';
            }
            return node.nodeType === Node.ELEMENT_NODE && node.tagName !== 'BR';
        });

        const paragraphs = new Set(nestedLists.map((list) => list.parentElement).filter(Boolean));
        let unwrapped = false;
        for (const paragraph of paragraphs) {
            const parent = paragraph.parentNode;
            if (!parent || paragraph.tagName !== 'P') continue;
            const children = Array.from(paragraph.childNodes);
            let segment = [];
            const flushSegment = () => {
                if (segment.length === 0) return;
                if (isMeaningfulSegment(segment)) {
                    const replacementP = doc.createElement('p');
                    segment.forEach((node) => replacementP.appendChild(node));
                    parent.insertBefore(replacementP, paragraph);
                }
                segment = [];
            };
            for (const child of children) {
                if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')) {
                    flushSegment();
                    parent.insertBefore(child, paragraph);
                } else {
                    segment.push(child);
                }
            }
            flushSegment();
            paragraph.remove();
            unwrapped = true;
        }

        if (unwrapped && saved && selection &&
            saved.startContainer?.isConnected && saved.endContainer?.isConnected &&
            this.editor.contains(saved.startContainer) && this.editor.contains(saved.endContainer)) {
            try {
                if (saved.isBackward && typeof selection.setBaseAndExtent === 'function') {
                    selection.setBaseAndExtent(
                        saved.endContainer, saved.endOffset,
                        saved.startContainer, saved.startOffset
                    );
                } else if (typeof doc?.createRange === 'function') {
                    const restored = doc.createRange();
                    restored.setStart(saved.startContainer, saved.startOffset);
                    restored.setEnd(saved.endContainer, saved.endOffset);
                    selection.removeAllRanges();
                    selection.addRange(restored);
                }
            } catch (_error) {
                // Keep native selection if range boundaries shifted.
            }
        }

        return unwrapped;
    }

    updateToolbarState() {
        this.updateCommandAvailability();
        this.updateCommandContextStates();
        this.updateCommandActiveStates();
        this.updateOverflowMenuState();
    }

    updateCommandAvailability() {
        const onReadOnlyObject = this.isSelectionOnReadOnlyObject();
        const onFrontMatter = this.isSelectionOnFrontMatter();
        const formattingBlocked = onReadOnlyObject || onFrontMatter;
        const inTableCellContext = this.isSelectionInTableCellContext();
        const inHeadingContext = this.isSelectionInHeadingContext();
        const inListContext = this.isSelectionInListContext();
        const inCodeBlockContext = this.isSelectionInCodeBlockContext();
        const activeHeadingCommand = formattingBlocked ? null : this.getActiveHeadingCommand();

        this.commandButtons.forEach((button, command) => {
            const disabledByTable = this.tableCellRestrictedCommands.has(command) && inTableCellContext;
            const disabledBoldInHeading = command === 'bold' && inHeadingContext;
            const isCurrentHeadingLevel =
                this.headingLevelCommands.has(command) &&
                !!activeHeadingCommand &&
                activeHeadingCommand === command;
            const disabledByList = this.listRestrictedCommands.has(command) && inListContext;
            const disabledInCodeBlock = inCodeBlockContext && (
                command === 'codeblock' ||
                command === 'mathblock' ||
                command === 'table' ||
                command === 'link' ||
                command === 'checkbox' ||
                command === 'ul' ||
                command === 'ol' ||
                command === 'bold' ||
                command === 'italic' ||
                command === 'strikethrough' ||
                this.headingLevelCommands.has(command)
            );
            const disabledInlineCode = command === 'inlinecode' && !this.canToggleInlineCode();
            const disabledImageInCode = command === 'image' &&
                (inCodeBlockContext || this.isSelectionTouchingInlineCode());
            const disabledFootnote = command === 'footnote' && !this.canInsertFootnote();
            const disabledMath = command === 'math' && !this.canInsertMath();
            const disabledBacklinks = command === 'backlinks' && !this.canOpenBacklinks();
            const isDisabled =
                (formattingBlocked && !documentCommands.has(command)) ||
                disabledByTable ||
                disabledBoldInHeading ||
                disabledByList ||
                disabledInCodeBlock ||
                disabledInlineCode ||
                disabledImageInCode ||
                disabledFootnote ||
                disabledMath ||
                disabledBacklinks;
            button.disabled = isDisabled;
            button.classList.toggle('is-disabled', isDisabled);
            button.classList.toggle('is-current-heading', isCurrentHeadingLevel);
            if (this.headingLevelCommands.has(command)) {
                button.setAttribute('aria-pressed', isCurrentHeadingLevel ? 'true' : 'false');
            }
            if (isDisabled) {
                button.setAttribute('aria-disabled', 'true');
            } else {
                button.removeAttribute('aria-disabled');
            }
        });
    }

    getFootnoteNumber(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const number = element?.closest?.('sup[data-mdw-footnote-ref], [data-mdw-footnote-backref]');
        return number && this.editor.contains(number) ? number : null;
    }

    isSelectionOnFootnoteNumber() {
        const document = this.editor.ownerDocument;
        if (!document) return false;
        const number = this.getFootnoteNumber(document.activeElement);
        if (number) {
            this.focusedFootnoteNumber = number;
            return true;
        }
        const selection = document.defaultView?.getSelection?.();
        for (let i = 0; i < (selection?.rangeCount || 0); i++) {
            const range = selection.getRangeAt(i);
            if (this.getFootnoteNumber(range.startContainer) || this.getFootnoteNumber(range.endContainer)) return true;
        }
        // Keyboard focus can move into the toolbar or its overflow menu while
        // the editing target is still the number, with no native selection.
        return !selection?.rangeCount && !!this.focusedFootnoteNumber &&
            this.editor.contains(this.focusedFootnoteNumber) && !!this.toolbar?.contains(document.activeElement);
    }

    getTocBlock(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const block = element?.closest?.('[data-mdw-toc="true"]');
        return block && this.editor.contains(block) ? block : null;
    }

    isSelectionOnTocBlock() {
        const document = this.editor.ownerDocument;
        if (!document) return false;
        const focused = this.getTocBlock(document.activeElement);
        if (focused) {
            this.focusedTocBlock = focused;
            return true;
        }
        const selection = document.defaultView?.getSelection?.();
        for (let index = 0; index < (selection?.rangeCount || 0); index++) {
            const range = selection.getRangeAt(index);
            let block = this.getTocBlock(range.startContainer) || this.getTocBlock(range.endContainer);
            // selectNode() places both endpoints in the parent, outside the
            // noneditable block. Protect that whole-object range as well.
            if (!block && !range.collapsed && range.startContainer === range.endContainer &&
                range.endOffset === range.startOffset + 1) {
                block = this.getTocBlock(range.startContainer.childNodes?.[range.startOffset]);
            }
            if (block) {
                this.focusedTocBlock = block;
                return true;
            }
        }
        if (!selection?.rangeCount && this.focusedTocBlock &&
            this.editor.contains(this.focusedTocBlock) && this.toolbar?.contains(document.activeElement)) {
            return true;
        }
        this.focusedTocBlock = null;
        return false;
    }

    getFrontMatterBlock(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const block = element?.closest?.('pre[data-mdw-front-matter], pre[data-mdw-opaque-kind="front-matter"]');
        return block && this.editor.contains(block) ? block : null;
    }

    isSelectionOnFrontMatter() {
        const doc = this.editor.ownerDocument;
        if (!doc) return false;
        const focused = this.getFrontMatterBlock(doc.activeElement);
        if (focused) {
            this.focusedFrontMatterBlock = focused;
            return true;
        }
        const selection = doc.defaultView?.getSelection?.();
        for (let index = 0; index < (selection?.rangeCount || 0); index++) {
            const range = selection.getRangeAt(index);
            let block = this.getFrontMatterBlock(range.startContainer) || this.getFrontMatterBlock(range.endContainer);
            if (!block && !range.collapsed && range.startContainer === range.endContainer &&
                range.endOffset === range.startOffset + 1) {
                block = this.getFrontMatterBlock(range.startContainer.childNodes?.[range.startOffset]);
            }
            if (block) {
                this.focusedFrontMatterBlock = block;
                return true;
            }
        }
        if (!selection?.rangeCount && this.focusedFrontMatterBlock &&
            this.editor.contains(this.focusedFrontMatterBlock) && this.toolbar?.contains(doc.activeElement)) {
            return true;
        }
        this.focusedFrontMatterBlock = null;
        return false;
    }

    isSelectionOnReadOnlyObject() {
        return this.isSelectionOnFootnoteNumber() || this.isSelectionOnTocBlock();
    }

    updateCommandActiveStates() {
        const shouldReflectActiveState = !this.isSelectionOnReadOnlyObject() &&
            !this.isSelectionOnFrontMatter() && this.isSelectionInsideEditor();
        this.activeStateCommands.forEach((nativeCommand, command) => {
            const button = this.commandButtons.get(command);
            if (!button) return;

            const cellState = this.getSelectedCellFormatState(command);
            const isActive =
                !button.disabled &&
                shouldReflectActiveState &&
                (cellState !== null ? cellState : this.isNativeCommandActive(nativeCommand));
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    }

    updateCommandContextStates() {
        const shouldReflectState = !this.isSelectionOnReadOnlyObject() &&
            !this.isSelectionOnFrontMatter() && this.isSelectionInsideEditor();
        const states = shouldReflectState ? this.getContextCommandStates() : {};

        this.contextStateCommands.forEach((command) => {
            const button = this.commandButtons.get(command);
            if (!button) return;

            const isActive = !!states[command];
            button.classList.toggle('is-active', isActive);
            button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    }

    getContextCommandStates() {
        const states = {
            inlinecode: this.isInlineCodeActive(),
            ul: false,
            ol: false,
            checkbox: false,
            quote: false,
            codeblock: false,
            table: false,
        };

        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return states;
        }

        if (this.isSelectionInTableCellContext()) {
            states.table = true;
        }

        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            if (!this.editor.contains(range.startContainer) && !this.editor.contains(range.endContainer)) {
                continue;
            }

            const nodes = [range.startContainer, range.endContainer];
            nodes.forEach((node) => {
                const checkboxListItem = this._getClosestCheckboxListItem(node);
                if (checkboxListItem) {
                    states.checkbox = true;
                } else {
                    const list = this._getClosestListForNode(node);
                    if (list) {
                        if (list.tagName === 'UL') {
                            states.ul = true;
                        } else if (list.tagName === 'OL') {
                            states.ol = true;
                        }
                    }
                }

                if (this._isNodeInBlockquote(node)) {
                    states.quote = true;
                }

                if (this._isNodeInCodeBlock(node)) {
                    states.codeblock = true;
                }

                if (this._isNodeInTable(node)) {
                    states.table = true;
                }
            });
        }

        return states;
    }

    _getInlineCode(node) {
        const element = this._getElementFromNode(node);
        const code = element?.closest('code');
        return code && !code.closest('pre') && this.editor.contains(code) ? code : null;
    }

    _isCaretInEmptyInlineCode() {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const code = range?.collapsed ? this._getInlineCode(range.startContainer) : null;
        return !!code && code.textContent.replace(/[\u200B\u2060\uFEFF]/g, '') === '';
    }

    _getSelectedTextNodes(range) {
        const root = range.commonAncestorContainer || this.editor;
        const nodes = [];
        if (root.nodeType === Node.TEXT_NODE) {
            nodes.push(root);
        } else {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) nodes.push(node);
        }
        // Line feeds between blocks are not text of the document.
        const isBetweenBlocks = (node) => node.data.trim() === '' && [node.previousSibling, node.nextSibling].some((sibling) =>
            /^(?:P|DIV|UL|OL|LI|H[1-6]|BLOCKQUOTE|PRE|TABLE|HR|T[RDH]|TBODY|THEAD)$/.test(sibling?.nodeName));
        return nodes.filter((node) => {
            if (node.parentElement.closest('[contenteditable="false"], [data-exclude-from-markdown="true"]') ||
                !range.intersectsNode(node) || isBetweenBlocks(node)) {
                return false;
            }
            const start = node === range.startContainer ? range.startOffset : 0;
            const end = node === range.endContainer ? range.endOffset : node.length;
            return node.data.slice(start, end).replace(/[\u200B\u2060\uFEFF]/g, '').length > 0;
        });
    }

    normalizeEmphasisSelection(command) {
        // Removing an existing format must still cover the full selection.
        if (this.isNativeCommandActive(command)) return true;
        const selection = window.getSelection();
        if (!selection?.rangeCount) return true;
        const range = selection.getRangeAt(0);
        if (range.collapsed || !this.editor.contains(range.startContainer) ||
            !this.editor.contains(range.endContainer)) return true;

        const portions = this._getSelectedTextNodes(range).map(node => ({
            node,
            start: node === range.startContainer ? range.startOffset : 0,
            end: node === range.endContainer ? range.endOffset : node.length
        }));
        const text = portions.map(({ node, start, end }) => node.data.slice(start, end)).join('');
        if (!text) return false;
        const blockFor = node => this._getElementFromNode(node)?.closest(
            'p, div, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre'
        ) || this.editor;
        const beforeRange = range.cloneRange();
        beforeRange.selectNodeContents(blockFor(range.startContainer));
        beforeRange.setEnd(range.startContainer, range.startOffset);
        const afterRange = range.cloneRange();
        afterRange.selectNodeContents(blockFor(range.endContainer));
        afterRange.setStart(range.endContainer, range.endOffset);
        const before = Array.from(beforeRange.toString()).at(-1) || '';
        const after = Array.from(afterRange.toString())[0] || '';
        const characters = Array.from(text);
        const punctuation = /[\p{P}$+<=>`^|~]/u;
        const ordinary = character => !!character && !/\s/u.test(character) && !punctuation.test(character);
        const invalidStart = punctuation.test(characters[0]) && ordinary(before);
        const invalidEnd = punctuation.test(characters.at(-1)) && ordinary(after);
        if (!invalidStart && !invalidEnd) return true;

        // Keep boundary punctuation outside the format rather than encoding
        // neighboring prose or inserting invisible Markdown separators.
        let start = 0;
        let end = text.length;
        let firstCharacter = 0;
        let lastCharacter = characters.length;
        while (firstCharacter < lastCharacter && /[\s\p{P}$+<=>`^|~]/u.test(characters[firstCharacter])) {
            start += characters[firstCharacter++].length;
        }
        while (lastCharacter > firstCharacter && /[\s\p{P}$+<=>`^|~]/u.test(characters[lastCharacter - 1])) {
            end -= characters[--lastCharacter].length;
        }
        if (start >= end) return false;
        const locate = (offset, atEnd) => {
            for (const portion of portions) {
                const length = portion.end - portion.start;
                if (offset < length || (atEnd && offset === length)) {
                    return { node: portion.node, offset: portion.start + offset };
                }
                offset -= length;
            }
            return null;
        };
        const first = locate(start, false);
        const last = locate(end, true);
        if (!first || !last) return false;
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    canToggleInlineCode() {
        if (this.getSelectedCellFormatState('inlinecode') !== null) return true;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1) return false;
        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer) || !this.editor.contains(range.endContainer)) {
            return false;
        }
        if ([range.startContainer, range.endContainer].some((node) =>
            this._getElementFromNode(node)?.closest('pre, [contenteditable="false"], [data-exclude-from-markdown="true"]')
        )) {
            return false;
        }
        if (!range.collapsed) {
            // A selection can cross a code block even when both ends are paragraphs.
            if (Array.from(this.editor.querySelectorAll('pre')).some((pre) => range.intersectsNode(pre))) {
                return false;
            }
            return this._getSelectedTextNodes(range).length > 0;
        }
        return true;
    }

    isInlineCodeActive() {
        const cellState = this.getSelectedCellFormatState('inlinecode');
        if (cellState !== null) return cellState;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1) return false;
        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer) || !this.editor.contains(range.endContainer)) {
            return false;
        }
        if (range.collapsed) return !!this._getInlineCode(range.startContainer);
        const nodes = this._getSelectedTextNodes(range);
        return nodes.length > 0 && nodes.every((node) => !!this._getInlineCode(node));
    }

    isSelectionTouchingInlineCode() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return false;
        const range = selection.getRangeAt(0);
        return !!this._getInlineCode(range.startContainer) || !!this._getInlineCode(range.endContainer) ||
            (!range.collapsed && this._getSelectedTextNodes(range).some((node) => !!this._getInlineCode(node)));
    }

    toggleInlineCode() {
        if (!this.canToggleInlineCode()) return false;

        const selection = window.getSelection();
        const range = selection.getRangeAt(0);
        const wasCollapsed = range.collapsed;
        const removeCode = this.isInlineCodeActive();
        this.stateManager.saveState();

        if (wasCollapsed && !removeCode) {
            const code = document.createElement('code');
            code.setAttribute('data-is-new', 'true');
            const text = document.createTextNode('\u200B');
            text.mdwCaretAnchor = { character: '\u200B', text: '\u200B', offset: 0 };
            code.appendChild(text);
            range.insertNode(code);
            range.setStart(text, text.length);
            range.collapse(true);
        } else {
            // Bookmarks survive splitting code elements and formatting across blocks.
            const start = document.createComment('inline-code-start');
            const end = document.createComment('inline-code-end');
            const endRange = range.cloneRange();
            endRange.collapse(false);
            endRange.insertNode(end);
            const startRange = range.cloneRange();
            startRange.collapse(true);
            startRange.insertNode(start);
            const selectedRange = document.createRange();
            selectedRange.setStartAfter(start);
            selectedRange.setEndBefore(end);

            if (removeCode) {
                const codes = wasCollapsed
                    ? [this._getInlineCode(start)]
                    : [...new Set(this._getSelectedTextNodes(selectedRange).map((node) => this._getInlineCode(node)))];
                codes.filter(Boolean).forEach((code) => {
                    const replacement = document.createDocumentFragment();
                    // Keep unselected prefixes and suffixes in their own code spans.
                    if (!wasCollapsed && code.contains(start)) {
                        const before = document.createRange();
                        before.selectNodeContents(code);
                        before.setEndBefore(start);
                        const prefix = code.cloneNode(false);
                        prefix.appendChild(before.extractContents());
                        if (prefix.textContent) replacement.appendChild(prefix);
                    }
                    let suffix = null;
                    if (!wasCollapsed && code.contains(end)) {
                        const after = document.createRange();
                        after.selectNodeContents(code);
                        after.setStartAfter(end);
                        suffix = code.cloneNode(false);
                        suffix.appendChild(after.extractContents());
                    }
                    while (code.firstChild) replacement.appendChild(code.firstChild);
                    if (suffix?.textContent) replacement.appendChild(suffix);
                    code.replaceWith(replacement);
                });
            } else {
                const codes = new Set();
                this._getSelectedTextNodes(selectedRange).forEach((node) => {
                    let code = this._getInlineCode(node);
                    if (!code) {
                        code = document.createElement('code');
                        node.replaceWith(code);
                        code.appendChild(node);
                    }
                    codes.add(code);
                });
                // Adjacent code spans serialize as one Markdown code span. Carry
                // the bookmarks along so the original selection stays intact.
                // Include a neighboring prefix so applying code next to an
                // existing span also merges that pair, without scanning the document.
                // A selected HTML tag becomes text of the code. Its own element only
                // saves the tag, so it cannot take in more text.
                const isTag = (node) => node.getAttribute('contenteditable') === 'false';
                const isSelected = (node) => !!(start.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) &&
                    !!(end.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
                codes.forEach((code) => {
                    let previous = code.previousSibling;
                    while (previous && (previous === start || previous === end ||
                        (previous.nodeType === Node.TEXT_NODE && previous.length === 0))) {
                        previous = previous.previousSibling;
                    }
                    if (previous?.nodeType !== Node.ELEMENT_NODE || previous.tagName !== 'CODE') return;
                    if (!isTag(previous)) {
                        codes.add(previous);
                    } else if (isSelected(previous)) {
                        const text = document.createElement('code');
                        text.append(...previous.childNodes);
                        previous.replaceWith(text);
                        codes.add(text);
                    }
                });
                codes.forEach((code) => {
                    let next = code.nextSibling;
                    while (next) {
                        const between = [];
                        let candidate = next;
                        while (candidate && (candidate === start || candidate === end ||
                            (candidate.nodeType === Node.TEXT_NODE && candidate.length === 0))) {
                            between.push(candidate);
                            candidate = candidate.nextSibling;
                        }
                        if (candidate?.nodeType !== Node.ELEMENT_NODE || candidate.tagName !== 'CODE' ||
                            (isTag(candidate) && !isSelected(candidate))) break;
                        between.forEach((node) => code.appendChild(node));
                        while (candidate.firstChild) code.appendChild(candidate.firstChild);
                        candidate.remove();
                        next = code.nextSibling;
                    }
                });
            }

            range.setStartAfter(start);
            range.setEndBefore(end);
            start.remove();
            end.remove();
            // Bookmark insertion can leave an empty text node between the
            // boundaries. Keep a caret operation collapsed after unwrapping.
            if (wasCollapsed) range.collapse(true);
        }

        selection.removeAllRanges();
        selection.addRange(range);
        this._dispatchEditorInputEvent();
        this.stateManager.commitStateAfterChange?.();
        return true;
    }

    isSelectionInTableCellContext() {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
            for (let i = 0; i < selection.rangeCount; i++) {
                const range = selection.getRangeAt(i);
                if (this._isNodeInTableCell(range.startContainer) || this._isNodeInTableCell(range.endContainer)) {
                    return true;
                }
            }
        }

        // TableManager uses these classes for active table selections.
        return !!this.editor.querySelector('.md-table-cell-selected, .md-table-structure-selected-cell');
    }

    isSelectionInListContext() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return false;
        }

        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            if (!this.editor.contains(range.startContainer) && !this.editor.contains(range.endContainer)) {
                continue;
            }
            if (this._getClosestListForNode(range.startContainer) || this._getClosestListForNode(range.endContainer)) {
                return true;
            }
        }

        return false;
    }

    isSelectionInCodeBlockContext() {
        const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? window.getSelection()
            : this.editor?.ownerDocument?.defaultView?.getSelection?.();
        if (!selection || selection.rangeCount === 0) {
            return false;
        }

        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            if (!this.editor.contains(range.startContainer) && !this.editor.contains(range.endContainer)) {
                continue;
            }
            if (this._isNodeInCodeBlock(range.startContainer) ||
                this._isNodeInCodeBlock(range.endContainer) ||
                this._rangeTouchesCodeBlock(range)) {
                return true;
            }
        }

        return false;
    }

    _isNodeInTableCell(node) {
        if (!node) return false;
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        if (!element) return false;
        return !!element.closest('td, th');
    }

    _getElementFromNode(node) {
        if (!node) return null;
        return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    }

    _getClosestListForNode(node) {
        const element = this._getElementFromNode(node);
        if (!element) return null;
        const list = element.closest('ul, ol');
        if (!list || !this.editor.contains(list)) {
            return null;
        }
        const hasDirectListItem = Array.from(list.children || []).some(
            (child) => child && child.tagName === 'LI'
        );
        if (!hasDirectListItem) {
            return null;
        }
        return list;
    }

    _getClosestCheckboxListItem(node) {
        const element = this._getElementFromNode(node);
        if (!element) return null;
        const listItem = element.closest('li');
        if (!listItem || !this.editor.contains(listItem)) {
            return null;
        }
        const checkbox = listItem.querySelector(':scope > input[type="checkbox"]');
        return checkbox ? listItem : null;
    }

    _getFirstDirectTextNode(listItem) {
        if (!listItem) return null;
        const walker = document.createTreeWalker(listItem, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
            let current = node.parentElement;
            let inSublist = false;
            while (current && current !== listItem) {
                if (current.tagName === 'UL' || current.tagName === 'OL') {
                    inSublist = true;
                    break;
                }
                current = current.parentElement;
            }
            if (!inSublist) {
                return node;
            }
        }
        return null;
    }

    _getDirectTextNodes(listItem) {
        if (!listItem) return [];
        const nodes = [];
        const walker = document.createTreeWalker(listItem, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
            let current = node.parentElement;
            let inSublist = false;
            while (current && current !== listItem) {
                if (current.tagName === 'UL' || current.tagName === 'OL') {
                    inSublist = true;
                    break;
                }
                current = current.parentElement;
            }
            if (!inSublist) {
                nodes.push(node);
            }
        }
        return nodes;
    }

    _getCollapsedDirectTextOffset(listItem, range) {
        if (!listItem || !range || !range.collapsed) return null;
        if (!listItem.contains(range.startContainer) && range.startContainer !== listItem) return null;

        const directTextNodes = this._getDirectTextNodes(listItem);
        if (directTextNodes.length === 0) {
            return 0;
        }

        let accumulated = 0;
        for (const node of directTextNodes) {
            const length = (node.textContent || '').length;
            if (range.startContainer === node) {
                return accumulated + Math.max(0, Math.min(range.startOffset, length));
            }
            accumulated += length;
        }

        if (range.startContainer === listItem) {
            return range.startOffset <= 1 ? 0 : accumulated;
        }

        try {
            const firstNode = directTextNodes[0];
            const probeRange = document.createRange();
            probeRange.setStart(firstNode, 0);
            probeRange.setEnd(range.startContainer, range.startOffset);
            return Math.max(0, probeRange.toString().length);
        } catch (_error) {
            return null;
        }
    }

    _setCollapsedDirectTextOffset(listItem, absoluteOffset) {
        if (!listItem) return false;
        const selection = window.getSelection();
        if (!selection) return false;

        const safeOffset = Math.max(0, Number.isFinite(absoluteOffset) ? absoluteOffset : 0);
        let directTextNodes = this._getDirectTextNodes(listItem);

        if (directTextNodes.length === 0) {
            const anchor = document.createTextNode('');
            const firstSublist = Array.from(listItem.children || []).find(
                (child) => child.tagName === 'UL' || child.tagName === 'OL'
            );
            if (firstSublist) {
                listItem.insertBefore(anchor, firstSublist);
            } else {
                listItem.appendChild(anchor);
            }
            directTextNodes = [anchor];
        }

        let remaining = safeOffset;
        let targetNode = directTextNodes[directTextNodes.length - 1];
        let targetOffset = (targetNode.textContent || '').length;
        for (const node of directTextNodes) {
            const length = (node.textContent || '').length;
            if (remaining <= length) {
                targetNode = node;
                targetOffset = remaining;
                break;
            }
            remaining -= length;
        }

        const range = document.createRange();
        range.setStart(targetNode, Math.max(0, Math.min(targetOffset, (targetNode.textContent || '').length)));
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    _normalizeListItemTextAfterCheckboxRemoval(listItem) {
        const firstDirectTextNode = this._getFirstDirectTextNode(listItem);
        if (!firstDirectTextNode) return 0;
        const text = firstDirectTextNode.textContent || '';
        const normalized = text.replace(/^[ \u00A0\u200B\u2060]/, '');
        if (normalized === '') {
            firstDirectTextNode.remove();
            return text.length > 0 ? -1 : 0;
        } else if (normalized !== text) {
            firstDirectTextNode.textContent = normalized;
            return -(text.length - normalized.length);
        }
        return 0;
    }

    _ensureListItemTextAnchor(listItem) {
        if (!listItem) return null;
        let textNode = this._getFirstDirectTextNode(listItem);
        if (textNode) return textNode;

        const anchor = document.createTextNode('');
        const firstSublist = Array.from(listItem.children || []).find(
            (child) => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (firstSublist) {
            listItem.insertBefore(anchor, firstSublist);
        } else {
            listItem.appendChild(anchor);
        }
        return anchor;
    }

    _convertListItemType(listItem, targetTagName) {
        if (!listItem || !targetTagName) return;
        const parentList = listItem.parentElement;
        if (!parentList || (parentList.tagName !== 'UL' && parentList.tagName !== 'OL')) return;
        if (parentList.tagName === targetTagName) return;
        if (!parentList.parentElement) return;

        const targetList = document.createElement(targetTagName);

        if (!listItem.previousElementSibling && !listItem.nextElementSibling) {
            parentList.replaceWith(targetList);
            targetList.appendChild(listItem);
            return;
        }

        const parent = parentList.parentElement;
        const trailingList = listItem.nextElementSibling
            ? document.createElement(parentList.tagName)
            : null;

        if (trailingList) {
            let nextItem = listItem.nextElementSibling;
            while (nextItem) {
                const itemToMove = nextItem;
                nextItem = nextItem.nextElementSibling;
                trailingList.appendChild(itemToMove);
            }
        }

        parent.insertBefore(targetList, parentList.nextSibling);
        targetList.appendChild(listItem);

        if (trailingList && trailingList.children.length > 0) {
            parent.insertBefore(trailingList, targetList.nextSibling);
        }

        if (parentList.children.length === 0) {
            parentList.remove();
        }
    }

    _dispatchEditorInputEvent() {
        this.editor.dispatchEvent(new Event('input', { bubbles: true }));
    }

    _placeCollapsedCaretMarker() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) {
            return null;
        }

        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer)) {
            return null;
        }

        const marker = document.createComment('md-caret-marker');
        range.insertNode(marker);

        const afterRange = document.createRange();
        afterRange.setStartAfter(marker);
        afterRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(afterRange);

        return marker;
    }

    _restoreCollapsedCaretMarker(marker) {
        if (!marker) return false;
        if (!marker.parentNode || !this.editor.contains(marker)) {
            try {
                marker.remove();
            } catch (_error) {
                // noop
            }
            return false;
        }

        const selection = window.getSelection();
        if (!selection) {
            marker.remove();
            return false;
        }

        const range = document.createRange();
        range.setStartBefore(marker);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        marker.remove();
        return true;
    }

    convertCheckboxListItemToListType(command) {
        if (command !== 'ul' && command !== 'ol') return false;

        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return false;

        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer) && !this.editor.contains(range.endContainer)) {
            return false;
        }

        const listItem =
            this._getClosestCheckboxListItem(range.startContainer) ||
            this._getClosestCheckboxListItem(range.endContainer);
        if (!listItem) return false;
        const preservedOffset = this._getCollapsedDirectTextOffset(listItem, range);

        const checkbox = listItem.querySelector(':scope > input[type="checkbox"]');
        if (!checkbox) return false;
        checkbox.remove();
        const normalizationDelta = this._normalizeListItemTextAfterCheckboxRemoval(listItem);
        const restoredOffset = typeof preservedOffset === 'number'
            ? Math.max(0, preservedOffset + normalizationDelta)
            : null;

        const targetTagName = command === 'ol' ? 'OL' : 'UL';
        this._convertListItemType(listItem, targetTagName);

        const activeListItem = listItem.isConnected ? listItem : null;
        if (!activeListItem) {
            this._dispatchEditorInputEvent();
            return true;
        }

        if (typeof restoredOffset === 'number') {
            this._setCollapsedDirectTextOffset(activeListItem, restoredOffset);
        } else {
            const targetNode = this._ensureListItemTextAnchor(activeListItem);
            const newRange = document.createRange();
            newRange.setStart(targetNode, 0);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
        }

        this._dispatchEditorInputEvent();
        return true;
    }

    _isNodeInBlockquote(node) {
        const element = this._getElementFromNode(node);
        if (!element) return false;
        const blockquote = element.closest('blockquote');
        return !!blockquote && this.editor.contains(blockquote);
    }

    _isNodeInCodeBlock(node) {
        const element = this._getElementFromNode(node);
        if (!element) return false;

        const pre = element.closest('pre');
        if (pre && this.editor.contains(pre)) {
            return true;
        }

        const toolbarElement = element.closest('.code-block-toolbar, .code-block-language');
        if (toolbarElement && this.editor.contains(toolbarElement)) {
            return true;
        }

        return false;
    }

    _rangeTouchesCodeBlock(range) {
        if (!range) return false;

        const boundaryNodes = [range.commonAncestorContainer];
        const collectBoundaryChild = (container, offset) => {
            if (!container || container.nodeType !== Node.ELEMENT_NODE) return;
            const children = container.childNodes || [];
            const direct = children[offset] || children[offset - 1];
            if (direct) {
                boundaryNodes.push(direct);
            }
        };

        collectBoundaryChild(range.startContainer, range.startOffset);
        collectBoundaryChild(range.endContainer, range.endOffset);

        if (boundaryNodes.some((node) => this._isNodeInCodeBlock(node))) {
            return true;
        }
        if (!range.collapsed && typeof range.intersectsNode === 'function' && this.editor?.querySelectorAll) {
            const pres = Array.from(this.editor.querySelectorAll('pre') || []);
            for (const pre of pres) {
                if (this._isNodeInCodeBlock(pre) && range.intersectsNode(pre)) {
                    return true;
                }
            }
        }
        return false;
    }

    _isNodeInTable(node) {
        const element = this._getElementFromNode(node);
        if (!element) return false;
        const tableElement = element.closest('table, td, th, .md-table-wrapper');
        return !!tableElement && this.editor.contains(tableElement);
    }

    isSelectionInHeadingContext() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return false;
        }

        const headingSelector = 'h1, h2, h3, h4, h5, h6';

        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            if (!this.editor.contains(range.startContainer) && !this.editor.contains(range.endContainer)) {
                continue;
            }

            if (this._isNodeInHeading(range.startContainer) || this._isNodeInHeading(range.endContainer)) {
                return true;
            }

            if (range.collapsed) {
                continue;
            }

            const headings = this.editor.querySelectorAll(headingSelector);
            for (const heading of headings) {
                try {
                    if (range.intersectsNode(heading)) {
                        return true;
                    }
                } catch (_error) {
                    // noop
                }
            }
        }

        return false;
    }

    getActiveHeadingCommand() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return null;
        }

        const rangeAcrossBlocks = this.blockFormatting?.getRangeAcrossBlocks();
        if (rangeAcrossBlocks) return this.blockFormatting.getHeading(rangeAcrossBlocks);

        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            if (!this.editor.contains(range.startContainer) && !this.editor.contains(range.endContainer)) {
                continue;
            }

            const startHeading = this._getHeadingElementFromNode(range.startContainer);
            if (startHeading) {
                const command = startHeading.tagName.toLowerCase();
                return this.headingLevelCommands.has(command) ? command : null;
            }

            const endHeading = this._getHeadingElementFromNode(range.endContainer);
            if (endHeading) {
                const command = endHeading.tagName.toLowerCase();
                return this.headingLevelCommands.has(command) ? command : null;
            }
        }

        return null;
    }

    _isNodeInHeading(node) {
        return !!this._getHeadingElementFromNode(node);
    }

    _getHeadingElementFromNode(node) {
        if (!node) return null;
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        if (!element) return null;
        const heading = element.closest('h1, h2, h3, h4, h5, h6');
        if (!heading || !this.editor.contains(heading)) {
            return null;
        }
        return heading;
    }

    isSelectionInsideEditor() {
        if (this.getSelectedCellFormatState('bold') !== null) return true;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) {
            return false;
        }

        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            if (this.editor.contains(range.startContainer) || this.editor.contains(range.endContainer)) {
                return true;
            }
        }

        return false;
    }

    isNativeCommandActive(nativeCommand) {
        if (typeof document.queryCommandState !== 'function') {
            return false;
        }

        try {
            return !!document.queryCommandState(nativeCommand);
        } catch (_error) {
            return false;
        }
    }

    /**
     * ブロック要素をフォーマット（見出し用）
     * @param {string} tag - タグ名（h1, h2, h3など）
     */
    formatBlock(tag) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        const container = range.commonAncestorContainer;
        const block = container.nodeType === 3 ? container.parentElement : container;

        // すでに見出しかチェック
        let currentBlock = block;
        while (currentBlock && currentBlock !== this.editor) {
            if (currentBlock.tagName && /^H[1-6]$/.test(currentBlock.tagName)) {
                // すでに見出しの場合、変更
                const wasCollapsed = range.collapsed;
                let savedCaretOffset = null;
                if (wasCollapsed) {
                    try {
                        const beforeRange = document.createRange();
                        beforeRange.selectNodeContents(currentBlock);
                        beforeRange.setEnd(range.startContainer, range.startOffset);
                        savedCaretOffset = beforeRange.toString().length;
                    } catch (_error) {
                        savedCaretOffset = null;
                    }
                }
                const newElement = document.createElement(tag);
                newElement.innerHTML = currentBlock.innerHTML;
                if (currentBlock.parentNode) {
                    currentBlock.parentNode.replaceChild(newElement, currentBlock);
                }

                // 選択範囲またはキャレット位置を復元
                const newRange = document.createRange();
                if (wasCollapsed && savedCaretOffset !== null) {
                    const isSingleEmptyBr =
                        newElement.childNodes.length === 1 &&
                        newElement.firstChild.nodeType === 1 &&
                        newElement.firstChild.tagName === 'BR';
                    if (isSingleEmptyBr) {
                        newRange.setStart(newElement, 0);
                        newRange.collapse(true);
                    } else {
                        let remaining = savedCaretOffset;
                        let placed = false;
                        const walk = (node) => {
                            if (placed || !node) return;
                            if (node.nodeType === 3) {
                                const len = (node.textContent || '').length;
                                if (remaining <= len) {
                                    newRange.setStart(node, Math.max(0, remaining));
                                    newRange.collapse(true);
                                    placed = true;
                                    return;
                                }
                                remaining -= len;
                                return;
                            }
                            if (node.nodeType === 1) {
                                if (node.getAttribute?.('contenteditable') === 'false') {
                                    remaining -= (node.textContent || '').length;
                                    return;
                                }
                                for (const child of Array.from(node.childNodes || [])) {
                                    walk(child);
                                    if (placed) return;
                                }
                            }
                        };
                        walk(newElement);
                        if (!placed) {
                            newRange.selectNodeContents(newElement);
                            newRange.collapse(false);
                        }
                    }
                } else {
                    newRange.selectNodeContents(newElement);
                }
                selection.removeAllRanges();
                selection.addRange(newRange);
                this._dispatchEditorInputEvent();
                return;
            }
            currentBlock = currentBlock.parentElement;
        }

        // 見出しでない場合、formatBlockを使用
        execEditorCommand('formatBlock', tag);
    }
}

// Made with Bob
