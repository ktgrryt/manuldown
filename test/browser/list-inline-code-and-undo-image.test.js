const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { loadPdfModules, uri } = require('../helpers/pdf-modules');

const repository = path.resolve(__dirname, '../..');
const mediaRoot = path.join(repository, 'media');
const ONE_PX_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function loadEditorModules() {
    const original = Module._load;
    const vscode = {
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(base.path, ...parts)) },
        ExtensionMode: { Production: 1, Development: 2 },
        EndOfLine: { LF: 1, CRLF: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
            getWorkspaceFolder: () => undefined,
        },
    };
    Module._load = function (name, ...args) {
        return name === 'vscode' ? vscode : original.call(this, name, ...args);
    };
    try {
        return {
            MarkdownEditorProvider: require(repository + '/out/editor/MarkdownEditorProvider').MarkdownEditorProvider,
            MarkdownDocument: require(repository + '/out/editor/MarkdownDocument').MarkdownDocument,
        };
    } finally { Module._load = original; }
}

async function openEditorWithLocalImages(t, source, { imageResolveDelayMs = 20 } = {}) {
    const { MarkdownEditorProvider, MarkdownDocument } = loadEditorModules();
    const { openPdfBrowser, findPdfBrowser } = loadPdfModules();
    const document = { uri: uri('/workspace/notes.md'), getText: () => source, eol: 1 };
    const fakeWebview = { asWebviewUri: target => target };
    const content = new MarkdownDocument(document, fakeWebview).toHtml();
    const provider = new MarkdownEditorProvider({ extensionUri: uri(repository), extensionMode: 2 });
    let html = '';
    let origin = '';
    const server = http.createServer(async (request, response) => {
        try {
            response.setHeader('Cache-Control', 'no-store');
            if (request.url === '/') {
                response.setHeader('Content-Type', 'text/html');
                response.end(html);
                return;
            }
            const asset = new URL(request.url, origin);
            const filename = path.resolve(repository, '.' + asset.pathname);
            if (!filename.startsWith(mediaRoot + path.sep)) { response.writeHead(404).end(); return; }
            response.setHeader('Content-Type', filename.endsWith('.css') ? 'text/css' : /\.m?js$/.test(filename) ? 'text/javascript' : 'application/octet-stream');
            response.end(await fs.readFile(filename));
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections?.();
    }));
    origin = `http://127.0.0.1:${server.address().port}`;
    html = provider.getHtmlForWebview({
        cspSource: origin,
        asWebviewUri: target => ({ toString: () => origin + '/' + path.relative(repository, target.fsPath).replace(/\\/g, '/') }),
    });
    const nonce = /nonce="([^"]+)"/.exec(html)[1];
    const bridge = `window.editorErrors=[];window.hostMessages=[];window.pendingImageRequests=[];
        window.addEventListener('error',event=>editorErrors.push(event.message));
        window.addEventListener('unhandledrejection',event=>editorErrors.push(String(event.reason)));
        window.flushPendingImageRequests=()=>{
            const pending=window.pendingImageRequests.splice(0);
            for(const requestId of pending){
                window.postMessage({type:'resolvedImageSrc',requestId,resolvedSrc:${JSON.stringify(ONE_PX_PNG_DATA_URL)}},'*');
            }
        };
        window.acquireVsCodeApi=()=>({getState(){return window.bridgeState;},setState(state){window.bridgeState=state;return state;},postMessage(message){
            hostMessages.push(message);
            if(message.type==='ready')setTimeout(()=>window.postMessage({type:'init',content:${JSON.stringify(content)}},'*'),0);
            if(message.type==='resolveImageSrc'){
                if(${imageResolveDelayMs} < 0){
                    window.pendingImageRequests.push(message.requestId);
                }else{
                    setTimeout(()=>window.postMessage({type:'resolvedImageSrc',requestId:message.requestId,resolvedSrc:${JSON.stringify(ONE_PX_PNG_DATA_URL)}},'*'),${imageResolveDelayMs});
                }
            }
            if(message.type==='update')setTimeout(()=>window.postMessage({type:'updateApplied',revision:message.revision},'*'),0);
        }});`;
    html = html.replace('<script type="module"', `<script nonce="${nonce}">${bridge}</script><script type="module"`);

    const browser = await openPdfBrowser(await findPdfBrowser(process.env.MANULDOWN_PDF_BROWSER || ''));
    t.after(() => browser.dispose());
    const connection = browser.connection;
    const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
    await connection.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 650, deviceScaleFactor: 1, mobile: false }, sessionId);

    const evaluate = async expression => {
        const result = await connection.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
    };
    const waitFor = async expression => {
        for (let attempt = 0; attempt < 200; attempt++) {
            if (await evaluate(expression)) return;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.fail(`Editor timed out: ${expression}; ${JSON.stringify(await evaluate('window.editorErrors'))}`);
    };
    const settle = (ms = 250) => evaluate(`new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), ${ms}))`);
    const clickAt = async (x, y) => {
        await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
    };
    const drag = async (x1, y1, x2, y2) => {
        await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 }, sessionId);
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (x1 + x2) / 2, y: (y1 + y2) / 2, button: 'left', buttons: 1 }, sessionId);
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x2, y: y2, button: 'left', buttons: 1 }, sessionId);
        await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 }, sessionId);
    };

    await connection.send('Page.navigate', { url: origin }, sessionId);
    await waitFor(`document.body&&document.body.dataset.editorState==='ready'`);
    await settle(150);

    return { provider, document, evaluate, waitFor, settle, clickAt, drag };
}

test('multi-line ordered list conversion preserves leading inline code after clicking its left edge, and Undo keeps local images loaded', { timeout: 30_000 }, async t => {
    const source = [
        'intro line',
        '`code1` text1',
        '`code2` text2',
        '![img](images/image.png)',
    ].join('\n\n') + '\n';
    const editor = await openEditorWithLocalImages(t, source);
    await editor.waitFor(`document.querySelector('#editor img')?.naturalWidth > 0`);

    // Clicking the left edge of leading inline code inserts an atomic caret anchor.
    const coords = await editor.evaluate(`(() => {
        const ps = document.querySelectorAll('#editor p');
        const code = ps[1].querySelector('code');
        const rc = code.getBoundingClientRect();
        const r0 = ps[0].getBoundingClientRect();
        const r2 = ps[2].getBoundingClientRect();
        return {
            cx: rc.left + 2, cy: rc.top + rc.height / 2,
            x1: r0.left + 2, y1: r0.top + r0.height / 2,
            x2: r2.left + 120, y2: r2.top + r2.height / 2,
        };
    })()`);
    await editor.clickAt(coords.cx, coords.cy);
    await editor.settle(100);
    assert.equal(await editor.evaluate(`!!document.querySelector('#editor [data-inline-code-left-caret-anchor="true"]')`), true);

    // Drag across all three text lines and convert to an ordered list.
    await editor.drag(coords.x1, coords.y1, coords.x2, coords.y2);
    await editor.settle(100);
    await editor.evaluate(`document.querySelector('.toolbar button[data-command="ol"]').click()`);
    await editor.settle(600);

    const afterOl = await editor.evaluate(`(() => {
        const ed = document.getElementById('editor');
        const updates = window.hostMessages.filter(m => m.type === 'update');
        return {
            hasParagraphWrappedList: !!ed.querySelector('p > ol, code > ol'),
            items: Array.from(ed.querySelectorAll('ol > li')).map(li => li.innerHTML),
            lastUpdate: updates[updates.length - 1]?.content || '',
        };
    })()`);
    assert.equal(afterOl.hasParagraphWrappedList, false);
    assert.deepEqual(afterOl.items, [
        'intro line',
        '<code>code1</code> text1',
        '<code>code2</code> text2',
    ]);
    assert.equal(
        editor.provider.htmlToMarkdown(afterOl.lastUpdate, editor.document),
        '1. intro line\n2. `code1` text1\n3. `code2` text2\n\n![img](images/image.png)\n'
    );

    // Undoing back to the initial seeded state must keep the local image loaded.
    await editor.evaluate(`window.postMessage({ type: 'historyCommand', direction: 'undo' }, '*')`);
    await editor.settle(200);
    const imgAfterUndo = await editor.evaluate(`(() => {
        const img = document.querySelector('#editor img');
        return {
            hasSrc: img.hasAttribute('src'),
            resolveId: img.getAttribute('data-image-resolve-id'),
            naturalWidth: img.naturalWidth,
            mdPath: img.getAttribute('data-md-path'),
        };
    })()`);
    assert.deepEqual(imgAfterUndo, {
        hasSrc: true,
        resolveId: null,
        naturalWidth: 1,
        mdPath: 'images/image.png',
    });
    assert.deepEqual(await editor.evaluate('window.editorErrors'), []);
});

test('dragging from the left margin of a leading inline-code line across an image and pressing ordered list does not wrap the list in code', { timeout: 30_000 }, async t => {
    const source = '`code1` text1\n\n![img](images/image.png)\n\ntext2\n';
    const editor = await openEditorWithLocalImages(t, source);
    await editor.waitFor(`document.querySelector('#editor img')?.naturalWidth > 0`);

    const coords = await editor.evaluate(`(() => {
        const ps = document.querySelectorAll('#editor p');
        const code = ps[0].querySelector('code');
        const rc = code.getBoundingClientRect();
        const r0 = ps[0].getBoundingClientRect();
        const r2 = ps[2].getBoundingClientRect();
        return {
            cx: rc.left + 2, cy: rc.top + rc.height / 2,
            x1: Math.max(2, r0.left - 10), y1: r0.top + r0.height / 2,
            x2: r2.left + 120, y2: r2.top + r2.height / 2,
        };
    })()`);
    await editor.clickAt(coords.cx, coords.cy);
    await editor.settle(100);
    await editor.drag(coords.x1, coords.y1, coords.x2, coords.y2);
    await editor.settle(100);
    await editor.evaluate(`document.querySelector('.toolbar button[data-command="ol"]').click()`);
    await editor.settle(600);

    const result = await editor.evaluate(`(() => {
        const ed = document.getElementById('editor');
        const updates = window.hostMessages.filter(m => m.type === 'update');
        const img = ed.querySelector('img');
        return {
            wrappedInCode: !!ed.querySelector('code ol, p > ol'),
            imgInsideCode: !!img?.closest('code'),
            imgNaturalWidth: img?.naturalWidth || 0,
            lastUpdate: updates[updates.length - 1]?.content || '',
        };
    })()`);
    assert.equal(result.wrappedInCode, false);
    assert.equal(result.imgInsideCode, false);
    assert.equal(result.imgNaturalWidth, 1);
    assert.equal(
        editor.provider.htmlToMarkdown(result.lastUpdate, editor.document),
        '1. `code1` text1\n2. ![img](images/image.png)\n3. text2\n'
    );
    assert.deepEqual(await editor.evaluate('window.editorErrors'), []);
});

test('Undo re-resolves local images even when an edit and Undo happen before initial image resolution finishes', { timeout: 30_000 }, async t => {
    const source = 'line1\n\nline2\n\n![img](images/image.png)\n';
    const editor = await openEditorWithLocalImages(t, source, { imageResolveDelayMs: -1 });

    // Edit and Undo while the initial resolveImageSrc response is still in flight.
    await editor.evaluate(`(() => {
        const ps = document.querySelectorAll('#editor p');
        const r = document.createRange();
        r.setStart(ps[0].firstChild, 0);
        r.setEnd(ps[1].firstChild, ps[1].firstChild.length);
        document.getElementById('editor').focus();
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        document.querySelector('.toolbar button[data-command="ol"]').click();
    })()`);
    await editor.settle(100);
    await editor.evaluate(`window.postMessage({ type: 'historyCommand', direction: 'undo' }, '*')`);
    await editor.settle(100);
    await editor.evaluate(`window.flushPendingImageRequests()`);
    await editor.waitFor(`document.querySelector('#editor img')?.naturalWidth > 0`);

    const imgState = await editor.evaluate(`(() => {
        const img = document.querySelector('#editor img');
        return {
            hasSrc: img.hasAttribute('src'),
            resolveId: img.getAttribute('data-image-resolve-id'),
            naturalWidth: img.naturalWidth,
        };
    })()`);
    assert.deepEqual(imgState, {
        hasSrc: true,
        resolveId: null,
        naturalWidth: 1,
    });
    assert.deepEqual(await editor.evaluate('window.editorErrors'), []);
});
