// @ts-nocheck
import { sanitizeMermaidDomTree } from './MermaidSanitizer.js';

let viewerId = 0;

/** A modal canvas for inspecting a rendered Mermaid block without editing it. */
export class MermaidViewer {
    constructor(editor, options = {}) {
        this.editor = editor;
        this.isMacOption = typeof options.isMac === 'boolean' ? options.isMac : null;
        this.shouldSuppressKeydownNav = typeof options.shouldSuppressKeydownNav === 'function'
            ? options.shouldSuppressKeydownNav : null;
        this.recordCtrlNavHandled = typeof options.recordCtrlNavHandled === 'function'
            ? options.recordCtrlNavHandled : null;
        this.dialog = null;
        this.id = `mermaid-viewer-${++viewerId}`;
        editor.addEventListener('click', (event) => {
            const button = event.target.closest?.('.code-block-expand-btn');
            if (!button || !editor.contains(button)) return;
            event.preventDefault();
            event.stopPropagation();
            this.open(button.closest('pre'));
        });
    }

    _isMacPlatform() {
        if (this.isMacOption !== null) return this.isMacOption;
        return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || '');
    }

    _getPanDirection(event) {
        if (!event || event.shiftKey || event.metaKey || event.altKey) return null;
        if (!event.ctrlKey) {
            const arrow = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[event.key];
            return arrow ? { direction: arrow, isCtrlNav: false } : null;
        }
        if (!this._isMacPlatform()) return null;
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

    _pan(direction) {
        if (!this.width) return false;
        this.x += direction === 'left' ? 40 : direction === 'right' ? -40 : 0;
        this.y += direction === 'up' ? 40 : direction === 'down' ? -40 : 0;
        this.fitted = false;
        this._applyTransform();
        return true;
    }

    handleCursorMove(direction) {
        if (!this.dialog) return false;
        if (['up', 'down', 'left', 'right'].includes(direction)) {
            this._pan(direction);
        }
        return true;
    }

    open(pre) {
        if (!this._isMermaidBlock(pre)) return;
        this.close();
        this.pre = pre;
        this.previousFocus = document.activeElement;
        const selection = window.getSelection();
        this.savedRange = selection?.rangeCount && this.editor.contains(selection.getRangeAt(0).commonAncestorContainer)
            ? selection.getRangeAt(0).cloneRange() : null;
        // Editor-wide shortcuts must not act on a selection behind the modal.
        selection?.removeAllRanges();

        const dialog = document.createElement('dialog');
        dialog.className = 'mermaid-viewer md-preview';
        dialog.contentEditable = 'false';
        dialog.setAttribute('aria-label', 'Mermaid preview');
        dialog.setAttribute('data-exclude-from-markdown', 'true');
        dialog.innerHTML = `
            <div class="mermaid-viewer-toolbar md-preview-toolbar">
                <strong class="mermaid-viewer-title md-preview-title">Mermaid preview</strong>
                <button type="button" class="mermaid-viewer-close md-preview-icon" data-action="close" aria-label="Close preview" title="Close preview (Esc)">
                    <span class="md-icon md-icon--close" aria-hidden="true"></span>
                </button>
            </div>
            <div class="mermaid-viewer-viewport" tabindex="0" role="region" aria-label="Diagram. Scroll or press + and - to zoom. Drag or use arrow keys to pan. Press 0 for actual size, F to fit, and Esc to close.">
                <div class="mermaid-viewer-stage"></div>
                <p class="mermaid-viewer-status" role="status"></p>
            </div>
            <div class="mermaid-viewer-footer md-preview-footer">
                <div class="mermaid-viewer-actions md-preview-actions" role="group" aria-label="Diagram controls">
                    <div class="mermaid-viewer-zoom md-preview-zoom" role="group" aria-label="Zoom">
                        <button type="button" data-action="zoom-out" aria-label="Zoom out" title="Zoom out (−)">
                            <span class="md-icon md-icon--subtract" aria-hidden="true"></span>
                        </button>
                        <output class="mermaid-viewer-scale md-preview-scale" aria-label="Zoom level" aria-live="polite"></output>
                        <button type="button" data-action="zoom-in" aria-label="Zoom in" title="Zoom in (+)">
                            <span class="md-icon md-icon--add" aria-hidden="true"></span>
                        </button>
                    </div>
                    <span class="mermaid-viewer-divider md-preview-divider" aria-hidden="true"></span>
                    <button type="button" class="mermaid-viewer-actual" data-action="actual" aria-label="Actual size (100%)" title="Actual size (0)">100%</button>
                    <span class="mermaid-viewer-divider md-preview-divider" aria-hidden="true"></span>
                    <button type="button" data-action="fit" aria-label="Fit diagram to view" title="Fit diagram to view (F)">Fit</button>
                </div>
            </div>`;
        this.dialog = dialog;
        this.viewport = dialog.querySelector('.mermaid-viewer-viewport');
        this.stage = dialog.querySelector('.mermaid-viewer-stage');
        this.status = dialog.querySelector('.mermaid-viewer-status');
        this.scaleLabel = dialog.querySelector('.mermaid-viewer-scale');
        this.svgMarkup = null;
        this.drag = null;
        this.width = 0;
        this.height = 0;

        dialog.addEventListener('click', (event) => {
            if (event.target.closest?.('a')) {
                event.preventDefault();
            }
            const action = event.target.closest?.('[data-action]')?.getAttribute('data-action');
            if (action === 'close') this.close();
            else if (action === 'fit') this.fit();
            else if (action === 'actual') this.zoomTo(1);
            else if (action === 'zoom-in') this.zoomTo(this.scale * 1.25);
            else if (action === 'zoom-out') this.zoomTo(this.scale / 1.25);
            event.stopPropagation();
        });
        dialog.addEventListener('cancel', (event) => {
            event.preventDefault();
            this.close();
        });
        dialog.addEventListener('close', () => {
            if (this.dialog === dialog) this.close();
        });
        dialog.addEventListener('keydown', (event) => {
            event.stopPropagation();
            if (event.key === 'Escape') {
                event.preventDefault();
                this.close();
                return;
            }
            const pan = this._getPanDirection(event);
            if (pan) {
                event.preventDefault();
                if (pan.isCtrlNav && this.shouldSuppressKeydownNav?.(pan.direction)) return;
                this._pan(pan.direction);
                if (pan.isCtrlNav) this.recordCtrlNavHandled?.(pan.direction, false);
                return;
            }
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            const key = event.key.toLowerCase();
            if (key === '+' || key === '=') this.zoomTo(this.scale * 1.25);
            else if (key === '-') this.zoomTo(this.scale / 1.25);
            else if (key === '0') this.zoomTo(1);
            else if (key === 'f') this.fit();
            else return;
            event.preventDefault();
        });
        this.viewport.addEventListener('wheel', (event) => {
            event.preventDefault();
            if (!this.width) return;
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport.clientHeight : 1;
            const delta = Math.max(-100, Math.min(100, event.deltaY * unit));
            const rect = this.viewport.getBoundingClientRect();
            this.zoomTo(this.scale * Math.exp(-delta * 0.002), event.clientX - rect.left, event.clientY - rect.top);
        }, { passive: false });
        this.viewport.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || !this.width || this.drag) return;
            event.preventDefault();
            this.viewport.focus({ preventScroll: true });
            this.viewport.setPointerCapture(event.pointerId);
            this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
            this.viewport.classList.add('is-dragging');
        });
        this.viewport.addEventListener('pointermove', (event) => {
            if (this.drag?.id !== event.pointerId) return;
            this.x += event.clientX - this.drag.x;
            this.y += event.clientY - this.drag.y;
            this.drag.x = event.clientX;
            this.drag.y = event.clientY;
            this.fitted = false;
            this._applyTransform();
        });
        const stopDrag = () => {
            this.drag = null;
            this.viewport.classList.remove('is-dragging');
        };
        this.viewport.addEventListener('pointerup', stopDrag);
        this.viewport.addEventListener('pointercancel', stopDrag);
        this.viewport.addEventListener('lostpointercapture', stopDrag);

        document.body.appendChild(dialog);
        dialog.showModal();
        this._syncDiagram();
        this.viewport.focus({ preventScroll: true });
        this.observer = new MutationObserver(() => this._syncDiagram());
        this.observer.observe(this.editor, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['data-mermaid-render-seq', 'class'],
        });
        this.resizeObserver = new ResizeObserver(() => {
            if (this.fitted) this.fit();
        });
        this.resizeObserver.observe(this.viewport);
    }

    _isMermaidBlock(pre) {
        return pre && this.editor.contains(pre) &&
            /(?:^|\s)language-mermaid(?:\s|$)/i.test(pre.querySelector('code')?.className || '');
    }

    _getStageRenderRoot() {
        if (!this.stage) {
            return null;
        }
        if (this.stage.shadowRoot) {
            return this.stage.shadowRoot;
        }
        if (typeof this.stage.attachShadow === 'function') {
            try {
                return this.stage.attachShadow({ mode: 'open' });
            } catch {
                // Fall back to light DOM when attachShadow is unavailable.
            }
        }
        return this.stage;
    }

    _syncDiagram() {
        if (!this._isMermaidBlock(this.pre)) {
            this.close();
            return;
        }
        const preview = this.pre.querySelector('.mermaid-preview');
        const previewRoot = preview?.shadowRoot || preview;
        const svg = previewRoot?.querySelector('svg');
        const markup = svg?.outerHTML || '';
        const statusText = previewRoot?.textContent || preview?.textContent || 'Loading Mermaid diagram…';
        if (markup === this.svgMarkup) {
            if (!svg) this.status.textContent = statusText;
            return;
        }
        this.svgMarkup = markup;
        const stageRoot = this._getStageRenderRoot();
        if (typeof stageRoot.replaceChildren === 'function') {
            stageRoot.replaceChildren();
        } else {
            stageRoot.textContent = '';
        }
        this.width = 0;
        this.height = 0;
        this.status.hidden = !!svg;
        this.dialog.querySelectorAll('[data-action]:not([data-action="close"])').forEach(button => {
            button.disabled = !svg;
        });
        if (!svg) {
            this.status.textContent = statusText;
            this.scaleLabel.textContent = '—';
            return;
        }

        const clone = svg.cloneNode(true);
        // SVG styles and marker references must stay local to this copy.
        const ids = new Map();
        [clone, ...clone.querySelectorAll('[id]')].forEach(node => {
            if (node.id) ids.set(node.id, `${this.id}-${node.id}`);
        });
        const replaceIds = text => text.replace(/#([\w.:-]+)/g, (match, id) => ids.has(id) ? `#${ids.get(id)}` : match);
        sanitizeMermaidDomTree(clone, {
            includeRoot: true,
            idMap: ids,
            transformText: replaceIds,
            disableFocus: true,
        });
        // Mermaid often sets width="100%". The viewBox supplies its real size.
        const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
        const rect = svg.getBoundingClientRect();
        const dimension = name => {
            const value = svg.getAttribute(name) || '';
            return /^\d+(\.\d+)?(px)?$/.test(value) ? parseFloat(value) : 0;
        };
        this.width = viewBox.length === 4 && viewBox[2] > 0 ? viewBox[2] : dimension('width') || rect.width || 800;
        this.height = viewBox.length === 4 && viewBox[3] > 0 ? viewBox[3] : dimension('height') || rect.height || 600;
        clone.style.width = `${this.width}px`;
        clone.style.height = `${this.height}px`;
        clone.style.maxWidth = 'none';
        if (stageRoot !== this.stage) {
            const styleEl = document.createElement('style');
            styleEl.textContent = `
                svg { display: block; overflow: visible; font-family: var(--vscode-font-family); font-size: 13px; }
                foreignObject { overflow: visible; }
                .label { line-height: 1.2; padding: 2px 6px 3px; box-sizing: border-box; }
            `;
            if (typeof stageRoot.replaceChildren === 'function') {
                stageRoot.replaceChildren(styleEl, clone);
            } else {
                stageRoot.textContent = '';
                stageRoot.appendChild(styleEl);
                stageRoot.appendChild(clone);
            }
        } else {
            this.stage.appendChild(clone);
        }
        this.fit();
    }

    fit() {
        if (!this.width) return;
        const width = this.viewport.clientWidth;
        const height = this.viewport.clientHeight;
        this.scale = Math.min(1, Math.max(1, width - 48) / this.width, Math.max(1, height - 48) / this.height);
        this.x = (width - this.width * this.scale) / 2;
        this.y = (height - this.height * this.scale) / 2;
        this.fitted = true;
        this._applyTransform();
    }

    zoomTo(scale, anchorX = this.viewport.clientWidth / 2, anchorY = this.viewport.clientHeight / 2) {
        if (!this.width) return;
        const next = Math.max(Math.min(0.01, this.scale), Math.min(16, scale));
        const ratio = next / this.scale;
        this.x = anchorX - (anchorX - this.x) * ratio;
        this.y = anchorY - (anchorY - this.y) * ratio;
        this.scale = next;
        this.fitted = false;
        this._applyTransform();
    }

    _applyTransform() {
        if (!this.dialog) return;
        this.stage.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
        this.scaleLabel.textContent = `${Math.round(this.scale * 100)}%`;
        this.dialog.querySelector('[data-action="fit"]').setAttribute('aria-pressed', String(this.fitted));
        this.dialog.querySelector('[data-action="actual"]').setAttribute('aria-pressed', String(!this.fitted && Math.abs(this.scale - 1) < .001));
    }

    close() {
        if (!this.dialog) return;
        const dialog = this.dialog;
        this.dialog = null;
        this.observer?.disconnect();
        this.resizeObserver?.disconnect();
        dialog.close();
        dialog.remove();
        if (this.savedRange && this.editor.contains(this.savedRange.commonAncestorContainer)) {
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(this.savedRange);
        }
        const trigger = this.editor.contains(this.pre) ? this.pre.querySelector('.code-block-expand-btn') : null;
        const focus = trigger || (this.previousFocus?.isConnected ? this.previousFocus : this.editor);
        focus.focus({ preventScroll: true });
        this.savedRange = null;
        this.pre = null;
        this.drag = null;
    }
}
