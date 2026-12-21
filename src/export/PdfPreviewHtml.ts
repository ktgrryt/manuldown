import * as vscode from 'vscode';
import { getNonce } from '../utils/getNonce';
import { getLoadingSpinnerCss } from '../utils/loadingSpinner';
import { escapePdfHtml } from './PdfHtmlBuilder';

export function getPdfPreviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
    const nonce = getNonce();
    const asset = (relative: string) => escapePdfHtml(webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', relative)).toString());
    const icons = {
        layout: 'document',
        caret: 'chevron--down',
        pagebreak: 'page-break',
        refresh: 'renew',
        download: 'download',
        undo: 'undo',
        previous: 'chevron--left',
        next: 'chevron--right',
        minus: 'subtract',
        plus: 'add',
    };
    const icon = (name: keyof typeof icons) => `<span class="md-icon md-icon--${icons[name]}" aria-hidden="true"></span>`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} blob: data:; script-src 'nonce-${nonce}' ${webview.cspSource} 'wasm-unsafe-eval'; script-src-attr 'none'; worker-src blob:; connect-src ${webview.cspSource}; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<title>PDF preview</title><style>${getLoadingSpinnerCss('.pdf-loading-spinner')}</style><link rel="stylesheet" href="${asset('ui-chrome.css')}"><link rel="stylesheet" href="${asset('pdf-preview.css')}">
</head><body class="pdf-preview md-preview" data-assets="${asset('vendor/pdfjs/')}">
<header class="preview-toolbar md-preview-toolbar">
 <div class="preview-title"><button id="toggle-thumbnails" class="icon-button" type="button" aria-expanded="true" aria-controls="thumbnail-panel" aria-label="Hide thumbnails" title="Hide thumbnails"><span class="md-icon sidebar-icon" aria-hidden="true"></span></button><span id="document-name"></span></div>
 <div class="preview-actions">
  <details id="layout-panel"><summary class="viewer-control" aria-label="Page layout" title="Page layout">${icon('layout')}<span class="action-label">Layout</span><span class="md-icon md-icon--${icons.caret} layout-caret" aria-hidden="true"></span></summary><div class="popover layout-fields">
   <strong class="popover-title">Page layout</strong>
   <label>Paper<select id="paper"><option>A4</option><option>Letter</option></select></label>
   <label>Orientation<select id="orientation"><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
   <label>Margins<select id="margin"><option value="narrow">Narrow</option><option value="standard" selected>Standard</option><option value="wide">Wide</option></select></label>
   <label>Text size<select id="font-size"><option value="small">Small</option><option value="standard" selected>Standard</option><option value="large">Large</option></select></label>
   <label>Heading breaks<select id="heading-breaks"><option value="none" selected>Off</option><option value="h1">Before H1</option><option value="h2">Before H1–H2</option><option value="h3">Before H1–H3</option></select></label>
   <label class="check"><input type="checkbox" id="page-numbers" checked>Page numbers</label>
  </div></details>
  <button id="break-panel" type="button" aria-pressed="false" aria-controls="pages" aria-label="Adjust page breaks" title="Adjust page breaks — click a line between blocks to add a page break">${icon('pagebreak')}<span class="action-label">Page breaks</span><span id="break-badge" class="break-badge" hidden></span></button>
  <button id="reset-all" type="button" disabled aria-label="Reset layout and page breaks" title="Reset layout and page breaks to defaults">${icon('undo')}<span class="action-label">Reset</span></button>
  <span class="viewer-divider md-preview-divider" aria-hidden="true"></span>
  <button id="export" class="export-action" type="button" disabled title="Export PDF">${icon('download')}<span>Export…</span></button>
 </div>
</header>
<div id="stale" class="notice" hidden><span>The document changed.</span><button id="reload-latest" type="button">${icon('refresh')}Refresh preview</button></div>
<div id="error" class="notice error" role="alert" hidden><span></span><div class="notice-actions"><button id="retry-preview" type="button">${icon('refresh')}Retry</button><button id="settings" type="button">PDF settings</button></div></div>
<details id="warnings" class="notice" hidden><summary></summary><ul></ul></details>
<div class="preview-workspace">
 <nav id="thumbnail-panel" aria-label="Page thumbnails"><div class="thumbnail-heading"><span>Pages</span><span id="thumbnail-count"></span></div><div id="thumbnails"><p class="thumbnail-empty">Preparing pages…</p></div></nav>
 <div id="pages" role="region" aria-label="PDF pages" aria-busy="true" tabindex="0"><div id="empty"></div></div>
 <div id="preview-loading" role="status" aria-live="polite" aria-atomic="true"><span class="pdf-loading-spinner" aria-hidden="true"></span><span id="preview-loading-label">Preparing PDF…</span></div>
 <div id="break-feedback" hidden><span id="break-feedback-text" role="status" aria-live="polite"></span><button id="undo-break" type="button">Undo</button></div>
</div>
<footer class="preview-footer md-preview-footer">
 <div class="page-navigation" role="group" aria-label="Page navigation">
  <button id="previous-page" class="icon-button" type="button" disabled aria-label="Previous page" title="Previous page">${icon('previous')}</button>
  <label class="page-entry"><span class="sr-only">Page number</span><input id="page-number" type="number" min="1" step="1" value="1" disabled title="Enter a page number and press Enter"></label><span id="page-count">/ —</span>
  <button id="next-page" class="icon-button" type="button" disabled aria-label="Next page" title="Next page">${icon('next')}</button>
 </div>
 <div class="preview-zoom md-preview-actions" role="group" aria-label="Zoom">
 <div class="md-preview-zoom">
  <button id="zoom-out" class="icon-button" type="button" disabled aria-label="Zoom out" title="Zoom out (−)">${icon('minus')}</button>
  <label class="zoom-value"><span class="sr-only">Zoom level</span><output id="zoom-level" class="md-preview-scale" aria-hidden="true">—</output><select id="zoom" title="Zoom level"><option value="fit">Fit width</option><option value="0.25">25%</option><option value="0.5">50%</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="1.75">175%</option><option value="2">200%</option></select></label>
  <button id="zoom-in" class="icon-button" type="button" disabled aria-label="Zoom in" title="Zoom in (+)">${icon('plus')}</button>
 </div>
  <span class="viewer-divider md-preview-divider" aria-hidden="true"></span><button id="zoom-actual" type="button" disabled title="Actual size (0)">100%</button>
  <span class="zoom-fit-divider md-preview-divider" aria-hidden="true"></span><button id="zoom-fit" type="button" disabled aria-label="Fit width" title="Fit width (F)">Fit</button>
 </div>
 <div class="preview-status" role="status" aria-live="polite"><span id="activity-indicator" class="pdf-loading-spinner" aria-hidden="true"></span><span id="status">Preparing PDF…</span></div>
</footer>
<script type="module" nonce="${nonce}" src="${asset('vendor/pdf-preview.bundle.js')}"></script></body></html>`;
}
