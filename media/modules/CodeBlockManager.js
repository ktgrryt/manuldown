// @ts-nocheck
/**
 * コードブロック管理モジュール
 * コードブロックのシンタックスハイライト、言語選択、コピー機能を提供
 */
import { sanitizeMermaidDomTree } from './MermaidSanitizer.js';
import { formatFrontMatterPreviewSummary } from './FrontMatterHelper.js';
import { execEditorCommand, isExecCommandAvailable } from './ExecCommandHelper.js';
import { isChildFrameMessageSource } from './MessageSourceGuard.js';

const MAX_MERMAID_PNG_PIXELS = 32 * 1024 * 1024;
const MERMAID_PREVIEW_SHADOW_CSS = `
:host {
    display: block;
}
svg {
    max-width: 100%;
    height: auto;
    font-family: var(--vscode-font-family);
    font-size: 13px;
}
svg foreignObject {
    overflow: visible;
}
.label {
    line-height: 1.2;
    padding: 2px 6px 3px;
    box-sizing: border-box;
}
svg .edgePath path,
svg .flowchart-link,
svg .messageLine0,
svg .messageLine1,
svg .loopLine,
svg .noteLine,
svg .actor-line,
svg .activation0,
svg .activation1,
svg .activation2 {
    stroke: var(--vscode-editor-foreground) !important;
}
svg marker path,
svg .arrowheadPath,
svg .arrowhead {
    fill: var(--vscode-editor-foreground) !important;
    stroke: var(--vscode-editor-foreground) !important;
}
`;

const CODE_BLOCK_TOOLBAR_ICONS = {
    copy: 'copy',
    download: 'download',
    expand: 'maximize',
    success: 'checkmark',
    error: 'close',
    busy: 'time'
};

function codeBlockToolbarIcon(name) {
    return `<span class="code-block-toolbar-icon md-icon md-icon--${CODE_BLOCK_TOOLBAR_ICONS[name]}" aria-hidden="true"></span>`;
}

export class CodeBlockManager {
    constructor(editor, cursorManager = null, vscodeApi = null, options = {}) {
        this.editor = editor;
        this.cursorManager = cursorManager;
        this.vscode = vscodeApi;
        this.shouldSuppressKeydownNav = typeof options.shouldSuppressKeydownNav === 'function'
            ? options.shouldSuppressKeydownNav
            : null;
        this.recordCtrlNavHandled = typeof options.recordCtrlNavHandled === 'function'
            ? options.recordCtrlNavHandled
            : null;
        this.beforeChange = typeof options.beforeChange === 'function'
            ? options.beforeChange
            : null;
        this.getFrontMatterCollapsedByDefault = typeof options.getFrontMatterCollapsedByDefault === 'function'
            ? options.getFrontMatterCollapsedByDefault
            : () => true;
        this.moveBelowCollapsedFrontMatter = typeof options.moveBelowCollapsedFrontMatter === 'function'
            ? options.moveBelowCollapsedFrontMatter
            : null;
        this.deleteFrontMatterBlock = typeof options.deleteFrontMatterBlock === 'function'
            ? options.deleteFrontMatterBlock
            : null;
        this.SUPPORTED_LANGUAGES = [
            'javascript', 'typescript', 'python', 'java', 'c', 'cpp', 'csharp',
            'php', 'ruby', 'go', 'rust', 'swift', 'kotlin', 'scala',
            'html', 'css', 'scss', 'sass', 'less',
            'json', 'xml', 'yaml', 'toml',
            'markdown', 'latex', 'math', 'mermaid',
            'sql', 'graphql',
            'bash', 'shell', 'powershell',
            'dockerfile', 'makefile',
            'r', 'matlab', 'julia',
            'perl', 'lua', 'haskell', 'elixir', 'erlang',
            'clojure', 'scheme', 'lisp',
            'dart', 'objectivec',
            'plaintext', 'text'
        ].sort((a, b) => {
            const aLower = a.toLowerCase();
            const bLower = b.toLowerCase();
            if (aLower === 'plaintext' && bLower !== 'plaintext') return -1;
            if (bLower === 'plaintext' && aLower !== 'plaintext') return 1;
            return aLower.localeCompare(bLower);
        });

        this._isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
        this.mermaidInitialized = false;
        this.mermaidRenderHandles = new WeakMap();
        this.mermaidRenderTokens = new WeakMap();
        this.mermaidCache = new WeakMap();
        this.mermaidIdCounter = 0;
        this.mermaidThemeKey = null;
        this.mermaidLoadState = 'idle';
        this.mermaidExportMenu = null;
        this.mermaidControlIdCounter = 0;
        this.mathRenderer = null;
        this.mathRenderHandles = new WeakMap();
        this.transientMathSources = new Set();
        this.mathSourceCompositionActive = false;
        this.themeObserver = null;
        this.clipboardWriteRequestSeq = 0;
        this.copyButtonStateReconcilerHandle = null;
        this.codeBlockControlReconcileScheduled = false;
        this.isReconcilingCodeBlockControls = false;
        this.codeBlockControlObserver = null;
        this.pendingClipboardWriteRequests = new Map();
        this._handleWindowMessage = this._handleWindowMessage.bind(this);
        this._reconcilePendingCopyButtons = this._reconcilePendingCopyButtons.bind(this);
        this._scheduleCodeBlockControlReconcile = this._scheduleCodeBlockControlReconcile.bind(this);
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('message', this._handleWindowMessage);
            window.addEventListener('focus', this._reconcilePendingCopyButtons);
            window.addEventListener('blur', () => this._closeMermaidExportMenu());
            window.addEventListener('resize', () => this._closeMermaidExportMenu());
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', this._reconcilePendingCopyButtons);
            document.addEventListener('selectionchange', () => this.syncTransientMathViews());
            document.addEventListener('focusin', (event) => {
                if (!this.editor?.contains?.(event.target)) this.syncTransientMathViews(true);
            });
            const dismissExportMenu = (event) => {
                if (this.mermaidExportMenu && !this.mermaidExportMenu.container.contains(event.target)) {
                    this._closeMermaidExportMenu();
                }
            };
            document.addEventListener('mousedown', dismissExportMenu, true);
            document.addEventListener('focusin', dismissExportMenu);
            document.addEventListener('scroll', () => this._closeMermaidExportMenu(), true);
        }
        this._observeCodeBlockControlMutations();
        this._initMermaid();
        this._observeThemeChanges();
        // A math block's source is TeX; highlight it as LaTeX.
        if (typeof Prism !== 'undefined' && Prism.languages?.latex && !Prism.languages.math) {
            Prism.languages.math = Prism.languages.latex;
        }
        if (this.editor && typeof this.editor.addEventListener === 'function') {
            this.editor.addEventListener('compositionstart', () => { this.mathSourceCompositionActive = true; });
            this.editor.addEventListener('compositionend', () => {
                this.mathSourceCompositionActive = false;
                this.syncTransientMathViews(!this.editor.contains(this.editor.ownerDocument.activeElement));
            });
            // Clicking a rendered formula opens its source.
            this.editor.addEventListener('mousedown', (e) => {
                if (e.button === 0 && e.target?.closest?.('.math-preview')) {
                    e.preventDefault();
                }
            });
            this.editor.addEventListener('click', (e) => {
                const pre = e.target?.closest?.('.math-preview')?.closest('pre');
                if (!pre || !this.editor.contains(pre)) return;
                e.preventDefault();
                this._editMathSource(pre);
            });
        }
    }

    /** @param {{ render(target: Element, tex: string, displayMode: boolean): boolean }} renderer */
    setMathRenderer(renderer) {
        this.mathRenderer = renderer;
        this._rerenderMathBlocks();
    }

    _isDarkTheme() {
        if (typeof document === 'undefined' || !document.body) {
            return true;
        }
        return (
            document.body.classList.contains('vscode-dark') ||
            document.body.classList.contains('vscode-high-contrast')
        );
    }

    _getMermaidThemeKey() {
        return this._isDarkTheme() ? 'dark' : 'light';
    }

    _observeThemeChanges() {
        if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) {
            return;
        }
        let themeKey = this._getMermaidThemeKey();
        this.themeObserver = new MutationObserver(() => {
            const nextThemeKey = this._getMermaidThemeKey();
            if (nextThemeKey === themeKey) return;
            themeKey = nextThemeKey;
            this._initMermaid();
            this._rerenderMermaidBlocks();
        });
        this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    _getMermaidThemeVariables() {
        const common = {
            fontFamily: 'var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)',
            fontSize: '13px'
        };

        if (this._isDarkTheme()) {
            return {
                ...common,
                background: '#1e1e1e',
                primaryColor: '#252526',
                primaryBorderColor: '#d4d4d4',
                primaryTextColor: '#d4d4d4',
                lineColor: '#d4d4d4',
                secondaryColor: '#252526',
                tertiaryColor: '#252526',
                noteBkgColor: '#2d2d2d',
                noteTextColor: '#d4d4d4',
                mainBkg: '#252526',
                textColor: '#d4d4d4',
                actorBkg: '#252526',
                actorBorder: '#d4d4d4',
                actorTextColor: '#d4d4d4',
                clusterBkg: '#252526',
                clusterBorder: '#7f7f7f',
                labelBoxBkgColor: '#252526',
                labelTextColor: '#d4d4d4',
                activationBkgColor: '#3a3d41',
                activationBorderColor: '#d4d4d4',
                edgeLabelBackground: '#252526'
            };
        }

        return {
            ...common,
            background: '#ffffff',
            primaryColor: '#ffffff',
            primaryBorderColor: '#57606a',
            primaryTextColor: '#24292f',
            lineColor: '#24292f',
            secondaryColor: '#f6f8fa',
            tertiaryColor: '#ffffff',
            noteBkgColor: '#fff7d1',
            noteTextColor: '#24292f',
            mainBkg: '#ffffff',
            textColor: '#24292f',
            actorBkg: '#ffffff',
            actorBorder: '#57606a',
            actorTextColor: '#24292f',
            clusterBkg: '#f6f8fa',
            clusterBorder: '#9aa4b2',
            labelBoxBkgColor: '#f6f8fa',
            labelTextColor: '#24292f',
            activationBkgColor: '#f6f8fa',
            activationBorderColor: '#57606a',
            edgeLabelBackground: '#ffffff'
        };
    }

    _rerenderMermaidBlocks() {
        if (!this.editor) {
            return;
        }
        const mermaidCodeBlocks = Array.from(this.editor.querySelectorAll('pre code')).filter((codeBlock) =>
            this._isMermaidLanguage(this._getCodeBlockLanguage(codeBlock))
        );
        mermaidCodeBlocks.forEach((codeBlock) => {
            const pre = codeBlock.parentElement;
            if (!pre) {
                return;
            }
            this.mermaidCache.delete(pre);
            this._scheduleMermaidRender(pre, codeBlock, true);
        });
    }

    _getTrailingNewlineCount(text) {
        if (!text) {
            return 0;
        }
        let count = 0;
        for (let i = text.length - 1; i >= 0 && text[i] === '\n'; i--) {
            count++;
        }
        return count;
    }

    _ensureTrailingNewlines(codeBlock, trailingNewlines) {
        if (!codeBlock || trailingNewlines <= 0) {
            return;
        }
        const currentText = codeBlock.textContent || '';
        let currentCount = 0;
        for (let i = currentText.length - 1; i >= 0 && currentText[i] === '\n'; i--) {
            currentCount++;
        }
        const missing = trailingNewlines - currentCount;
        if (missing > 0) {
            codeBlock.appendChild(document.createTextNode('\n'.repeat(missing)));
        }
    }

    _initMermaid() {
        if (typeof window === 'undefined' || !window.mermaid) {
            return;
        }
        const themeKey = this._getMermaidThemeKey();
        if (this.mermaidInitialized && this.mermaidThemeKey === themeKey) {
            return;
        }
        try {
            window.mermaid.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                suppressErrorRendering: true,
                secure: [
                    'secure', 'securityLevel', 'startOnLoad', 'maxTextSize',
                    'suppressErrorRendering', 'maxEdges', 'themeCSS',
                    'fontFamily', 'altFontFamily', 'themeVariables',
                    'dompurifyConfig'
                ],
                theme: 'base',
                themeVariables: this._getMermaidThemeVariables()
            });
            this.mermaidInitialized = true;
            this.mermaidThemeKey = themeKey;
        } catch (error) {
            console.error('Failed to initialize Mermaid:', error);
        }
    }

    // Loads the Mermaid bundle on first use instead of on every editor open.
    // Returns true while the library is on its way; every mermaid block is
    // rendered again once it arrives (or fails to).
    _requestMermaidLibrary() {
        if (this.mermaidLoadState === 'loading') {
            return true;
        }
        if (this.mermaidLoadState === 'failed' || typeof document === 'undefined') {
            return false;
        }
        const scriptSource = document.body ? document.body.dataset.mermaidScriptSrc : '';
        // Document content lives inside #editor, so a direct child of <body>
        // is one of the page's own nonce-carrying scripts.
        const nonceScript = document.querySelector('body > script[nonce]');
        if (!scriptSource || !nonceScript || !nonceScript.nonce) {
            this.mermaidLoadState = 'failed';
            return false;
        }

        this.mermaidLoadState = 'loading';
        const script = document.createElement('script');
        script.nonce = nonceScript.nonce;
        script.src = scriptSource;
        script.addEventListener('load', () => {
            this.mermaidLoadState = window.mermaid ? 'loaded' : 'failed';
            this._rerenderMermaidBlocks();
        });
        script.addEventListener('error', () => {
            this.mermaidLoadState = 'failed';
            this._rerenderMermaidBlocks();
        });
        document.head.appendChild(script);
        return true;
    }

    _isMermaidLanguage(language) {
        return (language || '').toLowerCase() === 'mermaid';
    }

    _getMermaidView(pre) {
        return pre.getAttribute('data-mermaid-view') === 'code' ? 'code' : 'diagram';
    }

    _setMermaidView(pre, view) {
        pre.setAttribute('data-mermaid-view', view);
        pre.querySelector('.code-block-preview-toggle')?.setAttribute('aria-checked', String(view === 'diagram'));
    }

    _getMermaidCode(codeBlock) {
        if (!codeBlock) {
            return '';
        }
        return this._getCodeBlockText(codeBlock).replace(/[\u200B\u2060]/g, '');
    }

    _isMathLanguage(language) {
        return (language || '').toLowerCase() === 'math';
    }

    // "code" shows the TeX with the formula below it; "preview" shows only the formula.
    _getMathView(pre) {
        const view = pre.getAttribute('data-math-view');
        if (view === 'code' || view === 'preview') return view;
        // Empty formulas need a visible input when opened from Markdown.
        // Once a view is chosen, keep it while typing or rebuilding controls.
        const tex = this._getCodeBlockText(pre.querySelector('code')).replace(/[\u200B\u2060\uFEFF]/g, '');
        return tex.trim() === '' ? 'code' : 'preview';
    }

    _setMathView(pre, view) {
        pre.setAttribute('data-math-view', view);
        pre.querySelector('.code-block-preview-toggle')?.setAttribute('aria-checked', String(view === 'preview'));
    }

    _isHtmlLanguage(language) {
        return (language || '').toLowerCase() === 'html';
    }

    _getHtmlView(pre) {
        return pre.getAttribute('data-html-view') === 'preview' ? 'preview' : 'code';
    }

    _setHtmlView(pre, view) {
        pre.setAttribute('data-html-view', view);
        pre.querySelector('.code-block-preview-toggle')?.setAttribute('aria-checked', String(view === 'preview'));
        if (view === 'code') this._clearHtmlPreview(pre);
    }

    _clearHtmlPreview(pre) {
        pre.querySelectorAll('.html-preview').forEach(preview => preview.remove());
    }

    _renderHtmlPreview(pre, codeBlock) {
        if (this._getHtmlView(pre) !== 'preview') return;
        let preview = pre.querySelector('.html-preview');
        if (!preview) {
            preview = document.createElement('div');
            preview.className = 'html-preview';
            preview.contentEditable = 'false';
            preview.setAttribute('data-exclude-from-markdown', 'true');
            pre.appendChild(preview);
        }
        let frame = preview.querySelector('iframe');
        if (!frame) {
            frame = document.createElement('iframe');
            frame.title = 'HTML preview';
            // No scripts, same-origin access, forms, popups or top navigation.
            frame.setAttribute('sandbox', '');
            frame.setAttribute('referrerpolicy', 'no-referrer');
            preview.appendChild(frame);
        }
        // srcdoc also inherits the webview's CSP. Keep HTML code block previews
        // strictly restricted to data: images so raw HTML cannot bypass the
        // host's DNS/private-IP/redirect SSRF checks for remote images.
        const html = '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
            'script-src \'none\'; style-src \'unsafe-inline\'; img-src data:; ' +
            'form-action \'none\'; base-uri \'none\'">' +
            '<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
            '<style>html { color-scheme: light; } body { margin: 16px; }</style>' +
            '</head><body>' + this._getCodeBlockText(codeBlock) + '</body></html>';
        if (frame.getAttribute('srcdoc') !== html) frame.setAttribute('srcdoc', html);
    }

    /** Reveal source for caret navigation without changing content or history. */
    revealMathSource(pre) {
        if (!pre || pre.tagName !== 'PRE' || !this.editor.contains(pre) ||
            this.editor.getAttribute('contenteditable') === 'false' ||
            pre.getAttribute('data-math-view') !== 'preview' || !pre.querySelector('code')) {
            return false;
        }
        this._setMathView(pre, 'code');
        this.transientMathSources.add(pre);
        return true;
    }

    /** An editor-mode switch must not leave its restored caret in hidden code. */
    revealSelectionSource(selection) {
        for (const node of [selection?.anchorNode, selection?.focusNode]) {
            const element = node?.nodeType === 3 ? node.parentElement : node;
            const code = element?.closest?.('code');
            const pre = code?.closest('pre');
            if (!pre || !this.editor.contains(pre)) continue;
            if (pre.getAttribute('data-mermaid-view') === 'diagram') this._setMermaidView(pre, 'code');
            if (pre.getAttribute('data-html-view') === 'preview') this._setHtmlView(pre, 'code');
            if (pre.getAttribute('data-front-matter-collapsed') === 'true') this.setFrontMatterCollapsed(pre, false);
            this.revealMathSource(pre);
        }
    }

    /** Restore only source views opened by caret navigation, once selection leaves. */
    syncTransientMathViews(force = false) {
        if (!this.transientMathSources.size || this.mathSourceCompositionActive) return;
        const document = this.editor.ownerDocument;
        const selection = document.defaultView?.getSelection?.();
        for (const pre of this.transientMathSources) {
            const code = pre.querySelector('code');
            if (!this.editor.contains(pre) || pre.getAttribute('data-math-view') !== 'code' || !code) {
                this.transientMathSources.delete(pre);
                continue;
            }
            let active = !force && pre.contains(document.activeElement);
            for (let index = 0; !force && !active && index < (selection?.rangeCount || 0); index++) {
                const range = selection.getRangeAt(index);
                // Keep extended selections visible while they still include source.
                active = pre.contains(range.startContainer) || pre.contains(range.endContainer) ||
                    (!range.collapsed && !!range.intersectsNode?.(pre));
            }
            if (active) continue;
            this.transientMathSources.delete(pre);
            this._setMathView(pre, 'preview');
            this._scheduleMathRender(pre, code, true);
        }
    }

    /** Show a math block's source and put the caret at its end. */
    _editMathSource(pre) {
        const code = pre && pre.querySelector('code');
        if (!code) {
            return;
        }
        this.transientMathSources.delete(pre);
        this._setMathView(pre, 'code');
        const selection = window.getSelection();
        if (!selection) {
            return;
        }
        const text = this._getCodeBlockText(code);
        const offset = text.endsWith('\n') ? text.length - 1 : text.length;
        if (!this.cursorManager || !this.cursorManager.setCodeBlockCursorOffset(code, selection, offset)) {
            const range = document.createRange();
            range.selectNodeContents(code);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
        }
        if (typeof this.editor.focus === 'function') {
            this.editor.focus({ preventScroll: true });
        }
    }

    _ensureMathPreview(pre) {
        let preview = Array.from(pre.children).find((child) => child.classList.contains('math-preview'));
        if (!preview) {
            preview = document.createElement('div');
            preview.className = 'math-preview';
            preview.contentEditable = 'false';
            preview.setAttribute('data-exclude-from-markdown', 'true');
            preview.title = 'Click to edit';
            pre.appendChild(preview);
        }
        return preview;
    }

    _clearMathPreview(pre) {
        if (!pre) {
            return;
        }
        pre.querySelectorAll('.math-preview').forEach((preview) => preview.remove());
        const handle = this.mathRenderHandles.get(pre);
        if (handle) {
            clearTimeout(handle);
            this.mathRenderHandles.delete(pre);
        }
    }

    _renderMathPreview(pre, codeBlock) {
        const preview = this._ensureMathPreview(pre);
        const tex = this._getCodeBlockText(codeBlock).replace(/[\u200B\u2060]/g, '');
        if (!this.mathRenderer || !this.mathRenderer.render(preview, tex, true)) {
            preview.textContent = tex;
        }
    }

    _scheduleMathRender(pre, codeBlock, immediate = false) {
        if (!pre || !codeBlock) {
            return;
        }
        const existingHandle = this.mathRenderHandles.get(pre);
        if (existingHandle) {
            clearTimeout(existingHandle);
            this.mathRenderHandles.delete(pre);
        }
        if (immediate) {
            this._renderMathPreview(pre, codeBlock);
            return;
        }
        const handle = setTimeout(() => {
            this.mathRenderHandles.delete(pre);
            if (pre.isConnected) {
                this._renderMathPreview(pre, codeBlock);
            }
        }, 60);
        this.mathRenderHandles.set(pre, handle);
    }

    _rerenderMathBlocks() {
        if (!this.editor || typeof this.editor.querySelectorAll !== 'function') {
            return;
        }
        this.editor.querySelectorAll('pre code').forEach((codeBlock) => {
            const pre = codeBlock.parentElement;
            if (pre && this._isMathLanguage(this._getCodeBlockLanguage(codeBlock))) {
                this._scheduleMathRender(pre, codeBlock, true);
            }
        });
    }

    _getCodeBlockText(codeBlock) {
        if (!codeBlock) {
            return '';
        }
        if (this.cursorManager && typeof this.cursorManager.getCodeBlockText === 'function') {
            return this.cursorManager.getCodeBlockText(codeBlock);
        }

        const serializeNode = (node) => {
            if (!node) return '';
            if (node.nodeType === 3) return node.textContent || '';
            if (node.nodeType !== 1) return '';
            if (node.tagName === 'BR') return '\n';

            let text = '';
            Array.from(node.childNodes || []).forEach((child) => {
                const isLineContainer = child.nodeType === 1 &&
                    (child.tagName === 'DIV' || child.tagName === 'P');
                if (isLineContainer && text !== '' && !text.endsWith('\n')) {
                    text += '\n';
                }
                text += serializeNode(child);
            });
            if ((node.tagName === 'DIV' || node.tagName === 'P') && !text.endsWith('\n')) {
                text += '\n';
            }
            return text;
        };

        return serializeNode(codeBlock);
    }

    _ensureMermaidPreview(pre) {
        if (!pre) {
            return null;
        }
        let preview = pre.querySelector('.mermaid-preview');
        if (!preview) {
            preview = document.createElement('div');
            preview.className = 'mermaid-preview';
            preview.contentEditable = 'false';
            preview.setAttribute('data-exclude-from-markdown', 'true');
            pre.appendChild(preview);
        }
        return preview;
    }

    _clearMermaidPreview(pre) {
        if (!pre) {
            return;
        }
        const preview = pre.querySelector('.mermaid-preview');
        if (preview) {
            preview.remove();
        }
        const handle = this.mermaidRenderHandles.get(pre);
        if (handle) {
            clearTimeout(handle);
            this.mermaidRenderHandles.delete(pre);
        }
        this.mermaidCache.delete(pre);
        this.mermaidRenderTokens.delete(pre);
    }

    _scheduleMermaidRender(pre, codeBlock, immediate = false) {
        if (!pre || !codeBlock) {
            return;
        }
        const existingHandle = this.mermaidRenderHandles.get(pre);
        if (existingHandle) {
            clearTimeout(existingHandle);
            this.mermaidRenderHandles.delete(pre);
        }
        if (immediate) {
            this._renderMermaid(pre, codeBlock);
            return;
        }
        const handle = setTimeout(() => {
            this.mermaidRenderHandles.delete(pre);
            if (!pre.isConnected || !this.editor.contains(pre)) {
                return;
            }
            this._renderMermaid(pre, codeBlock);
        }, 150);
        this.mermaidRenderHandles.set(pre, handle);
    }

    _sanitizeMermaidPreview(preview) {
        sanitizeMermaidDomTree(preview);
    }

    _getMermaidPreviewRenderRoot(preview) {
        if (!preview) {
            return null;
        }
        if (preview.shadowRoot) {
            return preview.shadowRoot;
        }
        if (typeof preview.attachShadow === 'function') {
            try {
                return preview.attachShadow({ mode: 'open' });
            } catch {
                // Fall back to light DOM when attachShadow is unavailable.
            }
        }
        return preview;
    }

    _setMermaidPreviewStatus(preview, message, isError = false) {
        if (!preview) {
            return;
        }
        preview.classList.toggle('mermaid-error', isError);
        const ownerDoc = preview.ownerDocument || document;
        const renderRoot = this._getMermaidPreviewRenderRoot(preview);
        if (renderRoot && renderRoot !== preview) {
            const textNode = ownerDoc.createTextNode(String(message || ''));
            if (typeof renderRoot.replaceChildren === 'function') {
                renderRoot.replaceChildren(textNode);
            } else {
                renderRoot.textContent = '';
                renderRoot.appendChild(textNode);
            }
        } else {
            preview.textContent = String(message || '');
        }
        this.mermaidRenderSeq = (this.mermaidRenderSeq || 0) + 1;
        preview.setAttribute('data-mermaid-render-seq', String(this.mermaidRenderSeq));
    }

    _applyMermaidSvg(preview, svg, _bindFunctions) {
        if (!preview) {
            return;
        }
        preview.classList.remove('mermaid-error');
        const ownerDoc = preview.ownerDocument || document;
        const template = ownerDoc.createElement('template');
        template.innerHTML = typeof svg === 'string' ? svg : '';
        this._sanitizeMermaidPreview(template.content);
        const renderRoot = this._getMermaidPreviewRenderRoot(preview);
        if (renderRoot && renderRoot !== preview) {
            const styleEl = ownerDoc.createElement('style');
            styleEl.textContent = MERMAID_PREVIEW_SHADOW_CSS;
            if (typeof renderRoot.replaceChildren === 'function') {
                renderRoot.replaceChildren(styleEl, template.content);
            } else {
                renderRoot.textContent = '';
                renderRoot.appendChild(styleEl);
                renderRoot.appendChild(template.content);
            }
        } else if (typeof preview.replaceChildren === 'function') {
            preview.replaceChildren(template.content);
        } else {
            preview.textContent = '';
            preview.appendChild(template.content);
        }
        this.mermaidRenderSeq = (this.mermaidRenderSeq || 0) + 1;
        preview.setAttribute('data-mermaid-render-seq', String(this.mermaidRenderSeq));
        // Intentionally skip Mermaid bindFunctions(preview): under securityLevel:'strict'
        // click callbacks are disabled, while Mermaid's setupToolTips mounts a
        // .mermaidTooltip element on document.body and injects DOMPurify-only HTML on
        // hover, bypassing MermaidSanitizer.js and #editor containment.
        if (typeof ownerDoc.querySelectorAll === 'function') {
            for (const tooltip of Array.from(ownerDoc.querySelectorAll('.mermaidTooltip'))) {
                if (!this.editor || !this.editor.contains(tooltip)) {
                    tooltip.remove();
                }
            }
        }
    }

    _cleanupMermaidRenderArtifacts(renderId) {
        if (typeof document === 'undefined' || !renderId) {
            return;
        }
        for (const id of [renderId, `d${renderId}`, `i${renderId}`]) {
            const element = document.getElementById(id);
            if (element && (!this.editor || !this.editor.contains(element))) {
                element.remove();
            }
        }
    }

    _renderMermaid(pre, codeBlock) {
        this._initMermaid();
        if (typeof window === 'undefined' || !window.mermaid) {
            if (this._requestMermaidLibrary()) {
                const preview = this._ensureMermaidPreview(pre);
                this._setMermaidPreviewStatus(preview, 'Loading Mermaid diagram…', false);
                return;
            }
            const preview = this._ensureMermaidPreview(pre);
            this._setMermaidPreviewStatus(preview, 'Mermaid library is not available.', true);
            return;
        }

        const code = this._getMermaidCode(codeBlock);
        if (code.trim() === '') {
            this._clearMermaidPreview(pre);
            this._setMermaidPreviewStatus(this._ensureMermaidPreview(pre), 'No Mermaid diagram to display.', false);
            return;
        }
        const MAX_EDITOR_MERMAID_DIAGRAMS = 200;
        const mermaidBlocks = Array.from(this.editor.querySelectorAll('pre > code'))
            .map(el => el.closest('pre'))
            .filter(block => block && this._isMermaidLanguage(this._getCodeBlockLanguage(block.querySelector('code'))));
        const diagramIndex = mermaidBlocks.indexOf(pre);
        if (diagramIndex >= MAX_EDITOR_MERMAID_DIAGRAMS) {
            this._clearMermaidPreview(pre);
            this._setMermaidPreviewStatus(
                this._ensureMermaidPreview(pre),
                `Mermaid preview limit reached (${MAX_EDITOR_MERMAID_DIAGRAMS} diagrams).`,
                false
            );
            return;
        }

        // Even a cache hit supersedes every older asynchronous render.
        const token = Symbol('mermaid-render');
        this.mermaidRenderTokens.set(pre, token);
        const cached = this.mermaidCache.get(pre);
        if (cached && cached.code === code && cached.svg) {
            const preview = this._ensureMermaidPreview(pre);
            this._applyMermaidSvg(preview, cached.svg, null);
            return;
        }

        let renderId;
        do {
            renderId = `mdw-mermaid-${++this.mermaidIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
        } while (
            typeof document !== 'undefined' &&
            (document.getElementById(renderId) || document.getElementById(`d${renderId}`) || document.getElementById(`i${renderId}`))
        );
        let result;
        try {
            result = window.mermaid.render(renderId, code);
        } catch (error) {
            this._cleanupMermaidRenderArtifacts(renderId);
            const preview = this._ensureMermaidPreview(pre);
            this._setMermaidPreviewStatus(preview, `Mermaid render error: ${error.message || error}`, true);
            return;
        }

        const applyResult = (svg, bindFunctions) => {
            if (!pre.isConnected || !this.editor.contains(pre) || this.mermaidRenderTokens.get(pre) !== token) {
                return;
            }
            const preview = this._ensureMermaidPreview(pre);
            this._applyMermaidSvg(preview, svg, bindFunctions);
            const renderRoot = preview.shadowRoot || preview;
            const svgEl = renderRoot.querySelector('svg');
            let sanitizedSvg = '';
            if (svgEl) {
                try {
                    sanitizedSvg = typeof XMLSerializer === 'function'
                        ? new XMLSerializer().serializeToString(svgEl)
                        : (svgEl.outerHTML || '');
                } catch {
                    sanitizedSvg = svgEl.outerHTML || '';
                }
            }
            this.mermaidCache.set(pre, { code, svg: sanitizedSvg });
        };

        if (typeof result === 'string') {
            this._cleanupMermaidRenderArtifacts(renderId);
            applyResult(result, null);
        } else if (result && typeof result.then === 'function') {
            result.then((payload) => {
                this._cleanupMermaidRenderArtifacts(renderId);
                if (!payload) {
                    throw new Error('Mermaid render returned empty result');
                }
                const svg = payload.svg || payload;
                applyResult(svg, payload.bindFunctions);
            }).catch((error) => {
                this._cleanupMermaidRenderArtifacts(renderId);
                if (!pre.isConnected || !this.editor.contains(pre) || this.mermaidRenderTokens.get(pre) !== token) {
                    return;
                }
                const preview = this._ensureMermaidPreview(pre);
                this._setMermaidPreviewStatus(preview, `Mermaid render error: ${error.message || error}`, true);
            });
        } else if (result && result.svg) {
            this._cleanupMermaidRenderArtifacts(renderId);
            applyResult(result.svg, result.bindFunctions);
        } else {
            this._cleanupMermaidRenderArtifacts(renderId);
            const preview = this._ensureMermaidPreview(pre);
            this._setMermaidPreviewStatus(preview, 'Mermaid render error: unexpected result.', true);
        }
    }


    _getSvgSize(svgText) {
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(svgText, 'image/svg+xml');
            const svg = doc.documentElement;
            let width = parseFloat(svg.getAttribute('width') || '');
            let height = parseFloat(svg.getAttribute('height') || '');
            if ((!width || !height) && svg.hasAttribute('viewBox')) {
                const viewBox = svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(value => parseFloat(value));
                if (viewBox.length === 4) {
                    width = width || viewBox[2];
                    height = height || viewBox[3];
                }
            }
            if (!width || !height) {
                width = 800;
                height = 600;
            }
            return { width, height };
        } catch (error) {
            return { width: 800, height: 600 };
        }
    }

    _prepareMermaidSvgForExport(svgText) {
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(svgText, 'image/svg+xml');
            if (!doc || doc.querySelector('parsererror')) {
                return null;
            }
            const root = doc.documentElement;
            const svg = root && String(root.tagName || '').toLowerCase() === 'svg'
                ? root
                : doc.querySelector('svg');
            if (!svg || String(svg.tagName || '').toLowerCase() !== 'svg') {
                return null;
            }
            this._sanitizeMermaidPreview(doc);

            const widthAttr = svg.getAttribute('width') || '';
            const heightAttr = svg.getAttribute('height') || '';
            const isPercent = (value) => value && value.trim().endsWith('%');

            let width = parseFloat(widthAttr);
            let height = parseFloat(heightAttr);

            if (!width || !height || isPercent(widthAttr) || isPercent(heightAttr)) {
                if (svg.hasAttribute('viewBox')) {
                    const viewBox = svg.getAttribute('viewBox').trim().split(/[\s,]+/).map(value => parseFloat(value));
                    if (viewBox.length === 4) {
                        width = viewBox[2];
                        height = viewBox[3];
                    }
                }
            }

            if (!width || !height) {
                width = 800;
                height = 600;
            }

            svg.setAttribute('width', String(width));
            svg.setAttribute('height', String(height));
            if (!svg.getAttribute('preserveAspectRatio')) {
                svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
            }

            const serialized = new XMLSerializer().serializeToString(svg);
            return { svgText: serialized, width, height };
        } catch (error) {
            console.warn('Failed to sanitize Mermaid SVG for export:', error);
            return null;
        }
    }

    _downloadDataUrl(dataUrl, filename) {
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
    }

    _setCopyButtonLabel(button, label) {
        const icon = label === 'Copied!' ? 'success' : label === 'Failed' ? 'error' : label === 'Copying...' ? 'busy' : 'copy';
        const description = label === 'Copy' ? 'Copy source' : label === 'Failed' ? 'Copy failed' : label;
        const iconEl = button.querySelector?.('.code-block-toolbar-icon');
        if (iconEl && iconEl.parentElement === button) {
            iconEl.className = `code-block-toolbar-icon md-icon md-icon--${CODE_BLOCK_TOOLBAR_ICONS[icon]}`;
        } else {
            button.innerHTML = codeBlockToolbarIcon(icon);
        }
        button.setAttribute('aria-label', description);
        button.title = description;
    }

    _resetCopyButtonState(button) {
        if (!button) {
            return;
        }
        this._setCopyButtonLabel(button, 'Copy');
        button.setAttribute('data-copy-state', 'idle');
        button.removeAttribute('data-copy-reset-at');
    }

    _stopCopyButtonStateReconciler() {
        if (this.copyButtonStateReconcilerHandle === null) {
            return;
        }
        clearInterval(this.copyButtonStateReconcilerHandle);
        this.copyButtonStateReconcilerHandle = null;
    }

    _ensureCopyButtonStateReconciler() {
        if (this.copyButtonStateReconcilerHandle !== null ||
            typeof window === 'undefined' ||
            typeof window.setInterval !== 'function') {
            return;
        }

        this.copyButtonStateReconcilerHandle = window.setInterval(() => {
            this._reconcilePendingCopyButtons();
        }, 250);
    }

    _reconcilePendingCopyButtons() {
        if (!this.editor || typeof Date.now !== 'function') {
            return;
        }

        const now = Date.now();
        let hasPending = false;
        this.editor.querySelectorAll('.code-block-copy-btn[data-copy-reset-at]').forEach((button) => {
            const resetAt = Number(button.getAttribute('data-copy-reset-at') || 0);
            if (!Number.isFinite(resetAt) || resetAt <= now) {
                this._resetCopyButtonState(button);
                return;
            }
            hasPending = true;
        });

        if (!hasPending) {
            this._stopCopyButtonStateReconciler();
        }
    }

    _getCodeBlockLanguage(codeBlock) {
        if (!codeBlock) {
            return '';
        }
        const className = typeof codeBlock.className === 'string'
            ? codeBlock.className
            : Array.from(codeBlock.classList || []).join(' ');
        const match = className.match(/language-([A-Za-z0-9_-]+)/);
        return match ? match[1].toLowerCase() : '';
    }

    _hasExpectedCodeBlockControls(pre, language) {
        if (!pre) {
            return false;
        }

        const toolbars = Array.from(pre.querySelectorAll('.code-block-toolbar'));
        if (toolbars.length !== 1 || toolbars[0].parentNode !== pre) {
            return false;
        }
        const toolbar = toolbars[0];
        if (toolbar.getAttribute('data-exclude-from-markdown') !== 'true') {
            return false;
        }
        const frontMatterFormat = pre.getAttribute('data-mdw-front-matter');
        const isFrontMatter = frontMatterFormat === 'yaml' || frontMatterFormat === 'toml';
        if (isFrontMatter) {
            if (!toolbar.classList.contains('front-matter-toolbar') ||
                !toolbar.querySelector('.front-matter-toggle') ||
                !toolbar.querySelector('.code-block-language[data-front-matter-label="true"]')) {
                return false;
            }
        } else if (toolbar.classList.contains('front-matter-toolbar')) {
            return false;
        }
        if (!toolbar.querySelector('.code-block-language')) {
            return false;
        }
        if (!toolbar.querySelector('.code-block-copy-btn.code-block-icon-btn .code-block-toolbar-icon')) {
            return false;
        }
        if (!isFrontMatter &&
            (this._isMermaidLanguage(language) || this._isMathLanguage(language) || this._isHtmlLanguage(language)) &&
            (toolbar.querySelectorAll('.code-block-preview-toggle[role="switch"]').length !== 1 ||
                !toolbar.querySelector('.code-block-preview-track > .code-block-preview-thumb'))) {
            return false;
        }
        if (!isFrontMatter && this._isMermaidLanguage(language)) {
            if (toolbar.querySelectorAll('.code-block-export-btn').length < 2 ||
                !toolbar.querySelector('.code-block-download-btn') ||
                !toolbar.querySelector('.code-block-export-menu') ||
                !toolbar.querySelector('.code-block-expand-btn')) {
                return false;
            }
        }
        return true;
    }

    _ensureCodeBlockControlsForPre(pre) {
        if (!pre || pre.tagName !== 'PRE') {
            return false;
        }
        if (pre.parentElement?.closest?.('pre')) {
            return false;
        }
        if (pre.classList?.contains('mdw-opaque-source')) {
            return false;
        }

        const codeBlock = pre.querySelector('code');
        if (!codeBlock) {
            return false;
        }

        const language = this._getCodeBlockLanguage(codeBlock);
        if (this._hasExpectedCodeBlockControls(pre, language)) {
            return false;
        }

        this.addCodeBlockControls(pre, language);
        return true;
    }

    _mutationMayAffectCodeBlockControls(mutation) {
        if (!mutation || mutation.type !== 'childList') {
            return false;
        }

        const isRelevantNode = (node) => {
            if (!node || node.nodeType !== Node.ELEMENT_NODE) {
                return false;
            }
            if (node.tagName === 'PRE' || node.tagName === 'CODE') {
                return true;
            }
            if (!node.classList) {
                return false;
            }
            return (
                node.classList.contains('code-block-toolbar') ||
                node.classList.contains('code-block-language') ||
                node.classList.contains('code-block-actions') ||
                node.classList.contains('code-block-view-toggle') ||
                node.classList.contains('code-block-preview-toggle') ||
                node.classList.contains('code-block-preview-track') ||
                node.classList.contains('code-block-preview-thumb') ||
                node.classList.contains('code-block-copy-btn') ||
                node.classList.contains('code-block-export-btn')
            );
        };

        const target = mutation.target && mutation.target.nodeType === Node.ELEMENT_NODE
            ? mutation.target
            : null;
        if (
            target &&
            (
                target.tagName === 'PRE' ||
                target.tagName === 'CODE' ||
                (target.classList && (
                    target.classList.contains('code-block-toolbar') ||
                    target.classList.contains('code-block-actions')
                ))
            )
        ) {
            return true;
        }

        return Array.from(mutation.addedNodes || []).some(isRelevantNode) ||
            Array.from(mutation.removedNodes || []).some(isRelevantNode);
    }

    _observeCodeBlockControlMutations() {
        if (!this.editor || typeof MutationObserver === 'undefined') {
            return;
        }

        this.codeBlockControlObserver = new MutationObserver((mutations) => {
            if (this.mermaidExportMenu && !this.editor.contains(this.mermaidExportMenu.container)) {
                this._closeMermaidExportMenu();
            }
            if (this.isReconcilingCodeBlockControls) {
                return;
            }
            if (mutations.some((mutation) => this._mutationMayAffectCodeBlockControls(mutation))) {
                this._scheduleCodeBlockControlReconcile();
            }
        });

        this.codeBlockControlObserver.observe(this.editor, {
            childList: true,
            subtree: true
        });
    }

    _scheduleCodeBlockControlReconcile() {
        if (this.codeBlockControlReconcileScheduled || this.isReconcilingCodeBlockControls) {
            return;
        }

        this.codeBlockControlReconcileScheduled = true;
        const run = () => {
            this.codeBlockControlReconcileScheduled = false;
            this._reconcileCodeBlockControls();
        };

        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(run);
            return;
        }

        setTimeout(run, 0);
    }

    _reconcileCodeBlockControls() {
        if (!this.editor || this.isReconcilingCodeBlockControls) {
            return;
        }

        this.isReconcilingCodeBlockControls = true;
        try {
            this.editor.querySelectorAll('pre').forEach((pre) => {
                this._ensureCodeBlockControlsForPre(pre);
            });
            this.syncTransientMathViews();
        } finally {
            this.isReconcilingCodeBlockControls = false;
        }
    }

    _handleWindowMessage(event) {
        if (event && isChildFrameMessageSource(event.source)) {
            return;
        }
        const message = event && event.data ? event.data : null;
        if (!message || message.type !== 'clipboardWriteResult') {
            return;
        }

        const requestId = message.requestId ? String(message.requestId) : '';
        if (!requestId) {
            return;
        }

        const pending = this.pendingClipboardWriteRequests.get(requestId);
        if (!pending) {
            return;
        }

        this.pendingClipboardWriteRequests.delete(requestId);
        if (pending.timeoutId) {
            clearTimeout(pending.timeoutId);
        }

        if (message.success) {
            pending.resolve();
            return;
        }

        const errorMessage = typeof message.error === 'string' && message.error.trim()
            ? message.error.trim()
            : 'Failed to write clipboard via VS Code.';
        pending.reject(new Error(errorMessage));
    }

    _writeTextToClipboardViaVsCode(text) {
        if (!this.vscode || typeof this.vscode.postMessage !== 'function') {
            return Promise.reject(new Error('VS Code clipboard bridge is unavailable.'));
        }

        const requestId = `clipboard-write-${Date.now()}-${++this.clipboardWriteRequestSeq}`;

        return new Promise((resolve, reject) => {
            const timeoutId = setTimeout(() => {
                this.pendingClipboardWriteRequests.delete(requestId);
                reject(new Error('VS Code clipboard bridge timed out.'));
            }, 2000);

            this.pendingClipboardWriteRequests.set(requestId, {
                resolve,
                reject,
                timeoutId
            });

            try {
                this.vscode.postMessage({
                    type: 'writeClipboard',
                    requestId,
                    text
                });
            } catch (error) {
                clearTimeout(timeoutId);
                this.pendingClipboardWriteRequests.delete(requestId);
                reject(error);
            }
        });
    }

    _writeTextToClipboardWithExecCommand(text) {
        if (!isExecCommandAvailable()) {
            throw new Error('document.execCommand("copy") is unavailable.');
        }

        const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? window.getSelection()
            : null;
        const savedRanges = [];
        if (selection) {
            for (let i = 0; i < selection.rangeCount; i += 1) {
                savedRanges.push(selection.getRangeAt(i).cloneRange());
            }
        }

        const activeElement = document.activeElement;
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', 'true');
        textarea.setAttribute('aria-hidden', 'true');
        textarea.style.position = 'fixed';
        textarea.style.top = '0';
        textarea.style.left = '-9999px';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';

        document.body.appendChild(textarea);

        let didCopy = false;
        try {
            textarea.focus();
            textarea.select();
            textarea.setSelectionRange(0, textarea.value.length);
            didCopy = execEditorCommand('copy');
        } finally {
            textarea.remove();

            if (selection) {
                selection.removeAllRanges();
                savedRanges.forEach((range) => selection.addRange(range));
            }

            if (activeElement && typeof activeElement.focus === 'function' && document.contains(activeElement)) {
                try {
                    activeElement.focus({ preventScroll: true });
                } catch (_focusError) {
                    activeElement.focus();
                }
            }
        }

        if (!didCopy) {
            throw new Error('document.execCommand("copy") returned false.');
        }
    }

    async _writeTextToClipboard(text) {
        const normalizedText = typeof text === 'string' ? text : String(text ?? '');
        const errors = [];

        if (typeof navigator !== 'undefined' &&
            navigator.clipboard &&
            typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(normalizedText);
                return;
            } catch (error) {
                errors.push(error);
            }
        }

        try {
            await this._writeTextToClipboardViaVsCode(normalizedText);
            return;
        } catch (error) {
            errors.push(error);
        }

        try {
            this._writeTextToClipboardWithExecCommand(normalizedText);
            return;
        } catch (error) {
            errors.push(error);
        }

        const errorMessage = errors
            .map((error) => (error && error.message ? error.message : String(error || '')))
            .filter(Boolean)
            .join(' | ');
        throw new Error(errorMessage || 'Failed to copy code to clipboard.');
    }

    _saveMermaidImage(dataUrl, mimeType, filename) {
        if (this.vscode && typeof this.vscode.postMessage === 'function') {
            this.vscode.postMessage({
                type: 'saveImage',
                dataUrl,
                mimeType,
                insert: false,
                source: 'mermaid'
            });
            return;
        }
        this._downloadDataUrl(dataUrl, filename);
    }

    _exportMermaidSvg(pre, filename) {
        const cached = this.mermaidCache.get(pre);
        if (!cached || !cached.svg) {
            console.warn('No mermaid SVG available for export');
            return;
        }
        const prepared = this._prepareMermaidSvgForExport(cached.svg);
        if (!prepared) {
            console.warn('Mermaid SVG failed export sanitization');
            return;
        }
        const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(prepared.svgText)}`;
        this._saveMermaidImage(svgDataUrl, 'image/svg+xml', filename);
    }

    _exportMermaidPng(pre, filename) {
        const cached = this.mermaidCache.get(pre);
        if (!cached || !cached.svg) {
            console.warn('No mermaid SVG available for export');
            return;
        }
        const prepared = this._prepareMermaidSvgForExport(cached.svg);
        if (!prepared) {
            console.warn('Mermaid SVG failed export sanitization');
            return;
        }
        const { width, height, svgText } = prepared;
        const img = new Image();
        img.onload = () => {
            let ratio = window.devicePixelRatio || 1;
            const rawPixels = Math.max(1, width * ratio) * Math.max(1, height * ratio);
            if (rawPixels > MAX_MERMAID_PNG_PIXELS) {
                ratio = Math.max(0.1, ratio * Math.sqrt(MAX_MERMAID_PNG_PIXELS / rawPixels));
            }
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.floor(width * ratio));
            canvas.height = Math.max(1, Math.floor(height * ratio));
            if (canvas.width * canvas.height > MAX_MERMAID_PNG_PIXELS) {
                console.warn('Mermaid PNG dimensions exceed safe pixel cap');
                return;
            }
            const ctx = canvas.getContext('2d');
            if (!ctx) {
                console.warn('Failed to get canvas context for PNG export');
                return;
            }
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            const pngDataUrl = canvas.toDataURL('image/png');
            this._saveMermaidImage(pngDataUrl, 'image/png', filename);
        };
        img.onerror = () => {
            console.warn('Failed to load SVG for PNG export, falling back to SVG download');
            this._exportMermaidSvg(pre, filename.replace(/\.png$/i, '.svg'));
        };
        const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
        img.src = svgDataUrl;
    }

    _closeMermaidExportMenu(focusToggle = false) {
        const active = this.mermaidExportMenu;
        if (!active) return;
        this.mermaidExportMenu = null;
        active.menu.hidden = true;
        active.toggle.setAttribute('aria-expanded', 'false');
        if (focusToggle && this.editor.contains(active.toggle)) active.toggle.focus({ preventScroll: true });
    }

    _openMermaidExportMenu(pre, container, toggle, menu, focusLast = false) {
        this._closeMermaidExportMenu();
        this.mermaidExportMenu = { pre, container, toggle, menu };
        menu.hidden = false;
        menu.classList.remove('opens-up');
        toggle.setAttribute('aria-expanded', 'true');
        if (typeof menu.getBoundingClientRect === 'function') {
            const bounds = menu.getBoundingClientRect();
            const anchor = toggle.getBoundingClientRect();
            if (bounds.bottom > window.innerHeight - 8 && anchor.top > bounds.height + 8) {
                menu.classList.add('opens-up');
            }
        }
        const items = menu.querySelectorAll('[role="menuitem"]');
        items[focusLast ? items.length - 1 : 0]?.focus({ preventScroll: true });
    }

    /**
     * すべてのコードブロックをハイライト
     */
    highlightCodeBlocks() {
        const prismAvailable = typeof Prism !== 'undefined';
        if (!prismAvailable) {
            console.error('Prism is not defined');
        }
        
        const codeBlocks = this.editor.querySelectorAll('pre code');
        
        codeBlocks.forEach((block) => {
            const pre = block.parentElement;
            if (pre?.classList?.contains('mdw-opaque-source')) {
                return;
            }
            
            // クラスから言語名を抽出
            const match = block.className.match(/language-([A-Za-z0-9_-]+)/);
            
            if (match) {
                const language = match[1];

                if (this._isMermaidLanguage(language)) {
                    block.textContent = this._getMermaidCode(block);
                    this.addCodeBlockControls(pre, language);
                    this._scheduleMermaidRender(pre, block, true);
                    return;
                }
                
                // 言語の文法を取得
                const normalizedLanguage = language.toLowerCase();
                const prismLanguage = prismAvailable && Object.prototype.hasOwnProperty.call(Prism.languages, language)
                    ? language
                    : (prismAvailable && Object.prototype.hasOwnProperty.call(Prism.languages, normalizedLanguage)
                        ? normalizedLanguage
                        : null);
                const grammar = prismLanguage ? Prism.languages[prismLanguage] : null;
                if (!grammar || typeof grammar !== 'object') {
                    console.warn('Grammar not found for language:', language, 'Available:', prismAvailable ? Object.keys(Prism.languages) : []);
                    this.addCodeBlockControls(pre, language);
                    this._clearMermaidPreview(pre);
                    return;
                }
                
                // プレーンテキストの内容を取得
                const code = this._getCodeBlockText(block);
                const trailingNewlines = this._getTrailingNewlineCount(code);
                if (!this._canSafelyHighlightWithPrism(code)) {
                    this.addCodeBlockControls(pre, language);
                    this._clearMermaidPreview(pre);
                    return;
                }
                
                try {
                    // コードをトークン化
                    const tokens = Prism.tokenize(code, grammar);
                    
                    // ハイライトされたHTMLを構築
                    const html = Prism.Token.stringify(Prism.util.encode(tokens), prismLanguage);
                    
                    // コードブロックの内容を更新
                    block.innerHTML = html;
                    this._ensureTrailingNewlines(block, trailingNewlines);
                    
                    // コントロールを追加
                    this.addCodeBlockControls(pre, language);
                    this._clearMermaidPreview(pre);
                } catch (error) {
                    console.error('Error highlighting code block:', error);
                    this.addCodeBlockControls(pre, language);
                    this._clearMermaidPreview(pre);
                }
            } else {
                // 言語が指定されていない
                this.addCodeBlockControls(pre, '');
                this._clearMermaidPreview(pre);
            }
        });
    }

    /**
     * 単一のコードブロックをハイライト
     * @param {HTMLElement} codeBlock - ハイライトするコードブロック
     */
    _canSafelyHighlightWithPrism(code) {
        const MAX_PRISM_HIGHLIGHT_CHARS = 100_000;
        const MAX_PRISM_HIGHLIGHT_LINE_CHARS = 4096;
        if (typeof code !== 'string' || code.length > MAX_PRISM_HIGHLIGHT_CHARS) {
            return false;
        }
        let lineStart = 0;
        while (lineStart < code.length) {
            const nextBreak = code.indexOf('\n', lineStart);
            const lineEnd = nextBreak === -1 ? code.length : nextBreak;
            if (lineEnd - lineStart > MAX_PRISM_HIGHLIGHT_LINE_CHARS) {
                return false;
            }
            lineStart = lineEnd + 1;
        }
        return true;
    }

    highlightSingleCodeBlock(codeBlock) {
        // 言語クラスがない場合はハイライトしない
        const languageMatch = codeBlock.className.match(/language-([A-Za-z0-9_-]+)/);
        if (!languageMatch) {
            return;
        }
        
        const language = languageMatch[1];

        if (this._isMermaidLanguage(language)) {
            const preBlock = codeBlock.parentElement;
            if (preBlock) {
                this._scheduleMermaidRender(preBlock, codeBlock);
            }
            return;
        }

        if (this._isMathLanguage(language) && codeBlock.parentElement) {
            this._scheduleMathRender(codeBlock.parentElement, codeBlock);
        }
        if (this._isHtmlLanguage(language) && codeBlock.parentElement) {
            this._renderHtmlPreview(codeBlock.parentElement, codeBlock);
        }

        if (typeof Prism === 'undefined') {
            return;
        }
        
        // テキスト内容に対する相対的なカーソル位置を保存
        const selection = window.getSelection();
        let savedOffset = 0;
        let hasFocus = false;
        
        if (selection && selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            // Rebuilding syntax spans invalidates native selection endpoints.
            // Leave an active selection (including one crossing this block)
            // intact; the next edit will schedule another highlighting pass.
            if (!range.collapsed && (
                codeBlock.contains(range.startContainer) ||
                codeBlock.contains(range.endContainer) ||
                (typeof range.intersectsNode === 'function' && range.intersectsNode(codeBlock))
            )) {
                return;
            }
            if (codeBlock.contains(range.startContainer)) {
                hasFocus = true;
                let offset = null;
                if (this.cursorManager) {
                    offset = this.cursorManager.getCodeBlockCursorOffset(codeBlock, range);
                }
                if (offset !== null && offset !== undefined) {
                    savedOffset = offset;
                } else {
                    // コードブロックの先頭からの文字オフセットを計算
                    const preRange = document.createRange();
                    preRange.selectNodeContents(codeBlock);
                    preRange.setEnd(range.startContainer, range.startOffset);
                    savedOffset = preRange.toString().length;
                }
            }
        }
        
        // プレーンテキストの内容を取得
        const code = this._getCodeBlockText(codeBlock);
        const trailingNewlines = this._getTrailingNewlineCount(code);
        
        // Prismを使用してコードをトークン化
        const normalizedLanguage = language.toLowerCase();
        const prismLanguage = Object.prototype.hasOwnProperty.call(Prism.languages, language)
            ? language
            : (Object.prototype.hasOwnProperty.call(Prism.languages, normalizedLanguage)
                ? normalizedLanguage
                : null);
        const grammar = prismLanguage ? Prism.languages[prismLanguage] : null;
        if (!grammar || typeof grammar !== 'object' || !this._canSafelyHighlightWithPrism(code)) {
            return;
        }

        try {
            // コードをトークン化
            const tokens = Prism.tokenize(code, grammar);
            
            // ハイライトされたHTMLを構築
            const html = Prism.Token.stringify(Prism.util.encode(tokens), prismLanguage);
            
            // コードブロックの内容を更新
            codeBlock.innerHTML = html;
            this._ensureTrailingNewlines(codeBlock, trailingNewlines);
        } catch (error) {
            console.error('Error highlighting single code block:', error);
            return;
        }
        const preBlock = codeBlock.parentElement;
        if (preBlock) {
            this._ensureCodeBlockControlsForPre(preBlock);
            if (preBlock.hasAttribute('data-mdw-front-matter')) {
                this._updateFrontMatterPreview(preBlock);
            }
        }
        
        // コードブロックにフォーカスがあった場合、カーソル位置を復元
        if (hasFocus) {
            try {
                if (this.cursorManager) {
                    this.cursorManager.setCodeBlockCursorOffset(codeBlock, selection, savedOffset);
                    return;
                }

                // 保存されたオフセットのテキストノードを見つける
                let currentOffset = 0;
                let targetNode = null;
                let targetOffset = 0;
                
                const walker = document.createTreeWalker(
                    codeBlock,
                    NodeFilter.SHOW_TEXT,
                    null
                );
                
                while (walker.nextNode()) {
                    const node = walker.currentNode;
                    const nodeLength = node.textContent.length;
                    
                    if (currentOffset + nodeLength >= savedOffset) {
                        targetNode = node;
                        targetOffset = savedOffset - currentOffset;
                        break;
                    }
                    
                    currentOffset += nodeLength;
                }
                
                // 選択範囲を復元
                if (targetNode) {
                    const newRange = document.createRange();
                    const offset = Math.min(targetOffset, targetNode.textContent.length);
                    newRange.setStart(targetNode, offset);
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }
            } catch (e) {
                console.error('Error restoring cursor:', e);
            }
        }
    }

    _isMacPlatform() {
        if (typeof navigator !== 'undefined' && typeof navigator.platform === 'string') {
            return navigator.platform.toUpperCase().indexOf('MAC') >= 0;
        }
        return !!this._isMac;
    }

    _getToolbarNavDirection(e) {
        if (!e || e.isComposing || e.shiftKey || e.metaKey || e.altKey) {
            return null;
        }
        if (!e.ctrlKey) {
            if (e.key === 'ArrowUp') return { direction: 'up', isCtrlNav: false };
            if (e.key === 'ArrowDown') return { direction: 'down', isCtrlNav: false };
            if (e.key === 'ArrowLeft') return { direction: 'left', isCtrlNav: false };
            if (e.key === 'ArrowRight') return { direction: 'right', isCtrlNav: false };
            return null;
        }
        if (!this._isMacPlatform()) {
            return null;
        }
        const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
        const code = typeof e.code === 'string' ? e.code.toLowerCase() : '';
        const keyCode = typeof e.keyCode === 'number'
            ? e.keyCode
            : (typeof e.which === 'number' ? e.which : null);
        if (key === 'p' || code === 'keyp' || keyCode === 80) return { direction: 'up', isCtrlNav: true };
        if (key === 'n' || code === 'keyn' || keyCode === 78) return { direction: 'down', isCtrlNav: true };
        if (key === 'b' || code === 'keyb' || keyCode === 66) return { direction: 'left', isCtrlNav: true };
        if (key === 'f' || code === 'keyf' || keyCode === 70) return { direction: 'right', isCtrlNav: true };
        return null;
    }

    _placeCaretAtCodeStart(pre) {
        const code = pre?.querySelector?.('code');
        const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? window.getSelection()
            : null;
        if (!code || !selection) return false;
        if (typeof this.editor.focus === 'function') {
            try {
                this.editor.focus({ preventScroll: true });
            } catch (_focusError) {
                this.editor.focus();
            }
        }
        this.editor.querySelectorAll('.code-block-language.nav-selected').forEach(label => {
            label.classList.remove('nav-selected');
        });
        if (this.cursorManager && typeof this.cursorManager.setCodeBlockCursorOffset === 'function' &&
            this.cursorManager.setCodeBlockCursorOffset(code, selection, 0)) {
            return true;
        }
        const showText = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
        const firstText = typeof document !== 'undefined' && typeof document.createTreeWalker === 'function'
            ? document.createTreeWalker(code, showText, null).nextNode()
            : null;
        const range = document.createRange();
        range.setStart(firstText || code, 0);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    _selectLanguageLabelForToolbar(langLabel) {
        const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? window.getSelection()
            : null;
        if (!langLabel || !selection) return false;
        if (typeof this.editor.focus === 'function') {
            try {
                this.editor.focus({ preventScroll: true });
            } catch (_focusError) {
                this.editor.focus();
            }
        }
        const range = document.createRange();
        range.selectNode(langLabel);
        selection.removeAllRanges();
        selection.addRange(range);
        langLabel.classList.add('nav-selected');
        return true;
    }

    _navigateToolbarAction(pre, toolbar, button, direction) {
        if (!pre || !toolbar || !button) return null;
        const langLabel = toolbar.querySelector('.code-block-language');
        const actionGroup = toolbar.querySelector('.code-block-actions');
        const isFrontMatter = pre.hasAttribute('data-mdw-front-matter');
        const menu = button.closest?.('[role="menu"]');

        if (menu && !menu.hidden) {
            if (direction === 'up' || direction === 'down') {
                const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
                if (!items.length) return 'handled';
                const index = items.indexOf(document.activeElement);
                const base = index < 0 ? 0 : index;
                const next = (base + (direction === 'down' ? 1 : -1) + items.length) % items.length;
                items[next].focus({ preventScroll: true });
                return 'handled';
            }
            if (direction === 'left' || direction === 'right') {
                const toggle = this.mermaidExportMenu?.toggle || toolbar.querySelector('.code-block-download-btn');
                this._closeMermaidExportMenu(false);
                if (!toggle || !actionGroup) return 'handled';
                return this._navigateToolbarAction(pre, toolbar, toggle, direction);
            }
            return null;
        }

        if (direction === 'up' || direction === 'down') {
            if (this.mermaidExportMenu?.pre === pre) {
                this._closeMermaidExportMenu(false);
            }
            if (isFrontMatter) {
                if (direction === 'down') {
                    if (this._isFrontMatterCollapsed(pre)) {
                        this.moveBelowCollapsedFrontMatter?.(pre);
                    } else {
                        this._placeCaretAtCodeStart(pre);
                    }
                }
                return 'handled';
            }
            if (langLabel && this._selectLanguageLabelForToolbar(langLabel)) {
                return 'vertical';
            }
            return null;
        }

        if (direction === 'left' || direction === 'right') {
            if (isFrontMatter) {
                const buttons = Array.from(toolbar.querySelectorAll('button:not([role="menuitem"])'))
                    .filter(action => !action.disabled);
                const index = buttons.indexOf(button);
                if (index < 0) return null;
                if (direction === 'left') {
                    if (index > 0) {
                        this.focusCodeBlockAction(pre, buttons[index - 1]);
                    }
                    return 'handled';
                }
                if (index < buttons.length - 1) {
                    this.focusCodeBlockAction(pre, buttons[index + 1]);
                    return 'handled';
                }
                if (this._isFrontMatterCollapsed(pre)) {
                    this.moveBelowCollapsedFrontMatter?.(pre);
                } else {
                    this._placeCaretAtCodeStart(pre);
                }
                return 'handled';
            }
            if (!actionGroup) return null;
            const buttons = Array.from(actionGroup.querySelectorAll('button:not([role="menuitem"])'))
                .filter(action => !action.disabled);
            const index = buttons.indexOf(button);
            if (index < 0) return null;
            if (direction === 'left' && index === 0) {
                this._selectLanguageLabelForToolbar(langLabel);
                return 'handled';
            }
            const next = buttons[index + (direction === 'right' ? 1 : -1)];
            if (next) {
                this.focusCodeBlockAction(pre, next);
            }
            return 'handled';
        }

        return null;
    }

    handleCursorMove(direction) {
        if (!this.editor || typeof document === 'undefined') return null;
        const active = document.activeElement;
        if (!active || !this.editor.contains(active)) return null;
        const toolbar = active.closest?.('.code-block-toolbar');
        if (!toolbar) return null;
        const pre = toolbar.closest?.('pre');
        if (!pre) return null;

        const button = active.closest?.('button');
        if (button) {
            return this._navigateToolbarAction(pre, toolbar, button, direction);
        }

        const langLabel = active.closest?.('.code-block-language');
        if (langLabel && langLabel.classList.contains('editing')) {
            return langLabel.__handleCursorMove?.(direction) || 'handled';
        }
        if (langLabel && !langLabel.classList.contains('editing') && !pre.hasAttribute('data-mdw-front-matter')) {
            if (direction === 'right') {
                if (this.focusCodeBlockAction(pre)) return 'handled';
            }
            if (direction === 'up' || direction === 'down' || direction === 'left') {
                if (this._selectLanguageLabelForToolbar(langLabel)) {
                    return direction === 'left' ? 'bubble' : 'vertical';
                }
            }
        }
        return null;
    }

    focusCodeBlockAction(pre, button = pre?.querySelector('.code-block-actions button')) {
        if (!button || button.disabled || !this.editor.contains(button)) return false;
        button.focus({ preventScroll: true });
        // Buttons use DOM focus, never an editable selection behind the toolbar.
        window.getSelection()?.removeAllRanges();
        this.editor.querySelectorAll('.code-block-language.nav-selected').forEach(label => {
            label.classList.remove('nav-selected');
        });
        return true;
    }

    focusFrontMatterToggle(pre) {
        const toggle = pre?.querySelector('.front-matter-toggle');
        return toggle ? this.focusCodeBlockAction(pre, toggle) : this.focusCodeBlockAction(pre);
    }

    _isFrontMatterCollapsed(pre) {
        return pre?.getAttribute('data-front-matter-collapsed') === 'true';
    }

    _getDefaultFrontMatterCollapsed() {
        return typeof this.getFrontMatterCollapsedByDefault === 'function'
            ? this.getFrontMatterCollapsedByDefault() !== false
            : true;
    }

    _updateFrontMatterPreview(pre) {
        if (!pre) return;
        const preview = pre.querySelector('.front-matter-preview');
        if (!preview) return;
        const format = pre.getAttribute('data-mdw-front-matter') === 'toml' ? 'toml' : 'yaml';
        const code = pre.querySelector('code');
        const text = code
            ? (typeof this._getCodeBlockText === 'function' ? this._getCodeBlockText(code) : (code.textContent || ''))
            : '';
        const summary = formatFrontMatterPreviewSummary(text, format);
        preview.textContent = summary;
        if (summary) {
            preview.setAttribute('title', summary);
        } else {
            preview.removeAttribute('title');
        }
    }

    setFrontMatterCollapsed(pre, collapsed) {
        if (!pre || !pre.hasAttribute('data-mdw-front-matter')) return false;
        const isCollapsed = !!collapsed;
        pre.setAttribute('data-front-matter-collapsed', isCollapsed ? 'true' : 'false');
        const toggle = pre.querySelector('.front-matter-toggle');
        if (toggle) {
            toggle.setAttribute('aria-expanded', String(!isCollapsed));
            toggle.title = isCollapsed ? 'Expand Front Matter' : 'Collapse Front Matter';
            const chevron = toggle.querySelector('.front-matter-chevron');
            if (chevron) {
                chevron.classList.toggle('md-icon--chevron--right', isCollapsed);
                chevron.classList.toggle('md-icon--chevron--down', !isCollapsed);
            }
        }
        this._updateFrontMatterPreview(pre);
        return true;
    }

    applyFrontMatterCollapsedDefault(collapsed) {
        if (!this.editor) return;
        const shouldCollapse = !!collapsed;
        const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? window.getSelection()
            : null;
        const activeRange = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        this.editor.querySelectorAll('pre[data-mdw-front-matter]').forEach(pre => {
            if (shouldCollapse && activeRange) {
                const code = pre.querySelector('code');
                if (code && (code.contains(activeRange.startContainer) || code.contains(activeRange.endContainer))) {
                    return;
                }
            }
            this.setFrontMatterCollapsed(pre, shouldCollapse);
        });
    }

    /**
     * コードブロックに言語ラベルとコピーボタンを追加
     * @param {HTMLElement} pre - pre要素
     * @param {string} language - 言語名
     */
    addCodeBlockControls(pre, language) {
        const frontMatterFormat = pre.getAttribute('data-mdw-front-matter');
        const isFrontMatter = frontMatterFormat === 'yaml' || frontMatterFormat === 'toml';
        const isMermaid = !isFrontMatter && this._isMermaidLanguage(language);
        const isMath = !isFrontMatter && this._isMathLanguage(language);
        const isHtml = !isFrontMatter && this._isHtmlLanguage(language);
        if (this.mermaidExportMenu?.pre === pre) this._closeMermaidExportMenu();

        // 既存のコントロールを削除（重複ツールバーも含めてすべて除去）
        const existingToolbars = Array.from(pre.querySelectorAll('.code-block-toolbar'));
        let focusedActionSelector = null;
        for (const existingToolbar of existingToolbars) {
            if (!focusedActionSelector) {
                const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
                if (activeElement && existingToolbar.contains(activeElement)) {
                    const focusedButton = activeElement.closest?.('button');
                    if (focusedButton) {
                        for (const cls of ['front-matter-toggle', 'code-block-preview-toggle', 'code-block-copy-btn', 'code-block-download-btn', 'code-block-expand-btn']) {
                            if (focusedButton.classList?.contains(cls)) {
                                focusedActionSelector = `.${cls}`;
                                break;
                            }
                        }
                    }
                }
            }
            const parent = existingToolbar.parentNode;
            if (parent) {
                parent.removeChild(existingToolbar);
            }
        }

        if (!isMermaid) {
            pre.removeAttribute('data-mermaid-view');
            this._clearMermaidPreview(pre);
        }
        if (!isMath) {
            this.transientMathSources.delete(pre);
            pre.removeAttribute('data-math-view');
            this._clearMathPreview(pre);
        }
        if (!isHtml) {
            pre.removeAttribute('data-html-view');
            this._clearHtmlPreview(pre);
        }
        if (!isFrontMatter) {
            pre.removeAttribute('data-front-matter-collapsed');
        }

        // ツールバーを作成
        const toolbar = document.createElement('div');
        toolbar.className = isMermaid
            ? 'code-block-toolbar mermaid-toolbar'
            : (isFrontMatter ? 'code-block-toolbar front-matter-toolbar' : 'code-block-toolbar');
        toolbar.contentEditable = 'false';
        toolbar.setAttribute('data-exclude-from-markdown', 'true');
        
        // 言語ラベルを追加（常に作成、空でも）
        const langLabel = document.createElement('span');
        langLabel.className = 'code-block-language';
        if (isFrontMatter) {
            langLabel.textContent = 'Front Matter';
            const formatSuffix = document.createElement('span');
            formatSuffix.className = 'front-matter-format';
            formatSuffix.textContent = frontMatterFormat === 'toml' ? ' (TOML)' : ' (YAML)';
            langLabel.appendChild(formatSuffix);
            langLabel.setAttribute('data-front-matter-label', 'true');
            langLabel.addEventListener('mousedown', (e) => {
                e.preventDefault();
            });
        } else {
            langLabel.textContent = language || 'plaintext';
            langLabel.title = 'Click to change language';
            langLabel.tabIndex = 0;
        }
        
        // サジェストドロップダウンを作成
        const suggestionBox = document.createElement('div');
        suggestionBox.className = 'language-suggestions';
        suggestionBox.style.display = 'none';
        toolbar.appendChild(suggestionBox);
        
        let selectedIndex = -1;
        let languageSuggestionKeyboardNavigationActive = false;
        let languageSuggestionPointerHoverActive = false;
        let handleInput, handleBeforeInput, handleKeydown, handleBlur, stopEditingInputEvent, finishEditing;

        const setLanguageSuggestionKeyboardNavigationActive = (active) => {
            languageSuggestionKeyboardNavigationActive = !!active;
            suggestionBox.classList.toggle('keyboard-nav-active', languageSuggestionKeyboardNavigationActive);
        };

        const setLanguageSuggestionPointerHoverActive = (active) => {
            languageSuggestionPointerHoverActive = !!active;
            suggestionBox.classList.toggle('pointer-hover-active', languageSuggestionPointerHoverActive);
        };
        
        // サジェストを表示する関数
        const showSuggestions = (filter) => {
            const filtered = this.SUPPORTED_LANGUAGES.filter(lang =>
                lang.toLowerCase().includes(filter.toLowerCase())
            );
            
            if (filtered.length === 0) {
                suggestionBox.style.display = 'none';
                selectedIndex = -1;
                setLanguageSuggestionKeyboardNavigationActive(false);
                setLanguageSuggestionPointerHoverActive(false);
                return;
            }
            
            suggestionBox.innerHTML = '';
            selectedIndex = 0;
            setLanguageSuggestionKeyboardNavigationActive(false);
            setLanguageSuggestionPointerHoverActive(false);
            
            filtered.forEach((lang, index) => {
                const item = document.createElement('div');
                item.className = 'language-suggestion-item';
                if (index === 0) {
                    item.classList.add('selected');
                }
                item.textContent = lang;
                
                item.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    e.stopPropagation();

                    if (editingInput && typeof finishEditing === 'function') {
                        setEditingInputValue(lang);
                        finishEditing(true);
                        return;
                    }

                    hideSuggestions();
                    langLabel.textContent = lang;
                    this.updateCodeBlockLanguage(pre, lang);
                });
                
                item.addEventListener('mousemove', () => {
                    setLanguageSuggestionPointerHoverActive(true);
                    setLanguageSuggestionKeyboardNavigationActive(false);
                    suggestionBox.querySelectorAll('.language-suggestion-item').forEach(el => {
                        el.classList.remove('selected');
                    });
                    item.classList.add('selected');
                    selectedIndex = index;
                });
                
                suggestionBox.appendChild(item);
            });
            
            suggestionBox.style.display = 'block';
        };
        
        // サジェストを非表示にする関数
        const hideSuggestions = () => {
            suggestionBox.style.display = 'none';
            selectedIndex = -1;
            setLanguageSuggestionKeyboardNavigationActive(false);
            setLanguageSuggestionPointerHoverActive(false);
        };

        const isPlainTextEditKey = (e) => {
            return !!(
                e &&
                !e.isComposing &&
                typeof e.key === 'string' &&
                e.key.length === 1 &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey
            );
        };

        let editingInput = null;
        let editingOriginalLanguage = '';
        let isFinishingLanguageEdit = false;

        const normalizeLanguageText = (value) => {
            const normalized = String(value || '').trim().toLowerCase();
            return normalized || 'plaintext';
        };

        const setEditingInputValue = (value, { select = false } = {}) => {
            if (!editingInput) {
                return false;
            }
            editingInput.value = String(value || '');
            if (select) {
                editingInput.select();
            } else {
                const end = editingInput.value.length;
                editingInput.setSelectionRange(end, end);
            }
            showSuggestions(editingInput.value.trim());
            return true;
        };
        
        // 言語ラベルをクリックで編集可能にする
        const beginEditing = (e) => {
            if (langLabel.classList.contains('editing')) {
                return editingInput;
            }

            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }

            const currentLang = langLabel.textContent || 'plaintext';
            editingOriginalLanguage = currentLang;
            isFinishingLanguageEdit = false;
            langLabel.classList.add('editing');
            langLabel.textContent = '';

            editingInput = document.createElement('input');
            editingInput.className = 'code-block-language-input';
            editingInput.type = 'text';
            editingInput.value = currentLang;
            editingInput.spellcheck = false;
            editingInput.autocomplete = 'off';
            editingInput.setAttribute('aria-label', 'Code block language');
            langLabel.appendChild(editingInput);

            // 最初にすべてのサジェストを表示
            showSuggestions('');

            // 入力を処理してサジェストをフィルタ
            stopEditingInputEvent = (event) => {
                if (event && typeof event.stopPropagation === 'function') {
                    event.stopPropagation();
                }
            };

            handleBeforeInput = (event) => {
                stopEditingInputEvent(event);
            };

            handleInput = (event) => {
                stopEditingInputEvent(event);
                const text = editingInput ? editingInput.value.trim() : '';
                showSuggestions(text);
            };

            const moveCursorToCodeStart = () => {
                this._placeCaretAtCodeStart(pre);
            };

            // ブラー（編集終了）を処理
            finishEditing = (commit = true, restoreFocus = true) => {
                if (isFinishingLanguageEdit) {
                    return;
                }
                isFinishingLanguageEdit = true;

                const rawValue = editingInput ? editingInput.value : editingOriginalLanguage;
                const newLang = commit ? normalizeLanguageText(rawValue) : normalizeLanguageText(editingOriginalLanguage);

                if (editingInput) {
                    editingInput.removeEventListener('beforeinput', handleBeforeInput);
                    editingInput.removeEventListener('input', handleInput);
                    editingInput.removeEventListener('keydown', handleKeydown);
                    editingInput.removeEventListener('keyup', stopEditingInputEvent);
                    editingInput.removeEventListener('keypress', stopEditingInputEvent);
                    editingInput.removeEventListener('compositionstart', stopEditingInputEvent);
                    editingInput.removeEventListener('compositionupdate', stopEditingInputEvent);
                    editingInput.removeEventListener('compositionend', stopEditingInputEvent);
                    editingInput.removeEventListener('blur', handleBlur);
                }

                editingInput = null;
                delete langLabel.__handleCursorMove;
                delete langLabel.__handleHistory;
                langLabel.classList.remove('editing');
                hideSuggestions();
                langLabel.textContent = newLang;

                // 言語が変更された場合は更新
                if (commit && newLang !== normalizeLanguageText(editingOriginalLanguage)) {
                    this.updateCodeBlockLanguage(pre, newLang);
                }
                if (restoreFocus) {
                    moveCursorToCodeStart();
                }
            };

            const moveLanguageSuggestion = (delta) => {
                const suggestions = suggestionBox.querySelectorAll('.language-suggestion-item');
                if (!suggestions.length) return;
                setLanguageSuggestionKeyboardNavigationActive(true);
                selectedIndex = (selectedIndex + delta + suggestions.length) % suggestions.length;
                suggestions.forEach((item, idx) => {
                    item.classList.toggle('selected', idx === selectedIndex);
                });
                suggestions[selectedIndex].scrollIntoView?.({ block: 'nearest' });
            };

            const moveEditingInputCaret = (delta) => {
                if (!editingInput || typeof editingInput.setSelectionRange !== 'function') return;
                const valueLength = editingInput.value.length;
                const start = editingInput.selectionStart ?? 0;
                const end = editingInput.selectionEnd ?? start;
                const next = delta > 0
                    ? Math.min(valueLength, (start !== end ? end : end + 1))
                    : Math.max(0, (start !== end ? start : start - 1));
                editingInput.setSelectionRange(next, next);
            };

            // Undo restores a changed language, and otherwise goes to the document.
            langLabel.__handleHistory = (direction) => {
                const isChanged = editingInput.value !== currentLang;
                if (!isChanged || direction === 'undo') {
                    finishEditing(false, isChanged);
                }
                return isChanged;
            };

            langLabel.__handleCursorMove = (direction) => {
                if (direction === 'up' || direction === 'down') {
                    moveLanguageSuggestion(direction === 'down' ? 1 : -1);
                } else if (direction === 'right') {
                    moveEditingInputCaret(1);
                } else if (direction === 'left') {
                    moveEditingInputCaret(-1);
                }
                return 'handled';
            };

            // EnterとEscapeキーを処理
            handleKeydown = (e) => {
                const suggestions = suggestionBox.querySelectorAll('.language-suggestion-item');
                const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
                const isMacCtrlNav = this._isMacPlatform() && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;

                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.stopPropagation();
                    moveLanguageSuggestion(1);
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    e.stopPropagation();
                    moveLanguageSuggestion(-1);
                } else if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    const delta = e.shiftKey ? -1 : 1;
                    moveLanguageSuggestion(delta);
                } else if (isMacCtrlNav && (key === 'n' || key === 'p')) {
                    const dir = key === 'n' ? 'down' : 'up';
                    e.preventDefault();
                    e.stopPropagation();
                    if (this.shouldSuppressKeydownNav?.(dir)) return;
                    moveLanguageSuggestion(dir === 'down' ? 1 : -1);
                    this.recordCtrlNavHandled?.(dir, false);
                } else if (isMacCtrlNav && (key === 'f' || key === 'b')) {
                    const dir = key === 'f' ? 'right' : 'left';
                    e.preventDefault();
                    e.stopPropagation();
                    if (this.shouldSuppressKeydownNav?.(dir)) return;
                    moveEditingInputCaret(dir === 'right' ? 1 : -1);
                    this.recordCtrlNavHandled?.(dir, false);
                } else if (
                    isPlainTextEditKey(e) ||
                    e.key === 'Backspace' ||
                    e.key === 'Delete' ||
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    e.key === 'Home' ||
                    e.key === 'End'
                ) {
                    e.stopPropagation();
                } else if (isMacCtrlNav && key === 'h') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (editingInput) {
                        const start = editingInput.selectionStart || 0;
                        const end = editingInput.selectionEnd || start;
                        if (start !== end) {
                            editingInput.setRangeText('', start, end, 'start');
                        } else if (start > 0) {
                            editingInput.setRangeText('', start - 1, start, 'start');
                        }
                        handleInput();
                    }
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (selectedIndex >= 0 && suggestions[selectedIndex]) {
                        const selectedLang = suggestions[selectedIndex].textContent;
                        setEditingInputValue(selectedLang);
                        finishEditing(true);
                    } else {
                        finishEditing(true);
                    }
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    finishEditing(false);
                }
            };

            handleBlur = () => finishEditing(true, false);

            editingInput.addEventListener('beforeinput', handleBeforeInput);
            editingInput.addEventListener('input', handleInput);
            editingInput.addEventListener('keydown', handleKeydown);
            editingInput.addEventListener('keyup', stopEditingInputEvent);
            editingInput.addEventListener('keypress', stopEditingInputEvent);
            editingInput.addEventListener('compositionstart', stopEditingInputEvent);
            editingInput.addEventListener('compositionupdate', stopEditingInputEvent);
            editingInput.addEventListener('compositionend', stopEditingInputEvent);
            editingInput.addEventListener('blur', handleBlur, { once: true });
            editingInput.focus();
            editingInput.select();
            return editingInput;
        };

        if (!isFrontMatter) {
            langLabel.__startEditing = beginEditing;
            langLabel.__setEditingText = (text) => setEditingInputValue(text);
        }

        langLabel.addEventListener('keydown', (e) => {
            if (langLabel.classList.contains('editing')) {
                return;
            }

            const nav = this._getToolbarNavDirection(e);
            if (nav) {
                if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                if (nav.direction === 'right' && this.focusCodeBlockAction(pre)) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (nav.isCtrlNav) this.recordCtrlNavHandled?.('right', false);
                    return;
                }
                if ((nav.direction === 'up' || nav.direction === 'down' || nav.direction === 'left') &&
                    !isFrontMatter && this._selectLanguageLabelForToolbar(langLabel)) {
                    // Restore editor focus + label selection and let the editor handle navigation.
                    return;
                }
            }

            if (isFrontMatter) {
                return;
            }

            if (isPlainTextEditKey(e)) {
                e.preventDefault();
                e.stopPropagation();
                beginEditing(e);
                setEditingInputValue(e.key);
                return;
            }

            if (e.key === 'Backspace' || e.key === 'Delete') {
                e.preventDefault();
                e.stopPropagation();
                beginEditing(e);
                setEditingInputValue('');
            }
        });

        langLabel.addEventListener('click', (e) => {
            if (isFrontMatter) {
                return;
            }
            beginEditing(e);
        });
        
        if (isFrontMatter) {
            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'front-matter-toggle';
            const chevron = document.createElement('span');
            chevron.className = 'md-icon front-matter-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            const preview = document.createElement('span');
            preview.className = 'front-matter-preview';
            preview.setAttribute('aria-hidden', 'true');
            toggleBtn.appendChild(chevron);
            toggleBtn.appendChild(langLabel);
            toggleBtn.appendChild(preview);
            toggleBtn.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            toggleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.setFrontMatterCollapsed(pre, !this._isFrontMatterCollapsed(pre));
                this.focusCodeBlockAction(pre, toggleBtn);
            });
            toolbar.appendChild(toggleBtn);
        } else {
            toolbar.appendChild(langLabel);
        }

        const actionGroup = document.createElement('div');
        actionGroup.className = 'code-block-actions';

        if (isMermaid || isMath || isHtml) {
            const viewToggle = document.createElement('div');
            viewToggle.className = 'code-block-view-toggle';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'code-block-preview-toggle';
            button.setAttribute('role', 'switch');
            button.setAttribute('aria-label', 'Preview');
            button.title = 'Toggle preview';
            button.innerHTML = '<span class="code-block-preview-label">Preview</span>' +
                '<span class="code-block-preview-track" aria-hidden="true"><span class="code-block-preview-thumb"></span></span>';
            button.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            button.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const code = pre.querySelector('code');
                const showingPreview = isMermaid
                    ? this._getMermaidView(pre) === 'diagram'
                    : isMath ? this._getMathView(pre) === 'preview' : this._getHtmlView(pre) === 'preview';
                if (isMath) this.transientMathSources.delete(pre);
                this.focusCodeBlockAction(pre, button);
                if (isMermaid) {
                    this._setMermaidView(pre, showingPreview ? 'code' : 'diagram');
                    if (!showingPreview && code) this._scheduleMermaidRender(pre, code, true);
                } else if (isMath) {
                    this._setMathView(pre, showingPreview ? 'code' : 'preview');
                    if (!showingPreview && code) this._scheduleMathRender(pre, code, true);
                } else {
                    this._setHtmlView(pre, showingPreview ? 'code' : 'preview');
                    if (!showingPreview && code) this._renderHtmlPreview(pre, code);
                }
            });
            viewToggle.appendChild(button);
            actionGroup.appendChild(viewToggle);
        }

        // コピーボタンを追加
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'code-block-copy-btn code-block-icon-btn';
        copyBtn.title = 'Copy code to clipboard';
        this._setCopyButtonLabel(copyBtn, 'Copy');
        let copyButtonResetTimer = null;
        const resetCopyButtonState = () => {
            this._resetCopyButtonState(copyBtn);
        };
        const setCopyButtonLabel = (label, resetDelayMs = 0) => {
            this._setCopyButtonLabel(copyBtn, label);
            copyBtn.setAttribute('data-copy-state', resetDelayMs > 0
                ? (label === 'Copied!' ? 'success' : label === 'Failed' ? 'error' : 'idle')
                : (label === 'Copying...' ? 'busy' : 'idle'));
            if (copyButtonResetTimer) {
                clearTimeout(copyButtonResetTimer);
                copyButtonResetTimer = null;
            }
            copyBtn.removeAttribute('data-copy-reset-at');
            if (resetDelayMs > 0) {
                const resetAt = Date.now() + resetDelayMs;
                copyBtn.setAttribute('data-copy-reset-at', String(resetAt));
                this._ensureCopyButtonStateReconciler();
                copyButtonResetTimer = setTimeout(() => {
                    const currentResetAt = Number(copyBtn.getAttribute('data-copy-reset-at') || 0);
                    if (currentResetAt === resetAt) {
                        resetCopyButtonState();
                    }
                }, resetDelayMs);
            }
        };
        copyBtn.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });
        copyBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            
            const code = pre.querySelector('code');
            if (!code) {
                return;
            }

            const wasFocused = typeof document !== 'undefined' && document.activeElement === copyBtn;
            try {
                setCopyButtonLabel('Copying...');
                await this._writeTextToClipboard(this._getCodeBlockText(code));
                setCopyButtonLabel('Copied!', 2000);
            } catch (error) {
                console.error('Failed to copy:', error);
                setCopyButtonLabel('Failed', 2000);
            } finally {
                if (wasFocused && this.editor.contains(copyBtn) &&
                    (!document.activeElement || document.activeElement === document.body)) {
                    this.focusCodeBlockAction(pre, copyBtn);
                }
            }
        });
        actionGroup.appendChild(copyBtn);

        if (isMermaid) {
            const download = document.createElement('div');
            download.className = 'code-block-download';
            const downloadBtn = document.createElement('button');
            downloadBtn.type = 'button';
            downloadBtn.className = 'code-block-download-btn code-block-icon-btn';
            downloadBtn.innerHTML = codeBlockToolbarIcon('download');
            downloadBtn.title = 'Download diagram';
            downloadBtn.setAttribute('aria-label', 'Download diagram');
            downloadBtn.setAttribute('aria-haspopup', 'menu');
            downloadBtn.setAttribute('aria-expanded', 'false');

            const menu = document.createElement('div');
            menu.className = 'code-block-export-menu';
            menu.id = `mermaid-download-${++this.mermaidControlIdCounter}`;
            menu.setAttribute('role', 'menu');
            menu.setAttribute('aria-label', 'Download diagram as');
            menu.hidden = true;
            downloadBtn.setAttribute('aria-controls', menu.id);
            ['png', 'svg'].forEach(format => {
                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'code-block-export-btn';
                item.setAttribute('role', 'menuitem');
                item.setAttribute('data-format', format);
                item.tabIndex = -1;
                const label = document.createElement('span');
                label.textContent = format.toUpperCase();
                const description = document.createElement('span');
                description.className = 'code-block-export-description';
                description.textContent = format === 'png' ? 'Image' : 'Vector';
                item.appendChild(label);
                item.appendChild(description);
                item.title = `Save Mermaid diagram as ${format.toUpperCase()}`;
                item.addEventListener('mousedown', event => event.preventDefault());
                item.addEventListener('click', event => {
                    event.preventDefault();
                    event.stopPropagation();
                    this._closeMermaidExportMenu(true);
                    if (format === 'png') this._exportMermaidPng(pre, 'mermaid-diagram.png');
                    else this._exportMermaidSvg(pre, 'mermaid-diagram.svg');
                });
                menu.appendChild(item);
            });
            downloadBtn.addEventListener('mousedown', event => {
                event.preventDefault();
                event.stopPropagation();
            });
            downloadBtn.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                if (this.mermaidExportMenu?.toggle === downloadBtn) this._closeMermaidExportMenu(true);
                else this._openMermaidExportMenu(pre, download, downloadBtn, menu);
            });
            download.addEventListener('keydown', event => {
                if (event.key === 'Escape' && this.mermaidExportMenu?.toggle === downloadBtn) {
                    event.preventDefault();
                    event.stopPropagation();
                    this._closeMermaidExportMenu(true);
                } else if (!menu.hidden && menu.contains(event.target)) {
                    const nav = this._getToolbarNavDirection(event);
                    const isMenuMove = ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
                        (nav && (nav.direction === 'up' || nav.direction === 'down'));
                    if (isMenuMove) {
                        event.preventDefault();
                        event.stopPropagation();
                        if (nav?.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) {
                            return;
                        }
                        const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
                        const index = items.indexOf(document.activeElement);
                        const base = index < 0 ? 0 : index;
                        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
                            (base + ((event.key === 'ArrowDown' || nav?.direction === 'down') ? 1 : -1) + items.length) % items.length;
                        items[next].focus({ preventScroll: true });
                        if (nav?.isCtrlNav) {
                            this.recordCtrlNavHandled?.(nav.direction, false);
                        }
                    }
                }
            });
            download.appendChild(downloadBtn);
            download.appendChild(menu);
            actionGroup.appendChild(download);

            const expandBtn = document.createElement('button');
            expandBtn.type = 'button';
            expandBtn.className = 'code-block-expand-btn code-block-icon-btn';
            expandBtn.innerHTML = codeBlockToolbarIcon('expand');
            expandBtn.title = 'Expand diagram (zoom and pan)';
            expandBtn.setAttribute('aria-label', 'Expand diagram');
            expandBtn.setAttribute('aria-haspopup', 'dialog');
            expandBtn.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            actionGroup.appendChild(expandBtn);
        }

        toolbar.appendChild(actionGroup);

        toolbar.addEventListener('keydown', (e) => {
            const button = e.target.closest?.('button') ||
                (typeof document !== 'undefined' && toolbar.contains(document.activeElement)
                    ? document.activeElement.closest?.('button')
                    : null);
            if (!button) return;

            if (isFrontMatter && button.classList.contains('front-matter-toggle') && !e.isComposing &&
                !e.metaKey && !e.altKey && !e.shiftKey) {
                const isCtrlH = typeof navigator !== 'undefined' &&
                    /mac/i.test(navigator.platform || '') &&
                    e.ctrlKey && e.key.toLowerCase() === 'h';
                const isDeleteKey = !e.ctrlKey && (e.key === 'Backspace' || e.key === 'Delete');
                if (isDeleteKey || isCtrlH) {
                    e.preventDefault();
                    e.stopPropagation();
                    this.deleteFrontMatterBlock?.(pre);
                    return;
                }
            }

            if (e.key === 'Escape' && !e.isComposing && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
                !button.closest('[role="menu"]')) {
                e.preventDefault();
                e.stopPropagation();
                if (isFrontMatter) {
                    if (this._isFrontMatterCollapsed(pre)) {
                        this.moveBelowCollapsedFrontMatter?.(pre);
                    } else {
                        this._placeCaretAtCodeStart(pre);
                    }
                } else {
                    this._selectLanguageLabelForToolbar(langLabel);
                }
                return;
            }

            const nav = this._getToolbarNavDirection(e);
            if (nav) {
                if (nav.isCtrlNav && this.shouldSuppressKeydownNav?.(nav.direction)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                const result = this._navigateToolbarAction(pre, toolbar, button, nav.direction);
                if (result === 'vertical') {
                    // Continue through the editor's existing vertical navigation,
                    // which also restores caret focus and reveals its destination.
                    return;
                }
                if (result === 'handled') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (nav.isCtrlNav) {
                        this.recordCtrlNavHandled?.(nav.direction, false);
                    }
                    return;
                }
            }

            // Preserve native Enter/Space activation and Tab focus movement,
            // while keeping toolbar keys out of the editor's text handlers.
            e.stopPropagation();
        });
        
        // ツールバーをpreの先頭に挿入
        pre.insertBefore(toolbar, pre.firstChild);

        if (isMermaid) {
            this._setMermaidView(pre, this._getMermaidView(pre));
            const code = pre.querySelector('code');
            if (code) {
                this._scheduleMermaidRender(pre, code, true);
            }
        }

        if (isMath) {
            this._setMathView(pre, this._getMathView(pre));
            const code = pre.querySelector('code');
            if (code) {
                this._scheduleMathRender(pre, code, true);
            }
        }
        if (isFrontMatter) {
            const initialCollapsed = pre.hasAttribute('data-front-matter-collapsed')
                ? pre.getAttribute('data-front-matter-collapsed') === 'true'
                : this._getDefaultFrontMatterCollapsed();
            this.setFrontMatterCollapsed(pre, initialCollapsed);
        }
        if (isHtml) {
            this._setHtmlView(pre, this._getHtmlView(pre));
            const code = pre.querySelector('code');
            if (code) this._renderHtmlPreview(pre, code);
        }

        if (focusedActionSelector) {
            const replacement = toolbar.querySelector(focusedActionSelector);
            if (replacement) {
                this.focusCodeBlockAction(pre, replacement);
            }
        }
    }

    /**
     * コードブロックの言語を更新して再ハイライト
     * @param {HTMLElement} pre - pre要素
     * @param {string} newLang - 新しい言語名
     */
    updateCodeBlockLanguage(pre, newLang) {
        const code = pre.querySelector('code');
        if (!code) return;

        const previousLang = this._getCodeBlockLanguage(code);
        const normalizedNext = String(newLang || '').trim().toLowerCase() || 'plaintext';
        const normalizedPrev = String(previousLang || '').trim().toLowerCase() || 'plaintext';
        if (normalizedNext !== normalizedPrev) {
            this.beforeChange?.();
        }

        const isMermaid = this._isMermaidLanguage(newLang);
        const isMath = this._isMathLanguage(newLang);
        if (isMermaid && !this._isMermaidLanguage(this._getCodeBlockLanguage(code))) {
            // Choosing Mermaid while editing should leave the source ready to edit.
            this._setMermaidView(pre, 'code');
        }
        if (isMath && !this._isMathLanguage(this._getCodeBlockLanguage(code))) {
            this._setMathView(pre, 'code');
        }
        
        // Prism annotates PRE as well as CODE. Clear both so switching to
        // plaintext or Mermaid cannot retain the previous syntax theme.
        [pre, code].forEach(element => {
            const oldClasses = Array.from(element.classList).filter(cls => cls.startsWith('language-'));
            oldClasses.forEach(cls => element.classList.remove(cls));
        });
        
        // 新しい言語クラスを追加
        if (newLang && newLang !== 'plaintext') {
            code.className = `language-${newLang}`;
        } else {
            code.className = '';
        }
        
        // Always clear stale Prism token spans even when switching to plaintext or mermaid.
        const codeText = this._getCodeBlockText(code);
        const trailingNewlines = this._getTrailingNewlineCount(codeText);
        code.textContent = codeText;
        if (typeof Prism !== 'undefined' && newLang && newLang !== 'plaintext' && !isMermaid && !isMath && this._canSafelyHighlightWithPrism(codeText)) {
            const normalizedLanguage = String(newLang).trim().toLowerCase();
            const languages = Prism.languages;
            const prismLanguage = languages && Object.prototype.hasOwnProperty.call(languages, newLang)
                ? newLang
                : (languages && Object.prototype.hasOwnProperty.call(languages, normalizedLanguage)
                    ? normalizedLanguage
                    : null);
            const grammar = prismLanguage ? languages[prismLanguage] : null;
            if (grammar && typeof grammar === 'object' && typeof Prism.tokenize === 'function') {
                try {
                    const tokens = Prism.tokenize(codeText, grammar);
                    code.innerHTML = Prism.Token.stringify(Prism.util.encode(tokens), prismLanguage);
                    pre.classList.add(`language-${prismLanguage}`);
                } catch (error) {
                    console.error('Error highlighting code block after language change:', error);
                    code.textContent = codeText;
                }
            } else if (typeof Prism.highlightElement === 'function') {
                try {
                    Prism.highlightElement(code);
                } catch (error) {
                    console.error('Error highlighting code block after language change:', error);
                    code.textContent = codeText;
                }
            }
        }
        this._ensureTrailingNewlines(code, trailingNewlines);
        
        // 新しい言語でツールバーを更新
        this.addCodeBlockControls(pre, newLang);

        if (this.editor && typeof this.editor.dispatchEvent === 'function') {
            this.editor.dispatchEvent(new CustomEvent('manuldown-code-block-language-change', {
                bubbles: true
            }));
        }
    }
}

// Made with Bob
