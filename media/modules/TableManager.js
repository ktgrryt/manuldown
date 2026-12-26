// @ts-nocheck
/**
 * テーブル管理モジュール
 * テーブル作成/ラップ、セル選択、カーソル移動、行列挿入、削除を担当
 */

// Must match the outside-right caret anchor used by CursorManager / editor.js.
const INLINE_CODE_RIGHT_CARET_ANCHOR = '\u200B';
const CELL_INLINE_FORMATS = new Map([
    ['bold', { tag: 'strong', tags: new Set(['STRONG', 'B']) }],
    ['italic', { tag: 'em', tags: new Set(['EM', 'I']) }],
    ['strikethrough', { tag: 'del', tags: new Set(['DEL', 'S', 'STRIKE']) }],
    ['inlinecode', { tag: 'code', tags: new Set(['CODE']) }]
]);

export class TableManager {
    constructor(editor, domUtils, stateManager, options = {}) {
        this.editor = editor;
        this.domUtils = domUtils;
        this.stateManager = stateManager;
        this.notifyChange = null;
        // (code, selection) => boolean. Places the caret outside-left of inline
        // code with the same boundary state as paragraph navigation.
        this.placeCaretBeforeInlineCode = options.placeCaretBeforeInlineCode || null;
        // Leaving the table moves to the same places as leaving a paragraph:
        // (block, selection) => boolean. The start of the block's last visual line.
        this.placeCaretAtBlockLastLineStart = options.placeCaretAtBlockLastLineStart || null;
        // (pre, selection) => boolean. The end of the code block's last line.
        this.placeCaretAtCodeBlockLastLineEnd = options.placeCaretAtCodeBlockLastLineEnd || null;
        // (pre, selection) => boolean. Selects the code block's language label.
        this.selectCodeBlockLanguageLabel = options.selectCodeBlockLanguageLabel || null;
        // (block, selection) => boolean. The left edge of an image on the block's first line.
        this.placeCaretAtLeadingImageLine = options.placeCaretAtLeadingImageLine || null;
        // (wrapper, selection, direction) => boolean. Leave a table at a callout boundary.
        this.moveVerticallyFromTable = options.moveVerticallyFromTable || null;
        this.enterReadOnlyBlockBeside = options.enterReadOnlyBlockBeside || null;
        // (event, { anchorCell, direction, wholeCell, startX, startY }) => boolean.
        // Hand a cell drag to the editor when it reaches text outside the table.
        this.extendSelectionOutsideTable = options.extendSelectionOutsideTable || null;
        // () => ({ headerRow: boolean, headerCol: boolean }).
        // Default header flags used when creating a new table.
        this.getDefaultHeaderConfig = options.getDefaultHeaderConfig || null;

        this.selectedCells = [];
        this.selectionRange = null;
        this.structureSelection = null;
        this.structureDrag = null;
        this.hoverHandleContext = null;
        this.selectionHandleContext = null;
        this.isMouseDown = false;
        this.isDragging = false;
        this.anchorCell = null;
        this.focusCell = null;
        this.cellDragStart = null;

        this.clipboardMatrix = null;

        this._isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;

        this.hoverInsert = null;
        this.insertLineVertical = null;
        this.insertLineHorizontal = null;

        this.dialog = null;
        // Controls of the selected row or column, or of the cells that cover one.
        this.structureBar = null;
        this.headerPopover = null;
        this.headerPopoverContext = null;

        this._lastEdgeNavTs = 0;
        this._compositionBlockedEdge = null;
    }

    setup({ notifyChange }) {
        this.notifyChange = notifyChange;
        this._createInsertLines();

        this.editor.addEventListener('mousemove', (e) => this._handleHoverMove(e));
        this.editor.addEventListener('mouseleave', () => {
            this.hoverHandleContext = null;
            this._clearInsertHover();
            this._syncHandleVisibility();
        });
        document.addEventListener('mousemove', (e) => this._handleDragMove(e));
        document.addEventListener('mousemove', (e) => this._handleGlobalHoverCleanup(e));
        document.addEventListener('mouseup', (e) => this._handleMouseUp(e));
        document.addEventListener('selectionchange', () => this.updateWholeTableSelection());
        document.addEventListener('pointercancel', () => this.cancelCellDrag(), true);
        window.addEventListener('resize', () => {
            this._syncStructureSelectionUI();
            this._syncHandleVisibility();
            this._syncStructureBar();
        });
        window.addEventListener('blur', () => {
            this.cancelCellDrag();
            this.hoverHandleContext = null;
            this._syncHandleVisibility();
            this._clearInsertHover();
        });
        this.editor.addEventListener('scroll', () => {
            this._clearInsertHover();
            this._syncStructureBar();
        }, { passive: true });
        this.editor.addEventListener('copy', (e) => this._handleCopy(e));
        this.editor.addEventListener('cut', (e) => this._handleCut(e));
    }

    wrapTables() {
        const tables = Array.from(this.editor.querySelectorAll('table'));
        tables.forEach(table => {
            if (!table.classList.contains('md-table')) {
                table.classList.add('md-table');
            }

            this._ensureTableCells(table);
            this._ensureStructureHandles(table);

            const wrapper = table.closest('.md-table-wrapper');
            if (!wrapper) {
                const newWrapper = this._createWrapper();
                table.parentNode.insertBefore(newWrapper, table);
                newWrapper.appendChild(this._createEdge('left'));
                newWrapper.appendChild(table);
                newWrapper.appendChild(this._createEdge('right'));
            } else {
                // ensure edges exist
                const leftEdge = wrapper.querySelector('.md-table-edge-left');
                const rightEdge = wrapper.querySelector('.md-table-edge-right');
                if (!leftEdge) {
                    wrapper.insertBefore(this._createEdge('left'), wrapper.firstChild);
                }
                if (!rightEdge) {
                    wrapper.appendChild(this._createEdge('right'));
                }
            }

            const activeWrapper = table.closest('.md-table-wrapper');
            if (activeWrapper) {
                this._ensureStructureOutline(activeWrapper);
            }
        });
        this._syncSelectionHandleContextFromSelection();
        this._syncStructureSelectionUI();
        this.updateWholeTableSelection();
    }

    openTableDialog() {
        if (this.dialog) {
            this.dialog.remove();
            this.dialog = null;
        }

        // Save the current selection range before opening dialog
        // (dialog focus may cause selection to be lost)
        const selection = window.getSelection();
        let savedRange = null;
        if (selection && selection.rangeCount) {
            savedRange = selection.getRangeAt(0).cloneRange();
        }

        const overlay = document.createElement('div');
        overlay.className = 'md-table-dialog-overlay';
        overlay.setAttribute('data-exclude-from-markdown', 'true');

        const dialog = document.createElement('div');
        dialog.className = 'md-table-dialog';
        dialog.setAttribute('data-exclude-from-markdown', 'true');

        const title = document.createElement('div');
        title.className = 'md-table-dialog-title';
        title.textContent = 'Insert Table';

        const form = document.createElement('div');
        form.className = 'md-table-dialog-form';

        const sanitizeInput = (input) => {
            input.addEventListener('input', () => {
                input.value = input.value.replace(/[^0-9]/g, '');
                if (input.value !== '' && parseInt(input.value, 10) < 1) {
                    input.value = '1';
                }
            });
            input.addEventListener('keydown', (e) => {
                // Allow Ctrl/Cmd editing shortcuts (select all, copy, paste, cut, undo/redo)
                if (e.ctrlKey || e.metaKey) return;
                // Allow: backspace, delete, tab, escape, enter, end, home, arrows
                if ([8, 46, 9, 27, 13, 35, 36, 37, 38, 39, 40].includes(e.keyCode)) return;
                // Block non-digit keys (allow numpad 0-9 and main 0-9)
                if ((e.keyCode < 48 || e.keyCode > 57) && (e.keyCode < 96 || e.keyCode > 105)) {
                    e.preventDefault();
                }
            });
            input.addEventListener('blur', () => {
                const val = parseInt(input.value, 10);
                if (!val || val < 1) input.value = '1';
            });
        };

        const rowLabel = document.createElement('label');
        rowLabel.textContent = 'Rows';
        const rowInput = document.createElement('input');
        rowInput.type = 'number';
        rowInput.min = '1';
        rowInput.step = '1';
        rowInput.value = '2';
        sanitizeInput(rowInput);

        const colLabel = document.createElement('label');
        colLabel.textContent = 'Columns';
        const colInput = document.createElement('input');
        colInput.type = 'number';
        colInput.min = '1';
        colInput.step = '1';
        colInput.value = '2';
        sanitizeInput(colInput);

        form.appendChild(rowLabel);
        form.appendChild(rowInput);
        form.appendChild(colLabel);
        form.appendChild(colInput);

        const actions = document.createElement('div');
        actions.className = 'md-table-dialog-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'md-table-dialog-btn secondary';
        cancelBtn.textContent = 'Cancel';

        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'md-table-dialog-btn primary';
        insertBtn.textContent = 'Insert';

        actions.appendChild(cancelBtn);
        actions.appendChild(insertBtn);

        dialog.appendChild(title);
        dialog.appendChild(form);
        dialog.appendChild(actions);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        this.dialog = overlay;

        const closeDialog = () => {
            if (this.dialog) {
                this.dialog.remove();
                this.dialog = null;
            }
            setTimeout(() => this._focusEditorWithoutScroll(), 0);
        };

        cancelBtn.addEventListener('click', closeDialog);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                closeDialog();
            }
        });

        insertBtn.addEventListener('click', () => {
            const rows = Math.max(1, parseInt(rowInput.value, 10) || 0);
            const cols = Math.max(1, parseInt(colInput.value, 10) || 0);
            closeDialog();
            // Restore the saved selection before inserting
            if (savedRange) {
                this._focusEditorWithoutScroll();
                const sel = window.getSelection();
                if (sel) {
                    sel.removeAllRanges();
                    sel.addRange(savedRange);
                }
            }
            this.insertTableAtSelection(rows, cols);
        });

        rowInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                colInput.focus();
            }
        });

        colInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                insertBtn.click();
            }
        });

        // ダイアログ内でEscapeによるキャンセルとTabキーのフォーカスループを処理する
        const focusableElements = [rowInput, colInput, cancelBtn, insertBtn];
        dialog.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeDialog();
                return;
            }
            if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const currentIndex = focusableElements.indexOf(e.target);
                if (currentIndex === -1) return;
                e.preventDefault();
                const nextIndex = e.shiftKey
                    ? (currentIndex - 1 + focusableElements.length) % focusableElements.length
                    : (currentIndex + 1) % focusableElements.length;
                focusableElements[nextIndex].focus();
            }
        });

        setTimeout(() => rowInput.focus(), 0);
    }

    insertTableAtSelection(rows, cols) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer) || !this.editor.contains(range.endContainer)) {
            return;
        }
        const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        if (startElement?.closest?.('pre, code, table, li, [contenteditable="false"]')) {
            return;
        }
        this.stateManager.saveState();

        const wrapper = this._createTableWrapper(rows, cols);
        this._insertNodeAsBlock(range, wrapper);

        this.wrapTables();

        const firstCell = wrapper.querySelector('td, th');
        if (firstCell) {
            this._setCursorToCellStart(firstCell);
        }

        if (this.notifyChange) this.notifyChange();
    }

    handleMouseDown(e) {
        if (e.button !== 0) return false;
        if (this.structureBar && e.target && this.structureBar.contains(e.target)) {
            return true;
        }
        this.cancelCellDrag();

        const structureHandleInfo = this._getStructureHandleInfoFromTarget(e.target);
        if (structureHandleInfo) {
            e.preventDefault();
            this._clearInsertHover();
            this.clearCellSelection();
            this._setStructureSelection(structureHandleInfo.type, structureHandleInfo.table, structureHandleInfo.index);
            this._startStructureDrag(structureHandleInfo, e);
            return true;
        }

        if (this.hasStructureSelection()) {
            this.clearStructureSelection();
        }

        if (this.hoverInsert && this.hoverInsert.table) {
            e.preventDefault();
            this.stateManager.saveState();
            if (this.hoverInsert.type === 'col') {
                this._insertColumn(this.hoverInsert.table, this.hoverInsert.index);
            } else if (this.hoverInsert.type === 'row') {
                this._insertRow(this.hoverInsert.table, this.hoverInsert.index);
            }
            this._refreshInsertHoverFromPoint(e.clientX, e.clientY);
            if (this.notifyChange) this.notifyChange();
            return true;
        }

        const cellFromPoint = this._getCellFromPoint(e.clientX, e.clientY);
        const targetEl = e.target && e.target.nodeType === Node.ELEMENT_NODE ? e.target : e.target?.parentElement;
        const isInTableWrapper = !!(targetEl && targetEl.closest && targetEl.closest('.md-table-wrapper'));
        const isEditorBackground = targetEl === this.editor;
        if (!cellFromPoint && (isInTableWrapper || isEditorBackground) &&
            this._handleClickOutsideTable(e.clientX, e.clientY)) {
            e.preventDefault();
            this._clearInsertHover();
            this.clearCellSelection();
            return true;
        }

        const edge = this._getEdgeFromTarget(e.target);
        if (edge) {
            e.preventDefault();
            this._clearInsertHover();
            this.clearCellSelection();
            const wrapper = edge.closest('.md-table-wrapper');
            const table = wrapper ? wrapper.querySelector('table') : null;
            if (table) {
                const rect = table.getBoundingClientRect();
                if (e.clientY > rect.bottom) {
                    this._moveCursorAfterWrapper(wrapper);
                    return true;
                }
                if (e.clientY < rect.top) {
                    this._moveCursorBeforeWrapper(wrapper);
                    return true;
                }
                if (edge.dataset.tableEdge === 'left') {
                    const firstCell = table.querySelector('td, th');
                    if (firstCell) {
                        this._setCursorToCellStart(firstCell);
                    }
                } else if (edge.dataset.tableEdge === 'right') {
                    const lastCell = this._getLastCell(table);
                    if (lastCell) {
                        this._setCursorToCellEnd(lastCell);
                    }
                }
            }
            return true;
        }

        const cell = cellFromPoint || this._getCellFromPoint(e.clientX, e.clientY);
        if (!cell) {
            const wrapper = e.target.closest && e.target.closest('.md-table-wrapper');
            if (wrapper) {
                e.preventDefault();
                this._clearInsertHover();
                this.clearCellSelection();
                const table = wrapper.querySelector('table');
                if (table) {
                    const rect = table.getBoundingClientRect();
                    const leftEdge = wrapper.querySelector('.md-table-edge-left');
                    const rightEdge = wrapper.querySelector('.md-table-edge-right');

                    let targetEdge = null;
                    if (e.clientX <= rect.left) {
                        targetEdge = leftEdge;
                    } else if (e.clientX >= rect.right) {
                        targetEdge = rightEdge;
                    } else {
                        const distLeft = Math.abs(e.clientX - rect.left);
                        const distRight = Math.abs(rect.right - e.clientX);
                        targetEdge = distLeft <= distRight ? leftEdge : rightEdge;
                    }

                    if (targetEdge) {
                        this._setCursorToEdge(targetEdge, targetEdge.dataset.tableEdge === 'right');
                    }
                }
                return true;
            }
        }
        if (!cell) {
            const wrappers = Array.from(this.editor.querySelectorAll('.md-table-wrapper'));
            const hitWrapper = wrappers.find(w => {
                const rect = w.getBoundingClientRect();
                return e.clientX >= rect.left && e.clientX <= rect.right &&
                    e.clientY >= rect.top - 6 && e.clientY <= rect.bottom + 6;
            });
            if (hitWrapper) {
                const table = hitWrapper.querySelector('table');
                if (table) {
                    const tableRect = table.getBoundingClientRect();
                    if (e.clientY > tableRect.bottom) {
                        e.preventDefault();
                        this._clearInsertHover();
                        this.clearCellSelection();
                        this._moveCursorAfterWrapper(hitWrapper);
                        return true;
                    }
                    if (e.clientY < tableRect.top) {
                        e.preventDefault();
                        this._clearInsertHover();
                        this.clearCellSelection();
                        this._moveCursorBeforeWrapper(hitWrapper);
                        return true;
                    }
                }
            }
        }
        if (!cell) {
            this.clearCellSelection();
            return false;
        }

        this._clearInsertHover();
        this.clearCellSelection();
        this.isMouseDown = true;
        this.isDragging = false;
        this.anchorCell = cell;
        this.focusCell = cell;
        this.cellDragStart = { x: e.clientX, y: e.clientY };
        if (e.shiftKey) {
            // Shift-click explicitly selects the cell; an ordinary click leaves
            // native text placement and selection to the browser.
            e.preventDefault();
            this.selectCellRange(cell, cell);
            this._setCursorToCellStart(cell);
        }
        return true;
    }

    _handleClickOutsideTable(x, y) {
        const tables = Array.from(this.editor.querySelectorAll('table.md-table'));
        if (!tables.length) return false;
        const edgeSnapThreshold = 24;
        const sideSnapVerticalThreshold = 6;

        let belowCandidate = null;
        let belowDistance = Number.POSITIVE_INFINITY;
        let aboveCandidate = null;
        let aboveDistance = Number.POSITIVE_INFINITY;
        let leftCandidate = null;
        let leftDistance = Number.POSITIVE_INFINITY;
        let rightCandidate = null;
        let rightDistance = Number.POSITIVE_INFINITY;

        for (const table of tables) {
            const rect = table.getBoundingClientRect();

            const withinVerticalBand =
                y >= rect.top - sideSnapVerticalThreshold &&
                y <= rect.bottom + sideSnapVerticalThreshold;
            if (withinVerticalBand) {
                if (x < rect.left) {
                    const distance = rect.left - x;
                    if (distance < leftDistance) {
                        leftDistance = distance;
                        leftCandidate = table;
                    }
                } else if (x > rect.right) {
                    const distance = x - rect.right;
                    if (distance < rightDistance) {
                        rightDistance = distance;
                        rightCandidate = table;
                    }
                }
            }

            if (x < rect.left || x > rect.right) continue;

            if (y > rect.bottom) {
                const distance = y - rect.bottom;
                if (distance < belowDistance) {
                    belowDistance = distance;
                    belowCandidate = table;
                }
            } else if (y < rect.top) {
                const distance = rect.top - y;
                if (distance < aboveDistance) {
                    aboveDistance = distance;
                    aboveCandidate = table;
                }
            }
        }

        if (leftCandidate || rightCandidate) {
            const useLeft = !!(
                leftCandidate &&
                (!rightCandidate || leftDistance <= rightDistance)
            );
            const table = useLeft ? leftCandidate : rightCandidate;
            const wrapper = table ? table.closest('.md-table-wrapper') : null;
            if (wrapper) {
                const edge = wrapper.querySelector(useLeft ? '.md-table-edge-left' : '.md-table-edge-right');
                if (edge) {
                    this._setCursorToEdge(edge, !useLeft);
                    return true;
                }
            }
        }

        if (belowCandidate && belowDistance <= edgeSnapThreshold) {
            const wrapper = belowCandidate.closest('.md-table-wrapper');
            if (wrapper) {
                this._moveCursorAfterWrapper(wrapper);
                return true;
            }
        }

        if (aboveCandidate && aboveDistance <= edgeSnapThreshold) {
            const wrapper = aboveCandidate.closest('.md-table-wrapper');
            if (wrapper) {
                this._moveCursorBeforeWrapper(wrapper);
                return true;
            }
        }

        return false;
    }

    handleKeydown(e) {
        const hasCellSelection = this.hasCellSelection();
        const hasStructureSelection = this.hasStructureSelection();
        if (!hasCellSelection && !hasStructureSelection) return false;

        const isModifier = e.metaKey || e.ctrlKey || e.altKey;
        const isNavigation = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key);
        const isTab = e.key === 'Tab' && !isModifier;
        const isCopyPaste = (e.metaKey || e.ctrlKey) && ['c', 'v', 'x'].includes(e.key.toLowerCase());
        const key = e.key.toLowerCase();
        const isDeleteKey = e.key === 'Backspace' || e.key === 'Delete' || (this._isMac && e.ctrlKey && key === 'h');
        const isPlainInput = e.key.length === 1 && !isModifier;
        const isEsc = e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey;
        const isEnter = e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey;
        const isCtrlNavMove =
            this._isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
            ['f', 'b', 'n', 'p'].includes(key);
        const isLineBoundaryMove =
            this._isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
            ['a', 'e', 'w'].includes(key);

        if (isCopyPaste) {
            return false;
        }

        if (isEsc) {
            e.preventDefault();
            this.clearCellSelection();
            this.clearStructureSelection();
            return true;
        }

        if (hasStructureSelection) {
            const structureSelection = this._normalizeStructureSelection();
            if (structureSelection && this._handleStructureMoveKeydown(e, structureSelection)) {
                return true;
            }
            if (isTab && !e.shiftKey && !isModifier && this._focusStructureBar()) {
                e.preventDefault();
                return true;
            }
            if (!isDeleteKey && (isNavigation || isTab || isEnter || isPlainInput || isCtrlNavMove || isLineBoundaryMove)) {
                const anchorCell = this._getStructureAnchorCell(structureSelection);
                this.clearStructureSelection();
                if (anchorCell) {
                    this._setCursorToCellStart(anchorCell);
                }
            }
            return false;
        }

        if (isNavigation || isTab || isCtrlNavMove || isLineBoundaryMove || isEnter) {
            const selection = window.getSelection();
            const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
            const caretCell = range && selection.isCollapsed
                ? this._getCellFromTarget(range.startContainer)
                : null;

            const anchorCell = this.focusCell || this._getTopLeftSelectedCell();
            this.clearCellSelection();

            // If caret is already placed in a cell (e.g. clicked inside text),
            // keep that exact caret position and let browser/native navigation handle movement.
            if (caretCell) {
                return false;
            }

            if (anchorCell) {
                if (isLineBoundaryMove && key !== 'a') {
                    this._setCursorToCellEnd(anchorCell);
                } else {
                    this._setCursorToCellStart(anchorCell);
                }
            }

            // For Enter / line-boundary keys without an existing caret,
            // consume this key press after restoring a caret and clearing selection highlight.
            if (isLineBoundaryMove || isEnter) {
                e.preventDefault();
                return true;
            }
            return false;
        }

        if (e.key.length === 1 && !isModifier) {
            this.clearCellSelection();
            return false;
        }

        return false;
    }

    /** Deletes the selected row or column, and selects the one that takes its place. */
    _deleteSelectedStructure() {
        const structureSelection = this._normalizeStructureSelection();
        if (!structureSelection) return false;

        this.stateManager.saveState();
        const { table, type, index } = structureSelection;
        const handled = type === 'row'
            ? this._deleteRowAt(table, index, 0)
            : this._deleteColumnAt(table, index, 0);
        if (!handled) return false;

        if (table.isConnected) {
            const nextMaxIndex = type === 'row'
                ? table.rows.length - 1
                : this._getColumnCount(table) - 1;
            if (nextMaxIndex >= 0) {
                this._setStructureSelection(type, table, Math.min(index, nextMaxIndex));
            } else {
                this.clearStructureSelection();
            }
        } else {
            this.clearStructureSelection();
        }

        if (this.notifyChange) this.notifyChange();
        return true;
    }

    /** Aligns the selected column. The alignment that it already has is removed. */
    _alignSelectedColumn(alignment) {
        const selection = this._normalizeStructureSelection();
        if (!selection || selection.type !== 'col') return;

        const { table, index } = selection;
        const next = this._getColumnAlignment(table, index) === alignment ? null : alignment;
        this.stateManager.saveState();
        for (const row of Array.from(table.rows)) {
            const cell = row.cells[index];
            if (!cell) continue;
            if (next) cell.setAttribute('align', next);
            else cell.removeAttribute('align');
        }
        this._syncStructureBar();
        if (this.notifyChange) this.notifyChange();
        this.stateManager?.commitStateAfterChange?.();
    }

    _getColumnAlignment(table, index) {
        return table.rows[0]?.cells[index]?.getAttribute('align') || null;
    }

    _handleStructureMoveKeydown(e, structureSelection) {
        if (!structureSelection) return false;
        if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;

        const isArrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown';
        if (!isArrow) return false;

        const { type, table, index } = structureSelection;
        if (!table || !table.isConnected) return false;

        let insertIndex = null;
        let canMove = false;

        if (type === 'row') {
            const rowCount = table.rows.length;
            if (e.key === 'ArrowUp') {
                canMove = index > 0;
                insertIndex = index - 1;
            } else if (e.key === 'ArrowDown') {
                canMove = index < rowCount - 1;
                insertIndex = index + 2;
            }
        } else if (type === 'col') {
            const colCount = this._getColumnCount(table);
            if (e.key === 'ArrowLeft') {
                canMove = index > 0;
                insertIndex = index - 1;
            } else if (e.key === 'ArrowRight') {
                canMove = index < colCount - 1;
                insertIndex = index + 2;
            }
        }

        // During structure selection, consume Shift+Arrow so browser text selection does not start.
        e.preventDefault();
        e.stopPropagation();

        if (!canMove || insertIndex === null) {
            return true;
        }

        this.stateManager.saveState();
        const result = type === 'row'
            ? this._reorderRows(table, index, insertIndex)
            : this._reorderColumns(table, index, insertIndex);

        const moved = result !== null && result !== index;
        if (!moved) {
            return true;
        }

        this._ensureStructureHandles(table);
        this._setStructureSelection(type, table, result);
        if (this.notifyChange) this.notifyChange();
        setTimeout(() => this._focusEditorWithoutScroll(), 0);
        return true;
    }

    handleEnterKeydown(e, isComposing = false) {
        if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
        if (e.isComposing || isComposing) return false;

        const edge = this._getEdgeFromSelection();
        if (!edge) return false;
        const isLeft = edge.dataset.tableEdge === 'left';
        const isRight = edge.dataset.tableEdge === 'right';
        if (!isLeft && !isRight) return false;

        const wrapper = edge.closest('.md-table-wrapper');
        if (!wrapper || !wrapper.parentElement) return false;

        e.preventDefault();
        this.stateManager.saveState();

        const p = document.createElement('p');
        p.appendChild(document.createElement('br'));
        if (isLeft) {
            wrapper.parentElement.insertBefore(p, wrapper);
            this._setCursorToEdge(edge, false);
        } else {
            if (wrapper.nextSibling) {
                wrapper.parentElement.insertBefore(p, wrapper.nextSibling);
            } else {
                wrapper.parentElement.appendChild(p);
            }
            const selection = window.getSelection();
            if (selection) {
                const range = document.createRange();
                range.setStart(p, 0);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        }

        if (this.notifyChange) this.notifyChange();
        return true;
    }

    executeTableCommand(command) {
        const info = this._getActiveCellInfo();
        if (!info) return false;

        const { table, rowIndex, colIndex } = info;

        if (command === 'selectColumn' || command === 'selectRow') {
            const type = command === 'selectColumn' ? 'col' : 'row';
            const index = command === 'selectColumn' ? colIndex : rowIndex;
            this.clearCellSelection();
            this.clearStructureSelection();
            this._setStructureSelection(type, table, index);
            setTimeout(() => this._focusEditorWithoutScroll(), 0);
            return true;
        }

        this.clearCellSelection();
        this.clearStructureSelection();
        this.stateManager.saveState();

        let handled = false;

        switch (command) {
            case 'insertRowAbove':
                this._insertRow(table, rowIndex, colIndex);
                handled = true;
                break;
            case 'insertRowBelow':
                this._insertRow(table, rowIndex + 1, colIndex);
                handled = true;
                break;
            case 'insertColumnLeft':
                this._insertColumn(table, colIndex, rowIndex);
                handled = true;
                break;
            case 'insertColumnRight':
                this._insertColumn(table, colIndex + 1, rowIndex);
                handled = true;
                break;
            case 'deleteRow':
                handled = this._deleteRowAt(table, rowIndex, colIndex);
                break;
            case 'deleteColumn':
                handled = this._deleteColumnAt(table, colIndex, rowIndex);
                break;
            default:
                handled = false;
        }

        if (handled && this.notifyChange) this.notifyChange();
        return handled;
    }

    handleLineBoundaryKeydown(e) {
        if (!this._isMac) return false;
        if (!e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return false;
        const key = e.key.toLowerCase();
        const isLineStartKey = key === 'a';
        const isLineEndKey = key === 'e' || key === 'w';
        if (!isLineStartKey && !isLineEndKey) return false;

        const selection = window.getSelection();
        if (selection && selection.rangeCount) {
            const range = selection.getRangeAt(0);
            const cell = this._getCellFromTarget(range.startContainer);
            if (cell) {
                e.preventDefault();
                if (isLineStartKey) {
                    if (range.collapsed && this._isAtCurrentVisualLineStartInCell(cell, range)) {
                        const info = this._getCellInfo(cell);
                        const leftEdge = info ? this._getTableEdge(info.table, 'left') : null;
                        if (leftEdge) {
                            this._setCursorToEdge(leftEdge, false);
                        } else {
                            this._setCursorToCellStart(cell);
                        }
                        return true;
                    }
                    if (range.collapsed && this._moveToCurrentVisualLineStartInCell(cell, range)) {
                        return true;
                    }
                    if (range.collapsed && this._isAtCellStart(cell, range)) {
                        const info = this._getCellInfo(cell);
                        const leftEdge = info ? this._getTableEdge(info.table, 'left') : null;
                        if (leftEdge) {
                            this._setCursorToEdge(leftEdge, false);
                        } else {
                            this._setCursorToCellStart(cell);
                        }
                    } else {
                        this._setCursorToCellStart(cell);
                    }
                } else {
                    if (key === 'e' && this._moveToVisualLineEndFromInlineCode(cell, range, selection)) {
                        return true;
                    }
                    if (range.collapsed && this._isAtCurrentVisualLineEndInCell(cell, range)) {
                        const info = this._getCellInfo(cell);
                        const rightEdge = info ? this._getTableEdge(info.table, 'right') : null;
                        if (rightEdge) {
                            this._setCursorToEdge(rightEdge, true);
                        } else {
                            this._setCursorToCellEnd(cell);
                        }
                        return true;
                    }
                    if (range.collapsed && this._moveToCurrentVisualLineEndInCell(cell, range)) {
                        return true;
                    }
                    if (range.collapsed && this._isAtCellEnd(cell, range)) {
                        const info = this._getCellInfo(cell);
                        const rightEdge = info ? this._getTableEdge(info.table, 'right') : null;
                        if (rightEdge) {
                            this._setCursorToEdge(rightEdge, true);
                        } else {
                            this._setCursorToCellEnd(cell);
                        }
                    } else {
                        this._setCursorToCellEnd(cell);
                    }
                }
                return true;
            }
        }

        const edge = this._getEdgeFromSelection();
        if (!edge) return false;
        const wrapper = edge.closest('.md-table-wrapper');
        if (!wrapper) return false;

        if (isLineEndKey) {
            if (edge.dataset.tableEdge !== 'left') return false;
            const rightEdge = wrapper.querySelector('.md-table-edge-right');
            if (!rightEdge) return false;
            e.preventDefault();
            this._setCursorToEdge(rightEdge, true);
            return true;
        }

        if (isLineStartKey) {
            if (edge.dataset.tableEdge !== 'right') return false;
            const leftEdge = wrapper.querySelector('.md-table-edge-left');
            if (!leftEdge) return false;
            e.preventDefault();
            this._setCursorToEdge(leftEdge, false);
            return true;
        }

        return false;
    }

    _moveToVisualLineEndFromInlineCode(cell, range, selection) {
        if (!range.collapsed || typeof selection.modify !== 'function') return false;
        const code = this._getParentElementByTag(range.startContainer, 'CODE');
        if (!code || !cell.contains(code) || this._getParentElementByTag(code, 'PRE')) return false;

        // Inline code and ordinary text have different font metrics on the same line.
        const original = range.cloneRange();
        selection.modify('move', 'forward', 'lineboundary');
        const target = selection.anchorNode;
        if (cell.contains(target) && !this._isExcludedCaretTarget(target, cell)) return true;

        selection.removeAllRanges();
        selection.addRange(original);
        return false;
    }

    _moveToCurrentVisualLineStartInCell(cell, range) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        if (typeof document.caretRangeFromPoint !== 'function') return false;

        const lines = this._getVisualLinesForCell(cell);
        if (lines.length < 2) return false;

        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) return false;

        const currentIndex = this._getNearestVisualLineIndex(lines, currentRect);
        if (currentIndex < 0) return false;

        const targetLine = lines[currentIndex];
        if (!targetLine) return false;

        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));

        const xCandidates = [];
        for (let dx = 0; dx <= 32; dx++) {
            xCandidates.push(targetLine.left + dx + 0.5);
        }
        xCandidates.push(targetLine.left + 1);
        xCandidates.push(targetLine.left + 2);

        let bestRange = null;
        let bestLeft = Infinity;

        const tryProbe = (probeRange) => {
            if (!probeRange || !cell.contains(probeRange.startContainer)) return;
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) return;
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            if (!bestRange || probeLeft < bestLeft - 0.5) {
                bestRange = probeRange;
                bestLeft = probeLeft;
            }
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            let probeRange = null;
            try {
                probeRange = document.caretRangeFromPoint(x, targetY);
            } catch (_e) {
                probeRange = null;
            }
            tryProbe(probeRange);
        }

        if (!bestRange) return false;
        if (
            bestRange.startContainer === range.startContainer &&
            bestRange.startOffset === range.startOffset
        ) {
            return false;
        }

        const selection = window.getSelection();
        if (!selection) return false;

        const collapsed = document.createRange();
        collapsed.setStart(bestRange.startContainer, bestRange.startOffset);
        collapsed.collapse(true);
        selection.removeAllRanges();
        selection.addRange(collapsed);
        return true;
    }

    _moveToCurrentVisualLineEndInCell(cell, range) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        if (typeof document.caretRangeFromPoint !== 'function') return false;

        const lines = this._getVisualLinesForCell(cell);
        if (lines.length < 2) return false;

        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) return false;

        const currentIndex = this._getNearestVisualLineIndex(lines, currentRect);
        if (currentIndex < 0) return false;

        const targetLine = lines[currentIndex];
        if (!targetLine) return false;

        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));

        const xCandidates = [];
        for (let dx = 0; dx <= 32; dx++) {
            xCandidates.push(targetLine.right - dx - 0.5);
        }
        xCandidates.push(targetLine.right - 1);
        xCandidates.push(targetLine.right - 2);

        let bestRange = null;
        let bestLeft = Number.NEGATIVE_INFINITY;

        const tryProbe = (probeRange) => {
            if (!probeRange || !cell.contains(probeRange.startContainer)) return;
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) return;
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            if (!bestRange || probeLeft > bestLeft + 0.5) {
                bestRange = probeRange;
                bestLeft = probeLeft;
            }
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            let probeRange = null;
            try {
                probeRange = document.caretRangeFromPoint(x, targetY);
            } catch (_e) {
                probeRange = null;
            }
            tryProbe(probeRange);
        }

        if (!bestRange) return false;
        if (
            bestRange.startContainer === range.startContainer &&
            bestRange.startOffset === range.startOffset
        ) {
            return false;
        }

        const selection = window.getSelection();
        if (!selection) return false;

        const collapsed = document.createRange();
        collapsed.setStart(bestRange.startContainer, bestRange.startOffset);
        collapsed.collapse(true);
        selection.removeAllRanges();
        selection.addRange(collapsed);
        return true;
    }

    handleDeleteTableKeydown(e) {
        if (!this._isMac) return false;
        if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
        if (e.key.toLowerCase() !== 'k') return false;

        const edge = this._getEdgeFromSelection();
        if (!edge || edge.dataset.tableEdge !== 'left') return false;

        e.preventDefault();
        this.stateManager.saveState();
        this._deleteTableFromEdge(edge);
        if (this.notifyChange) this.notifyChange();
        return true;
    }

    isSelectionInTableContext() {
        if (this.hasStructureSelection()) return true;
        if (this.hasCellSelection()) return true;
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        const cell = this._getCellFromTarget(range.startContainer);
        if (cell) return true;
        const edge = this._getEdgeFromRange(range);
        return !!edge;
    }

    isSelectionOnTableEdge() {
        return !!this._getEdgeFromSelection();
    }

    handleEdgeTextInputKeydown(e) {
        if (!this.isSelectionOnTableEdge()) return false;
        if (e.metaKey || e.ctrlKey || e.altKey) return false;
        const isPrintable = typeof e.key === 'string' && e.key.length === 1;
        if (!isPrintable) return false;
        e.preventDefault();
        return true;
    }

    handleEdgeBeforeInput(e) {
        if (!this.isSelectionOnTableEdge()) return false;
        const inputType = typeof e.inputType === 'string' ? e.inputType : '';
        const blockedTypes = [
            'insertText',
            'insertCompositionText',
            'insertFromPaste',
            'insertFromDrop',
            'insertReplacementText',
            'insertParagraph',
            'insertLineBreak',
        ];
        if (!blockedTypes.includes(inputType)) return false;
        e.preventDefault();
        return true;
    }

    handleEdgePaste(e) {
        if (!this.isSelectionOnTableEdge()) return false;
        e.preventDefault();
        return true;
    }

    handleEdgeCompositionStart() {
        const edge = this._getEdgeFromSelection();
        if (!edge) return false;
        this._compositionBlockedEdge = edge;
        return true;
    }

    handleEdgeCompositionEnd() {
        const edge = this._compositionBlockedEdge;
        if (!edge) return false;
        this._compositionBlockedEdge = null;
        edge.textContent = '\u00A0';
        this._setCursorToEdge(edge, false);
        return true;
    }

    _getActiveCellInfo() {
        const selection = window.getSelection();
        if (selection && selection.rangeCount) {
            const range = selection.getRangeAt(0);
            const cell = this._getCellFromTarget(range.startContainer);
            if (cell) return this._getCellInfo(cell);
        }

        const structureSelection = this._normalizeStructureSelection();
        if (structureSelection) {
            const { table, type, index } = structureSelection;
            if (type === 'row') {
                const row = table.rows[index];
                const cell = row ? (row.cells[0] || row.cells[row.cells.length - 1]) : null;
                return cell ? this._getCellInfo(cell) : null;
            }
            const row = table.rows[0] || table.rows[table.rows.length - 1];
            const cell = row ? (row.cells[index] || row.cells[row.cells.length - 1]) : null;
            return cell ? this._getCellInfo(cell) : null;
        }

        if (this.hasCellSelection()) {
            const cell = this.focusCell || this._getTopLeftSelectedCell();
            return cell ? this._getCellInfo(cell) : null;
        }

        return null;
    }

    handleTabKeydown(e) {
        if (e.key !== 'Tab' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;

        const direction = e.shiftKey ? 'prev' : 'next';
        const handled = this._handleTableNavigation(direction);
        if (handled) {
            e.preventDefault();
            return true;
        }
        return false;
    }

    handleArrowKeydown(e) {
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;

        let direction = null;
        if (e.key === 'ArrowLeft') direction = 'left';
        if (e.key === 'ArrowRight') direction = 'right';
        if (e.key === 'ArrowUp') direction = 'up';
        if (e.key === 'ArrowDown') direction = 'down';

        if (!direction) return false;

        const handled = this._handleTableNavigation(direction);
        if (handled) {
            e.preventDefault();
            if (direction === 'up' || direction === 'down') {
                this._revealCurrentSelection();
            }
            return true;
        }
        return false;
    }

    handleCtrlNavKeydown(e) {
        if (!this._isMac) return false;
        if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;

        let direction = null;
        const key = e.key.toLowerCase();
        if (key === 'f') direction = 'right';
        if (key === 'b') direction = 'left';
        if (key === 'n') direction = 'down';
        if (key === 'p') direction = 'up';

        if (!direction) return false;

        if (direction === 'up' && e.repeat) {
            const edge = this._getEdgeFromSelection();
            if (edge && edge.dataset.tableEdge === 'left') {
                const elapsed = Date.now() - (this._lastEdgeNavTs || 0);
                if (elapsed < 300) {
                    e.preventDefault();
                    return true;
                }
            }
        }

        const handled = this._handleTableNavigation(direction);
        if (handled) {
            e.preventDefault();
            if (direction === 'up' || direction === 'down') {
                this._revealCurrentSelection();
            }
            return true;
        }
        return false;
    }

    _revealCurrentSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer)) return;

        // Moving out of the last table row can select an adjacent HR. It is an
        // atomic navigation target rather than a text selection, so reveal its
        // element rectangle directly.
        const selectedHR = (() => {
            if (range.collapsed && range.startContainer.nodeType === Node.ELEMENT_NODE &&
                range.startContainer.tagName === 'HR') {
                return range.startContainer;
            }
            if (range.startContainer === range.endContainer &&
                range.startContainer.nodeType === Node.ELEMENT_NODE &&
                range.endOffset === range.startOffset + 1) {
                const node = range.startContainer.childNodes[range.startOffset];
                return node?.nodeType === Node.ELEMENT_NODE && node.tagName === 'HR'
                    ? node
                    : null;
            }
            return null;
        })();
        if (!selection.isCollapsed && !selectedHR) return;

        let caretRect = selectedHR
            ? selectedHR.getBoundingClientRect()
            : this._getVisualCaretRectForRange(range);
        if (!caretRect || !Number.isFinite(caretRect.top) || !Number.isFinite(caretRect.bottom) ||
            (!caretRect.width && !caretRect.height)) {
            const element = range.startContainer.nodeType === Node.ELEMENT_NODE
                ? range.startContainer
                : range.startContainer.parentElement;
            const fallbackElement = element?.closest?.('td, th, .md-table-edge, p, div, li') || element;
            caretRect = fallbackElement?.getBoundingClientRect?.() || null;
        }
        if (!caretRect || !Number.isFinite(caretRect.top) || !Number.isFinite(caretRect.bottom)) return;

        const editorRect = this.editor.getBoundingClientRect();
        const margin = 8;
        const visibleTop = editorRect.top + margin;
        const visibleBottom = editorRect.bottom - margin;

        if (caretRect.top < visibleTop) {
            this.editor.scrollTop -= visibleTop - caretRect.top;
        } else if (caretRect.bottom > visibleBottom) {
            this.editor.scrollTop += caretRect.bottom - visibleBottom;
        }
    }

    handleBackspaceKeydown(e) {
        if (e.metaKey || e.altKey) return false;
        const key = e.key.toLowerCase();
        const isCtrlH = this._isMac && e.ctrlKey && key === 'h';
        if (e.ctrlKey && !isCtrlH) return false;
        const isBackwardDelete = e.key === 'Backspace' || isCtrlH;
        const isDeleteKey = isBackwardDelete || e.key === 'Delete';
        if (!isDeleteKey) return false;

        if (this._normalizeStructureSelection()) {
            e.preventDefault();
            return this._deleteSelectedStructure();
        }

        const domSelected = this._getDomSelectedCells();
        const cellsToClear = domSelected.length ? domSelected : this.selectedCells;
        if (domSelected.length) {
            this.selectedCells = domSelected;
            this.selectionRange = null;
        }

        if (cellsToClear && cellsToClear.length) {
            e.preventDefault();
            this.stateManager.saveState();
            cellsToClear.forEach(cell => this._clearCellContent(cell));
            this.clearCellSelection();
            if (this.notifyChange) this.notifyChange();
            return true;
        }

        const selection = window.getSelection();
        if (selection && selection.rangeCount) {
            const range = selection.getRangeAt(0);
            const cell = this._getCellFromTarget(range.startContainer);
            const table = cell ? cell.closest('table') : null;
            if (
                isBackwardDelete &&
                range.collapsed &&
                cell &&
                table &&
                this._isTableEmpty(table)
            ) {
                const edge = this._getTableEdge(table, 'right') || this._getTableEdge(table, 'left');
                if (edge) {
                    e.preventDefault();
                    this.stateManager.saveState();
                    this._deleteTableFromEdge(edge);
                    if (this.notifyChange) this.notifyChange();
                    return true;
                }
            }
            if (this.deleteTextAcrossCells(range)) {
                e.preventDefault();
                if (this.notifyChange) this.notifyChange();
                return true;
            }
        }

        const edge = this._getEdgeFromSelection();
        if (edge && edge.dataset.tableEdge === 'left') {
            e.preventDefault();

            if (!isBackwardDelete) {
                this.stateManager.saveState();
                this._deleteTableFromEdge(edge);
                if (this.notifyChange) this.notifyChange();
                return true;
            }

            const wrapper = edge.closest('.md-table-wrapper');
            const previousNode = wrapper ? this._getPrevNavigableSiblingNode(wrapper) : null;
            const removableEmptyLine = this._isRemovableEmptyLineBeforeTableWrapper(previousNode);

            if (removableEmptyLine) {
                this.stateManager.saveState();
                removableEmptyLine.remove();
                if (this.notifyChange) this.notifyChange();
            }

            // Keep caret anchored on the left edge and never mutate edge text content.
            this._setCursorToEdge(edge, false);
            return true;
        }

        if (edge && edge.dataset.tableEdge === 'right') {
            e.preventDefault();
            if (isBackwardDelete) {
                this.stateManager.saveState();
                this._deleteTableFromEdge(edge);
                if (this.notifyChange) this.notifyChange();
            } else {
                // Keep caret anchored on the right edge and never mutate edge text content.
                this._setCursorToEdge(edge, false);
            }
            return true;
        }

        return false;
    }

    _moveCursorToEndOf(block) {
        const text = this.domUtils.getLastTextNode(block);
        const range = document.createRange();
        if (text) range.setStart(text, text.length);
        else range.setStart(block, 0);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _isBlockContainer(node) {
        return /^(?:UL|OL|LI|BLOCKQUOTE)$/.test(node?.nodeName) ||
            Boolean(node?.classList?.contains('mdw-callout') || node?.classList?.contains('mdw-callout-content'));
    }

    /**
     * A backward delete at the start of the text below a table. The browser would
     * move that text into the table's edge, which is not saved. As between other
     * lines, an empty line goes away and the caret moves up, into the last cell.
     * Below a footnote, the text of the document stays out of the note.
     */
    keepBlockAbove() {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return false;
        let block = range.startContainer;
        // These have their own meaning of a deletion at their start.
        const isOwner = (node) => !node || node === this.editor ||
            /^(?:LI|BLOCKQUOTE|PRE|T[DH])$/.test(node.nodeName) || node.classList?.contains('mdw-callout');
        if (isOwner(block) || !this._isAtBlockStart(range, block)) return false;
        while (!this._getPrevNavigableSiblingNode(block)) {
            block = block.parentNode;
            if (isOwner(block)) return false;
        }
        let wrapper = this._getPrevNavigableSiblingNode(block);
        // The table may also be the last thing in the quote or list above.
        while (this._isBlockContainer(wrapper)) {
            wrapper = this._getPrevNavigableSiblingNode({ previousSibling: wrapper.lastChild });
        }
        const note = wrapper?.matches?.('[data-mdw-footnote-definition]')
            ? wrapper.querySelector('.mdw-footnote-content')?.lastElementChild : null;
        const cells = wrapper?.classList?.contains('md-table-wrapper') ? wrapper.querySelectorAll('th, td') : [];
        if (!cells.length && !note) return false;

        const isEmpty = block.nodeType === Node.ELEMENT_NODE && this._isPlaceholderOnlyNodeForTableEdge(block) &&
            !block.querySelector('[data-mdw-math], [data-mdw-footnote-ref], [contenteditable="false"]');
        if (isEmpty) {
            this.stateManager.saveState();
            block.remove();
        }
        if (cells.length) this._setCursorToCellEnd(cells[cells.length - 1]);
        else if (isEmpty) this._moveCursorToEndOf(note);
        if (isEmpty) this.notifyChange?.();
        return true;
    }

    /**
     * Delete at the end of the line above a table or a footnote. The browser would
     * take the table apart, or select it for the next key to delete, and move the
     * text of the note into the line. Only an empty line above a table goes away.
     */
    keepBlockBelow() {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const node = range?.startContainer;
        let block = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)
            ?.closest('p, li, h1, h2, h3, h4, h5, h6, td, th');
        if (!range?.collapsed || !block || !this.editor.contains(block) || /^T[DH]$/.test(block.tagName)) return false;
        const line = document.createRange();
        line.setStart(range.startContainer, range.startOffset);
        let table = null;
        if (block.tagName === 'LI') {
            table = Array.from(block.children).find(child => /^(?:UL|OL|P|PRE|BLOCKQUOTE|HR|DIV)$/.test(child.tagName)) || null;
            if (table) line.setEndBefore(table);
        }
        if (!table) line.setEnd(block, block.childNodes.length);
        const rest = line.cloneContents();
        if (rest.textContent.replace(/[\u200B\u2060\uFEFF]/g, '') !== '' || rest.querySelectorAll('br').length > 1 ||
            rest.querySelector('img, input, hr, [contenteditable="false"]')) return false;
        while (!table && block !== this.editor) {
            table = this._getNextNavigableSiblingNode(block);
            block = table ? block : block.parentNode;
            if (!table && !this._isBlockContainer(block)) break;
        }
        while (this._isBlockContainer(table)) {
            table = this._getNextNavigableSiblingNode({ nextSibling: table.firstChild });
        }
        if (table?.hasAttribute?.('data-mdw-footnote-definition')) return true;
        const cell = table?.classList?.contains('md-table-wrapper') ? table.querySelector('th, td') : null;
        if (!cell) return false;
        const isEmpty = /^(?:P|H[1-6])$/.test(block.nodeName) && this._isPlaceholderOnlyNodeForTableEdge(block) &&
            !block.querySelector('[contenteditable="false"]');
        if (isEmpty) {
            this.stateManager.saveState();
            block.remove();
            this._setCursorToCellStart(cell);
            this.notifyChange?.();
        }
        return true;
    }

    _getDomSelectedCells() {
        return Array.from(this.editor.querySelectorAll('.md-table-cell-selected'));
    }

    _isRemovableEmptyLineBeforeTableWrapper(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
        if (node.getAttribute?.('data-exclude-from-markdown') === 'true') return null;
        if (!/^(P|DIV)$/.test(node.tagName)) return null;
        if (!this._isPlaceholderOnlyNodeForTableEdge(node)) return null;
        return node;
    }

    _isPlaceholderOnlyNodeForTableEdge(node) {
        if (!node) return true;

        if (node.nodeType === Node.TEXT_NODE) {
            return (node.textContent || '').replace(/[\u200B\u2060\u00A0\uFEFF]/g, '').trim() === '';
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            return true;
        }

        const element = node;
        if (element.getAttribute?.('data-exclude-from-markdown') === 'true') {
            return true;
        }
        if (element.tagName === 'BR') {
            return true;
        }
        if (
            element.tagName === 'HR' ||
            element.tagName === 'IMG' ||
            element.tagName === 'TABLE' ||
            element.tagName === 'UL' ||
            element.tagName === 'OL' ||
            element.tagName === 'PRE' ||
            element.tagName === 'INPUT' ||
            element.tagName === 'BLOCKQUOTE'
        ) {
            return false;
        }

        return Array.from(element.childNodes || []).every((child) => this._isPlaceholderOnlyNodeForTableEdge(child));
    }

    handlePaste(e) {
        const hasCellSelection = this.hasCellSelection();
        const hasStructureSelection = Boolean(this.structureSelection) &&
            typeof this.hasStructureSelection === 'function' &&
            this.hasStructureSelection();

        // Matrix paste is only for explicit table-cell or row/column structure selection mode.
        // A caret or native text selection inside a cell must use the editor's
        // regular paste path so text is inserted or replaces the selected text.
        if (!hasCellSelection && !hasStructureSelection) return false;

        const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        let matrix = null;
        if (text) {
            matrix = this._parseClipboard(text);
        } else if (this.clipboardMatrix) {
            matrix = this.clipboardMatrix;
        }

        if (!matrix || matrix.length === 0) return false;

        const startCell = this._getTopLeftSelectedCell();
        if (!startCell) return false;

        e.preventDefault();
        this.stateManager.saveState();

        this._applyMatrix(startCell, matrix);
        this.clearCellSelection();
        if (hasStructureSelection) {
            this.clearStructureSelection?.();
        }

        if (this.notifyChange) this.notifyChange();
        return true;
    }

    hasCellSelection() {
        if (this.selectionRange?.table) {
            const table = this.selectionRange.table;
            if (table.isConnected === false || (this.editor && !this.editor.contains(table))) {
                this.selectionRange = null;
            }
        }
        if (this.selectedCells && this.selectedCells.length > 0) {
            const liveCells = this.selectedCells.filter(cell =>
                cell && cell.isConnected !== false && (!this.editor || this.editor.contains(cell))
            );
            if (liveCells.length !== this.selectedCells.length) {
                this.selectedCells = liveCells;
                if (liveCells.length === 0) {
                    this.selectionRange = null;
                }
            }
            if (liveCells.length > 0) return true;
        }
        const domSelected = this._getDomSelectedCells();
        if (!domSelected.length) return false;
        this.selectedCells = domSelected;
        this.selectionRange = null;
        return true;
    }

    hasStructureSelection() {
        return !!this._normalizeStructureSelection();
    }

    hasActiveTableSelection() {
        return this.hasCellSelection() || this.hasStructureSelection();
    }

    _getSelectedFormattingCells() {
        // The visible highlights are authoritative; selectedCells may still
        // reference an earlier selection or detached table after an update.
        let cells = this._getDomSelectedCells();
        if (!cells.length) {
            const selection = this._normalizeStructureSelection();
            if (selection && this.editor.contains(selection.table)) {
                cells = this._collectStructureCells(selection.table, selection.type, selection.index);
            }
        }
        return [...new Set(cells)].filter(cell =>
            /^(TD|TH)$/.test(cell.tagName) && this.editor.contains(cell) &&
            this.editor.contains(cell.closest('table')));
    }

    _isCellFormattingExcludedElement(element) {
        return !!element?.matches?.(
            'pre, [contenteditable="false"], [data-exclude-from-markdown="true"], [aria-hidden="true"], ' +
            '[data-mdw-opaque-source], .mdw-opaque-source, [data-mdw-math], ' +
            '[data-mdw-footnote-ref], [data-mdw-footnote-backref]'
        );
    }

    _getCellFormattingTextNodes(cell) {
        for (let ancestor = cell; ancestor && ancestor !== this.editor; ancestor = ancestor.parentElement) {
            if (this._isCellFormattingExcludedElement(ancestor)) return [];
        }
        const nodes = [];
        const visit = node => {
            if (node.nodeType === Node.TEXT_NODE) {
                // Caret controls and empty-cell placeholders are not content.
                const text = node.textContent || '';
                if (text.replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '') nodes.push(node);
            } else if (node.nodeType === Node.ELEMENT_NODE && !this._isCellFormattingExcludedElement(node)) {
                Array.from(node.childNodes).forEach(visit);
            }
        };
        Array.from(cell.childNodes).forEach(visit);
        return nodes;
    }

    _getCellFormatAncestors(node, cell, format) {
        const ancestors = [];
        for (let element = node.parentElement; element && element !== cell; element = element.parentElement) {
            if (format.tags.has(element.tagName)) ancestors.push(element);
        }
        return ancestors;
    }

    _mergeAdjacentCellFormats(parent) {
        if (this._isCellFormattingExcludedElement(parent)) return;
        for (const child of Array.from(parent.children)) this._mergeAdjacentCellFormats(child);
        let mark = parent.firstChild;
        while (mark) {
            const format = !this._isCellFormattingExcludedElement(mark) &&
                Array.from(CELL_INLINE_FORMATS.values()).find(item => item.tags.has(mark.tagName));
            if (!format) {
                mark = mark.nextSibling;
                continue;
            }
            let next = mark.nextSibling;
            while (next?.nodeType === Node.TEXT_NODE && next.textContent === '') {
                const empty = next;
                next = next.nextSibling;
                empty.remove();
            }
            if (next && format.tags.has(next.tagName) && !this._isCellFormattingExcludedElement(next)) {
                // Prefer an existing mark's metadata over an unadorned wrapper.
                if (!mark.attributes.length && next.attributes.length) {
                    while (mark.lastChild) next.insertBefore(mark.lastChild, next.firstChild);
                    mark.remove();
                    mark = next;
                } else {
                    while (next.firstChild) mark.appendChild(next.firstChild);
                    next.remove();
                }
            } else {
                mark = mark.nextSibling;
            }
        }
    }

    getSelectedCellFormatState(command) {
        const format = CELL_INLINE_FORMATS.get(command);
        if (!format) return null;
        const cells = this._getSelectedFormattingCells();
        if (!cells.length) return null;
        const nodes = cells.flatMap(cell => this._getCellFormattingTextNodes(cell).map(node => ({ node, cell })));
        return nodes.length > 0 && nodes.every(({ node, cell }) =>
            this._getCellFormatAncestors(node, cell, format).length > 0);
    }

    formatSelectedCells(command) {
        const format = CELL_INLINE_FORMATS.get(command);
        if (!format) return false;
        const cells = this._getSelectedFormattingCells();
        if (!cells.length) return false;
        const nodes = cells.flatMap(cell => this._getCellFormattingTextNodes(cell).map(node => ({ node, cell })));
        // Consume an empty-cell command without creating invisible formatting
        // wrappers or a redundant undo checkpoint.
        if (!nodes.length) return true;
        const remove = nodes.every(({ node, cell }) =>
            this._getCellFormatAncestors(node, cell, format).length > 0);

        this.stateManager.saveState();
        if (remove) {
            const marks = new Set(nodes.flatMap(({ node, cell }) => this._getCellFormatAncestors(node, cell, format)));
            // Preserve inherited formatting on atomic, non-editable content
            // while removing it from the selected cells' editable text.
            const protectExcluded = node => {
                if (node.nodeType !== Node.ELEMENT_NODE) return;
                if (this._isCellFormattingExcludedElement(node)) {
                    if (node.hasAttribute('data-inline-code-left-caret-anchor')) {
                        if (command === 'inlinecode' && marks.has(node.parentElement)) node.remove();
                        return;
                    }
                    if (node.getAttribute('data-exclude-from-markdown') === 'true') return;
                    let parent = node.parentElement;
                    while (parent && !marks.has(parent)) parent = parent.parentElement;
                    if (parent) {
                        const retainedMark = document.createElement(format.tag);
                        node.replaceWith(retainedMark);
                        retainedMark.appendChild(node);
                    }
                    return;
                }
                Array.from(node.childNodes).forEach(protectExcluded);
            };
            cells.forEach(cell => Array.from(cell.childNodes).forEach(protectExcluded));
            marks.forEach(mark => {
                while (mark.firstChild) mark.parentNode.insertBefore(mark.firstChild, mark);
                mark.remove();
            });
        } else {
            nodes.forEach(({ node, cell }) => {
                if (this._getCellFormatAncestors(node, cell, format).length) return;
                let target = node;
                // Code and escaped characters serialize their text literally.
                // Put the mark outside those nodes so it survives Markdown save.
                for (let parent = node.parentElement; parent && parent !== cell; parent = parent.parentElement) {
                    if (parent.hasAttribute('data-mdw-escaped-character') ||
                        (command !== 'inlinecode' && parent.tagName === 'CODE')) target = parent;
                }
                const mark = document.createElement(format.tag);
                target.replaceWith(mark);
                mark.appendChild(target);
            });
        }
        // Adjacent delimiters such as **one****two** would become literal
        // Markdown characters. Merge equal inline marks before serialization.
        cells.forEach(cell => this._mergeAdjacentCellFormats(cell));
        this.domUtils.ensureInlineCodeSpaces?.();
        if (this.notifyChange) this.notifyChange();
        this.stateManager.commitStateAfterChange?.();
        return true;
    }

    clearCellSelection() {
        const domSelected = this._getDomSelectedCells();
        if (domSelected.length) {
            domSelected.forEach(cell => cell.classList.remove('md-table-cell-selected'));
        }
        if (this.selectedCells && this.selectedCells.length) {
            this.selectedCells.forEach(cell => cell.classList.remove('md-table-cell-selected'));
        }
        this.selectedCells = [];
        this.selectionRange = null;
        this._syncSelectionHandleContextFromSelection();
        this.updateWholeTableSelection();
        this._syncStructureBar();
    }

    clearStructureSelection() {
        this.structureDrag = null;
        document.body.classList.remove('md-table-structure-dragging');
        this.structureSelection = null;
        this._clearStructureSelectionVisuals();
        this._syncHandleVisibility();
        this.updateWholeTableSelection();
        this._syncStructureBar();
    }

    selectCellRange(startCell, endCell) {
        if (!startCell || !endCell) return;

        const startInfo = this._getCellInfo(startCell);
        const endInfo = this._getCellInfo(endCell);
        if (!startInfo || !endInfo || startInfo.table !== endInfo.table) return;

        const table = startInfo.table;
        const minRow = Math.min(startInfo.rowIndex, endInfo.rowIndex);
        const maxRow = Math.max(startInfo.rowIndex, endInfo.rowIndex);
        const minCol = Math.min(startInfo.colIndex, endInfo.colIndex);
        const maxCol = Math.max(startInfo.colIndex, endInfo.colIndex);

        this.clearCellSelection();
        this.clearStructureSelection();

        const cells = [];
        for (let r = minRow; r <= maxRow; r++) {
            const row = table.rows[r];
            if (!row) continue;
            for (let c = minCol; c <= maxCol; c++) {
                const cell = row.cells[c];
                if (cell) {
                    cell.classList.add('md-table-cell-selected');
                    cells.push(cell);
                }
            }
        }

        this.selectedCells = cells;
        this.selectionRange = { table, minRow, maxRow, minCol, maxCol };
        this.updateWholeTableSelection();
        this._syncStructureBar();
    }

    updateWholeTableSelection() {
        const document = this.editor?.ownerDocument;
        if (!document) return;
        const selection = document.defaultView?.getSelection?.();
        const ranges = [];
        for (let index = 0; index < (selection?.rangeCount || 0); index++) {
            const range = selection.getRangeAt(index);
            if (!range.collapsed && typeof range.isPointInRange === 'function' &&
                this.editor.contains(range.startContainer) && this.editor.contains(range.endContainer)) {
                ranges.push(range);
            }
        }
        for (const table of Array.from(this.editor.querySelectorAll('table'))) {
            const cells = Array.from(table.querySelectorAll('td, th')).filter(cell => cell.closest('table') === table);
            // This is derived presentation state, not a new editing/selection mode.
            const cellClass = this.structureSelection ? 'md-table-structure-selected-cell' : 'md-table-cell-selected';
            const allCells = cells.length > 0 && cells.every(cell => cell.classList.contains(cellClass));
            const allContents = !this.structureSelection && ranges.length > 0 && cells.length > 0 &&
                this._rangeCoversTableContents(table, cells, ranges);
            const selected = allCells || allContents;
            if (selected && !table.classList.contains('md-table-whole-selected')) {
                table.classList.add('md-table-whole-selected');
            } else if (!selected && table.classList.contains('md-table-whole-selected')) {
                table.classList.remove('md-table-whole-selected');
                if (table.getAttribute('class') === '') table.removeAttribute('class');
            }
        }
    }

    _rangeCoversTableContents(table, cells, ranges) {
        let first = null;
        let last = null;
        for (const cell of cells) {
            first = this._getTableSelectionContentBoundary(cell, false);
            if (first) break;
        }
        for (let index = cells.length - 1; index >= 0; index--) {
            last = this._getTableSelectionContentBoundary(cells[index], true);
            if (last) break;
        }
        // An entirely empty table needs an explicit selection of its structure;
        // selecting one empty placeholder must not select the whole table.
        first ||= { node: table, offset: 0 };
        last ||= { node: table, offset: table.childNodes.length };
        return ranges.some(range => range.isPointInRange(first.node, first.offset) &&
            range.isPointInRange(last.node, last.offset));
    }

    _getTableSelectionContentBoundary(node, atEnd) {
        if (node.nodeType === 3) {
            const text = node.textContent || '';
            if (text.replace(/[\u200B\u2060\uFEFF]/g, '').trim() === '') return null;
            const start = /^[\u200B\u2060\uFEFF]*/.exec(text)[0].length;
            const end = text.length - /[\u200B\u2060\uFEFF]*$/.exec(text)[0].length;
            return { node, offset: atEnd ? end : start };
        }
        if (node.nodeType !== 1 || node.getAttribute('data-exclude-from-markdown') === 'true' ||
            node.getAttribute('aria-hidden') === 'true' || node.classList.contains('md-table-structure-handle') ||
            node.tagName === 'BR') return null;
        if (node.matches('img, input, textarea, select, button, hr, svg, canvas, video, audio, iframe, object, embed, ' +
            '[data-mdw-math], pre[data-math-view="preview"], pre[data-mermaid-view="diagram"], pre[data-html-view="preview"]')) {
            return { node: node.parentNode,
                offset: Array.prototype.indexOf.call(node.parentNode.childNodes, node) + (atEnd ? 1 : 0) };
        }
        const children = Array.from(node.childNodes);
        if (atEnd) children.reverse();
        for (const child of children) {
            const boundary = this._getTableSelectionContentBoundary(child, atEnd);
            if (boundary) return boundary;
        }
        return null;
    }

    updateEdgeActive() {
        const edges = this.editor.querySelectorAll('.md-table-edge.active');
        edges.forEach(edge => edge.classList.remove('active'));

        const edge = this._getEdgeFromSelection();
        if (edge) {
            edge.classList.add('active');
        }

        this._syncSelectionHandleContextFromSelection();
        this._syncStructureSelectionUI();
    }

    _createInsertLines() {
        const vLine = document.createElement('div');
        this._normalizeInsertLineElement(vLine, 'vertical');

        const hLine = document.createElement('div');
        this._normalizeInsertLineElement(hLine, 'horizontal');

        this.editor.appendChild(vLine);
        this.editor.appendChild(hLine);
        this.insertLineVertical = vLine;
        this.insertLineHorizontal = hLine;
    }

    _normalizeInsertLineElement(line, orientation) {
        line.className = `md-table-insert-line ${orientation}`;
        line.setAttribute('data-exclude-from-markdown', 'true');
        line.setAttribute('contenteditable', 'false');
        line.setAttribute('aria-hidden', 'true');
        if (!line.style.display) {
            line.style.display = 'none';
        }
    }

    ensureInsertLines() {
        const hasVertical = this.insertLineVertical && this.editor.contains(this.insertLineVertical);
        const hasHorizontal = this.insertLineHorizontal && this.editor.contains(this.insertLineHorizontal);
        const allLines = Array.from(this.editor.querySelectorAll('.md-table-insert-line'));
        const hasUnexpectedLine = allLines.some(line =>
            line !== this.insertLineVertical && line !== this.insertLineHorizontal
        );
        if (hasVertical && hasHorizontal && !hasUnexpectedLine) {
            this._normalizeInsertLineElement(this.insertLineVertical, 'vertical');
            this._normalizeInsertLineElement(this.insertLineHorizontal, 'horizontal');
            return;
        }

        allLines.forEach(line => line.remove());
        this.insertLineVertical = null;
        this.insertLineHorizontal = null;
        this._createInsertLines();
    }

    cancelCellDrag() {
        this.isMouseDown = false;
        this.isDragging = false;
        this.cellDragStart = null;
    }

    _handleDragMove(e) {
        if (this.structureDrag) {
            this._handleStructureDragMove(e);
            return;
        }
        if (!this.isMouseDown) return;
        if ((typeof e.buttons === 'number' && (e.buttons & 1) !== 1) ||
            !this.anchorCell || !this.editor.contains(this.anchorCell)) {
            this.cancelCellDrag();
            return;
        }
        const cell = this._getCellFromPoint(e.clientX, e.clientY);
        const table = this.anchorCell.closest('table');
        if (!table) {
            this.cancelCellDrag();
            return;
        }
        if (!cell || cell.closest('table') !== table) {
            const rect = table.getBoundingClientRect();
            const direction = e.clientY < rect.top ? 'up' : e.clientY > rect.bottom ? 'down' : null;
            if (direction && this.extendSelectionOutsideTable?.(e, {
                anchorCell: this.anchorCell,
                direction,
                wholeCell: this.hasCellSelection(),
                startX: this.cellDragStart?.x,
                startY: this.cellDragStart?.y
            })) {
                this.cancelCellDrag();
            }
            return;
        }

        if (cell !== this.focusCell) {
            this.isDragging = true;
            this.focusCell = cell;
            this.selectCellRange(this.anchorCell, cell);
            const selection = window.getSelection();
            if (selection) selection.removeAllRanges();
        }
    }

    _handleMouseUp(e) {
        if (this.structureDrag) {
            this._handleStructureDragMouseUp(e);
            return;
        }

        const wasDragging = this.isDragging;
        this.cancelCellDrag();
        if (this.hasCellSelection()) {
            const selectedCells = this.selectedCells && this.selectedCells.length
                ? this.selectedCells
                : this._getDomSelectedCells();
            const selectedCount = selectedCells.length;

            if (wasDragging && selectedCount > 1) {
                const focusCell = this.focusCell || this._getTopLeftSelectedCell();
                if (focusCell) {
                    this._setCursorToCellStart(focusCell);
                }
            } else if (selectedCount === 1) {
                const targetCell = selectedCells[0] || this.focusCell || this.anchorCell;
                const selection = window.getSelection();
                const hasCaretInTargetCell =
                    !!(selection && selection.rangeCount && selection.isCollapsed &&
                        targetCell && targetCell.contains(selection.getRangeAt(0).startContainer));
                if (targetCell && !hasCaretInTargetCell) {
                    // Fallback only when browser did not keep the click position.
                    this._setCursorToCellStart(targetCell);
                }
            }
            setTimeout(() => this._focusEditorWithoutScroll(), 0);
        }
        this._syncStructureBar();
    }

    _handleGlobalHoverCleanup(e) {
        if (this.structureDrag) return;
        if (!this.hoverInsert && !this._isInsertLineVisible()) return;
        const targetEl = e.target && e.target.nodeType === Node.ELEMENT_NODE ? e.target : e.target?.parentElement;
        if (targetEl && this.editor.contains(targetEl)) return;
        this.hoverHandleContext = null;
        this._syncHandleVisibility();
        this._clearInsertHover();
    }

    _isInsertLineVisible() {
        const verticalVisible = !!(this.insertLineVertical && this.insertLineVertical.style.display !== 'none');
        const horizontalVisible = !!(this.insertLineHorizontal && this.insertLineHorizontal.style.display !== 'none');
        return verticalVisible || horizontalVisible;
    }

    _refreshInsertHoverFromPoint(clientX, clientY) {
        if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
            this._clearInsertHover();
            return;
        }

        const target = document.elementFromPoint(clientX, clientY);
        if (!target || !this.editor.contains(target)) {
            this._clearInsertHover();
            return;
        }

        this._handleHoverMove({ clientX, clientY, target });
    }

    _handleHoverMove(e) {
        if (this.isMouseDown || this.structureDrag) return;
        if (!this.insertLineVertical || !this.insertLineHorizontal ||
            !this.editor.contains(this.insertLineVertical) ||
            !this.editor.contains(this.insertLineHorizontal)) {
            this.ensureInsertLines();
        }

        const pointTarget = Number.isFinite(e.clientX) && Number.isFinite(e.clientY)
            ? document.elementFromPoint(e.clientX, e.clientY)
            : null;
        const hoverTarget = pointTarget && this.editor.contains(pointTarget)
            ? pointTarget
            : e.target;

        const structureHandleInfo = this._getStructureHandleInfoFromTarget(hoverTarget);
        if (structureHandleInfo) {
            this.hoverHandleContext = {
                table: structureHandleInfo.table,
                rowIndex: structureHandleInfo.type === 'row' ? structureHandleInfo.index : 0,
                colIndex: structureHandleInfo.type === 'col' ? structureHandleInfo.index : 0,
            };
            this._syncHandleVisibility();
            this._clearInsertHover();
            return;
        }

        let cell = this._getCellFromTarget(hoverTarget);
        if (!cell) {
            const targetEl = hoverTarget && hoverTarget.nodeType === Node.ELEMENT_NODE
                ? hoverTarget
                : hoverTarget?.parentElement;
            const tableFromTarget = targetEl ? targetEl.closest('table') : null;
            if (tableFromTarget) {
                cell = this._getCellFromTableAtPoint(tableFromTarget, e.clientX, e.clientY);
            }
        }
        if (!cell) {
            this.hoverHandleContext = null;
            this._syncHandleVisibility();
            this._clearInsertHover();
            return;
        }

        const cellInfoForHandle = this._getCellInfo(cell);
        if (cellInfoForHandle) {
            this.hoverHandleContext = {
                table: cellInfoForHandle.table,
                rowIndex: cellInfoForHandle.rowIndex,
                colIndex: cellInfoForHandle.colIndex,
            };
            this._syncHandleVisibility();
        }

        const rect = cell.getBoundingClientRect();
        const table = cell.closest('table');
        if (!table) return;

        const threshold = 6;
        const distLeft = Math.abs(e.clientX - rect.left);
        const distRight = Math.abs(rect.right - e.clientX);
        const distTop = Math.abs(e.clientY - rect.top);
        const distBottom = Math.abs(rect.bottom - e.clientY);

        const minDist = Math.min(distLeft, distRight, distTop, distBottom);
        if (minDist > threshold) {
            this._clearInsertHover();
            return;
        }

        if (minDist === distLeft || minDist === distRight) {
            const insertIndex = cell.cellIndex + (minDist === distRight ? 1 : 0);
            this._showVerticalInsertLine(table, minDist === distRight ? rect.right : rect.left);
            this.hoverInsert = { table, type: 'col', index: insertIndex };
            this.insertLineHorizontal.style.display = 'none';
        } else {
            const rowIndex = cell.parentElement.rowIndex + (minDist === distBottom ? 1 : 0);
            this._showHorizontalInsertLine(table, minDist === distBottom ? rect.bottom : rect.top);
            this.hoverInsert = { table, type: 'row', index: rowIndex };
            this.insertLineVertical.style.display = 'none';
        }
    }

    _getCellFromTableAtPoint(table, x, y) {
        if (!table) return null;
        const rows = Array.from(table.rows);
        for (const row of rows) {
            const cells = Array.from(row.cells);
            for (const cell of cells) {
                const rect = cell.getBoundingClientRect();
                if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                    return cell;
                }
            }
        }
        return null;
    }

    _showVerticalInsertLine(table, x) {
        const bounds = this._getInsertLineBounds(table);
        const left = x - bounds.editorRect.left + this.editor.scrollLeft;
        this.insertLineVertical.style.display = 'block';
        this.insertLineVertical.style.left = `${left}px`;
        this.insertLineVertical.style.top = `${bounds.top}px`;
        this.insertLineVertical.style.height = `${bounds.height}px`;
    }

    _showHorizontalInsertLine(table, y) {
        const bounds = this._getInsertLineBounds(table);
        const top = y - bounds.editorRect.top + this.editor.scrollTop;
        this.insertLineHorizontal.style.display = 'block';
        this.insertLineHorizontal.style.left = `${bounds.left}px`;
        this.insertLineHorizontal.style.top = `${top}px`;
        this.insertLineHorizontal.style.width = `${bounds.width}px`;
    }

    _clearInsertHover() {
        this.hoverInsert = null;
        if (this.insertLineVertical) this.insertLineVertical.style.display = 'none';
        if (this.insertLineHorizontal) this.insertLineHorizontal.style.display = 'none';
        if (this.insertLineVertical) this.insertLineVertical.classList.remove('reorder');
        if (this.insertLineHorizontal) this.insertLineHorizontal.classList.remove('reorder');
    }

    _getStructureHandleInfoFromTarget(target) {
        if (!target) return null;
        const element = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
        if (!element) return null;

        const rowHandle = element.closest('.md-table-row-handle');
        if (rowHandle) {
            const cell = rowHandle.closest('td, th');
            const table = cell ? cell.closest('table') : null;
            const row = cell ? cell.parentElement : null;
            if (table && row) {
                return { type: 'row', table, index: row.rowIndex, handle: rowHandle };
            }
        }

        const colHandle = element.closest('.md-table-col-handle');
        if (colHandle) {
            const cell = colHandle.closest('td, th');
            const table = cell ? cell.closest('table') : null;
            if (table && cell) {
                return { type: 'col', table, index: cell.cellIndex, handle: colHandle };
            }
        }

        return null;
    }

    _normalizeStructureSelection() {
        if (!this.structureSelection) return null;
        const { type, table } = this.structureSelection;
        const index = Number.isFinite(this.structureSelection.index) ? this.structureSelection.index : 0;
        if (!table || !table.isConnected || (type !== 'row' && type !== 'col')) {
            this.structureSelection = null;
            this._clearStructureSelectionVisuals();
            return null;
        }

        const maxIndex = type === 'row' ? table.rows.length : this._getColumnCount(table);
        if (maxIndex <= 0) {
            this.structureSelection = null;
            this._clearStructureSelectionVisuals();
            return null;
        }

        const normalizedIndex = Math.max(0, Math.min(index, maxIndex - 1));
        if (normalizedIndex !== index) {
            this.structureSelection.index = normalizedIndex;
        }
        return { type, table, index: normalizedIndex };
    }

    _normalizeHandleContext(context) {
        if (!context) return null;
        const table = context.table;
        if (!table || !table.isConnected || !table.rows.length) return null;
        const maxRow = table.rows.length - 1;
        const maxCol = this._getColumnCount(table) - 1;
        if (maxRow < 0 || maxCol < 0) return null;
        const rowIndex = Math.max(0, Math.min(context.rowIndex || 0, maxRow));
        const colIndex = Math.max(0, Math.min(context.colIndex || 0, maxCol));
        return { table, rowIndex, colIndex };
    }

    _syncSelectionHandleContextFromSelection() {
        const selection = window.getSelection();
        let context = null;

        if (selection && selection.rangeCount) {
            const range = selection.getRangeAt(0);
            const cell = this._getCellFromTarget(range.startContainer);
            if (cell) {
                const info = this._getCellInfo(cell);
                if (info) {
                    context = {
                        table: info.table,
                        rowIndex: info.rowIndex,
                        colIndex: info.colIndex,
                    };
                }
            }
        }

        if (!context && this.hasCellSelection()) {
            const fallbackCell = this.focusCell || this._getTopLeftSelectedCell();
            if (fallbackCell) {
                const info = this._getCellInfo(fallbackCell);
                if (info) {
                    context = {
                        table: info.table,
                        rowIndex: info.rowIndex,
                        colIndex: info.colIndex,
                    };
                }
            }
        }

        this.selectionHandleContext = this._normalizeHandleContext(context);
        this._syncHandleVisibility();
    }

    _syncHandleVisibility() {
        const visibleHandles = this.editor.querySelectorAll('.md-table-structure-handle.visible');
        visibleHandles.forEach(handle => handle.classList.remove('visible'));

        // Only reveal the row and column controls for the cell under the pointer.
        const context = this._normalizeHandleContext(this.hoverHandleContext);
        if (!context) return;

        const row = context.table.rows[context.rowIndex];
        const rowHandleCell = row ? row.cells[0] : null;
        const rowHandle = rowHandleCell ? rowHandleCell.querySelector(':scope > .md-table-row-handle') : null;
        if (rowHandle) rowHandle.classList.add('visible');

        const topRow = context.table.rows[0];
        const colHandleCell = topRow ? topRow.cells[context.colIndex] : null;
        const colHandle = colHandleCell ? colHandleCell.querySelector(':scope > .md-table-col-handle') : null;
        if (colHandle) colHandle.classList.add('visible');
    }

    _setStructureSelection(type, table, index) {
        if (!table || !table.isConnected || (type !== 'row' && type !== 'col')) return;
        this.clearCellSelection();
        const activeEdges = this.editor.querySelectorAll('.md-table-edge.active');
        activeEdges.forEach(edge => edge.classList.remove('active'));
        this.structureSelection = { type, table, index };
        this._syncStructureSelectionUI();
    }

    _syncStructureSelectionUI() {
        this._clearStructureSelectionVisuals();
        this.updateWholeTableSelection();

        const selection = this._normalizeStructureSelection();
        if (!selection) {
            this._syncHandleVisibility();
            this._syncStructureBar();
            return;
        }

        const cells = this._collectStructureCells(selection.table, selection.type, selection.index);
        if (!cells.length) {
            this.structureSelection = null;
            this._syncHandleVisibility();
            this._syncStructureBar();
            return;
        }

        cells.forEach(cell => cell.classList.add('md-table-structure-selected-cell'));

        if (selection.type === 'row') {
            const row = selection.table.rows[selection.index];
            const handleCell = row ? row.cells[0] : null;
            const handle = handleCell ? handleCell.querySelector(':scope > .md-table-row-handle') : null;
            if (handle) handle.classList.add('active');
        } else {
            const topRow = selection.table.rows[0];
            const handleCell = topRow ? topRow.cells[selection.index] : null;
            const handle = handleCell ? handleCell.querySelector(':scope > .md-table-col-handle') : null;
            if (handle) handle.classList.add('active');
        }

        const wrapper = selection.table.closest('.md-table-wrapper');
        if (!wrapper) {
            this._syncHandleVisibility();
            this._syncStructureBar();
            return;
        }
        const outline = this._ensureStructureOutline(wrapper);
        const bounds = this._getStructureBounds(cells);
        if (!outline || !bounds) {
            this._syncHandleVisibility();
            this._syncStructureBar();
            return;
        }

        const wrapperRect = wrapper.getBoundingClientRect();
        outline.style.left = `${bounds.left - wrapperRect.left}px`;
        outline.style.top = `${bounds.top - wrapperRect.top}px`;
        outline.style.width = `${bounds.width}px`;
        outline.style.height = `${bounds.height}px`;
        outline.classList.add('active');
        this._syncHandleVisibility();
        this.updateWholeTableSelection();
        this._syncStructureBar();
    }

    _clearStructureSelectionVisuals() {
        const selectedCells = this.editor.querySelectorAll('.md-table-structure-selected-cell');
        selectedCells.forEach(cell => cell.classList.remove('md-table-structure-selected-cell'));

        const activeHandles = this.editor.querySelectorAll('.md-table-structure-handle.active');
        activeHandles.forEach(handle => handle.classList.remove('active'));

        const activeOutlines = this.editor.querySelectorAll('.md-table-structure-outline.active');
        activeOutlines.forEach(outline => {
            outline.classList.remove('active');
            outline.style.left = '';
            outline.style.top = '';
            outline.style.width = '';
            outline.style.height = '';
        });
    }

    _collectStructureCells(table, type, index) {
        if (!table) return [];
        if (type === 'row') {
            const row = table.rows[index];
            return row ? Array.from(row.cells) : [];
        }

        const cells = [];
        const rows = Array.from(table.rows);
        rows.forEach(row => {
            const cell = row.cells[index];
            if (cell) cells.push(cell);
        });
        return cells;
    }

    _getStructureAnchorCell(selection) {
        if (!selection) return null;
        const { table, type, index } = selection;
        if (!table) return null;
        if (type === 'row') {
            const row = table.rows[index];
            return row ? (row.cells[0] || row.cells[row.cells.length - 1] || null) : null;
        }
        const topRow = table.rows[0];
        if (!topRow) return null;
        return topRow.cells[index] || topRow.cells[topRow.cells.length - 1] || null;
    }

    _getStructureBounds(cells) {
        if (!cells || !cells.length) return null;
        let left = Number.POSITIVE_INFINITY;
        let top = Number.POSITIVE_INFINITY;
        let right = Number.NEGATIVE_INFINITY;
        let bottom = Number.NEGATIVE_INFINITY;

        cells.forEach(cell => {
            const rect = cell.getBoundingClientRect();
            left = Math.min(left, rect.left);
            top = Math.min(top, rect.top);
            right = Math.max(right, rect.right);
            bottom = Math.max(bottom, rect.bottom);
        });

        if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)) {
            return null;
        }

        return {
            left,
            top,
            right,
            bottom,
            width: Math.max(0, right - left),
            height: Math.max(0, bottom - top),
        };
    }

    _ensureStructureOutline(wrapper) {
        if (!wrapper) return null;
        let outline = wrapper.querySelector(':scope > .md-table-structure-outline');
        if (outline) return outline;

        outline = document.createElement('div');
        outline.className = 'md-table-structure-outline';
        outline.setAttribute('data-exclude-from-markdown', 'true');
        outline.setAttribute('contenteditable', 'false');
        outline.setAttribute('aria-hidden', 'true');
        wrapper.appendChild(outline);
        return outline;
    }

    _startStructureDrag(structureHandleInfo, e) {
        const { type, table, index } = structureHandleInfo;
        this.isMouseDown = false;
        this.isDragging = false;
        this.anchorCell = null;
        this.focusCell = null;
        this.structureDrag = {
            type,
            table,
            sourceIndex: index,
            insertIndex: type === 'row' ? index + 1 : index + 1,
            startX: e.clientX,
            startY: e.clientY,
            isDragging: false,
        };
        // The bar follows when the button is released.
        this._hideStructureBar();
    }

    _handleStructureDragMove(e) {
        const drag = this.structureDrag;
        if (!drag) return;
        if (!drag.table || !drag.table.isConnected) {
            this._handleStructureDragMouseUp();
            return;
        }

        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        const distance = Math.hypot(dx, dy);
        if (!drag.isDragging && distance < 4) return;

        if (!drag.isDragging) {
            drag.isDragging = true;
            this._hideStructureBar();
            const selection = window.getSelection();
            if (selection) selection.removeAllRanges();
            document.body.classList.add('md-table-structure-dragging');
        }

        e.preventDefault();
        this.ensureInsertLines();
        this._clearInsertHover();

        if (drag.type === 'row') {
            const insertIndex = this._getRowDropInsertIndex(drag.table, e.clientY);
            drag.insertIndex = insertIndex;
            const y = this._getRowBoundaryY(drag.table, insertIndex);
            if (y !== null) {
                this._showHorizontalInsertLine(drag.table, y);
                if (this.insertLineHorizontal) this.insertLineHorizontal.classList.add('reorder');
            }
            if (this.insertLineVertical) this.insertLineVertical.style.display = 'none';
        } else {
            const insertIndex = this._getColumnDropInsertIndex(drag.table, e.clientX);
            drag.insertIndex = insertIndex;
            const x = this._getColumnBoundaryX(drag.table, insertIndex);
            if (x !== null) {
                this._showVerticalInsertLine(drag.table, x);
                if (this.insertLineVertical) this.insertLineVertical.classList.add('reorder');
            }
            if (this.insertLineHorizontal) this.insertLineHorizontal.style.display = 'none';
        }
    }

    _handleStructureDragMouseUp(e = null) {
        const drag = this.structureDrag;
        this.structureDrag = null;
        if (!drag) return;

        document.body.classList.remove('md-table-structure-dragging');
        this._clearInsertHover();

        if (!drag.table || !drag.table.isConnected) {
            this.clearStructureSelection();
            return;
        }

        if (!drag.isDragging) {
            this._setStructureSelection(drag.type, drag.table, drag.sourceIndex);
            setTimeout(() => this._focusEditorWithoutScroll(), 0);
            return;
        }

        let moved = false;

        if (drag.type === 'row') {
            const rowCount = drag.table.rows.length;
            const insertIndex = Math.max(0, Math.min(drag.insertIndex, rowCount));
            const targetIndex = insertIndex > drag.sourceIndex ? insertIndex - 1 : insertIndex;
            if (targetIndex !== drag.sourceIndex) {
                this.stateManager.saveState();
                const result = this._reorderRows(drag.table, drag.sourceIndex, insertIndex);
                moved = result !== null && result !== drag.sourceIndex;
            }
        } else {
            const colCount = this._getColumnCount(drag.table);
            const insertIndex = Math.max(0, Math.min(drag.insertIndex, colCount));
            const targetIndex = insertIndex > drag.sourceIndex ? insertIndex - 1 : insertIndex;
            if (targetIndex !== drag.sourceIndex) {
                this.stateManager.saveState();
                const result = this._reorderColumns(drag.table, drag.sourceIndex, insertIndex);
                moved = result !== null && result !== drag.sourceIndex;
            }
        }

        this._ensureStructureHandles(drag.table);
        // Keep click-to-select behavior, but clear highlight after any drag-drop interaction.
        this.clearStructureSelection();
        // Rebuilding the table replaces the handle that received the mouseup.
        // Resolve the current cell from coordinates so visibility does not stay
        // tied to that detached handle until a later mousemove happens.
        this.hoverHandleContext = null;
        if (e) {
            this._refreshInsertHoverFromPoint(e.clientX, e.clientY);
        } else {
            this._syncHandleVisibility();
        }
        if (moved && this.notifyChange) this.notifyChange();
        setTimeout(() => this._focusEditorWithoutScroll(), 0);
    }

    _focusEditorWithoutScroll() {
        if (!this.editor || typeof this.editor.focus !== 'function') return;
        const doc = this.editor.ownerDocument || (typeof document !== 'undefined' ? document : null);
        if (doc && doc.activeElement === this.editor) return;
        const prevScrollTop = this.editor.scrollTop;
        const prevScrollLeft = this.editor.scrollLeft;
        try {
            this.editor.focus({ preventScroll: true });
        } catch (_error) {
            this.editor.focus();
        }
        if (typeof prevScrollTop === 'number' && this.editor.scrollTop !== prevScrollTop) {
            this.editor.scrollTop = prevScrollTop;
        }
        if (typeof prevScrollLeft === 'number' && this.editor.scrollLeft !== prevScrollLeft) {
            this.editor.scrollLeft = prevScrollLeft;
        }
    }

    _getRowDropInsertIndex(table, y) {
        if (!table || !table.rows.length) return 0;
        let insertIndex = 0;
        const rows = Array.from(table.rows);
        for (let i = 0; i < rows.length; i++) {
            const rect = rows[i].getBoundingClientRect();
            const center = rect.top + rect.height / 2;
            if (y >= center) {
                insertIndex = i + 1;
            }
        }
        return Math.max(0, Math.min(insertIndex, rows.length));
    }

    _getColumnDropInsertIndex(table, x) {
        const topRow = table && table.rows.length ? table.rows[0] : null;
        if (!topRow || !topRow.cells.length) return 0;
        let insertIndex = 0;
        const cells = Array.from(topRow.cells);
        for (let i = 0; i < cells.length; i++) {
            const rect = cells[i].getBoundingClientRect();
            const center = rect.left + rect.width / 2;
            if (x >= center) {
                insertIndex = i + 1;
            }
        }
        return Math.max(0, Math.min(insertIndex, cells.length));
    }

    _getRowBoundaryY(table, insertIndex) {
        const rows = table ? Array.from(table.rows) : [];
        if (!rows.length) return null;
        if (insertIndex <= 0) return rows[0].getBoundingClientRect().top;
        if (insertIndex >= rows.length) return rows[rows.length - 1].getBoundingClientRect().bottom;
        return rows[insertIndex].getBoundingClientRect().top;
    }

    _getColumnBoundaryX(table, insertIndex) {
        const topRow = table && table.rows.length ? table.rows[0] : null;
        const cells = topRow ? Array.from(topRow.cells) : [];
        if (!cells.length) return null;
        if (insertIndex <= 0) return cells[0].getBoundingClientRect().left;
        if (insertIndex >= cells.length) return cells[cells.length - 1].getBoundingClientRect().right;
        return cells[insertIndex].getBoundingClientRect().left;
    }

    _reorderRows(table, sourceIndex, insertIndex) {
        if (!table || !table.rows.length) return null;
        const totalRows = table.rows.length;
        if (sourceIndex < 0 || sourceIndex >= totalRows) return null;

        const normalizedInsert = Math.max(0, Math.min(insertIndex, totalRows));
        let targetIndex = normalizedInsert > sourceIndex ? normalizedInsert - 1 : normalizedInsert;
        targetIndex = Math.max(0, Math.min(targetIndex, totalRows - 1));
        if (targetIndex === sourceIndex) return sourceIndex;

        const movingRow = table.rows[sourceIndex];
        if (!movingRow) return null;
        const sourceSection = movingRow.parentElement;
        movingRow.remove();
        if (sourceSection && (sourceSection.tagName === 'THEAD' || sourceSection.tagName === 'TBODY') && sourceSection.rows.length === 0) {
            sourceSection.remove();
        }

        const rowsAfterRemoval = Array.from(table.rows);
        if (targetIndex >= rowsAfterRemoval.length) {
            const tailRow = rowsAfterRemoval[rowsAfterRemoval.length - 1];
            const section = tailRow ? tailRow.parentElement : (table.tBodies[table.tBodies.length - 1] || table.tHead || table);
            section.appendChild(movingRow);
            this._normalizeTableSections(table);
            return rowsAfterRemoval.length;
        }

        const referenceRow = rowsAfterRemoval[targetIndex];
        if (!referenceRow || !referenceRow.parentElement) return null;
        referenceRow.parentElement.insertBefore(movingRow, referenceRow);
        this._normalizeTableSections(table);
        return targetIndex;
    }

    _reorderColumns(table, sourceIndex, insertIndex) {
        const totalCols = this._getColumnCount(table);
        if (!table || !table.rows.length || totalCols <= 0) return null;
        if (sourceIndex < 0 || sourceIndex >= totalCols) return null;

        const normalizedInsert = Math.max(0, Math.min(insertIndex, totalCols));
        let targetIndex = normalizedInsert > sourceIndex ? normalizedInsert - 1 : normalizedInsert;
        targetIndex = Math.max(0, Math.min(targetIndex, totalCols - 1));
        if (targetIndex === sourceIndex) return sourceIndex;

        const rows = Array.from(table.rows);
        rows.forEach(row => {
            const movingCell = row.cells[sourceIndex];
            if (!movingCell) return;
            movingCell.remove();
            if (targetIndex >= row.cells.length) {
                row.appendChild(movingCell);
                return;
            }
            row.insertBefore(movingCell, row.cells[targetIndex]);
        });

        this._normalizeTableSections(table);
        return targetIndex;
    }

    _getColumnCount(table) {
        if (!table || !table.rows.length) return 0;
        let max = 0;
        const rows = Array.from(table.rows);
        rows.forEach(row => {
            max = Math.max(max, row.cells.length);
        });
        return max;
    }

    getDefaultTableHeaderConfig() {
        const raw = typeof this.getDefaultHeaderConfig === 'function'
            ? this.getDefaultHeaderConfig()
            : null;
        return {
            headerRow: raw && typeof raw.headerRow === 'boolean' ? raw.headerRow : true,
            headerCol: raw && typeof raw.headerCol === 'boolean' ? raw.headerCol : false,
        };
    }

    parseHeaderCommentLine(line) {
        if (typeof line !== 'string' || !line || /[\r\n]/.test(line)) return null;
        const match = /^ {0,3}<!--\s*manuldown:table(?:\s+([\s\S]*?))?\s*-->[ \t]*$/i.exec(line);
        if (!match) return null;
        const rawAttrs = (match[1] || '').trim();
        if (!rawAttrs || rawAttrs.includes('-->')) return null;

        const seen = new Set();
        let headerRow = true;
        let headerCol = false;
        let cursor = 0;
        while (cursor < rawAttrs.length) {
            while (cursor < rawAttrs.length && /\s/.test(rawAttrs[cursor])) cursor++;
            if (cursor >= rawAttrs.length) break;
            const slice = rawAttrs.slice(cursor);
            const attrMatch = /^(header-row|header-col)\s*=\s*(?:"(true|false)"|'(true|false)')(?=\s|$)/i.exec(slice);
            if (!attrMatch) return null;
            const key = attrMatch[1].toLowerCase();
            if (seen.has(key)) return null;
            seen.add(key);
            const value = (attrMatch[2] || attrMatch[3]).toLowerCase() === 'true';
            if (key === 'header-row') {
                headerRow = value;
            } else {
                headerCol = value;
            }
            cursor += attrMatch[0].length;
        }
        return seen.size > 0 ? { headerRow, headerCol } : null;
    }

    getTableHeaderConfig(table) {
        if (!table || typeof table.getAttribute !== 'function') {
            return { headerRow: true, headerCol: false };
        }
        return {
            headerRow: table.getAttribute('data-mdw-header-row') !== 'false',
            headerCol: table.getAttribute('data-mdw-header-col') === 'true',
        };
    }

    setTableHeaderConfig(table, config) {
        if (!table) return false;
        const current = this.getTableHeaderConfig(table);
        const next = {
            headerRow: typeof config?.headerRow === 'boolean' ? config.headerRow : current.headerRow,
            headerCol: typeof config?.headerCol === 'boolean' ? config.headerCol : current.headerCol,
        };
        if (next.headerRow === false) {
            table.setAttribute('data-mdw-header-row', 'false');
        } else {
            table.removeAttribute('data-mdw-header-row');
        }
        if (next.headerCol === true) {
            table.setAttribute('data-mdw-header-col', 'true');
        } else {
            table.removeAttribute('data-mdw-header-col');
        }
        this._normalizeTableSections(table);
        this._ensureStructureHandles(table);
        return next.headerRow !== current.headerRow || next.headerCol !== current.headerCol;
    }

    toggleTableHeader(table, axis) {
        if (!table || !table.isConnected || (axis !== 'row' && axis !== 'col')) return false;

        const prevStructure = this.structureSelection && this.structureSelection.table === table
            ? { ...this.structureSelection }
            : null;
        const prevCellRange = this.selectionRange && this.selectionRange.table === table
            ? { ...this.selectionRange }
            : null;

        this.stateManager?.saveState?.();

        const current = this.getTableHeaderConfig(table);
        const next = axis === 'row'
            ? { headerRow: !current.headerRow, headerCol: current.headerCol }
            : { headerRow: current.headerRow, headerCol: !current.headerCol };
        this.setTableHeaderConfig(table, next);

        if (prevStructure) {
            this.structureSelection = prevStructure;
            this._syncStructureSelectionUI();
        } else if (prevCellRange) {
            const cells = [];
            for (let r = prevCellRange.minRow; r <= prevCellRange.maxRow; r++) {
                const row = table.rows[r];
                if (!row) continue;
                for (let c = prevCellRange.minCol; c <= prevCellRange.maxCol; c++) {
                    const cell = row.cells[c];
                    if (cell) {
                        cell.classList.add('md-table-cell-selected');
                        cells.push(cell);
                    }
                }
            }
            this.selectedCells = cells;
            this.selectionRange = prevCellRange;
            this.anchorCell = cells[0] || null;
            this.focusCell = cells[cells.length - 1] || null;
            this.updateWholeTableSelection();
            this._syncStructureBar();
        } else {
            this._syncStructureBar();
        }

        if (this.notifyChange) this.notifyChange();
        this.stateManager?.commitStateAfterChange?.();
        return true;
    }

    _getHeaderToggleTarget() {
        if (this.isMouseDown && this.isDragging) return null;

        const structure = this._normalizeStructureSelection();
        if (structure) {
            if (structure.index !== 0) return null;
            const cells = this._collectStructureCells(structure.table, structure.type, 0);
            if (!cells.length) return null;
            return {
                table: structure.table,
                axes: [structure.type],
                cells,
            };
        }

        if (this.selectionRange && this.selectionRange.table && this.selectionRange.table.isConnected) {
            const { table, minRow, maxRow, minCol, maxCol } = this.selectionRange;
            const rowCount = table.rows.length;
            const colCount = this._getColumnCount(table);
            if (rowCount <= 0 || colCount <= 0) return null;

            const isFullTopRow = minRow === 0 && maxRow === 0 && minCol === 0 && maxCol === colCount - 1;
            const isFullLeftCol = minCol === 0 && maxCol === 0 && minRow === 0 && maxRow === rowCount - 1;
            if (!isFullTopRow && !isFullLeftCol) return null;

            const axes = [];
            if (isFullTopRow) axes.push('row');
            if (isFullLeftCol) axes.push('col');
            const cells = (this.selectedCells || []).filter(cell => cell && cell.isConnected);
            if (!cells.length) return null;
            return { table, axes, cells };
        }

        return null;
    }

    _ensureStructureBar() {
        const doc = this.editor?.ownerDocument || (typeof document !== 'undefined' ? document : null);
        if (!doc || !doc.body) return null;
        if (this.structureBar && this.structureBar.isConnected) {
            return this.structureBar;
        }
        const bar = doc.createElement('div');
        bar.className = 'md-table-structure-bar';
        bar.setAttribute('data-exclude-from-markdown', 'true');
        bar.setAttribute('role', 'toolbar');
        bar.hidden = true;
        bar.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });
        bar.addEventListener('keydown', (e) => this._handleStructureBarKeydown(e));

        const createGroup = (className, label) => {
            const group = doc.createElement('div');
            group.className = `md-table-structure-bar-group ${className}`;
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', label);
            bar.appendChild(group);
            return group;
        };
        const createIconButton = (group, icon, onClick) => {
            const button = doc.createElement('button');
            button.type = 'button';
            button.className = 'md-table-structure-bar-button';
            const image = doc.createElement('span');
            image.className = `md-icon md-icon--${icon}`;
            image.setAttribute('aria-hidden', 'true');
            button.appendChild(image);
            button.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                onClick();
            });
            group.appendChild(button);
            return button;
        };

        const alignments = createGroup('md-table-alignments', 'Column alignment');
        for (const alignment of ['left', 'center', 'right']) {
            const button = createIconButton(alignments, `text--align--${alignment}`,
                () => this._alignSelectedColumn(alignment));
            button.setAttribute('data-alignment', alignment);
            button.setAttribute('aria-label', `Align ${alignment}`);
            button.title = `Align ${alignment}`;
        }
        this.headerPopover = createGroup('md-table-header-popover', 'Table header options');
        const deletion = createGroup('md-table-deletion', 'Delete');
        createIconButton(deletion, 'trash-can', () => {
            this._deleteSelectedStructure();
            this._focusEditorWithoutScroll();
        });

        doc.body.appendChild(bar);
        this.structureBar = bar;
        return bar;
    }

    _hideStructureBar() {
        this.headerPopoverContext = null;
        if (!this.structureBar) return;
        // A hidden control cannot keep the focus.
        if (this.structureBar.contains(this.structureBar.ownerDocument.activeElement)) {
            this._focusEditorWithoutScroll();
        }
        this.structureBar.hidden = true;
        this.headerPopover.hidden = true;
    }

    _getStructureBarButtons() {
        return Array.from(this.structureBar?.querySelectorAll('button') || [])
            .filter(button => !button.closest('[hidden]'));
    }

    _focusStructureBar() {
        const button = this._getStructureBarButtons()[0];
        if (!button) return false;
        button.focus({ preventScroll: true });
        return true;
    }

    _handleStructureBarKeydown(e) {
        if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
        const buttons = this._getStructureBarButtons();
        const current = buttons.indexOf(e.target);
        let next = null;
        if (e.key === 'ArrowRight') next = (current + 1) % buttons.length;
        else if (e.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = buttons.length - 1;

        if (next !== null) buttons[next]?.focus({ preventScroll: true });
        // Escape ends the selection, as everywhere else.
        else if (e.key === 'Tab') this._focusEditorWithoutScroll();
        else return;
        e.preventDefault();
        e.stopPropagation();
    }

    _syncStructureBar() {
        const structure = this.structureDrag ? null : this._normalizeStructureSelection();
        const headerTarget = this.structureDrag ? null : this._getHeaderToggleTarget();
        const bar = structure || headerTarget ? this._ensureStructureBar() : null;
        if (!bar) {
            this._hideStructureBar();
            return;
        }

        const isColumn = structure?.type === 'col';
        const alignments = bar.querySelector('.md-table-alignments');
        alignments.hidden = !isColumn;
        if (isColumn) {
            const current = this._getColumnAlignment(structure.table, structure.index);
            for (const button of Array.from(alignments.querySelectorAll('button'))) {
                button.setAttribute('aria-pressed', String(button.getAttribute('data-alignment') === current));
            }
        }
        const deletion = bar.querySelector('.md-table-deletion');
        deletion.hidden = !structure;
        if (structure) {
            const label = isColumn ? 'Delete column' : 'Delete row';
            const button = deletion.querySelector('button');
            button.setAttribute('aria-label', label);
            button.title = label;
        }
        bar.setAttribute('aria-label', !structure ? 'Table header options' : isColumn ? 'Table column' : 'Table row');
        this._syncHeaderToggles(headerTarget);

        bar.hidden = false;
        this._positionStructureBar(bar, structure, headerTarget);
    }

    _syncHeaderToggles(target) {
        const popover = this.headerPopover;
        popover.hidden = !target;
        if (!target) {
            this.headerPopoverContext = null;
            return;
        }

        const doc = popover.ownerDocument;
        const config = this.getTableHeaderConfig(target.table);
        this.headerPopoverContext = { table: target.table, axes: target.axes };

        const existingButtons = Array.from(popover.querySelectorAll('button.md-table-header-toggle'));
        const needsRebuild =
            existingButtons.length !== target.axes.length ||
            target.axes.some((axis, idx) => existingButtons[idx]?.getAttribute('data-header-axis') !== axis);

        if (needsRebuild) {
            popover.textContent = '';
            target.axes.forEach((axis) => {
                const button = doc.createElement('button');
                button.type = 'button';
                button.className = 'md-table-header-toggle';
                button.setAttribute('role', 'switch');
                button.setAttribute('data-header-axis', axis);
                button.setAttribute('data-exclude-from-markdown', 'true');

                const label = doc.createElement('span');
                label.className = 'md-table-header-label';
                label.textContent = axis === 'row' ? 'Header row' : 'Header column';

                const track = doc.createElement('span');
                track.className = 'md-table-header-track';
                track.setAttribute('aria-hidden', 'true');
                const thumb = doc.createElement('span');
                thumb.className = 'md-table-header-thumb';
                track.appendChild(thumb);

                button.appendChild(label);
                button.appendChild(track);
                button.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const ctx = this.headerPopoverContext;
                    if (!ctx || !ctx.table) return;
                    this.toggleTableHeader(ctx.table, axis);
                });
                popover.appendChild(button);
            });
        }

        const buttons = Array.from(popover.querySelectorAll('button.md-table-header-toggle'));
        buttons.forEach((button) => {
            const axis = button.getAttribute('data-header-axis');
            const checked = axis === 'row' ? config.headerRow : config.headerCol;
            button.setAttribute('aria-checked', checked ? 'true' : 'false');
        });

    }

    _positionStructureBar(popover, structure, headerTarget) {
        const cells = structure
            ? this._collectStructureCells(structure.table, structure.type, structure.index)
            : headerTarget.cells;
        if (!cells.length) return;
        if (typeof cells[0]?.getBoundingClientRect !== 'function') return;
        const bounds = this._getStructureBounds(cells);
        if (!bounds) {
            popover.hidden = true;
            return;
        }

        const editorRect = typeof this.editor?.getBoundingClientRect === 'function'
            ? this.editor.getBoundingClientRect()
            : null;
        if (editorRect && (bounds.bottom < editorRect.top || bounds.top > editorRect.bottom)) {
            popover.hidden = true;
            return;
        }

        const popRect = typeof popover.getBoundingClientRect === 'function'
            ? popover.getBoundingClientRect()
            : { width: 132, height: 32 };
        const width = popRect.width || 132;
        const height = popRect.height || 32;
        const viewportWidth = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1024;
        const viewportHeight = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 768;
        const margin = 8;
        // The handle of a column stands out above the table.
        const gap = structure?.type === 'row' ? 4 : 12;
        const minTop = editorRect ? Math.max(margin, editorRect.top + 4) : margin;

        const handle = structure && cells[0].querySelector(`:scope > .md-table-${structure.type}-handle`);
        const handleRect = handle?.getBoundingClientRect();

        let top = bounds.top - height - gap;
        if (top < minTop) {
            // Close to the handle of a column, which can be far from its end.
            const below = handleRect && structure.type === 'col' ? handleRect.bottom + 6 : bounds.bottom + 8;
            top = Math.max(minTop, Math.min(viewportHeight - height - margin, below));
        }
        let left = bounds.left;
        let minLeft = margin;
        if (handleRect && structure.type === 'col') {
            left = (handleRect.left + handleRect.right - width) / 2;
        } else if (handleRect && structure.index > 0) {
            // Leave the text of the row above visible.
            left = handleRect.right - width;
            minLeft = 2;
        }
        left = Math.max(minLeft, Math.min(left, viewportWidth - width - margin));

        popover.style.left = `${Math.round(left)}px`;
        popover.style.top = `${Math.round(top)}px`;
    }

    _normalizeTableSections(table) {
        if (!table || !table.rows.length) return;

        const rows = Array.from(table.rows);
        if (!rows.length) return;

        const { headerRow, headerCol } = this.getTableHeaderConfig(table);
        const directChildren = Array.from(table.children || []);
        const existingHead = table.tHead || directChildren.find(child => child.tagName === 'THEAD') || null;
        const existingBodies = table.tBodies
            ? Array.from(table.tBodies)
            : directChildren.filter(child => child.tagName === 'TBODY');
        const tbody = existingBodies[0] || document.createElement('tbody');

        if (headerRow) {
            const thead = existingHead || document.createElement('thead');
            if (!existingHead) {
                table.insertBefore(thead, table.firstChild);
            }
            if (!table.contains(tbody)) {
                table.appendChild(tbody);
            }

            existingBodies.forEach(section => {
                if (section !== tbody) section.remove();
            });

            while (thead.firstChild) {
                thead.removeChild(thead.firstChild);
            }
            while (tbody.firstChild) {
                tbody.removeChild(tbody.firstChild);
            }

            rows.forEach((row, rowIndex) => {
                const isHeaderRow = rowIndex === 0;
                if (isHeaderRow) {
                    thead.appendChild(row);
                } else {
                    tbody.appendChild(row);
                }
                this._normalizeRowCells(row, { isHeaderRow, headerCol });
            });
            return;
        }

        if (existingHead) {
            existingHead.remove();
        }
        if (!table.contains(tbody)) {
            table.appendChild(tbody);
        }
        existingBodies.forEach(section => {
            if (section !== tbody) section.remove();
        });
        while (tbody.firstChild) {
            tbody.removeChild(tbody.firstChild);
        }

        rows.forEach((row) => {
            tbody.appendChild(row);
            this._normalizeRowCells(row, { isHeaderRow: false, headerCol });
        });
    }

    _normalizeRowCells(row, { isHeaderRow = false, headerCol = false } = {}) {
        const cells = Array.from(row.cells);
        cells.forEach((cell, colIndex) => {
            const isColHeader = !isHeaderRow && headerCol && colIndex === 0;
            const targetTag = (isHeaderRow || isColHeader) ? 'TH' : 'TD';
            let targetCell = cell;
            if (cell.tagName !== targetTag) {
                const replacement = document.createElement(targetTag);
                // Keep the cell's attributes, in particular the column alignment.
                Array.from(cell.attributes).forEach(({ name, value }) => {
                    if (name === 'scope') return;
                    replacement.setAttribute(name, value);
                });
                replacement.contentEditable = 'true';
                while (cell.firstChild) {
                    replacement.appendChild(cell.firstChild);
                }
                if (cell.parentNode) {
                    cell.parentNode.replaceChild(replacement, cell);
                } else {
                    cell.replaceWith(replacement);
                }
                targetCell = replacement;
            }
            if (isColHeader) {
                targetCell.setAttribute('scope', 'row');
            } else if (targetCell.hasAttribute('scope')) {
                targetCell.removeAttribute('scope');
            }
            targetCell.contentEditable = 'true';
            this._ensureCellNotEmpty(targetCell);
        });
    }

    _normalizeRowCellTag(row, tagName) {
        this._normalizeRowCells(row, { isHeaderRow: tagName === 'TH', headerCol: false });
    }

    _getCellPlainText(cell) {
        if (!cell) return '';
        if (!cell.childNodes || cell.childNodes.length === 0) {
            return cell.textContent || '';
        }
        const parts = [];
        const walk = (node) => {
            if (!node) return;
            if (node.nodeType === Node.TEXT_NODE) {
                parts.push(node.textContent || '');
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            if (node.getAttribute?.('data-exclude-from-markdown') === 'true') return;
            if (node.tagName === 'BR') {
                parts.push('\n');
                return;
            }
            for (const child of node.childNodes || []) {
                walk(child);
            }
        };
        walk(cell);
        const result = parts.join('');
        if (result === '\n' && !(cell.textContent || '')) {
            return '';
        }
        return result;
    }

    _handleCopy(e) {
        const hasCellSelection = this.hasCellSelection();
        const hasStructureSelection = Boolean(this.structureSelection) &&
            typeof this.hasStructureSelection === 'function' &&
            this.hasStructureSelection();
        if (e.defaultPrevented || (!hasCellSelection && !hasStructureSelection)) return;

        const matrix = this._getSelectedMatrix();
        if (!matrix) return;

        const text = matrix.map(row => row.map(value => /["\t\r\n]/.test(value)
            ? '"' + value.replace(/"/g, '""') + '"'
            : value).join('\t')).join('\n');
        if (e.clipboardData) {
            e.clipboardData.setData('text/plain', text);
            e.preventDefault();
        }
        this.clipboardMatrix = matrix;
    }

    _handleCut(e) {
        const hasCellSelection = this.hasCellSelection();
        const hasStructureSelection = Boolean(this.structureSelection) &&
            typeof this.hasStructureSelection === 'function' &&
            this.hasStructureSelection();
        if (e.defaultPrevented || (!hasCellSelection && !hasStructureSelection)) return;

        const matrix = this._getSelectedMatrix();
        if (!matrix) return;

        const domSelected = typeof this._getDomSelectedCells === 'function'
            ? this._getDomSelectedCells()
            : [];
        let targetCells = domSelected.length ? domSelected : (this.selectedCells || []);
        if (!targetCells.length && hasStructureSelection && typeof this._normalizeStructureSelection === 'function') {
            const structureSelection = this._normalizeStructureSelection();
            if (structureSelection && typeof this._collectStructureCells === 'function') {
                targetCells = this._collectStructureCells(
                    structureSelection.table,
                    structureSelection.type,
                    structureSelection.index
                );
            }
        }
        if (!targetCells.length) return;

        const text = matrix.map(row => row.map(value => /["\t\r\n]/.test(value)
            ? '"' + value.replace(/"/g, '""') + '"'
            : value).join('\t')).join('\n');
        if (e.clipboardData) {
            e.clipboardData.setData('text/plain', text);
        }
        e.preventDefault();
        this.clipboardMatrix = matrix;

        this.stateManager.saveState();
        targetCells.forEach(cell => this._clearCellContent(cell));
        this.clearCellSelection();
        if (hasStructureSelection) {
            this.clearStructureSelection?.();
        }
        if (this.notifyChange) this.notifyChange();
        this.stateManager.commitStateAfterChange?.();
    }

    _getSelectedMatrix() {
        if (this.selectionRange) {
            const { table, minRow, maxRow, minCol, maxCol } = this.selectionRange;
            const rows = [];
            for (let r = minRow; r <= maxRow; r++) {
                const row = table.rows[r];
                if (!row) continue;
                const cols = [];
                for (let c = minCol; c <= maxCol; c++) {
                    const cell = row.cells[c];
                    cols.push(cell ? this._getCellPlainText(cell) : '');
                }
                rows.push(cols);
            }
            return rows;
        }
        if (this.structureSelection && typeof this._normalizeStructureSelection === 'function') {
            const structureSelection = this._normalizeStructureSelection();
            if (structureSelection) {
                const { table, type, index } = structureSelection;
                if (type === 'row') {
                    const row = table.rows[index];
                    if (!row) return null;
                    return [Array.from(row.cells).map(cell => this._getCellPlainText(cell))];
                }
                const rows = [];
                for (let r = 0; r < table.rows.length; r++) {
                    const cell = table.rows[r]?.cells[index];
                    rows.push([cell ? this._getCellPlainText(cell) : '']);
                }
                return rows.length ? rows : null;
            }
        }
        return null;
    }

    _getTopLeftSelectedCell() {
        if (this.selectionRange) {
            const { table, minRow, minCol } = this.selectionRange;
            const row = table.rows[minRow];
            return row ? row.cells[minCol] : null;
        }
        if (this.selectedCells && this.selectedCells.length) {
            return this.selectedCells[0];
        }
        if (this.structureSelection && typeof this._normalizeStructureSelection === 'function') {
            const structureSelection = this._normalizeStructureSelection();
            if (structureSelection) {
                const { table, type, index } = structureSelection;
                if (type === 'row') {
                    return table.rows[index]?.cells[0] || null;
                }
                return table.rows[0]?.cells[index] || null;
            }
        }
        return null;
    }

    _parseClipboard(text) {
        const source = text.replace(/\r\n?/g, '\n');
        if (!source) return [];
        const rows = [];
        let row = [];
        let cell = '';
        let quoted = false;
        for (let index = 0; index < source.length; index++) {
            const character = source[index];
            if (quoted) {
                if (character === '"' && source[index + 1] === '"') {
                    cell += '"';
                    index++;
                } else if (character === '"' &&
                    (index + 1 === source.length || /[\t\n]/.test(source[index + 1]))) {
                    quoted = false;
                } else {
                    cell += character;
                }
            } else if (character === '"' && cell === '') {
                quoted = true;
            } else if (character === '\t') {
                row.push(cell);
                cell = '';
            } else if (character === '\n') {
                row.push(cell);
                rows.push(row);
                row = [];
                cell = '';
            } else {
                cell += character;
            }
        }
        if (quoted) {
            // An unmatched quote is ordinary pasted text, not a reason to
            // consume the remaining rows or drop the quote character.
            const lines = source.split('\n');
            if (lines[lines.length - 1] === '') lines.pop();
            return lines.map(line => line.split('\t'));
        }
        if (row.length || cell !== '' || !source.endsWith('\n')) {
            row.push(cell);
            rows.push(row);
        }
        return rows;
    }

    _resolveDirectLinkTarget(text) {
        const normalized = String(text || '').trim();
        if (!normalized) return null;

        if (/^https?:\/\/[^\s<>"'`]+$/i.test(normalized)) {
            return {
                type: 'url',
                text: normalized,
                href: normalized
            };
        }

        if (/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(normalized)) {
            return {
                type: 'email',
                text: normalized,
                href: `mailto:${normalized}`
            };
        }

        return null;
    }

    _trimTrailingLinkPunctuation(value) {
        let candidate = value;
        let trailing = '';

        while (candidate.length > 0 && /[.,!?;:。．、，！？]$/.test(candidate)) {
            trailing = candidate.slice(-1) + trailing;
            candidate = candidate.slice(0, -1);
        }

        while (candidate.endsWith(')')) {
            const opens = (candidate.match(/\(/g) || []).length;
            const closes = (candidate.match(/\)/g) || []).length;
            if (closes <= opens) break;
            trailing = ')' + trailing;
            candidate = candidate.slice(0, -1);
        }

        return { candidate, trailing };
    }

    _splitTextByDetectedLinks(rawText) {
        const source = String(rawText || '').replace(/\r\n?/g, '\n');
        const codeSpanRanges = [];
        let pos = 0;
        while (pos < source.length) {
            if (source[pos] !== '`') {
                pos++;
                continue;
            }
            let runEnd = pos;
            while (runEnd < source.length && source[runEnd] === '`') runEnd++;
            const runLen = runEnd - pos;
            let search = runEnd;
            let closeStart = -1;
            while (search < source.length) {
                const next = source.indexOf('`', search);
                if (next === -1) break;
                let nextEnd = next;
                while (nextEnd < source.length && source[nextEnd] === '`') nextEnd++;
                if (nextEnd - next === runLen) {
                    closeStart = next;
                    break;
                }
                search = nextEnd;
            }
            if (closeStart > runEnd) {
                codeSpanRanges.push({ start: pos, end: closeStart + runLen });
                pos = closeStart + runLen;
            } else {
                pos = runEnd;
            }
        }
        const detectedLinkPattern = /https?:\/\/[^\s<>"'`]+|(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+[A-Z]{2,}/gi;
        const tokens = [];
        let lastIndex = 0;
        let match;

        while ((match = detectedLinkPattern.exec(source)) !== null) {
            const index = match.index;
            const matchedText = match[0] || '';

            if (codeSpanRanges.some((r) => index >= r.start && index + matchedText.length <= r.end)) {
                continue;
            }

            if (index > lastIndex) {
                tokens.push({ type: 'text', value: source.slice(lastIndex, index) });
            }

            const { candidate, trailing } = this._trimTrailingLinkPunctuation(matchedText);
            const resolvedLink = this._resolveDirectLinkTarget(candidate);
            if (resolvedLink) {
                tokens.push({
                    type: resolvedLink.type,
                    value: resolvedLink.text,
                    href: resolvedLink.href
                });
            } else if (matchedText) {
                tokens.push({ type: 'text', value: matchedText });
            }
            if (trailing) {
                tokens.push({ type: 'text', value: trailing });
            }

            lastIndex = index + matchedText.length;
        }

        if (lastIndex < source.length) {
            tokens.push({ type: 'text', value: source.slice(lastIndex) });
        }

        return tokens;
    }

    _appendTextWithAutoLinks(parent, text) {
        const tokens = this._splitTextByDetectedLinks(text);

        tokens.forEach((token) => {
            if (!token || !token.value) return;

            if (token.type === 'url' || token.type === 'email') {
                const link = document.createElement('a');
                link.href = token.href || token.value;
                link.textContent = token.value;
                parent.appendChild(link);
                return;
            }

            parent.appendChild(document.createTextNode(token.value));
        });
    }

    _setCellPastedText(cell, text) {
        if (!cell) return;
        const directHandles = Array.from(cell.querySelectorAll(':scope > .md-table-structure-handle'));
        directHandles.forEach(handle => handle.remove());

        cell.textContent = '';
        const fragment = document.createDocumentFragment();
        this._appendTextWithAutoLinks(fragment, text);
        cell.appendChild(fragment);
        this._ensureCellNotEmpty(cell);

        directHandles.forEach(handle => {
            cell.appendChild(handle);
        });
    }

    _applyMatrix(startCell, matrix) {
        const info = this._getCellInfo(startCell);
        if (!info) return;
        const { table, rowIndex: startRow, colIndex: startCol } = info;

        for (let r = 0; r < matrix.length; r++) {
            const row = table.rows[startRow + r];
            if (!row) continue;
            for (let c = 0; c < matrix[r].length; c++) {
                const cell = row.cells[startCol + c];
                if (!cell) continue;
                this._setCellPastedText(cell, matrix[r][c]);
            }
        }

        const lastRowIndex = Math.min(startRow + matrix.length - 1, table.rows.length - 1);
        const lastRow = table.rows[lastRowIndex];
        if (lastRow) {
            const lastColIndex = Math.min(startCol + (matrix[0]?.length || 1) - 1, lastRow.cells.length - 1);
            const lastCell = lastRow.cells[lastColIndex];
            if (lastCell) {
                this._setCursorToCellEnd(lastCell);
            }
        }
    }

    _handleTableNavigation(direction) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;

        const range = selection.getRangeAt(0);
        // Code blocks own vertical navigation, including temporary boundary
        // paragraphs. Exiting a cell must not create a permanent code-block gap.
        if ((direction === 'up' || direction === 'down') &&
            this.domUtils.getParentElement(range.startContainer, 'PRE')?.querySelector('code')) {
            return false;
        }
        const edge = this._getEdgeFromRange(range);
        if (edge) {
            return this._handleEdgeNavigation(edge, direction);
        }

        const cell = this._getCellFromTarget(range.startContainer);
        if (cell) {
            return this._handleCellNavigation(cell, range, direction);
        }

        return this._handleOutsideNavigation(range, direction);
    }

    _handleEdgeNavigation(edge, direction) {
        const wrapper = edge.closest('.md-table-wrapper');
        if (!wrapper) return false;
        const table = wrapper.querySelector('table');
        if (!table) return false;

        const isLeft = edge.dataset.tableEdge === 'left';
        const isRight = edge.dataset.tableEdge === 'right';

        if (isLeft) {
            if (direction === 'right' || direction === 'next') {
                const firstCell = table.querySelector('td, th');
                if (firstCell) {
                    if (direction === 'right') {
                        this._setCursorToCellStartFromLeft(firstCell);
                    } else {
                        this._setCursorToCellStart(firstCell);
                    }
                    return true;
                }
            }
            if (direction === 'left' || direction === 'prev') {
                this._moveCursorBeforeWrapper(wrapper);
                return true;
            }
            if (direction === 'up') {
                this._moveCursorBeforeWrapper(wrapper, true);
                return true;
            }
            if (direction === 'down') {
                // Vertical navigation passes the table as a single block.
                this._moveCursorAfterWrapper(wrapper, 'down');
                return true;
            }
        }

        if (isRight) {
            if (direction === 'left' || direction === 'prev') {
                const lastCell = this._getLastCell(table);
                if (lastCell) {
                    if (direction === 'left') {
                        this._setCursorToCellEndFromRight(lastCell);
                    } else {
                        this._setCursorToCellEnd(lastCell);
                    }
                    return true;
                }
            }
            if (direction === 'right' || direction === 'next') {
                this._moveCursorAfterWrapper(wrapper);
                return true;
            }
            if (direction === 'up') {
                this._moveCursorBeforeWrapper(wrapper, true);
                return true;
            }
            if (direction === 'down') {
                this._moveCursorAfterWrapper(wrapper, 'down');
                return true;
            }
        }

        return false;
    }

    _handleCellNavigation(cell, range, direction) {
        const info = this._getCellInfo(cell);
        if (!info) return false;
        const { table, rowIndex, colIndex } = info;
        const sourceRange = range && range.cloneRange ? range.cloneRange() : range;

        if ((direction === 'left' || direction === 'right') &&
            this._handleCheckboxCaretNavigationInCell(cell, range, direction)) {
            return true;
        }

        const totalRows = table.rows.length;
        const totalCols = table.rows[0] ? table.rows[0].cells.length : 0;

        if (direction === 'left') {
            // Let the editor's inline-code navigation step out to the code's
            // outside-left first, as it does in paragraphs.
            if (this._isCaretAtInlineCodeStart(cell, range)) {
                return false;
            }
            if (this._moveAcrossVisualLineBoundaryInCell(cell, range, 'left')) {
                this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell);
                return true;
            }
            const atVisualLineStart = this._isAtCurrentVisualLineStartInCell(cell, range);
            if (!atVisualLineStart) return false;
            if (this._hasVisualLineInCell(cell, range, 'up')) {
                if (this._moveWithinCellByNativeLine(cell, range, 'up')) {
                    this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell);
                    return true;
                }
                return false;
            }
            if (colIndex > 0) {
                const target = table.rows[rowIndex].cells[colIndex - 1];
                if (target) {
                    this._setCursorToCellEndFromRight(target);
                    return true;
                }
            }
            if (rowIndex > 0) {
                const prevRow = table.rows[rowIndex - 1];
                if (prevRow && prevRow.cells.length) {
                    const target = prevRow.cells[prevRow.cells.length - 1];
                    if (target) {
                        this._setCursorToCellEndFromRight(target);
                        return true;
                    }
                }
            }
            const leftEdge = this._getTableEdge(table, 'left');
            if (leftEdge) {
                this._setCursorToEdge(leftEdge, false);
                return true;
            }
        }

        if (direction === 'right') {
            // Let the editor's inline-code navigation step out to the code's
            // outside-right first, as it does in paragraphs.
            if (this._isCaretAtInlineCodeEnd(cell, range)) {
                return false;
            }
            if (this._moveAcrossVisualLineBoundaryInCell(cell, range, 'right')) {
                this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell);
                return true;
            }
            const atVisualLineEnd = this._isAtCurrentVisualLineEndInCell(cell, range);
            if (!atVisualLineEnd) return false;
            if (this._hasVisualLineInCell(cell, range, 'down')) {
                if (this._moveWithinCellByNativeLine(cell, range, 'down')) {
                    this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell);
                    return true;
                }
                return false;
            }
            if (colIndex < totalCols - 1) {
                const target = table.rows[rowIndex].cells[colIndex + 1];
                if (target) {
                    this._setCursorToCellStartFromLeft(target);
                    return true;
                }
            }
            if (rowIndex < totalRows - 1) {
                const nextRow = table.rows[rowIndex + 1];
                if (nextRow && nextRow.cells.length) {
                    const target = nextRow.cells[0];
                    if (target) {
                        this._setCursorToCellStartFromLeft(target);
                        return true;
                    }
                }
            }
            const rightEdge = this._getTableEdge(table, 'right');
            if (rightEdge) {
                this._setCursorToEdge(rightEdge, true);
                return true;
            }
        }

        if (direction === 'up') {
            if (this._hasVisualLineInCell(cell, range, 'up')) {
                if (this._moveWithinCellByVisualLine(cell, range, 'up')) {
                    this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell);
                    return true;
                }
            }
            if (rowIndex > 0) {
                const target = table.rows[rowIndex - 1].cells[colIndex];
                if (target) {
                    if (this._setCursorToCellByVisualX(sourceRange, target, 'up')) {
                        this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(target);
                        return true;
                    }
                    const offset = this._getCursorOffsetInCell(cell, range);
                    this._setCursorToCellOffset(target, offset);
                    this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(target);
                    return true;
                }
            }
            const leftEdge = this._getTableEdge(table, 'left');
            if (leftEdge) {
                this._setCursorToEdge(leftEdge, false);
                this._lastEdgeNavTs = Date.now();
                return true;
            }
            return false;
        }

        if (direction === 'down') {
            if (this._hasVisualLineInCell(cell, range, 'down')) {
                if (this._moveWithinCellByVisualLine(cell, range, 'down')) {
                    this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell);
                    return true;
                }
            }
            if (rowIndex < totalRows - 1) {
                const target = table.rows[rowIndex + 1].cells[colIndex];
                if (target) {
                    if (this._setCursorToCellByVisualX(sourceRange, target, 'down')) {
                        this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(target);
                        return true;
                    }
                    const offset = this._getCursorOffsetInCell(cell, range);
                    this._setCursorToCellOffset(target, offset);
                    this._snapCaretToCheckboxIfOnEmptyCheckboxTextStart(target);
                    return true;
                }
            }
            const wrapper = table.closest('.md-table-wrapper');
            if (wrapper) {
                this._moveCursorAfterWrapper(wrapper, 'down');
                return true;
            }
            return false;
        }

        if (direction === 'next') {
            const nextCol = colIndex + 1;
            const nextRow = rowIndex + (nextCol >= totalCols ? 1 : 0);
            const targetCol = nextCol >= totalCols ? 0 : nextCol;
            if (nextRow < totalRows) {
                const target = table.rows[nextRow].cells[targetCol];
                if (target) {
                    this._setCursorToCellStart(target);
                    return true;
                }
            }
            const rightEdge = this._getTableEdge(table, 'right');
            if (rightEdge) {
                this._setCursorToEdge(rightEdge, true);
                return true;
            }
        }

        if (direction === 'prev') {
            const prevCol = colIndex - 1;
            const prevRow = prevCol < 0 ? rowIndex - 1 : rowIndex;
            const targetCol = prevCol < 0 ? totalCols - 1 : prevCol;
            if (prevRow >= 0) {
                const target = table.rows[prevRow].cells[targetCol];
                if (target) {
                    this._setCursorToCellEnd(target);
                    return true;
                }
            }
            const leftEdge = this._getTableEdge(table, 'left');
            if (leftEdge) {
                this._setCursorToEdge(leftEdge, false);
                return true;
            }
        }

        return false;
    }

    _getParentElementByTag(node, tagName) {
        let current = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        while (current && current !== this.editor) {
            if (current.tagName === tagName) {
                return current;
            }
            current = current.parentElement;
        }
        return null;
    }

    _getListItemFromNodeInCell(cell, node) {
        if (!cell || !node) return null;
        if (node.nodeType === Node.TEXT_NODE) {
            const li = this._getParentElementByTag(node, 'LI');
            return li && cell.contains(li) ? li : null;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return null;

        if (node.tagName === 'LI') {
            return cell.contains(node) ? node : null;
        }

        if (node.tagName === 'UL' || node.tagName === 'OL') {
            const firstLi = Array.from(node.children || []).find((child) => child.tagName === 'LI');
            return firstLi && cell.contains(firstLi) ? firstLi : null;
        }

        if (node.tagName === 'BR') {
            const resolveSiblingLi = (sibling) => {
                if (!sibling) return null;
                if (sibling.nodeType === Node.TEXT_NODE) {
                    const li = this._getParentElementByTag(sibling, 'LI');
                    return li && cell.contains(li) ? li : null;
                }
                if (sibling.nodeType !== Node.ELEMENT_NODE) return null;
                if (sibling.tagName === 'LI') {
                    return cell.contains(sibling) ? sibling : null;
                }
                if (sibling.tagName === 'UL' || sibling.tagName === 'OL') {
                    const firstLi = Array.from(sibling.children || []).find((child) => child.tagName === 'LI');
                    return firstLi && cell.contains(firstLi) ? firstLi : null;
                }
                const closest = sibling.closest ? sibling.closest('li') : null;
                return closest && cell.contains(closest) ? closest : null;
            };

            const prevLi = resolveSiblingLi(node.previousSibling);
            if (prevLi) return prevLi;
            const nextLi = resolveSiblingLi(node.nextSibling);
            if (nextLi) return nextLi;
        }

        const closestLi = node.closest ? node.closest('li') : null;
        if (closestLi && cell.contains(closestLi)) {
            return closestLi;
        }

        const nestedLi = node.querySelector ? node.querySelector('li') : null;
        if (nestedLi && cell.contains(nestedLi)) {
            return nestedLi;
        }

        return null;
    }

    _resolveListItemFromRangeInCell(cell, range) {
        if (!cell || !range) return null;
        const fromContainer = this._getParentElementByTag(range.startContainer, 'LI');
        if (fromContainer && cell.contains(fromContainer)) {
            return fromContainer;
        }

        const container = range.startContainer;
        if (!container) {
            return null;
        }

        let elementContainer = null;
        let elementOffset = range.startOffset || 0;

        if (container.nodeType === Node.ELEMENT_NODE) {
            elementContainer = container;
        } else if (container.nodeType === Node.TEXT_NODE) {
            const parent = container.parentElement;
            if (!parent || !cell.contains(parent)) {
                return null;
            }
            elementContainer = parent;
            const parentNodes = Array.from(parent.childNodes || []);
            const textIndex = parentNodes.indexOf(container);
            if (textIndex >= 0) {
                elementOffset = textIndex + ((range.startOffset || 0) > 0 ? 1 : 0);
            } else {
                elementOffset = 0;
            }
        } else {
            return null;
        }

        const candidates = [];
        const pushCandidate = (candidate) => {
            if (!candidate || candidates.includes(candidate)) return;
            candidates.push(candidate);
        };

        if (container.nodeType === Node.TEXT_NODE) {
            pushCandidate(container);
            pushCandidate(container.previousSibling);
            pushCandidate(container.nextSibling);
        }

        const childNodes = Array.from(elementContainer.childNodes || []);
        const safeOffset = Math.max(0, Math.min(elementOffset, childNodes.length));
        if (safeOffset < childNodes.length) {
            pushCandidate(childNodes[safeOffset]);
        }
        if (safeOffset > 0) {
            pushCandidate(childNodes[safeOffset - 1]);
        }
        if (safeOffset + 1 < childNodes.length) {
            pushCandidate(childNodes[safeOffset + 1]);
        }
        pushCandidate(elementContainer);

        const parent = elementContainer.parentElement;
        if (parent && cell.contains(parent)) {
            pushCandidate(parent);
            const siblings = Array.from(parent.childNodes || []);
            const elementIndex = siblings.indexOf(elementContainer);
            if (elementIndex > 0) {
                pushCandidate(siblings[elementIndex - 1]);
            }
            if (elementIndex >= 0 && elementIndex + 1 < siblings.length) {
                pushCandidate(siblings[elementIndex + 1]);
            }
        }

        for (const candidate of candidates) {
            const li = this._getListItemFromNodeInCell(cell, candidate);
            if (li) {
                return li;
            }
        }

        return null;
    }

    _getCheckboxInListItemDirectContent(listItem) {
        if (!listItem || listItem.tagName !== 'LI') return null;
        const checkbox = listItem.querySelector(':scope > input[type="checkbox"]');
        if (!checkbox || checkbox.parentElement !== listItem) return null;
        return checkbox;
    }

    _getFirstDirectTextNodeAfterCheckbox(listItem) {
        if (!listItem) return null;
        const checkbox = this._getCheckboxInListItemDirectContent(listItem);
        if (!checkbox) return null;
        let passedCheckbox = false;

        for (const child of Array.from(listItem.childNodes || [])) {
            if (child === checkbox) {
                passedCheckbox = true;
                continue;
            }
            if (!passedCheckbox) continue;
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'INPUT') continue;
            if (child.nodeType === Node.TEXT_NODE) return child;
            if (child.nodeType === Node.ELEMENT_NODE &&
                child.tagName !== 'UL' && child.tagName !== 'OL') {
                const textNode = this.domUtils.getFirstTextNode(child);
                if (textNode) return textNode;
            }
        }
        return null;
    }

    _getCheckboxTextMinOffset(listItem) {
        const textNode = this._getFirstDirectTextNodeAfterCheckbox(listItem);
        if (!textNode) return 0;
        const text = textNode.textContent || '';
        const visibleText = text.replace(/[\u200B\u2060\uFEFF\u00A0]/g, '');
        if (visibleText === '') {
            return 0;
        }
        let offset = 0;
        while (offset < text.length && (text[offset] === '\u200B' || text[offset] === '\u2060')) {
            offset += 1;
        }
        return offset;
    }

    _isEmptyCheckboxListItem(listItem) {
        if (!listItem || !this._getCheckboxInListItemDirectContent(listItem)) return false;
        let directText = '';
        for (const child of Array.from(listItem.childNodes || [])) {
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'INPUT') continue;
            if (child.nodeType === Node.TEXT_NODE) {
                directText += child.textContent || '';
                continue;
            }
            if (child.nodeType === Node.ELEMENT_NODE &&
                child.tagName !== 'UL' && child.tagName !== 'OL') {
                directText += child.textContent || '';
            }
        }
        return directText.replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() === '';
    }

    _ensureCheckboxTextAnchor(listItem) {
        let textNode = this._getFirstDirectTextNodeAfterCheckbox(listItem);
        if (textNode) return textNode;
        const checkbox = this._getCheckboxInListItemDirectContent(listItem);
        if (!checkbox) return null;

        const anchorNode = document.createTextNode('');
        const firstSublist = Array.from(listItem.children || []).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (firstSublist) {
            listItem.insertBefore(anchorNode, firstSublist);
        } else {
            const nextNode = checkbox.nextSibling;
            if (nextNode) {
                listItem.insertBefore(anchorNode, nextNode);
            } else {
                listItem.appendChild(anchorNode);
            }
        }
        return anchorNode;
    }

    _isRangeAtCheckboxTextStart(listItem, range) {
        if (!listItem || !range || !range.collapsed) return false;
        const firstTextNode = this._getFirstDirectTextNodeAfterCheckbox(listItem);
        const minOffset = this._getCheckboxTextMinOffset(listItem);
        if (firstTextNode && range.startContainer === firstTextNode) {
            if (this._isEmptyCheckboxListItem(listItem)) {
                const textLength = (firstTextNode.textContent || '').length;
                return range.startOffset <= textLength;
            }
            if (range.startOffset <= minOffset) {
                return true;
            }
        }
        if (range.startContainer === listItem && range.startOffset === 1) {
            return true;
        }
        return false;
    }

    _isRangeOnCheckboxPosition(listItem, range) {
        if (!listItem || !range || !range.collapsed) return false;
        const checkbox = this._getCheckboxInListItemDirectContent(listItem);
        if (!checkbox) return false;

        if (range.startContainer === checkbox) {
            return true;
        }
        if (range.startContainer === listItem) {
            if (range.startOffset === 0) return true;
            if (range.startOffset === 1 && this._isEmptyCheckboxListItem(listItem)) {
                return true;
            }
        }
        return false;
    }

    _handleCheckboxCaretNavigationInCell(cell, range, direction) {
        if (!cell || !range || !range.collapsed) return false;
        if (direction !== 'left' && direction !== 'right') return false;

        const listItem = this._resolveListItemFromRangeInCell(cell, range);
        if (!listItem) return false;
        if (!this._getCheckboxInListItemDirectContent(listItem)) return false;

        const selection = window.getSelection();
        if (!selection) return false;

        if (direction === 'left' && this._isRangeAtCheckboxTextStart(listItem, range)) {
            const newRange = document.createRange();
            newRange.setStart(listItem, 0);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }

        if (direction === 'right' && this._isRangeOnCheckboxPosition(listItem, range)) {
            const textNode = this._ensureCheckboxTextAnchor(listItem);
            if (!textNode) return false;
            const minOffset = this._getCheckboxTextMinOffset(listItem);
            const newRange = document.createRange();
            newRange.setStart(textNode, minOffset);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }

        return false;
    }

    _isRangeOnCheckboxVisualLine(listItem, range) {
        if (!listItem || !range || !range.collapsed) return false;
        const checkbox = this._getCheckboxInListItemDirectContent(listItem);
        if (!checkbox) return false;

        if (listItem.contains(range.startContainer)) {
            return true;
        }

        const caretRect = this._getVisualCaretRectForRange(range);
        if (!caretRect) return false;

        const checkboxRect = checkbox.getBoundingClientRect
            ? checkbox.getBoundingClientRect()
            : null;
        if (!checkboxRect) return false;

        const caretTop = Number.isFinite(caretRect.top) ? caretRect.top : (caretRect.y || 0);
        const caretBottom = Number.isFinite(caretRect.bottom)
            ? caretRect.bottom
            : (caretTop + (caretRect.height || 0));
        const caretMidY = (caretTop + caretBottom) / 2;
        const checkboxMidY = (checkboxRect.top + checkboxRect.bottom) / 2;
        const tolerance = Math.max(3, (checkboxRect.height || 0) * 0.7);
        return Math.abs(caretMidY - checkboxMidY) <= tolerance;
    }

    _snapCaretToCheckboxIfOnEmptyCheckboxTextStart(cell) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        const listItem = this._resolveListItemFromRangeInCell(cell, range);
        if (!listItem) return false;
        if (!this._isEmptyCheckboxListItem(listItem)) return false;
        const atTextStart = this._isRangeAtCheckboxTextStart(listItem, range);
        if (!atTextStart && !this._isRangeOnCheckboxVisualLine(listItem, range)) {
            return false;
        }

        const newRange = document.createRange();
        newRange.setStart(listItem, 0);
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    _handleOutsideNavigation(range, direction) {
        if (direction !== 'left' && direction !== 'right' && direction !== 'up') return false;

        const block = this._getClosestBlock(range.startContainer);
        if (!block || block === this.editor) return false;

        if (direction === 'up') {
            const tableWrapper = this._getPrevTableWrapper(block);
            if (!tableWrapper) return false;
            if (!this._isAtBlockStart(range, block)) return false;
            const edge = tableWrapper.querySelector('.md-table-edge-left');
            if (edge) {
                this._setCursorToEdge(edge, false);
                this._lastEdgeNavTs = Date.now();
                return true;
            }
            return false;
        }

        const tableWrapper = direction === 'right'
            ? this._getNextTableWrapper(block)
            : this._getPrevTableWrapper(block);

        if (!tableWrapper) return false;

        if (direction === 'right' && this._isAtBlockEnd(range, block)) {
            const edge = tableWrapper.querySelector('.md-table-edge-left');
            if (edge) {
                this._setCursorToEdge(edge, false);
                return true;
            }
        }

        if (direction === 'left' && this._isAtBlockStart(range, block)) {
            const edge = tableWrapper.querySelector('.md-table-edge-right');
            if (edge) {
                this._setCursorToEdge(edge, true);
                return true;
            }
        }

        return false;
    }

    _getNextTableWrapper(block) {
        let next = block ? block.nextElementSibling : null;
        while (next &&
            (next.classList?.contains('md-table-insert-line') ||
                next.getAttribute?.('data-exclude-from-markdown') === 'true')) {
            next = next.nextElementSibling;
        }
        if (!next) return null;
        if (next.classList && next.classList.contains('md-table-wrapper')) return next;
        if (next.tagName === 'TABLE') return next.closest('.md-table-wrapper');
        return null;
    }

    _getPrevTableWrapper(block) {
        let prev = block ? block.previousElementSibling : null;
        while (prev &&
            (prev.classList?.contains('md-table-insert-line') ||
                prev.getAttribute?.('data-exclude-from-markdown') === 'true')) {
            prev = prev.previousElementSibling;
        }
        if (!prev) return null;
        if (prev.classList && prev.classList.contains('md-table-wrapper')) return prev;
        if (prev.tagName === 'TABLE') return prev.closest('.md-table-wrapper');
        return null;
    }

    _isAtBlockStart(range, block) {
        const tempRange = document.createRange();
        tempRange.selectNodeContents(block);
        tempRange.setEnd(range.startContainer, range.startOffset);
        const beforeText = tempRange.toString().replace(/[\u200B\u2060\uFEFF]/g, '');
        if (beforeText.length > 0) return false;
        if (typeof tempRange.cloneContents === 'function') {
            const frag = tempRange.cloneContents();
            if (frag?.querySelector?.('img, input, [data-mdw-math], [data-mdw-footnote-ref]')) {
                return false;
            }
            if (frag?.querySelector?.('br')) {
                const blockHasOtherContent =
                    (block.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '').length > 0 ||
                    block.querySelectorAll('br').length > 1 ||
                    Boolean(block.querySelector('img, input, [data-mdw-math], [data-mdw-footnote-ref]'));
                if (blockHasOtherContent) {
                    return false;
                }
            }
        }
        return true;
    }

    _isAtBlockEnd(range, block) {
        const tempRange = document.createRange();
        tempRange.selectNodeContents(block);
        tempRange.setStart(range.endContainer, range.endOffset);
        const afterText = tempRange.toString().replace(/[\u200B\u2060\uFEFF]/g, '');
        if (afterText.length > 0) return false;
        if (typeof tempRange.cloneContents === 'function') {
            const frag = tempRange.cloneContents();
            if (frag?.querySelector?.('img, input, [data-mdw-math], [data-mdw-footnote-ref]')) {
                return false;
            }
            if (frag?.querySelectorAll?.('br').length > 1) {
                return false;
            }
        }
        return true;
    }

    _createTemporaryBoundaryParagraph() {
        const paragraph = document.createElement('p');
        // Share CodeBlockGapManager's transient boundary lifecycle despite the
        // legacy marker name: navigation alone must not add content or history.
        paragraph.setAttribute('data-mdw-code-gap', 'true');
        paragraph.textContent = '\u200B';
        paragraph.firstChild.mdwCaretAnchor = { character: '\u200B', text: '\u200B', offset: 0 };
        return paragraph;
    }

    _moveCursorBeforeWrapper(wrapper, placeAtStart = false) {
        const selection = window.getSelection();
        if (!selection) return;
        if (this.enterReadOnlyBlockBeside?.(wrapper, placeAtStart ? 'up' : 'left')) return;
        if (placeAtStart && this.moveVerticallyFromTable?.(wrapper, selection, 'up')) return;
        const prev = this._getPrevNavigableSiblingNode(wrapper);
        const range = document.createRange();

        if (prev) {
            if (prev.nodeType === Node.TEXT_NODE) {
                range.setStart(prev, placeAtStart ? 0 : prev.textContent.length);
            } else if (prev.tagName === 'HR') {
                range.selectNode(prev);
                selection.removeAllRanges();
                selection.addRange(range);
                return;
            } else if (prev.tagName === 'PRE' && this.placeCaretAtCodeBlockLastLineEnd?.(prev, selection)) {
                return;
            } else if (placeAtStart && this.placeCaretAtBlockLastLineStart?.(prev, selection)) {
                return;
            } else if (placeAtStart) {
                const firstNode = this.domUtils.getFirstTextNode(prev);
                if (firstNode) {
                    range.setStart(firstNode, 0);
                } else {
                    range.setStart(prev, 0);
                }
            } else {
                const lastNode = this.domUtils.getLastTextNode(prev);
                if (lastNode) {
                    range.setStart(lastNode, lastNode.textContent.length);
                } else {
                    range.setStart(prev, prev.childNodes.length);
                }
            }
        } else {
            const p = this._createTemporaryBoundaryParagraph();
            wrapper.parentElement.insertBefore(p, wrapper);
            range.setStart(p.firstChild, 1);
        }

        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _moveCursorAfterWrapper(wrapper, direction = 'right') {
        const selection = window.getSelection();
        if (!selection) return;
        if (this.enterReadOnlyBlockBeside?.(wrapper, direction)) return;
        if (direction === 'down' && this.moveVerticallyFromTable?.(wrapper, selection, 'down')) return;
        const next = this._getNextNavigableSiblingNode(wrapper);
        const range = document.createRange();

        if (next && next.nodeType === Node.ELEMENT_NODE && next.classList?.contains('md-table-wrapper')) {
            const leftEdge = next.querySelector('.md-table-edge-left');
            if (leftEdge) {
                this._setCursorToEdge(leftEdge, false);
                return;
            }
        }

        if (next && next.nodeType === Node.ELEMENT_NODE && next.tagName === 'TABLE') {
            const leftEdge = next.closest('.md-table-wrapper')?.querySelector('.md-table-edge-left');
            if (leftEdge) {
                this._setCursorToEdge(leftEdge, false);
                return;
            }
        }

        if (next) {
            if (next.nodeType === Node.TEXT_NODE) {
                range.setStart(next, 0);
            } else if (next.tagName === 'HR') {
                // Keep HR navigation as a real node selection. A collapsed range
                // inside an empty HR has no caret rectangle, so the viewport cannot
                // reliably follow it in Chromium WebViews.
                range.selectNode(next);
                selection.removeAllRanges();
                selection.addRange(range);
                return;
            } else if (next.tagName === 'PRE') {
                // ↓ selects the language label; other moves enter the code itself.
                if (direction === 'down' && this.selectCodeBlockLanguageLabel?.(next, selection)) {
                    return;
                }
                const firstNode = this.domUtils.getFirstTextNode(next.querySelector('code') || next);
                if (firstNode) {
                    range.setStart(firstNode, 0);
                } else {
                    range.setStart(next, 0);
                }
            } else if (this.placeCaretAtLeadingImageLine?.(next, selection)) {
                return;
            } else {
                const firstNode = this.domUtils.getFirstTextNode(next);
                if (firstNode) {
                    range.setStart(firstNode, 0);
                } else {
                    range.setStart(next, 0);
                }
            }
        } else {
            const p = this._createTemporaryBoundaryParagraph();
            if (wrapper.nextSibling) {
                wrapper.parentElement.insertBefore(p, wrapper.nextSibling);
            } else {
                wrapper.parentElement.appendChild(p);
            }
            range.setStart(p.firstChild, 1);
        }

        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _getNextNavigableSiblingNode(node) {
        let next = node ? node.nextSibling : null;
        while (next) {
            if (next.nodeType === Node.TEXT_NODE) {
                const text = (next.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '');
                if (text.trim() !== '') {
                    return next;
                }
                next = next.nextSibling;
                continue;
            }
            if (next.nodeType !== Node.ELEMENT_NODE) {
                next = next.nextSibling;
                continue;
            }
            if (next.classList?.contains('md-table-insert-line') ||
                next.getAttribute?.('data-exclude-from-markdown') === 'true') {
                next = next.nextSibling;
                continue;
            }
            return next;
        }
        return null;
    }

    _getPrevNavigableSiblingNode(node) {
        let prev = node ? node.previousSibling : null;
        while (prev) {
            if (prev.nodeType === Node.TEXT_NODE) {
                const text = (prev.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '');
                if (text.trim() !== '') {
                    return prev;
                }
                prev = prev.previousSibling;
                continue;
            }
            if (prev.nodeType !== Node.ELEMENT_NODE) {
                prev = prev.previousSibling;
                continue;
            }
            if (prev.classList?.contains('md-table-insert-line') ||
                prev.getAttribute?.('data-exclude-from-markdown') === 'true') {
                prev = prev.previousSibling;
                continue;
            }
            return prev;
        }
        return null;
    }

    _getCellInfo(cell) {
        const table = cell.closest('table');
        if (!table) return null;
        const rowIndex = cell.parentElement.rowIndex;
        const colIndex = cell.cellIndex;
        return { table, rowIndex, colIndex };
    }

    _getLastCell(table) {
        if (!table || !table.rows.length) return null;
        const lastRow = table.rows[table.rows.length - 1];
        return lastRow.cells[lastRow.cells.length - 1] || null;
    }

    _getTableEdge(table, side) {
        const wrapper = table.closest('.md-table-wrapper');
        if (!wrapper) return null;
        return wrapper.querySelector(side === 'left' ? '.md-table-edge-left' : '.md-table-edge-right');
    }

    _setCursorToCellStart(cell) {
        this._ensureCellNotEmpty(cell);
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        const textNode = this.domUtils.getFirstTextNode(cell);
        if (textNode) {
            range.setStart(textNode, 0);
        } else {
            range.setStart(cell, 0);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _setCursorToCellEnd(cell) {
        this._ensureCellNotEmpty(cell);
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        const textNode = this.domUtils.getLastTextNode(cell);
        if (textNode) {
            const parentLink = textNode.parentElement && textNode.parentElement.closest
                ? textNode.parentElement.closest('a')
                : null;
            if (parentLink && cell.contains(parentLink)) {
                range.setStartAfter(parentLink);
            } else {
                range.setStart(textNode, textNode.textContent.length);
            }
        } else if (this._isCellEmpty(cell)) {
            // For empty cells, placing caret after placeholder <br> makes typing start on the next visual line.
            range.setStart(cell, 0);
        } else {
            range.setStart(cell, cell.childNodes.length);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    // ArrowLeft into a cell mirrors paragraph navigation: stop outside a
    // trailing inline code first so the next ArrowLeft steps into it.
    _setCursorToCellEndFromRight(cell) {
        const code = this._getEdgeInlineCodeInCell(cell, true);
        if (!code) {
            this._setCursorToCellEnd(cell);
            return;
        }
        const selection = window.getSelection();
        if (!selection) return;

        let anchor = code.nextSibling;
        if (!anchor ||
            anchor.nodeType !== Node.TEXT_NODE ||
            (anchor.textContent !== '' && !anchor.mdwCaretAnchor) ||
            (anchor.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') !== '') {
            anchor = document.createTextNode(INLINE_CODE_RIGHT_CARET_ANCHOR);
            anchor.mdwCaretAnchor = { character: INLINE_CODE_RIGHT_CARET_ANCHOR, text: INLINE_CODE_RIGHT_CARET_ANCHOR, offset: 0 };
            cell.insertBefore(anchor, code.nextSibling);
        } else if (anchor.textContent !== INLINE_CODE_RIGHT_CARET_ANCHOR) {
            anchor.textContent = INLINE_CODE_RIGHT_CARET_ANCHOR;
            anchor.mdwCaretAnchor = { character: INLINE_CODE_RIGHT_CARET_ANCHOR, text: INLINE_CODE_RIGHT_CARET_ANCHOR, offset: 0 };
        }

        const range = document.createRange();
        range.setStart(anchor, anchor.textContent.length);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    // ArrowRight into a cell mirrors paragraph navigation: stop outside a
    // leading inline code first so the next ArrowRight steps into it.
    _setCursorToCellStartFromLeft(cell) {
        const code = this._getEdgeInlineCodeInCell(cell, false);
        const selection = window.getSelection();
        if (code && selection && this.placeCaretBeforeInlineCode &&
            this.placeCaretBeforeInlineCode(code, selection)) {
            return;
        }
        this._setCursorToCellStart(cell);
    }

    // Inline code that is the first (or last) content of the cell.
    _getEdgeInlineCodeInCell(cell, atEnd) {
        if (!cell) return null;
        const nodes = Array.from(cell.childNodes || []);
        if (atEnd) nodes.reverse();
        for (const node of nodes) {
            if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'CODE') {
                return node;
            }
            if (!this._isPlaceholderOnlyCellNode(node)) {
                return null;
            }
        }
        return null;
    }

    // Visible text of the caret's inline code on one side of the caret, or
    // null when the caret is not inside inline code in this cell.
    _getInlineCodeTextBesideCaret(cell, range, side) {
        if (!cell || !range || !range.collapsed) return null;
        const code = this._getParentElementByTag(range.startContainer, 'CODE');
        if (!code || !cell.contains(code) || this._getParentElementByTag(code, 'PRE')) {
            return null;
        }
        try {
            const part = document.createRange();
            part.selectNodeContents(code);
            if (side === 'before') {
                part.setEnd(range.startContainer, range.startOffset);
            } else {
                part.setStart(range.startContainer, range.startOffset);
            }
            return part.toString().replace(/[\u200B\u2060\uFEFF]/g, '');
        } catch (_e) {
            return null;
        }
    }

    _isCaretAtInlineCodeStart(cell, range) {
        return this._getInlineCodeTextBesideCaret(cell, range, 'before') === '';
    }

    _isCaretAtInlineCodeEnd(cell, range) {
        return this._getInlineCodeTextBesideCaret(cell, range, 'after') === '';
    }

    _setCursorToCellOffset(cell, offset) {
        this._ensureCellNotEmpty(cell);
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        const textNodes = this.domUtils.getTextNodes(cell);

        if (!textNodes.length) {
            range.setStart(cell, 0);
        } else {
            let remaining = offset;
            let placed = false;
            for (let i = 0; i < textNodes.length; i++) {
                const node = textNodes[i];
                const len = node.textContent.length;
                if (remaining <= len) {
                    range.setStart(node, remaining);
                    placed = true;
                    break;
                }
                remaining -= len;
            }
            if (!placed) {
                const last = textNodes[textNodes.length - 1];
                range.setStart(last, last.textContent.length);
            }
        }

        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _setCursorToCellByVisualX(sourceRange, targetCell, direction) {
        if (!sourceRange || !targetCell || !sourceRange.collapsed) return false;
        if (direction !== 'up' && direction !== 'down') return false;
        if (typeof document.caretRangeFromPoint !== 'function') return false;

        this._ensureCellNotEmpty(targetCell);

        const sourceRect = this._getVisualCaretRectForRange(sourceRange);
        if (!sourceRect) return false;
        const sourceX = (sourceRect.left || sourceRect.x || 0) + 1;
        if (!Number.isFinite(sourceX)) return false;

        const lines = this._getVisualLinesForCell(targetCell);
        if (!lines.length) return false;

        const targetLine = direction === 'up'
            ? lines[lines.length - 1]
            : lines[0];
        if (!targetLine) return false;

        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));

        const minX = targetLine.left + 1;
        const maxX = Math.max(minX, targetLine.right - 1);
        const clampedX = Math.min(maxX, Math.max(minX, sourceX));
        const xCandidates = [
            clampedX,
            sourceX,
            minX,
            maxX,
            minX + 1,
            maxX - 1
        ];

        let bestRange = null;
        let bestScore = Infinity;

        for (const candidateX of xCandidates) {
            if (!Number.isFinite(candidateX)) continue;

            let probeRange = null;
            try {
                probeRange = document.caretRangeFromPoint(candidateX, targetY);
            } catch (_e) {
                probeRange = null;
            }
            if (!probeRange || !targetCell.contains(probeRange.startContainer) ||
                this._isExcludedCaretTarget(probeRange.startContainer, targetCell)) {
                continue;
            }

            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                continue;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                continue;
            }

            const probeX = probeRect.left || probeRect.x || 0;
            const score = Math.abs(probeX - sourceX);
            if (!bestRange || score < bestScore) {
                bestRange = probeRange;
                bestScore = score;
            }
        }

        if (!bestRange) {
            return false;
        }

        const selection = window.getSelection();
        if (!selection) return false;

        const range = document.createRange();
        range.setStart(bestRange.startContainer, bestRange.startOffset);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    _findVisualLineEdgeCaretInCell(cell, targetLine, side) {
        if (!cell || !targetLine) return null;
        if (typeof document.caretRangeFromPoint !== 'function') return null;
        if (side !== 'start' && side !== 'end') return null;

        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
        const xCandidates = [];
        if (side === 'start') {
            for (let dx = 0; dx <= 32; dx++) {
                xCandidates.push(targetLine.left + dx + 0.5);
            }
            xCandidates.push(targetLine.left + 1);
            xCandidates.push(targetLine.left + 2);
        } else {
            for (let dx = 0; dx <= 32; dx++) {
                xCandidates.push(targetLine.right - dx - 0.5);
            }
            xCandidates.push(targetLine.right - 1);
            xCandidates.push(targetLine.right - 2);
        }

        let bestRange = null;
        let bestLeft = side === 'start' ? Infinity : Number.NEGATIVE_INFINITY;
        const tryProbe = (probeRange) => {
            if (!probeRange || !cell.contains(probeRange.startContainer) ||
                this._isExcludedCaretTarget(probeRange.startContainer, cell)) return;
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) return;
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) return;
            const probeLeft = probeRect.left || probeRect.x || 0;
            if (side === 'start') {
                if (!bestRange || probeLeft < bestLeft - 0.5) {
                    bestRange = probeRange;
                    bestLeft = probeLeft;
                }
                return;
            }
            if (!bestRange || probeLeft > bestLeft + 0.5) {
                bestRange = probeRange;
                bestLeft = probeLeft;
            }
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            let probeRange = null;
            try {
                probeRange = document.caretRangeFromPoint(x, targetY);
            } catch (_e) {
                probeRange = null;
            }
            tryProbe(probeRange);
        }

        return bestRange;
    }

    _moveAcrossVisualLineBoundaryInCell(cell, range, direction) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        if (direction !== 'left' && direction !== 'right') return false;

        const lines = this._getVisualLinesForCell(cell);
        if (lines.length < 2) return false;

        const caretRect = this._getVisualCaretRectForRange(range);
        if (!caretRect) return false;

        const currentIndex = this._getNearestVisualLineIndex(lines, caretRect);
        if (currentIndex < 0) return false;

        if (direction === 'right') {
            if (currentIndex >= lines.length - 1) return false;
            if (!this._isAtCurrentVisualLineEndInCell(cell, range)) return false;
            const targetLine = lines[currentIndex + 1];
            const bestRange = this._findVisualLineEdgeCaretInCell(cell, targetLine, 'start');
            if (!bestRange) {
                return this._moveWithinCellByNativeLine(cell, range, 'down');
            }
            const selection = window.getSelection();
            if (!selection) return false;
            const collapsed = document.createRange();
            collapsed.setStart(bestRange.startContainer, bestRange.startOffset);
            collapsed.collapse(true);
            selection.removeAllRanges();
            selection.addRange(collapsed);
            return true;
        }

        if (currentIndex <= 0) return false;
        if (!this._isAtCurrentVisualLineStartInCell(cell, range)) return false;
        const targetLine = lines[currentIndex - 1];
        const bestRange = this._findVisualLineEdgeCaretInCell(cell, targetLine, 'end');
        if (!bestRange) {
            return this._moveWithinCellByNativeLine(cell, range, 'up');
        }
        const selection = window.getSelection();
        if (!selection) return false;
        const collapsed = document.createRange();
        collapsed.setStart(bestRange.startContainer, bestRange.startOffset);
        collapsed.collapse(true);
        selection.removeAllRanges();
        selection.addRange(collapsed);
        return true;
    }

    _moveWithinCellByNativeLine(cell, range, direction, dryRun = false) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        if (direction !== 'up' && direction !== 'down') return false;

        const selection = window.getSelection();
        if (!selection || typeof selection.modify !== 'function') return false;

        const restore = range.cloneRange();
        const restoreScrollTop = this.editor.scrollTop;
        const restoreSelectionAndScroll = () => {
            selection.removeAllRanges();
            selection.addRange(restore);
            // A native line probe can scroll to an invalid target even when its
            // selection is restored below. Keep dry-runs entirely side-effect free.
            if (Math.abs(this.editor.scrollTop - restoreScrollTop) >= 1) {
                this.editor.scrollTop = restoreScrollTop;
            }
        };
        selection.removeAllRanges();
        selection.addRange(restore.cloneRange());

        try {
            selection.modify('move', direction === 'up' ? 'backward' : 'forward', 'line');
            if (!selection.rangeCount) {
                restoreSelectionAndScroll();
                return false;
            }

            const movedRange = selection.getRangeAt(0);
            const movedInsideCell = cell.contains(movedRange.startContainer) &&
                !this._isExcludedCaretTarget(movedRange.startContainer, cell);
            const movedPosition =
                movedRange.startContainer !== restore.startContainer ||
                movedRange.startOffset !== restore.startOffset;
            const moved = movedInsideCell && movedPosition;

            if (dryRun || !moved) {
                restoreSelectionAndScroll();
            }
            return moved;
        } catch (_e) {
            restoreSelectionAndScroll();
            return false;
        }
    }

    _moveWithinCellByVisualLine(cell, range, direction) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        if (direction !== 'up' && direction !== 'down') return false;
        if (typeof document.caretRangeFromPoint !== 'function') return false;
        const originContainer = range.startContainer;
        const originOffset = range.startOffset;

        const lines = this._getVisualLinesForCell(cell);
        if (lines.length < 2) {
            return false;
        }

        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) {
            return false;
        }

        const currentIndex = this._getNearestVisualLineIndex(lines, currentRect);
        if (currentIndex < 0) {
            return false;
        }

        const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
        if (targetIndex < 0 || targetIndex >= lines.length) {
            return false;
        }

        const currentLine = lines[currentIndex];
        const targetLine = lines[targetIndex];
        if (!targetLine) return false;

        const currentX = currentRect.left || currentRect.x || 0;
        const atCurrentLineStart = !!currentLine && currentX <= (currentLine.left + 2);
        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));

        const trySetRange = (targetRange) => {
            if (!targetRange || !cell.contains(targetRange.startContainer) ||
                this._isExcludedCaretTarget(targetRange.startContainer, cell)) return false;
            const isSamePosition =
                targetRange.startContainer === originContainer &&
                targetRange.startOffset === originOffset;
            if (isSamePosition) return false;
            const sel = window.getSelection();
            if (!sel) return false;
            const collapsed = document.createRange();
            collapsed.setStart(targetRange.startContainer, targetRange.startOffset);
            collapsed.collapse(true);
            sel.removeAllRanges();
            sel.addRange(collapsed);
            return true;
        };

        const findLineStartCaretInCell = (skipWhitespace) => {
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, null, false);
            let textNode;
            let best = null;
            let guard = 0;

            while (textNode = walker.nextNode()) {
                const text = textNode.textContent || '';
                if (!text.length) continue;
                for (let i = 0; i < text.length; i++) {
                    guard++;
                    if (guard > 12000) return best;
                    const ch = text[i];
                    if (ch === '\n' || ch === '\r' || ch === '\u200B' || ch === '\u2060' || ch === '\uFEFF') {
                        continue;
                    }
                    if (skipWhitespace && /\s/.test(ch)) {
                        continue;
                    }
                    let rect = null;
                    try {
                        const charRange = document.createRange();
                        charRange.setStart(textNode, i);
                        charRange.setEnd(textNode, i + 1);
                        rect = charRange.getBoundingClientRect();
                    } catch (_e) {
                        continue;
                    }
                    if (!rect || !(rect.width || rect.height)) {
                        continue;
                    }
                    const top = rect.top || rect.y || 0;
                    const bottom = rect.bottom || (rect.y + rect.height) || top;
                    if (bottom < targetLine.top - 2 || top > targetLine.bottom + 2) {
                        continue;
                    }
                    const left = rect.left || rect.x || 0;
                    if (!best || left < best.left - 0.5 ||
                        (Math.abs(left - best.left) <= 0.5 && top < best.top)) {
                        best = { node: textNode, offset: i, left, top };
                    }
                }
            }
            return best;
        };

        if (atCurrentLineStart) {
            const lineStartCaret = findLineStartCaretInCell(true) || findLineStartCaretInCell(false);
            if (lineStartCaret) {
                const startRange = document.createRange();
                startRange.setStart(lineStartCaret.node, lineStartCaret.offset);
                startRange.collapse(true);
                if (trySetRange(startRange)) {
                    return true;
                }
            }
        }

        const xCandidates = atCurrentLineStart
            ? [
                targetLine.left + 0.5,
                targetLine.left + 1.5,
                currentX,
                currentX + 1
            ]
            : [
                currentX + 1,
                currentX,
                targetLine.left + 1,
                Math.min(targetLine.right - 1, Math.max(targetLine.left + 1, currentX + 8))
            ];
        const tried = new Set();
        let bestRange = null;
        let bestScore = Infinity;

        const trySelectRange = (probeRange) => {
            if (!probeRange || !cell.contains(probeRange.startContainer) ||
                this._isExcludedCaretTarget(probeRange.startContainer, cell)) {
                return;
            }
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                return;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            const score = atCurrentLineStart ? probeLeft : Math.abs(probeLeft - currentX);
            if (!bestRange || score < bestScore) {
                bestRange = probeRange;
                bestScore = score;
            }
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            const key = Math.round(x * 10) / 10;
            if (tried.has(key)) continue;
            tried.add(key);
            const probeRange = document.caretRangeFromPoint(x, targetY);
            trySelectRange(probeRange);
        }

        if (atCurrentLineStart) {
            for (let dx = 0; dx <= 16; dx += 1) {
                const probeRange = document.caretRangeFromPoint(targetLine.left + dx, targetY);
                trySelectRange(probeRange);
            }
        }

        if (bestRange && trySetRange(bestRange)) {
            return true;
        }

        return this._moveWithinCellByNativeLine(cell, range, direction);
    }

    _setCursorToEdge(edge, atEnd) {
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        const textNode = edge.firstChild && edge.firstChild.nodeType === Node.TEXT_NODE
            ? edge.firstChild
            : null;

        if (textNode) {
            range.setStart(textNode, atEnd ? textNode.textContent.length : 0);
        } else {
            range.setStart(edge, 0);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _getCursorOffsetInCell(cell, range) {
        const tempRange = document.createRange();
        tempRange.selectNodeContents(cell);
        tempRange.setEnd(range.startContainer, range.startOffset);
        return tempRange.toString().length;
    }

    _getVisualCaretRectForRange(range) {
        if (!range) return null;

        const baseRect = (() => {
            const rects = Array.from(range.getClientRects ? range.getClientRects() : []);
            const firstRect = rects.find(rect =>
                rect &&
                Number.isFinite(rect.top) &&
                Number.isFinite(rect.left) &&
                (rect.width || rect.height)
            );
            if (firstRect) return firstRect;
            const fallback = range.getBoundingClientRect ? range.getBoundingClientRect() : null;
            if (fallback &&
                Number.isFinite(fallback.top) &&
                Number.isFinite(fallback.left) &&
                (fallback.width || fallback.height)) {
                return fallback;
            }
            return null;
        })();
        if (!baseRect || !range.collapsed) {
            return baseRect;
        }

        const containerNode = range.startContainer;
        if (!containerNode || containerNode.nodeType !== Node.TEXT_NODE) {
            return baseRect;
        }
        const text = containerNode.textContent || '';
        const offset = Math.max(0, Math.min(range.startOffset, text.length));
        if (offset <= 0 || offset >= text.length) {
            return baseRect;
        }

        try {
            const prevRange = document.createRange();
            prevRange.setStart(containerNode, offset - 1);
            prevRange.setEnd(containerNode, offset);
            const prevRect = prevRange.getBoundingClientRect();

            const nextRange = document.createRange();
            nextRange.setStart(containerNode, offset);
            nextRange.setEnd(containerNode, offset + 1);
            const nextRect = nextRange.getBoundingClientRect();

            if (!prevRect || !nextRect) {
                return baseRect;
            }

            const prevTop = prevRect.top || prevRect.y || 0;
            const nextTop = nextRect.top || nextRect.y || 0;
            if (nextTop > prevTop + 2) {
                // At wrapped-line head, prefer the next character's line.
                return {
                    left: nextRect.left,
                    right: nextRect.left,
                    top: nextRect.top,
                    bottom: nextRect.bottom,
                    width: 0,
                    height: nextRect.height,
                    x: nextRect.left,
                    y: nextRect.y
                };
            }
        } catch (_e) {
            // fall back to baseRect
        }
        return baseRect;
    }

    _getVisualLinesForCell(cell) {
        if (!cell) return [];
        try {
            const cellRect = cell.getBoundingClientRect ? cell.getBoundingClientRect() : null;
            const rawRects = [];
            const pushRectCandidate = (rect, sourceElement = null) => {
                if (!rect) return;
                const top = Number.isFinite(rect.top) ? rect.top : null;
                const left = Number.isFinite(rect.left) ? rect.left : null;
                if (top === null || left === null) return;

                let width = Number.isFinite(rect.width) ? rect.width : 0;
                let height = Number.isFinite(rect.height) ? rect.height : 0;
                let right = Number.isFinite(rect.right) ? rect.right : left + width;
                let bottom = Number.isFinite(rect.bottom) ? rect.bottom : top + height;

                // BR can report zero-size rects depending on browser/WebView.
                // Synthesize a tiny caret-sized rect so empty visual lines are still tracked.
                if ((width <= 0 && height <= 0) && sourceElement) {
                    const host = sourceElement.parentElement || cell;
                    const lineHeight = parseFloat(window.getComputedStyle(host).lineHeight || '') || 16;
                    width = 1;
                    height = Math.max(1, lineHeight);
                    right = left + width;
                    bottom = top + height;
                }

                rawRects.push({
                    top,
                    bottom,
                    left,
                    right,
                    width,
                    height,
                    x: left,
                    y: top
                });
            };

            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, null, false);
            let textNode;
            let guard = 0;
            while (textNode = walker.nextNode()) {
                const text = textNode.textContent || '';
                if (!text.length) continue;
                for (let i = 0; i < text.length; i++) {
                    guard++;
                    if (guard > 20000) break;
                    const ch = text[i];
                    if (ch === '\n' || ch === '\r' || ch === '\u200B' || ch === '\u2060' || ch === '\uFEFF') {
                        continue;
                    }
                    try {
                        const charRange = document.createRange();
                        charRange.setStart(textNode, i);
                        charRange.setEnd(textNode, i + 1);
                        const rect = charRange.getBoundingClientRect();
                        pushRectCandidate(rect);
                    } catch (_e) {
                        // ignore broken ranges and continue
                    }
                }
                if (guard > 20000) break;
            }

            // Include BR positions so empty lines inside table cells are navigable.
            const brNodes = Array.from(cell.querySelectorAll('br'));
            for (const br of brNodes) {
                try {
                    const brRange = document.createRange();
                    brRange.setStartBefore(br);
                    brRange.setEndAfter(br);
                    const rect = brRange.getBoundingClientRect();
                    pushRectCandidate(rect, br);
                } catch (_e) {
                    // ignore broken ranges and continue
                }
            }

            // Include checkbox rects so empty checkbox list items are treated as visual lines.
            const checkboxes = Array.from(cell.querySelectorAll('li > input[type="checkbox"]'));
            for (const checkbox of checkboxes) {
                try {
                    const rect = checkbox.getBoundingClientRect();
                    pushRectCandidate(rect, checkbox);
                } catch (_e) {
                    // ignore broken ranges and continue
                }
            }

            const rects = rawRects
                .filter(rect =>
                    rect &&
                    Number.isFinite(rect.top) &&
                    Number.isFinite(rect.bottom) &&
                    Number.isFinite(rect.left) &&
                    Number.isFinite(rect.right) &&
                    (!cellRect ||
                        (rect.bottom >= cellRect.top + 1 &&
                            rect.top <= cellRect.bottom - 1 &&
                            rect.right >= cellRect.left + 1 &&
                            rect.left <= cellRect.right - 1)) &&
                    (rect.width || rect.height)
                )
                .sort((a, b) => {
                    if (Math.abs(a.top - b.top) <= 1.5) {
                        return a.left - b.left;
                    }
                    return a.top - b.top;
                });

            if (rects.length === 0) {
                return [];
            }

            const lines = [];
            for (const rect of rects) {
                const lastLine = lines.length > 0 ? lines[lines.length - 1] : null;
                if (!lastLine || Math.abs(lastLine.top - rect.top) > 3) {
                    lines.push({
                        top: rect.top,
                        bottom: rect.bottom,
                        left: rect.left,
                        right: rect.right
                    });
                    continue;
                }
                lastLine.top = Math.min(lastLine.top, rect.top);
                lastLine.bottom = Math.max(lastLine.bottom, rect.bottom);
                lastLine.left = Math.min(lastLine.left, rect.left);
                lastLine.right = Math.max(lastLine.right, rect.right);
            }
            return lines;
        } catch (_e) {
            return [];
        }
    }

    _getNearestVisualLineIndex(lines, caretRect) {
        if (!lines || !lines.length || !caretRect) {
            return -1;
        }
        const caretTop = caretRect.top || caretRect.y || 0;
        let index = 0;
        let minDistance = Infinity;
        for (let i = 0; i < lines.length; i++) {
            const distance = Math.abs(lines[i].top - caretTop);
            if (distance < minDistance) {
                minDistance = distance;
                index = i;
            }
        }
        return index;
    }

    _hasVisualLineInCell(cell, range, direction) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        if (direction !== 'up' && direction !== 'down') return false;

        const lines = this._getVisualLinesForCell(cell);
        if (lines.length < 2) {
            return false;
        }

        const caretRect = this._getVisualCaretRectForRange(range);
        if (!caretRect) {
            return false;
        }

        const currentIndex = this._getNearestVisualLineIndex(lines, caretRect);
        if (currentIndex < 0) {
            return false;
        }

        return direction === 'up'
            ? currentIndex > 0
            : currentIndex < lines.length - 1;
    }

    _isAtCurrentVisualLineStartInCell(cell, range) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        const lines = this._getVisualLinesForCell(cell);
        if (!lines.length) return this._isAtCellStart(cell, range);
        const caretRect = this._getVisualCaretRectForRange(range);
        if (!caretRect) return this._isAtCellStart(cell, range);
        const currentIndex = this._getNearestVisualLineIndex(lines, caretRect);
        if (currentIndex < 0) return this._isAtCellStart(cell, range);
        const line = lines[currentIndex];
        const caretLeft = caretRect.left || caretRect.x || 0;
        return caretLeft <= (line.left + 2);
    }

    _isAtCurrentVisualLineEndInCell(cell, range) {
        if (!cell || !range || !range.collapsed) return false;
        if (!cell.contains(range.startContainer)) return false;
        const lines = this._getVisualLinesForCell(cell);
        if (!lines.length) return this._isAtCellEnd(cell, range);
        const caretRect = this._getVisualCaretRectForRange(range);
        if (!caretRect) return this._isAtCellEnd(cell, range);
        const currentIndex = this._getNearestVisualLineIndex(lines, caretRect);
        if (currentIndex < 0) return this._isAtCellEnd(cell, range);
        const line = lines[currentIndex];
        const caretLeft = caretRect.left || caretRect.x || 0;
        return caretLeft >= (line.right - 2);
    }

    _isAtCellStart(cell, range) {
        if (this._isCellEmpty(cell)) return true;
        if (!cell || !range || !range.collapsed || !cell.contains(range.startContainer)) return false;
        try {
            const caret = document.createRange();
            caret.setStart(range.startContainer, range.startOffset);
            caret.collapse(true);
            const startBoundary = this._getCellContentBoundaryRange(cell, false);
            if (!startBoundary) return false;
            return caret.compareBoundaryPoints(Range.START_TO_START, startBoundary) <= 0;
        } catch (_e) {
            const offset = this._getCursorOffsetInCell(cell, range);
            return offset <= 0;
        }
    }

    _isAtCellEnd(cell, range) {
        if (this._isCellEmpty(cell)) return true;
        if (!cell || !range || !range.collapsed || !cell.contains(range.startContainer)) return false;
        try {
            const caret = document.createRange();
            caret.setStart(range.startContainer, range.startOffset);
            caret.collapse(true);
            const endBoundary = this._getCellContentBoundaryRange(cell, true);
            if (!endBoundary) return false;
            return caret.compareBoundaryPoints(Range.START_TO_START, endBoundary) >= 0;
        } catch (_e) {
            const total = (cell.textContent || '').length;
            const offset = this._getCursorOffsetInCell(cell, range);
            return offset >= total;
        }
    }

    _isDirectStructureHandleNode(node) {
        return !!(
            node &&
            node.nodeType === Node.ELEMENT_NODE &&
            node.classList &&
            node.classList.contains('md-table-structure-handle')
        );
    }

    _isExcludedCaretTarget(node, boundary = null) {
        let current = node && node.nodeType === Node.ELEMENT_NODE
            ? node
            : node?.parentElement;
        while (current && current !== boundary && current !== this.editor) {
            if (current.getAttribute?.('data-exclude-from-markdown') === 'true' ||
                current.getAttribute?.('contenteditable') === 'false') {
                return true;
            }
            current = current.parentElement;
        }
        return false;
    }

    _isPlaceholderOnlyCellNode(node) {
        if (!node) return true;
        if (node.nodeType === Node.TEXT_NODE) {
            const text = (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '');
            return text.trim() === '';
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return true;
        }

        if (this._isDirectStructureHandleNode(node)) {
            return true;
        }

        if (
            node.classList?.contains('md-table-insert-line') ||
            node.getAttribute?.('data-exclude-from-markdown') === 'true'
        ) {
            return true;
        }

        if (node.tagName === 'BR') {
            return true;
        }

        if (
            node.tagName === 'UL' ||
            node.tagName === 'OL' ||
            node.tagName === 'TABLE' ||
            node.tagName === 'PRE' ||
            node.tagName === 'BLOCKQUOTE' ||
            node.tagName === 'HR' ||
            node.tagName === 'IMG' ||
            node.tagName === 'VIDEO' ||
            node.tagName === 'AUDIO' ||
            node.tagName === 'SVG' ||
            node.tagName === 'CANVAS' ||
            node.tagName === 'INPUT' ||
            node.tagName === 'TEXTAREA' ||
            node.tagName === 'SELECT' ||
            node.tagName === 'BUTTON' ||
            node.tagName === 'IFRAME' ||
            node.tagName === 'OBJECT' ||
            node.tagName === 'EMBED'
        ) {
            return false;
        }

        const children = Array.from(node.childNodes || []);
        if (!children.length) {
            const text = (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '');
            return text.trim() === '';
        }
        return children.every((child) => this._isPlaceholderOnlyCellNode(child));
    }

    _hasRenderableCellContent(cell) {
        if (!cell) return false;
        const nodes = Array.from(cell.childNodes || []);
        return nodes.some((node) => !this._isPlaceholderOnlyCellNode(node));
    }

    _getCellContentBoundaryRange(cell, atEnd) {
        if (!cell) return null;
        const range = document.createRange();
        const nodes = Array.from(cell.childNodes || []);

        if (!atEnd) {
            let startIndex = 0;
            while (startIndex < nodes.length && this._isDirectStructureHandleNode(nodes[startIndex])) {
                startIndex += 1;
            }
            range.setStart(cell, Math.min(startIndex, cell.childNodes.length));
            range.collapse(true);
            return range;
        }

        let endIndex = nodes.length;
        for (let i = 0; i < nodes.length; i++) {
            if (this._isDirectStructureHandleNode(nodes[i])) {
                endIndex = i;
                break;
            }
        }
        range.setStart(cell, Math.max(0, Math.min(endIndex, cell.childNodes.length)));
        range.collapse(true);
        return range;
    }

    _isCellEmpty(cell) {
        return !this._hasRenderableCellContent(cell);
    }

    _isTableEmpty(table) {
        if (!table || !table.rows.length) return false;
        const rows = Array.from(table.rows);
        return rows.every((row) => {
            const cells = Array.from(row.cells || []);
            return cells.every((cell) => this._isCellEmpty(cell));
        });
    }

    _getCellFromTarget(target) {
        if (!target) return null;
        const element = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
        if (!element) return null;
        return element.closest('td, th');
    }

    _getEdgeFromTarget(target) {
        if (!target) return null;
        const element = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
        if (!element) return null;
        return element.closest('.md-table-edge');
    }

    _getCellFromPoint(x, y) {
        const el = document.elementFromPoint(x, y);
        return this._getCellFromTarget(el);
    }

    _getInsertLineBounds(table) {
        const tableRect = table.getBoundingClientRect();
        const editorRect = this.editor.getBoundingClientRect();
        const pad = 1;
        return {
            left: tableRect.left - editorRect.left + this.editor.scrollLeft - pad,
            top: tableRect.top - editorRect.top + this.editor.scrollTop - pad,
            width: tableRect.width + pad * 2,
            height: tableRect.height + pad * 2,
            editorRect
        };
    }

    _getEdgeFromSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return null;
        const range = selection.getRangeAt(0);
        return this._getEdgeFromRange(range);
    }

    _getEdgeFromRange(range) {
        const node = range.startContainer;
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        if (!element) return null;
        return element.closest('.md-table-edge');
    }

    _insertColumn(table, index, preferredRowIndex = 0) {
        const rows = Array.from(table.rows);
        rows.forEach(row => {
            const isHeader = row.parentElement && row.parentElement.tagName === 'THEAD';
            const cellTag = isHeader ? 'TH' : 'TD';
            const newCell = document.createElement(cellTag);
            newCell.contentEditable = 'true';
            newCell.appendChild(document.createElement('br'));
            if (index >= row.cells.length) {
                row.appendChild(newCell);
            } else {
                row.insertBefore(newCell, row.cells[index]);
            }
        });

        this._normalizeTableSections(table);
        this._ensureStructureHandles(table);
        this._syncStructureSelectionUI();

        const rowIndex = Math.max(0, Math.min(preferredRowIndex, table.rows.length - 1));
        const targetRow = table.rows[rowIndex];
        if (targetRow && targetRow.cells.length) {
            const targetIndex = Math.max(0, Math.min(index, targetRow.cells.length - 1));
            const targetCell = targetRow.cells[targetIndex];
            if (targetCell) this._setCursorToCellStart(targetCell);
        }
    }

    _insertRow(table, index, preferredColIndex = 0) {
        const colCount = table.rows[0] ? table.rows[0].cells.length : 0;
        const referenceRow = table.rows[index] || null;

        const section = referenceRow ? referenceRow.parentElement : (table.tBodies[0] || table);
        const newRow = document.createElement('tr');
        for (let i = 0; i < colCount; i++) {
            const cell = document.createElement('td');
            const align = table.rows[0]?.cells[i]?.getAttribute('align');
            if (align) cell.setAttribute('align', align);
            cell.contentEditable = 'true';
            cell.appendChild(document.createElement('br'));
            newRow.appendChild(cell);
        }
        if (referenceRow) {
            section.insertBefore(newRow, referenceRow);
        } else {
            section.appendChild(newRow);
        }

        this._normalizeTableSections(table);
        this._ensureStructureHandles(table);
        this._syncStructureSelectionUI();

        if (newRow.cells.length) {
            const targetIndex = Math.max(0, Math.min(preferredColIndex, newRow.cells.length - 1));
            const targetCell = newRow.cells[targetIndex];
            if (targetCell) this._setCursorToCellStart(targetCell);
        }
    }

    _deleteTableFromEdge(edge) {
        const wrapper = edge.closest('.md-table-wrapper');
        if (!wrapper) return;
        const table = wrapper.querySelector('table');
        if (table && this.structureDrag && this.structureDrag.table === table) {
            this.structureDrag = null;
            document.body.classList.remove('md-table-structure-dragging');
        }
        if (table && this.selectionRange && this.selectionRange.table === table) {
            this.clearCellSelection();
        }
        if (table && this.structureSelection && this.structureSelection.table === table) {
            this.structureSelection = null;
            this._clearStructureSelectionVisuals();
        }
        this._syncStructureBar();
        const parent = wrapper.parentElement || this.editor;
        const next = this._getNextNavigableSiblingNode(wrapper);
        const prev = this._getPrevNavigableSiblingNode(wrapper);
        wrapper.remove();

        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        const resolveEditableContainer = (element) => {
            if (!element || element.nodeType !== Node.ELEMENT_NODE) return element;
            if (element.tagName === 'PRE') return element.querySelector('code') || element;
            if (element.getAttribute?.('data-mdw-callout') === 'true') {
                return Array.from(element.children || []).find(c => c.classList?.contains('mdw-callout-content')) ||
                    element.querySelector('.mdw-callout-content') || element;
            }
            return element;
        };

        if (next) {
            const target = resolveEditableContainer(next);
            const firstNode = this.domUtils.getFirstTextNode(target);
            if (firstNode) {
                range.setStart(firstNode, 0);
            } else {
                range.setStart(target, 0);
            }
        } else if (prev) {
            const target = resolveEditableContainer(prev);
            const lastNode = this.domUtils.getLastTextNode(target);
            if (lastNode) {
                range.setStart(lastNode, lastNode.textContent.length);
            } else {
                range.setStart(target, target.childNodes.length);
            }
        } else {
            const p = document.createElement('p');
            p.appendChild(document.createElement('br'));
            parent.appendChild(p);
            range.setStart(p, 0);
        }

        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _deleteRowAt(table, rowIndex, colIndex) {
        if (!table || !table.rows.length) return false;
        const row = table.rows[rowIndex];
        if (!row) return false;

        const section = row.parentElement;
        row.remove();

        if (section && section.tagName === 'THEAD' && section.rows.length === 0) {
            section.remove();
        }
        if (section && section.tagName === 'TBODY' && section.rows.length === 0) {
            section.remove();
        }

        if (!table.rows.length) {
            const edge = this._getTableEdge(table, 'right') || this._getTableEdge(table, 'left');
            if (edge) {
                this._deleteTableFromEdge(edge);
            }
            return true;
        }

        this._normalizeTableSections(table);
        this._ensureStructureHandles(table);
        this._syncStructureSelectionUI();

        const nextRowIndex = Math.min(rowIndex, table.rows.length - 1);
        const nextRow = table.rows[nextRowIndex];
        if (nextRow) {
            const nextColIndex = Math.min(colIndex, nextRow.cells.length - 1);
            const target = nextRow.cells[nextColIndex] || nextRow.cells[0];
            if (target) {
                this._setCursorToCellStart(target);
            }
        }
        return true;
    }

    _deleteColumnAt(table, colIndex, rowIndex) {
        if (!table || !table.rows.length) return false;
        const totalCols = table.rows[0] ? table.rows[0].cells.length : 0;
        if (totalCols <= 1) {
            const edge = this._getTableEdge(table, 'right') || this._getTableEdge(table, 'left');
            if (edge) {
                this._deleteTableFromEdge(edge);
            }
            return true;
        }

        const rows = Array.from(table.rows);
        rows.forEach(row => {
            const cell = row.cells[colIndex];
            if (cell) {
                row.removeChild(cell);
            }
        });

        this._normalizeTableSections(table);
        this._ensureStructureHandles(table);
        this._syncStructureSelectionUI();

        const targetRow = table.rows[Math.min(rowIndex, table.rows.length - 1)];
        if (targetRow && targetRow.cells.length) {
            const targetColIndex = Math.min(colIndex, targetRow.cells.length - 1);
            const target = targetRow.cells[targetColIndex] || targetRow.cells[targetRow.cells.length - 1];
            if (target) {
                this._setCursorToCellStart(target);
            }
        }

        return true;
    }

    _createTableWrapper(rows, cols, headerConfig = null) {
        const config = headerConfig || this.getDefaultTableHeaderConfig();
        const headerRow = config.headerRow !== false;
        const headerCol = config.headerCol === true;

        const wrapper = this._createWrapper();
        const leftEdge = this._createEdge('left');
        const rightEdge = this._createEdge('right');
        const table = document.createElement('table');
        table.className = 'md-table';
        if (!headerRow) {
            table.setAttribute('data-mdw-header-row', 'false');
        }
        if (headerCol) {
            table.setAttribute('data-mdw-header-col', 'true');
        }

        const createCell = (tagName, scopeRow = false) => {
            const cell = document.createElement(tagName);
            if (scopeRow) {
                cell.setAttribute('scope', 'row');
            }
            cell.contentEditable = 'true';
            cell.appendChild(document.createElement('br'));
            return cell;
        };

        if (headerRow) {
            const thead = document.createElement('thead');
            const headRow = document.createElement('tr');
            for (let c = 0; c < cols; c++) {
                headRow.appendChild(createCell('th', false));
            }
            thead.appendChild(headRow);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');
            for (let r = 1; r < rows; r++) {
                const tr = document.createElement('tr');
                for (let c = 0; c < cols; c++) {
                    const isColHeader = headerCol && c === 0;
                    tr.appendChild(createCell(isColHeader ? 'th' : 'td', isColHeader));
                }
                tbody.appendChild(tr);
            }
            table.appendChild(tbody);
        } else {
            const tbody = document.createElement('tbody');
            for (let r = 0; r < rows; r++) {
                const tr = document.createElement('tr');
                for (let c = 0; c < cols; c++) {
                    const isColHeader = headerCol && c === 0;
                    tr.appendChild(createCell(isColHeader ? 'th' : 'td', isColHeader));
                }
                tbody.appendChild(tr);
            }
            table.appendChild(tbody);
        }

        wrapper.appendChild(leftEdge);
        wrapper.appendChild(table);
        wrapper.appendChild(rightEdge);
        return wrapper;
    }

    _createWrapper() {
        const wrapper = document.createElement('div');
        wrapper.className = 'md-table-wrapper';
        return wrapper;
    }

    _createEdge(side) {
        const edge = document.createElement('div');
        edge.className = `md-table-edge md-table-edge-${side}`;
        edge.dataset.tableEdge = side;
        edge.setAttribute('data-exclude-from-markdown', 'true');
        edge.contentEditable = 'true';
        edge.spellcheck = false;
        edge.textContent = '\u00A0';
        return edge;
    }

    _ensureTableCells(table) {
        const cells = table.querySelectorAll('td, th');
        cells.forEach(cell => {
            cell.contentEditable = 'true';
            this._ensureCellNotEmpty(cell);
        });
    }

    _ensureStructureHandles(table) {
        if (!table) return;

        const existingHandles = table.querySelectorAll('.md-table-structure-handle');
        existingHandles.forEach(handle => handle.remove());

        const rows = Array.from(table.rows);
        if (!rows.length) return;

        rows.forEach((row, rowIndex) => {
            const firstCell = row.cells[0];
            if (!firstCell) return;
            firstCell.appendChild(this._createStructureHandle('row', rowIndex));
        });

        const topRow = rows[0];
        const topCells = Array.from(topRow.cells);
        topCells.forEach((cell, colIndex) => {
            cell.appendChild(this._createStructureHandle('col', colIndex));
        });

        const wrapper = table.closest('.md-table-wrapper');
        if (wrapper) {
            this._ensureStructureOutline(wrapper);
        }
        this._syncHandleVisibility();
    }

    _createStructureHandle(type, index) {
        const handle = document.createElement('span');
        handle.className = `md-table-structure-handle md-table-${type}-handle`;
        handle.dataset.tableStructureHandle = type;
        handle.dataset.tableStructureIndex = String(index);
        handle.setAttribute('data-exclude-from-markdown', 'true');
        handle.setAttribute('contenteditable', 'false');
        handle.setAttribute('aria-hidden', 'true');
        handle.tabIndex = -1;
        return handle;
    }

    _ensureCellNotEmpty(cell) {
        if (!cell) return;
        const hasText = this._hasRenderableCellContent(cell);
        const hasBr = !!cell.querySelector('br');
        if (hasText) {
            this._cleanupHandleCellPlaceholderBreaks(cell);
            return;
        }
        if (!hasBr) {
            const br = document.createElement('br');
            const firstHandle = Array.from(cell.children || []).find(
                child => child.classList?.contains('md-table-structure-handle')
            );
            if (firstHandle) {
                cell.insertBefore(br, firstHandle);
            } else {
                cell.appendChild(br);
            }
        }
    }

    _cleanupHandleCellPlaceholderBreaks(cell) {
        if (!cell) return;
        const hasHandle = !!cell.querySelector(':scope > .md-table-structure-handle');
        if (!hasHandle) return;

        let last = cell.lastChild;
        while (last && last.nodeType === Node.ELEMENT_NODE && last.tagName === 'BR') {
            const prev = last.previousSibling;
            last.remove();
            last = prev;
        }
    }

    _clearCellContent(cell) {
        if (!cell) return;
        this._setCellPlainText(cell, '');
    }

    _isStructureHandle(node) {
        return !!(
            node &&
            node.nodeType === Node.ELEMENT_NODE &&
            node.classList &&
            node.classList.contains('md-table-structure-handle')
        );
    }

    /** Deletes a text selection from one cell to another, and keeps every cell. */
    deleteTextAcrossCells(range) {
        if (range.collapsed) return false;
        const startCell = this._getCellFromTarget(range.startContainer);
        const endCell = this._getCellFromTarget(range.endContainer);
        if (!startCell || !endCell || startCell === endCell) return false;
        const startInfo = this._getCellInfo(startCell);
        const endInfo = this._getCellInfo(endCell);
        return !!startInfo && !!endInfo && startInfo.table === endInfo.table &&
            this._deleteTextSelectionAcrossCells(range, startCell, endCell, startInfo.table);
    }

    /**
     * Delete a text selection that runs from one cell into another. Like the
     * browser's highlight, it follows document order: the rest of the first
     * cell, every cell in between, and the start of the last cell. Cells the
     * selection does not reach keep their content, and the table keeps its
     * UI handles.
     */
    _deleteTextSelectionAcrossCells(range, startCell, endCell, table) {
        const cells = Array.from(table.querySelectorAll('th, td'));
        const startIndex = cells.indexOf(startCell);
        const endIndex = cells.indexOf(endCell);
        if (startIndex === -1 || endIndex === -1 || startIndex >= endIndex) {
            return false;
        }

        this.stateManager.saveState();
        this.clearCellSelection();

        const startChildren = Array.from(startCell.childNodes);
        const firstHandleIndex = startChildren.findIndex((node) => this._isStructureHandle(node));
        const tail = document.createRange();
        tail.setStart(range.startContainer, range.startOffset);
        tail.setEnd(startCell, firstHandleIndex === -1 ? startChildren.length : firstHandleIndex);

        const endChildren = Array.from(endCell.childNodes);
        let leadingHandleCount = 0;
        while (leadingHandleCount < endChildren.length && this._isStructureHandle(endChildren[leadingHandleCount])) {
            leadingHandleCount++;
        }
        const head = document.createRange();
        head.setStart(endCell, leadingHandleCount);
        head.setEnd(range.endContainer, range.endOffset);

        head.deleteContents();
        tail.deleteContents();
        for (let index = startIndex + 1; index < endIndex; index++) {
            this._clearCellContent(cells[index]);
        }
        this._ensureCellNotEmpty(startCell);
        this._ensureCellNotEmpty(endCell);

        const selection = window.getSelection();
        if (selection) {
            const caret = document.createRange();
            caret.setStart(tail.startContainer, tail.startOffset);
            caret.collapse(true);
            selection.removeAllRanges();
            selection.addRange(caret);
        }
        return true;
    }

    _setCellPlainText(cell, text) {
        if (!cell) return;
        const directHandles = Array.from(cell.querySelectorAll(':scope > .md-table-structure-handle'));
        directHandles.forEach(handle => handle.remove());

        cell.textContent = text || '';
        this._ensureCellNotEmpty(cell);

        directHandles.forEach(handle => {
            cell.appendChild(handle);
        });
    }

    /** A block inserted at a line break starts a new line itself. */
    _removeLineBreaksAround(range, block) {
        for (const isAfter of [false, true]) {
            const { startContainer: container, startOffset: offset } = range;
            const isText = container.nodeType === Node.TEXT_NODE;
            if (isText && /[^\u200b\u2060\ufeff]/.test(isAfter ? container.data.slice(offset) : container.data.slice(0, offset))) continue;
            const side = isAfter ? 'nextSibling' : 'previousSibling';
            let node = isText ? container : container.childNodes[isAfter ? offset : offset - 1] || null;
            if (!node && container === block) continue;
            if (isText || !node) {
                node = node || container;
                while (!node[side] && node.parentNode !== block) node = node.parentNode;
                node = node[side];
            }
            if (node?.nodeName === 'BR') node.remove();
        }
    }

    _insertNodeAsBlock(range, node) {
        if (!range || !node) return;

        // Paste/insert should replace the current selection first.
        if (!range.collapsed) {
            range.deleteContents();
            range.collapse(true);
        }

        const block = this._getClosestBlock(range.startContainer);
        if (block && block !== this.editor && !/^T[DH]$/.test(block.tagName)) this._removeLineBreaksAround(range, block);
        if (!block || block === this.editor || block.tagName === 'LI' || block.tagName === 'TD' || block.tagName === 'TH') {
            range.deleteContents();
            range.insertNode(node);
            return;
        }

        const beforeRange = range.cloneRange();
        beforeRange.selectNodeContents(block);
        beforeRange.setEnd(range.startContainer, range.startOffset);
        const afterRange = range.cloneRange();
        afterRange.selectNodeContents(block);
        afterRange.setStart(range.startContainer, range.startOffset);

        const beforeFrag = beforeRange.extractContents();
        const afterFrag = afterRange.extractContents();

        const hasBeforeContent = Array.from(beforeFrag.childNodes || [])
            .some((child) => !this._isPlaceholderOnlyCellNode(child));
        const hasAfterContent = Array.from(afterFrag.childNodes || [])
            .some((child) => !this._isPlaceholderOnlyCellNode(child));

        if (hasBeforeContent) {
            const beforeBlock = block.cloneNode(false);
            beforeBlock.appendChild(beforeFrag);
            block.parentNode.insertBefore(beforeBlock, block);
        }
        block.parentNode.insertBefore(node, block);
        if (hasAfterContent) {
            const afterBlock = block.cloneNode(false);
            afterBlock.appendChild(afterFrag);
            block.parentNode.insertBefore(afterBlock, block);
        }
        block.remove();
    }

    _getClosestBlock(node) {
        let current = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        while (current && current !== this.editor) {
            if (current.tagName === 'TD' || current.tagName === 'TH') return current;
            if (this.domUtils.isBlockElement(current)) return current;
            current = current.parentElement;
        }
        return current;
    }
}

// Made with Bob
