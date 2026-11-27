// @ts-nocheck

function formatByteSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const units = ['KB', 'MB', 'GB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    const formatted = value >= 100 ? Math.round(value).toString()
        : value >= 10 ? value.toFixed(1).replace(/\.0$/, '')
            : value.toFixed(2).replace(/\.?0+$/, '');
    return `${formatted} ${units[unitIndex]}`;
}

function getExtensionBadge(filename) {
    const match = String(filename || '').match(/\.([a-z0-9]{1,5})$/i);
    return match ? match[1].toUpperCase() : 'IMG';
}

function isSafeThumbnailUrl(url) {
    return typeof url === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(url);
}

/**
 * In-editor modal confirmation dialog for moving unused images to the Trash.
 * Styled to match ManulDown's existing modal dialogs without a search input box.
 */
export class ImageCleanupDialog {
    constructor({ editor, onConfirm, onCancel, onPreview }) {
        this.editor = editor;
        this.onConfirm = onConfirm || (() => {});
        this.onCancel = onCancel || (() => {});
        this.onPreview = onPreview || (() => {});
        this.overlay = null;
        this.requestId = null;
        this.items = [];
        this.selectedIds = new Set();
        this.keydownHandler = null;
    }

    get isOpen() {
        return this.overlay !== null;
    }

    open({ requestId, scopeLabel, items }) {
        this.close({ notifyCancel: true, restoreFocus: false });

        const list = Array.isArray(items) ? items : [];
        if (!requestId || list.length === 0) return;

        this.requestId = requestId;
        this.items = list;
        this.selectedIds = new Set(list.map(item => item.id));

        const overlay = document.createElement('div');
        overlay.className = 'md-image-cleanup-overlay';
        overlay.setAttribute('data-exclude-from-markdown', 'true');

        const dialog = document.createElement('div');
        dialog.className = 'md-image-cleanup-dialog';
        dialog.setAttribute('role', 'alertdialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'md-image-cleanup-title');
        dialog.setAttribute('aria-describedby', 'md-image-cleanup-prompt');
        dialog.setAttribute('data-exclude-from-markdown', 'true');

        // Header
        const header = document.createElement('div');
        header.className = 'md-image-cleanup-header';

        const title = document.createElement('h2');
        title.id = 'md-image-cleanup-title';
        title.className = 'md-image-cleanup-title';
        title.textContent = 'Clean Up Unused Images';

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'md-image-cleanup-icon-btn';
        closeBtn.title = 'Close';
        closeBtn.setAttribute('aria-label', 'Close');
        const closeIcon = document.createElement('span');
        closeIcon.className = 'md-icon md-icon--close';
        closeIcon.setAttribute('aria-hidden', 'true');
        closeBtn.appendChild(closeIcon);
        closeBtn.addEventListener('click', () => this.close({ notifyCancel: true, restoreFocus: true }));

        header.appendChild(title);
        header.appendChild(closeBtn);
        dialog.appendChild(header);

        // Prompt
        const prompt = document.createElement('p');
        prompt.id = 'md-image-cleanup-prompt';
        prompt.className = 'md-image-cleanup-prompt';
        const scopeSuffix = scopeLabel ? ` (${scopeLabel})` : '';
        prompt.textContent = list.length === 1
            ? `Move this unused image${scopeSuffix} to the Trash?`
            : `Move these unused images${scopeSuffix} to the Trash?`;
        dialog.appendChild(prompt);

        // Summary / Select-all bar
        const summaryBar = document.createElement('div');
        summaryBar.className = 'md-image-cleanup-summary-bar';

        let selectAllInput = null;
        if (list.length > 1) {
            const selectAllLabel = document.createElement('label');
            selectAllLabel.className = 'md-image-cleanup-select-all';
            selectAllInput = document.createElement('input');
            selectAllInput.type = 'checkbox';
            selectAllInput.checked = true;
            const selectAllText = document.createElement('span');
            selectAllText.textContent = 'Select all';
            selectAllLabel.appendChild(selectAllInput);
            selectAllLabel.appendChild(selectAllText);
            summaryBar.appendChild(selectAllLabel);
        }

        const summaryText = document.createElement('span');
        summaryText.className = 'md-image-cleanup-summary-text';
        summaryBar.appendChild(summaryText);
        dialog.appendChild(summaryBar);

        // Image list
        const listEl = document.createElement('div');
        listEl.className = 'md-image-cleanup-list';
        listEl.setAttribute('role', 'list');

        const rowCheckboxes = new Map();

        for (const item of list) {
            const row = document.createElement('div');
            row.className = 'md-image-cleanup-item';
            row.setAttribute('role', 'listitem');
            row.setAttribute('data-image-id', item.id);

            const main = document.createElement(list.length > 1 ? 'label' : 'div');
            main.className = 'md-image-cleanup-item-main';

            if (list.length > 1) {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.className = 'md-image-cleanup-checkbox';
                checkbox.checked = true;
                checkbox.setAttribute('aria-label', item.filename);
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) this.selectedIds.add(item.id);
                    else this.selectedIds.delete(item.id);
                    row.classList.toggle('is-unchecked', !checkbox.checked);
                    updateSelectionState();
                });
                rowCheckboxes.set(item.id, { checkbox, row });
                main.appendChild(checkbox);
            }

            const thumb = document.createElement('div');
            thumb.className = 'md-image-cleanup-thumb';
            if (isSafeThumbnailUrl(item.thumbnailUrl)) {
                const img = document.createElement('img');
                img.className = 'md-image-cleanup-thumb-img';
                img.src = item.thumbnailUrl;
                img.alt = '';
                img.decoding = 'async';
                thumb.appendChild(img);
            } else {
                const badge = document.createElement('span');
                badge.className = 'md-image-cleanup-thumb-badge';
                badge.textContent = getExtensionBadge(item.filename);
                thumb.appendChild(badge);
            }
            main.appendChild(thumb);

            const meta = document.createElement('div');
            meta.className = 'md-image-cleanup-meta';

            const name = document.createElement('div');
            name.className = 'md-image-cleanup-filename';
            name.textContent = item.filename;
            name.title = item.relativePath || item.filename;

            const details = document.createElement('div');
            details.className = 'md-image-cleanup-details';
            const sizeLabel = formatByteSize(item.size);
            details.textContent = item.location ? `${item.location} · ${sizeLabel}` : sizeLabel;
            details.title = item.relativePath || item.filename;

            meta.appendChild(name);
            meta.appendChild(details);
            main.appendChild(meta);
            row.appendChild(main);

            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'md-image-cleanup-icon-btn md-image-cleanup-open-btn';
            openBtn.title = 'Open image';
            openBtn.setAttribute('aria-label', `Open ${item.filename}`);
            const openIcon = document.createElement('span');
            openIcon.className = 'md-icon md-icon--maximize';
            openIcon.setAttribute('aria-hidden', 'true');
            openBtn.appendChild(openIcon);
            openBtn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (this.requestId) {
                    this.onPreview(this.requestId, item.id);
                }
            });
            row.appendChild(openBtn);

            listEl.appendChild(row);
        }

        dialog.appendChild(listEl);

        // Footer actions
        const actions = document.createElement('div');
        actions.className = 'md-image-cleanup-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'md-table-dialog-btn secondary md-image-cleanup-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => this.close({ notifyCancel: true, restoreFocus: true }));

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'md-table-dialog-btn md-image-cleanup-btn danger';
        confirmBtn.addEventListener('click', () => {
            if (this.selectedIds.size === 0 || !this.requestId) return;
            const requestIdToSend = this.requestId;
            const ids = list.filter(item => this.selectedIds.has(item.id)).map(item => item.id);
            this.close({ notifyCancel: false, restoreFocus: true });
            this.onConfirm(requestIdToSend, ids);
        });

        actions.appendChild(cancelBtn);
        actions.appendChild(confirmBtn);
        dialog.appendChild(actions);

        const updateSelectionState = () => {
            const count = this.selectedIds.size;
            const total = list.length;
            const totalBytes = list
                .filter(item => this.selectedIds.has(item.id))
                .reduce((sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0), 0);

            if (selectAllInput) {
                selectAllInput.checked = count === total && total > 0;
                selectAllInput.indeterminate = count > 0 && count < total;
            }
            if (total === 1) {
                summaryText.textContent = `1 image · ${formatByteSize(totalBytes)}`;
                confirmBtn.textContent = 'Move to Trash';
            } else {
                const sizePart = count > 0 ? ` · ${formatByteSize(totalBytes)}` : '';
                summaryText.textContent = `${count} of ${total} selected${sizePart}`;
                confirmBtn.textContent = count === 0
                    ? 'Move to Trash'
                    : count === 1
                        ? 'Move 1 Image to Trash'
                        : `Move ${count} Images to Trash`;
            }
            confirmBtn.disabled = count === 0;
        };

        if (selectAllInput) {
            selectAllInput.addEventListener('change', () => {
                const nextChecked = selectAllInput.checked;
                this.selectedIds.clear();
                for (const item of list) {
                    if (nextChecked) this.selectedIds.add(item.id);
                    const entry = rowCheckboxes.get(item.id);
                    if (entry) {
                        entry.checkbox.checked = nextChecked;
                        entry.row.classList.toggle('is-unchecked', !nextChecked);
                    }
                }
                updateSelectionState();
            });
        }

        updateSelectionState();

        overlay.addEventListener('mousedown', (event) => {
            if (event.target === overlay) {
                event.preventDefault();
                this.close({ notifyCancel: true, restoreFocus: true });
            }
        });

        this.keydownHandler = (event) => {
            if (!this.overlay) return;
            if (event.key === 'Escape' && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                this.close({ notifyCancel: true, restoreFocus: true });
                return;
            }
            if (event.key === 'Tab') {
                const focusables = Array.from(
                    dialog.querySelectorAll('button:not(:disabled), input:not(:disabled)')
                ).filter(el => !el.hidden);
                if (focusables.length === 0) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        };

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        document.addEventListener('keydown', this.keydownHandler, true);
        this.overlay = overlay;

        // Focus Cancel by default so an accidental Enter never deletes files.
        cancelBtn.focus?.({ preventScroll: true });
    }

    close({ notifyCancel = false, restoreFocus = false } = {}) {
        const pendingRequestId = this.requestId;
        this.requestId = null;
        this.items = [];
        this.selectedIds.clear();

        if (this.keydownHandler) {
            document.removeEventListener('keydown', this.keydownHandler, true);
            this.keydownHandler = null;
        }
        if (this.overlay) {
            this.overlay.remove();
            this.overlay = null;
        }
        if (notifyCancel && pendingRequestId) {
            this.onCancel(pendingRequestId);
        }
        if (restoreFocus && this.editor) {
            this.editor.focus({ preventScroll: true });
        }
    }
}
