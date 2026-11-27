const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

const {
    DEFAULT_IMAGES_DIRECTORY,
    describeTranscriptScanHints,
    resolveAssetDirectoryNative,
    resolveAssetDirectoryUri,
} = require('../out/utils/assetDirectory');
const { collectMarkdownImagePaths, rewriteMarkdownImagePaths } = require('../out/utils/markdownImagePaths');
const { Capture } = require('../out/transcription/Processes');
const { scanWorkspaceTranscripts } = require('../out/transcription/Sessions');

function makeUri(p) {
    const normalized = p.startsWith('/') ? p : `/${p}`;
    return {
        scheme: 'file', authority: '', path: normalized, fsPath: normalized, query: '', fragment: '',
        with(change) { return makeUri(change.path ?? this.path); },
        toString() { return `file://${this.path}`; },
    };
}

test('assetDirectory computes accurate cleanupBoundary and leadingFolder for .. and nested workspace templates', () => {
    const ws = makeUri('/workspace');
    const doc = makeUri('/workspace/docs/notes/guide.md');

    const parentImages = resolveAssetDirectoryUri(doc, '../images/${documentName}', DEFAULT_IMAGES_DIRECTORY, ws);
    assert.equal(parentImages.directory.path, '/workspace/docs/images/guide');
    assert.equal(parentImages.cleanupBoundary.path, '/workspace/docs/images');

    const parentOnly = resolveAssetDirectoryUri(doc, '..', DEFAULT_IMAGES_DIRECTORY, ws);
    assert.equal(parentOnly.directory.path, '/workspace/docs');
    assert.equal(parentOnly.cleanupBoundary, undefined, '.. must not mark an ancestor folder as cleanupBoundary');

    const nestedWs = resolveAssetDirectoryUri(doc, '${workspaceFolder}/docs/images/${documentName}', DEFAULT_IMAGES_DIRECTORY, ws);
    assert.equal(nestedWs.directory.path, '/workspace/docs/images/guide');
    assert.equal(nestedWs.cleanupBoundary.path, '/workspace/docs/images');

    const nativeParent = resolveAssetDirectoryNative('/workspace/docs/notes/guide.md', '../images/${documentName}', DEFAULT_IMAGES_DIRECTORY, '/workspace');
    assert.equal(nativeParent.cleanupBoundary, path.resolve('/workspace/docs/images'));

    // Template that walks above workspace and re-enters it must clamp cleanupBoundary inside workspace.
    const reenter = resolveAssetDirectoryUri(doc, '../../../workspace/images/${documentName}', DEFAULT_IMAGES_DIRECTORY, ws);
    assert.equal(reenter.directory.path, '/workspace/images/guide');
    assert.equal(reenter.cleanupBoundary.path, '/workspace/images');

    const reenterNative = resolveAssetDirectoryNative('/workspace/docs/notes/guide.md', '../../../workspace/images/${documentName}', DEFAULT_IMAGES_DIRECTORY, '/workspace');
    assert.equal(reenterNative.cleanupBoundary, path.resolve('/workspace/images'));

    const hints = describeTranscriptScanHints('notes/../recordings/${documentName}', '/workspace');
    assert.ok(hints.folderNames.includes('recordings'), 'collapsed leadingFolder should include recordings');
    assert.ok(!hints.folderNames.includes('notes'), 'cancelled segment notes should not be scanned');
});

test('collectMarkdownImagePaths extracts images from MyST backtick callouts, MkDocs multi-paragraph callouts, and HTML srcset', () => {
    const md = [
        '```{note}',
        '![myst](images/doc/myst.png)',
        '```',
        '',
        '!!! note',
        '    Paragraph 1',
        '',
        '    ![mkdocs](images/doc/mkdocs.png)',
        '',
        '<picture>',
        '  <source srcset="images/doc/a.webp 1x, images/doc/b.webp 2x">',
        '  <img src="images/doc/fallback.png" srcset="images/doc/hi.png 2x">',
        '</picture>',
        '',
    ].join('\n');

    const paths = collectMarkdownImagePaths(md).map(ref => ref.path);
    assert.ok(paths.includes('images/doc/myst.png'), `missing myst image: ${paths}`);
    assert.ok(paths.includes('images/doc/mkdocs.png'), `missing mkdocs image: ${paths}`);
    assert.ok(paths.includes('images/doc/a.webp'), `missing srcset a.webp: ${paths}`);
    assert.ok(paths.includes('images/doc/b.webp'), `missing srcset b.webp: ${paths}`);
    assert.ok(paths.includes('images/doc/fallback.png'), `missing fallback.png: ${paths}`);
    assert.ok(paths.includes('images/doc/hi.png'), `missing img srcset hi.png: ${paths}`);

    const rewritten = rewriteMarkdownImagePaths(md, (p) => p.replace(/^images\/doc\//, 'assets/moved/'));
    assert.ok(rewritten.includes('![myst](assets/moved/myst.png)'), 'MyST image path must rewrite at exact offset');
    assert.ok(rewritten.includes('    ![mkdocs](assets/moved/mkdocs.png)'), 'MkDocs image path must rewrite at exact offset');
    assert.ok(rewritten.includes('srcset="assets/moved/a.webp 1x, assets/moved/b.webp 2x"'), 'source srcset must rewrite both URLs');
    assert.ok(rewritten.includes('src="assets/moved/fallback.png" srcset="assets/moved/hi.png 2x"'), 'img src and srcset must both rewrite');
});

test('Capture.stop() does not fire failure callback when child ignores q and exits via SIGKILL', async () => {
    let failedMessage = null;
    // Spawn a node child that ignores stdin and exits only on signal.
    const capture = new Capture(
        { file: process.execPath, args: ['-e', 'process.stdin.resume(); setInterval(() => {}, 10000);'] },
        () => {},
        (msg) => { failedMessage = msg; }
    );
    await capture.stop();
    assert.equal(failedMessage, null, 'user-initiated Capture.stop() must never report an unexpected failure');
});

test('scanWorkspaceTranscripts finds transcripts even when workspace has >200 non-transcript .md files', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-tr-scan-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    for (let i = 0; i < 210; i++) {
        await fs.writeFile(path.join(root, `doc-${String(i).padStart(3, '0')}.md`), `# Regular doc ${i}\n`);
    }
    const transcriptFile = path.join(root, 'zzz-transcript.md');
    await fs.writeFile(transcriptFile, [
        '---',
        'manuldown-transcript: 1',
        'id: 11111111-1111-4111-8111-111111111111',
        'created: 2026-11-27T00:00:00.000Z',
        'source: mic',
        'elapsedMs: 1000',
        '---',
        '',
        '[0:00] Mic: Hello world',
        '',
    ].join('\n'));

    const sessions = await scanWorkspaceTranscripts(root, {
        workspaceFsPath: root,
        directorySetting: '.',
        recursive: true,
    });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].entries[0].text, 'Hello world');
});

test('TranscriptPanel.updateRows preserves multiple utterances starting within the same second', async () => {
    const { TranscriptPanel } = await import(pathToFileURL(path.join(__dirname, '..', 'media/modules/TranscriptPanel.js')).href);
    const win = domino.createWindow('<div id="transcript-entries"></div>');
    const origCreateElement = win.document.createElement.bind(win.document);
    win.document.createElement = (tag) => {
        const el = origCreateElement(tag);
        if (!el.dataset) {
            el.dataset = {};
        }
        if (typeof el.append !== 'function') {
            el.append = (...nodes) => {
                for (const node of nodes) {
                    el.appendChild(typeof node === 'string' ? win.document.createTextNode(node) : node);
                }
            };
        }
        return el;
    };
    const prevDoc = global.document;
    global.document = win.document;
    try {
        const panel = Object.create(TranscriptPanel.prototype);
        panel.rows = new Map();
        panel.list = win.document.getElementById('transcript-entries');
        panel.session = { source: 'mic' };
        panel.updateRows([
            { source: 'mic', startMs: 0, text: 'First utterance', final: true },
            { source: 'mic', startMs: 0, text: 'Second utterance', final: true },
        ]);
        assert.equal(panel.rows.size, 2);
        assert.equal(panel.list.children.length, 2);
        assert.deepEqual(
            Array.from(panel.list.querySelectorAll('.transcript-text')).map(el => el.textContent),
            ['First utterance', 'Second utterance']
        );
    } finally {
        global.document = prevDoc;
    }
});
