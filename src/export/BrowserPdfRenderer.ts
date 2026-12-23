import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Readable, Writable } from 'stream';
import { CalloutVariant } from '../editor/CalloutFormats';
import { normalizePdfLayout, PdfBoundary, PdfLayout } from './PdfExportSession';
import { escapePdfHtml } from './PdfHtmlBuilder';
import { getNonce } from '../utils/getNonce';
import { sanitizedNativeEnv } from '../utils/sanitizedEnv';
const { createWindow } = require('@mixmark-io/domino');

type PendingCall = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** The small, stable CDP surface needed for printing, over private OS pipes.
 * No debugging port, browser download, or dependency on VS Code's Electron. */
export class ChromiumConnection {
    private static readonly maxBufferedBytes = 256 * 1024 * 1024;
    private sequence = 0;
    private chunks: Buffer[] = [];
    private bufferedBytes = 0;
    private pending = new Map<number, PendingCall>();
    private closed = false;
    private failure: Error | null = null;
    private readonly writer: Writable;

    constructor(public readonly process: ChildProcess) {
        this.writer = process.stdio[3] as Writable;
        const reader = process.stdio[4] as Readable;
        reader.on('data', (chunk: Buffer) => this.receive(chunk));
        reader.on('error', error => this.fail(error));
        this.writer.on('error', error => this.fail(error));
        process.on('error', error => this.fail(error));
        process.on('exit', () => this.fail(new Error('The PDF browser closed unexpectedly.')));
    }

    private fail(error: Error): void {
        this.failure = error;
        this.chunks = [];
        this.bufferedBytes = 0;
        for (const call of this.pending.values()) { clearTimeout(call.timer); call.reject(error); }
        this.pending.clear();
    }

    private receive(chunk: Buffer): void {
        if (this.closed || this.failure) { return; }
        this.bufferedBytes += chunk.length;
        if (this.bufferedBytes > ChromiumConnection.maxBufferedBytes) {
            this.fail(new Error('The PDF browser response exceeded the safe buffer limit.'));
            this.close();
            return;
        }
        this.chunks.push(chunk);
        if (!chunk.includes(0)) { return; }
        const bytes = Buffer.concat(this.chunks);
        let start = 0;
        for (let end = bytes.indexOf(0); end >= 0; end = bytes.indexOf(0, start)) {
            const raw = bytes.toString('utf8', start, end);
            start = end + 1;
            try {
                const message = JSON.parse(raw);
                const call = this.pending.get(message.id);
                if (!call) { continue; }
                this.pending.delete(message.id);
                clearTimeout(call.timer);
                if (message.error) { call.reject(new Error(message.error.message)); }
                else { call.resolve(message.result); }
            } catch {
                this.fail(new Error('Invalid response from the PDF browser.'));
                return;
            }
        }
        this.chunks = start < bytes.length ? [bytes.subarray(start)] : [];
        this.bufferedBytes = start < bytes.length ? bytes.length - start : 0;
    }

    send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
        if (this.failure || this.closed) { return Promise.reject(this.failure || new Error('PDF generation cancelled.')); }
        const id = ++this.sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`The PDF browser timed out (${method}).`));
            }, 45_000);
            this.pending.set(id, { resolve, reject, timer });
            this.writer.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
        });
    }

    get isUsable(): boolean {
        return !this.closed && !this.failure && this.process.exitCode === null && this.process.signalCode === null;
    }

    close(): void {
        if (this.closed) { return; }
        this.closed = true;
        this.fail(new Error('PDF generation cancelled.'));
        this.writer.destroy();
        this.process.kill();
    }
}

export interface PdfBrowserConfigReader {
    inspect?: <T>(section: string) => {
        defaultValue?: T;
        globalValue?: T;
        globalLocalValue?: T;
        globalRemoteValue?: T;
    } | undefined;
    get: <T>(section: string, defaultValue: T) => T;
}

/** Read pdf.browserPath from user/application scope only, ignoring workspace overrides. */
export function readApplicationPdfBrowserPath(config: PdfBrowserConfigReader): string {
    if (typeof config.inspect === 'function') {
        const inspected = config.inspect<unknown>('pdf.browserPath');
        for (const candidate of [
            inspected?.globalValue,
            inspected?.globalRemoteValue,
            inspected?.globalLocalValue,
            inspected?.defaultValue,
        ]) {
            if (typeof candidate === 'string') {
                return candidate;
            }
        }
        return '';
    }
    const fallback = config.get<unknown>('pdf.browserPath', '');
    return typeof fallback === 'string' ? fallback : '';
}

export async function findPdfBrowser(configuredPath = ''): Promise<string> {
    let configured = configuredPath.trim();
    if (process.platform === 'darwin') {
        configured = configured.replace(/\/+$/, '');
        if (configured.endsWith('.app')) {
            const name = path.basename(configured, '.app');
            configured = path.join(configured, 'Contents', 'MacOS', name);
        }
    }
    const candidates = configured ? [configured] : process.platform === 'darwin' ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    ] : process.platform === 'win32' ? [
        ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
            .filter((root): root is string => !!root)
            .flatMap(root => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
                .map(relative => path.join(root, relative))),
    ] : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
        '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/opt/google/chrome/chrome', '/snap/bin/chromium'];
    for (const candidate of candidates) {
        if (
            !path.isAbsolute(candidate) ||
            /^[\\/]{2}/.test(candidate) ||
            /[\u0000-\u001f\u007f]/.test(candidate) ||
            (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(candidate) || candidate.slice(2).includes(':')))
        ) {
            continue;
        }
        try {
            if ((await fs.stat(candidate)).isFile()) { return candidate; }
        } catch { /* Try the next installed browser. */ }
    }
    throw new Error(configured
        ? 'The configured PDF browser was not found. Check ManulDown: PDF Browser Path in Settings.'
        : 'PDF export needs Google Chrome or Microsoft Edge. Install one, or set ManulDown: PDF Browser Path in Settings.');
}

export async function openPdfBrowser(executable: string): Promise<{ connection: ChromiumConnection; dispose: () => Promise<void> }> {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-pdf-'));
    let connection: ChromiumConnection;
    try {
        connection = new ChromiumConnection(spawn(executable, [
            '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${directory}`,
            '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
            '--disable-component-update', '--disable-extensions', '--disable-sync', '--disable-crash-reporter',
            '--metrics-recording-only', '--disable-features=Translate,MediaRouter', 'about:blank',
        // No stderr pipe: on macOS Chrome starts its updater, which inherits stderr and holds it open for minutes.
        ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true, env: sanitizedNativeEnv() }));
    } catch (error) {
        await fs.rm(directory, { recursive: true, force: true });
        throw error;
    }
    let disposed = false;
    return { connection, dispose: async () => {
        if (disposed) { return; }
        disposed = true;
        const child = connection.process;
        const exited = child.exitCode !== null || child.signalCode !== null;
        const exit = exited ? Promise.resolve() : new Promise<void>(resolve => child.once('exit', () => resolve()));
        // Ask Chromium to close gracefully via CDP so renderer/GPU helper
        // processes release locks inside --user-data-dir before termination.
        if (!exited) {
            await Promise.race([
                connection.send('Browser.close').catch(() => {}),
                new Promise<void>(resolve => setTimeout(resolve, 500)),
            ]);
        }
        connection.close();
        let timer: NodeJS.Timeout | undefined;
        let forceKilled = false;
        await Promise.race([exit, new Promise<void>(resolve => {
            timer = setTimeout(() => {
                forceKilled = true;
                try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
                resolve();
            }, 1500);
        })]);
        clearTimeout(timer);
        if (forceKilled && child.exitCode === null && child.signalCode === null) {
            await Promise.race([exit, new Promise<void>(resolve => setTimeout(resolve, 500))]);
        }
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    } };
}

const pdfFontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif';
const calloutIconFiles: Record<CalloutVariant, string> = {
    note: 'vendor/carbon-icons/svg/16/information.svg',
    tip: 'vendor/carbon-icons/svg/32/idea.svg',
    important: 'vendor/carbon-icons/svg/16/warning.svg',
    warning: 'vendor/carbon-icons/svg/16/warning--alt.svg',
    caution: 'vendor/carbon-icons/svg/32/warning--hex.svg',
};
const calloutIconCss = '.mdw-callout-title { display: flex; align-items: flex-start; gap: .4em; }\n' +
    '.mdw-callout-icon { flex-shrink: 0; width: 1.15em; height: 1.15em; margin-top: .22em; }\n';
const assetCache = new Map<string, Promise<string>>();
const fontDataUrlCache = new Map<string, Promise<string>>();

export function readExportAsset(root: string, relative: string): Promise<string> {
    const key = path.join(root, relative);
    if (!assetCache.has(key)) {
        const pending = fs.readFile(key, 'utf8').catch(error => {
            if (assetCache.get(key) === pending) {
                assetCache.delete(key);
            }
            throw error;
        });
        assetCache.set(key, pending);
    }
    return assetCache.get(key)!;
}

function readExportFontDataUrl(root: string, relative: string): Promise<string> {
    const key = path.join(root, relative);
    if (!fontDataUrlCache.has(key)) {
        const pending = fs.readFile(key)
            .then(bytes => `data:font/woff2;base64,${bytes.toString('base64')}`)
            .catch(error => {
                if (fontDataUrlCache.get(key) === pending) {
                    fontDataUrlCache.delete(key);
                }
                throw error;
            });
        fontDataUrlCache.set(key, pending);
    }
    return fontDataUrlCache.get(key)!;
}

type PooledBrowser = {
    executable: string;
    browser: { connection: ChromiumConnection; dispose: () => Promise<void> };
    activeCount: number;
    idleTimer?: NodeJS.Timeout;
    disposing: boolean;
};

const PDF_BROWSER_IDLE_TIMEOUT_MS = 30_000;
let pooledBrowser: PooledBrowser | null = null;
let pendingBrowserOpen: { executable: string; generation: number; promise: Promise<PooledBrowser> } | null = null;
let poolGeneration = 0;

function disposePooledEntry(entry: PooledBrowser): Promise<void> {
    if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = undefined;
    }
    entry.disposing = true;
    if (pooledBrowser === entry) {
        pooledBrowser = null;
    }
    return entry.browser.dispose().catch(() => {});
}

async function acquirePooledPdfBrowser(executable: string): Promise<PooledBrowser> {
    if (
        pooledBrowser &&
        !pooledBrowser.disposing &&
        pooledBrowser.executable === executable &&
        pooledBrowser.browser.connection.isUsable
    ) {
        if (pooledBrowser.idleTimer) {
            clearTimeout(pooledBrowser.idleTimer);
            pooledBrowser.idleTimer = undefined;
        }
        pooledBrowser.activeCount++;
        return pooledBrowser;
    }

    if (pooledBrowser) {
        const stale = pooledBrowser;
        pooledBrowser = null;
        if (stale.activeCount === 0) {
            void disposePooledEntry(stale);
        } else {
            stale.disposing = true;
        }
    }

    if (pendingBrowserOpen && pendingBrowserOpen.executable === executable) {
        const entry = await pendingBrowserOpen.promise;
        if (!entry.disposing && entry.browser.connection.isUsable) {
            if (entry.idleTimer) {
                clearTimeout(entry.idleTimer);
                entry.idleTimer = undefined;
            }
            entry.activeCount++;
            return entry;
        }
    }

    const launchGeneration = poolGeneration;
    let pending: { executable: string; generation: number; promise: Promise<PooledBrowser> };
    const openPromise = openPdfBrowser(executable).then(browser => {
        const entry: PooledBrowser = {
            executable,
            browser,
            activeCount: 0,
            disposing: false,
        };
        if (launchGeneration !== poolGeneration) {
            entry.disposing = true;
            void browser.dispose().catch(() => {});
            throw new Error('PDF generation cancelled.');
        }
        if (pendingBrowserOpen === pending) {
            pooledBrowser = entry;
        } else {
            // Another launch superseded this executable; keep this browser
            // isolated to its caller and dispose it on release.
            entry.disposing = true;
        }
        return entry;
    });
    pending = { executable, generation: launchGeneration, promise: openPromise };
    pendingBrowserOpen = pending;
    try {
        const entry = await openPromise;
        if (pendingBrowserOpen === pending) {
            pendingBrowserOpen = null;
        }
        entry.activeCount++;
        return entry;
    } catch (error) {
        if (pendingBrowserOpen === pending) {
            pendingBrowserOpen = null;
        }
        throw error;
    }
}

function releasePooledPdfBrowser(entry: PooledBrowser, failed: boolean): void {
    entry.activeCount = Math.max(0, entry.activeCount - 1);
    if (failed || entry.disposing || !entry.browser.connection.isUsable || pooledBrowser !== entry) {
        if (entry.activeCount === 0) {
            void disposePooledEntry(entry);
        }
        return;
    }
    if (entry.activeCount === 0) {
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
        }
        entry.idleTimer = setTimeout(() => {
            entry.idleTimer = undefined;
            if (entry.activeCount === 0) {
                void disposePooledEntry(entry);
            }
        }, PDF_BROWSER_IDLE_TIMEOUT_MS);
        entry.idleTimer.unref?.();
    }
}

export async function disposePdfBrowserPool(): Promise<void> {
    poolGeneration++;
    const current = pooledBrowser;
    pooledBrowser = null;
    const pending = pendingBrowserOpen;
    pendingBrowserOpen = null;
    await Promise.all([
        current ? disposePooledEntry(current) : Promise.resolve(),
        pending ? pending.promise.then(entry => disposePooledEntry(entry), () => {}) : Promise.resolve(),
    ]);
}

async function embedCalloutIcons(mediaRoot: string, html: string): Promise<{ html: string; css: string }> {
    if (!/mdw-callout-title/i.test(html)) {
        return { html, css: '' };
    }
    const root = createWindow(`<main>${html}</main>`).document.querySelector('main');
    const titles = Array.from<any>(root.querySelectorAll('.mdw-callout > .mdw-callout-title'));
    if (!titles.length) {
        return { html, css: '' };
    }
    const variants = new Set<CalloutVariant>();
    const targets = titles.map(title => {
        const raw = title.parentElement?.getAttribute('data-mdw-callout-variant') || 'note';
        const variant: CalloutVariant = Object.prototype.hasOwnProperty.call(calloutIconFiles, raw)
            ? (raw as CalloutVariant)
            : 'note';
        variants.add(variant);
        return { title, variant };
    });
    const iconMarkups = new Map<CalloutVariant, string>(await Promise.all(
        [...variants].map(async variant => [variant, await readExportAsset(mediaRoot, calloutIconFiles[variant])] as const),
    ));
    for (const { title, variant } of targets) {
        if (title.querySelector('.mdw-callout-icon')) { continue; }
        const markup = iconMarkups.get(variant);
        if (!markup) { continue; }
        const svg = createWindow(markup).document.querySelector('svg');
        if (!svg) { continue; }
        svg.setAttribute('class', 'mdw-callout-icon');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        svg.setAttribute('fill', 'currentColor');
        title.insertBefore(svg, title.firstChild);
    }
    return { html: root.innerHTML, css: calloutIconCss };
}

async function buildExportPage(
    mediaRoot: string, html: string, title: string, rawLayout: PdfLayout, breaks: readonly string[], probePrefix = '', format: 'pdf' | 'html' = 'pdf',
): Promise<string> {
    const layout = normalizePdfLayout(rawLayout);
    const margin = { narrow: 12, standard: 18, wide: 24 }[layout.margin];
    const fontSize = { small: 9.5, standard: 10.5, large: 12 }[layout.fontSize];
    const paper = layout.paper === 'Letter' ? [215.9, 279.4] : [210, 297];
    const [width, height] = layout.landscape ? [paper[1], paper[0]] : paper;
    const hasMath = /data-mdw-math=|language-math/i.test(html);
    const hasMermaid = /language-mermaid/i.test(html);
    const [css, script, prism, katex, mermaid, mermaidSanitizer, callouts] = await Promise.all([
        readExportAsset(mediaRoot, 'export.css'), readExportAsset(mediaRoot, 'export.js'),
        readExportAsset(mediaRoot, 'vendor/prism.bundle.js'),
        hasMath ? readExportAsset(mediaRoot, 'vendor/katex/katex.min.js') : '',
        hasMermaid ? readExportAsset(mediaRoot, 'vendor/mermaid.bundle.js') : '',
        hasMermaid ? readExportAsset(mediaRoot, 'vendor/mermaid-sanitizer.bundle.js') : '',
        embedCalloutIcons(mediaRoot, html),
    ]);
    let mathCss = hasMath ? await readExportAsset(mediaRoot, 'vendor/katex/katex.min.css') : '';
    const fontFiles = [...mathCss.matchAll(/url\((fonts\/[^)]+\.woff2)\)/g)];
    const fonts = await Promise.all([...new Set(fontFiles.map(match => match[1]))].map(async relative => {
        const data = await readExportFontDataUrl(path.join(mediaRoot, 'vendor/katex'), relative);
        return [relative, data] as const;
    }));
    for (const [relative, data] of fonts) { mathCss = mathCss.split(`url(${relative})`).join(`url(${data})`); }
    const nonce = getNonce();
    const config = JSON.stringify({ format, breaks, headingBreaks: layout.headingBreaks, probePrefix,
        width: (width - margin * 2) * 96 / 25.4, height: (height - margin * 2) * 96 / 25.4 }).replace(/</g, '\\u003c');
    // Shadow UMD globals (exports/module/define) so DOM clobbering cannot hijack
    // third-party library initialization, and force Prism manual mode before loading
    // prism.bundle.js so DOMContentLoaded never triggers Prism.highlightAll().
    const wrapUmdScript = (source: string): string =>
        `(function(exports,module,define){\n${source}\n}).call(window,void 0,void 0,void 0);`;
    const wrappedPrism = prism
        ? `window.Prism=window.Prism||{};window.Prism.manual=true;\n${wrapUmdScript(prism)}`
        : '';
    const wrappedKatex = katex ? wrapUmdScript(katex) : '';
    const wrappedMermaid = mermaid ? wrapUmdScript(mermaid) : '';
    const scripts = [wrappedPrism, wrappedKatex, wrappedMermaid, mermaidSanitizer, `window.manulPdfConfig=${config};\n${script}`]
        .filter(Boolean).map(source => `<script nonce="${nonce}">${source.replace(/<\/script/gi, '<\\/script')}</script>`).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; script-src-attr 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'">
<title>${escapePdfHtml(title)}</title><style>${css}\n${callouts.css}${mathCss}
@page { size: ${layout.paper} ${layout.landscape ? 'landscape' : 'portrait'}; margin: ${margin}mm; }
:root { --pdf-width: ${width - 2 * margin}mm; --pdf-height: ${height - 2 * margin}mm; --pdf-font-size: ${fontSize}pt; --pdf-font-family: ${pdfFontFamily}; }
${format === 'html' ? `
body { width: auto; max-width: 960px; margin: 0 auto; padding: 32px; font-size: 16px; }
img, .export-diagram svg { max-height: none; }
pre, .export-diagram, .katex-display { overflow-x: auto; }
@media (max-width: 600px) { body { padding: 20px 16px; } }
@media print { body { max-width: none; padding: 0; } }
` : ''}
</style></head><body><main id="pdf-content">${callouts.html}</main>${scripts}</body></html>`;
}

export async function buildPdfPage(
    mediaRoot: string, html: string, title: string, layout: PdfLayout, breaks: readonly string[], probePrefix = '',
): Promise<string> {
    return buildExportPage(mediaRoot, html, title, layout, breaks, probePrefix);
}

/** A portable page with embedded styles, renderers and math fonts. */
export async function buildHtmlPage(mediaRoot: string, html: string, title: string): Promise<string> {
    return buildExportPage(mediaRoot, html, title, {
        paper: 'A4', landscape: false, margin: 'standard', fontSize: 'standard', pageNumbers: false, headingBreaks: 'none',
    }, [], '', 'html');
}

/** Load only the embedded resources and wait for the export's fonts and illustrations. */
export async function loadPrintPage(
    cdp: ChromiumConnection,
    html: string,
    options: { signal?: AbortSignal; requireIsolatedContext?: boolean } = {},
): Promise<{ sessionId: string; targetId: string; browserContextId?: string; warnings: string[] }> {
    const signal = options.signal;
    if (signal?.aborted) {
        throw new Error('PDF generation cancelled.');
    }
    let browserContextId: string | undefined;
    let targetId: string | undefined;
    const cleanupResources = () => {
        if (targetId) {
            const id = targetId;
            targetId = undefined;
            void cdp.send('Target.closeTarget', { targetId: id }).catch(() => {});
        }
        if (browserContextId) {
            const ctxId = browserContextId;
            browserContextId = undefined;
            void cdp.send('Target.disposeBrowserContext', { browserContextId: ctxId }).catch(() => {});
        }
    };
    let rejectOnAbort: ((error: Error) => void) | undefined;
    const abortPromise = signal
        ? new Promise<never>((_resolve, reject) => {
            rejectOnAbort = reject;
        })
        : null;
    // Prevent unhandled rejection if abort happens while no race is awaiting abortPromise.
    abortPromise?.catch(() => {});
    const onAbort = () => {
        cleanupResources();
        rejectOnAbort?.(new Error('PDF generation cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
        try {
            const created = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
            if (typeof created?.browserContextId === 'string') {
                browserContextId = created.browserContextId;
            }
        } catch (error) {
            if (options.requireIsolatedContext) {
                throw error instanceof Error ? error : new Error('Could not create an isolated PDF browser context.');
            }
            // Minimal mocks or single-use browsers may not support ephemeral contexts.
        }
        if (options.requireIsolatedContext && !browserContextId) {
            throw new Error('Could not create an isolated PDF browser context.');
        }
        if (signal?.aborted) {
            throw new Error('PDF generation cancelled.');
        }
        const createdTarget = await cdp.send(
            'Target.createTarget',
            browserContextId ? { url: 'about:blank', browserContextId } : { url: 'about:blank' }
        );
        targetId = createdTarget.targetId;
        if (signal?.aborted) {
            throw new Error('PDF generation cancelled.');
        }
        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
        await cdp.send('Emulation.setEmulatedMedia', { media: 'print' }, sessionId);
        await cdp.send('Network.enable', {}, sessionId);
        await cdp.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*', 'file://*', 'ftp://*', 'ws://*', 'wss://*'] }, sessionId);
        const { frameTree } = await cdp.send('Page.getFrameTree', {}, sessionId);
        await cdp.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html }, sessionId);
        const evaluatePromise = cdp.send('Runtime.evaluate', {
            expression: 'window.manulPdfReady', awaitPromise: true, returnByValue: true,
        }, sessionId);
        if (abortPromise) {
            evaluatePromise.catch(() => {});
        }
        const result = abortPromise
            ? await Promise.race([evaluatePromise, abortPromise])
            : await evaluatePromise;
        if (signal?.aborted) {
            throw new Error('PDF generation cancelled.');
        }
        if (result.exceptionDetails) {
            throw new Error(result.exceptionDetails.exception?.description?.split('\n')[0] || 'Print layout failed.');
        }
        if (!Array.isArray(result.result?.value)) { throw new Error('Print content could not be prepared.'); }
        const loadedTargetId = targetId!;
        const loadedContextId = browserContextId;
        targetId = undefined;
        browserContextId = undefined;
        return { sessionId, targetId: loadedTargetId, browserContextId: loadedContextId, warnings: result.result.value };
    } catch (error) {
        if (targetId) {
            const id = targetId;
            targetId = undefined;
            await cdp.send('Target.closeTarget', { targetId: id }).catch(() => {});
        }
        if (browserContextId) {
            const ctxId = browserContextId;
            browserContextId = undefined;
            await cdp.send('Target.disposeBrowserContext', { browserContextId: ctxId }).catch(() => {});
        }
        throw signal?.aborted ? new Error('PDF generation cancelled.') : error;
    } finally {
        signal?.removeEventListener('abort', onAbort);
    }
}

export async function renderPdf(options: {
    mediaRoot: string; html: string; title: string; layout: PdfLayout; breaks: string[];
    browserPath?: string; signal: AbortSignal;
}): Promise<{ bytes: Buffer; warnings: string[]; boundaries: PdfBoundary[] }> {
    if (options.signal.aborted) { throw new Error('PDF generation cancelled.'); }
    const executable = await findPdfBrowser(options.browserPath);
    const probePrefix = `https://manuldown.invalid/pdf-boundary/${getNonce()}/`;
    const html = await buildPdfPage(options.mediaRoot, options.html, options.title, options.layout, options.breaks, probePrefix);
    if (options.signal.aborted) { throw new Error('PDF generation cancelled.'); }
    const pooled = await acquirePooledPdfBrowser(executable);
    let targetId: string | undefined;
    let browserContextId: string | undefined;
    let browserFailed = false;
    const closeTarget = () => {
        if (targetId) {
            const id = targetId;
            targetId = undefined;
            void pooled.browser.connection.send('Target.closeTarget', { targetId: id }).catch(() => {});
        }
        if (browserContextId) {
            const ctxId = browserContextId;
            browserContextId = undefined;
            void pooled.browser.connection.send('Target.disposeBrowserContext', { browserContextId: ctxId }).catch(() => {});
        }
    };
    const abort = () => {
        if (targetId || browserContextId) {
            closeTarget();
        }
    };
    options.signal.addEventListener('abort', abort, { once: true });
    try {
        if (options.signal.aborted) { throw new Error('PDF generation cancelled.'); }
        const cdp = pooled.browser.connection;
        const loaded = await loadPrintPage(cdp, html, { signal: options.signal, requireIsolatedContext: true });
        targetId = loaded.targetId;
        browserContextId = loaded.browserContextId;
        if (options.signal.aborted) { throw new Error('PDF generation cancelled.'); }
        const { data } = await cdp.send('Page.printToPDF', {
            printBackground: true, preferCSSPageSize: true,
            displayHeaderFooter: options.layout.pageNumbers,
            headerTemplate: '<div></div>',
            footerTemplate: `<div style="font-family:${escapePdfHtml(pdfFontFamily)};font-size:11px;font-weight:400;font-style:normal;color:#666;text-align:center;width:100%"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
        }, loaded.sessionId);
        const bytes = Buffer.from(data, 'base64');
        if (bytes.subarray(0, 5).toString() !== '%PDF-') { throw new Error('The browser did not produce a PDF.'); }
        const { extractPdfBoundaries } = await import('./PdfBoundaryMap');
        const mapped = await extractPdfBoundaries(bytes, probePrefix);
        if (options.signal.aborted) { throw new Error('PDF generation cancelled.'); }
        return { ...mapped, warnings: loaded.warnings };
    } catch (error) {
        if (options.signal.aborted) {
            throw new Error('PDF generation cancelled.');
        }
        if (!pooled.browser.connection.isUsable) {
            browserFailed = true;
        }
        throw error;
    } finally {
        options.signal.removeEventListener('abort', abort);
        if (targetId) {
            const id = targetId;
            targetId = undefined;
            await pooled.browser.connection.send('Target.closeTarget', { targetId: id }).catch(() => {
                browserFailed = true;
            });
        }
        if (browserContextId) {
            const ctxId = browserContextId;
            browserContextId = undefined;
            await pooled.browser.connection.send('Target.disposeBrowserContext', { browserContextId: ctxId }).catch(() => {
                browserFailed = true;
            });
        }
        releasePooledPdfBrowser(pooled, browserFailed);
    }
}
