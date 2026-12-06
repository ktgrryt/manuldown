const assert = require('node:assert/strict');
const test = require('node:test');
const { unzipSync, strFromU8 } = require('./helpers/zip');
const { loadPdfModules, uri } = require('./helpers/pdf-modules');

const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJZkAAAAASUVORK5CYII=',
    'base64'
);
const pngDataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;
const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const jpgDataUrl = `data:image/jpeg;base64,${jpgBytes.toString('base64')}`;
const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', 'utf8');
const svgDataUrl = `data:image/svg+xml;base64,${svgBytes.toString('base64')}`;

let target;
let dialog;
let failRename;
let writes = [];
let renames = [];
let deletes = [];
let notices = [];

const { exportMarkdownZip, buildMarkdownZip } = loadPdfModules({
    window: {
        showSaveDialog: async options => { dialog = options; return target; },
        showInformationMessage: message => notices.push(message),
        showWarningMessage: message => notices.push(message),
    },
    workspace: {
        fs: {
            writeFile: async (...args) => writes.push(args),
            rename: async (...args) => {
                if (failRename) {
                    throw new Error('Save failed');
                }
                renames.push(args);
            },
            delete: async value => deletes.push(value),
        },
    },
});

const sourceUri = uri('/workspace/docs/手順.md');

test.beforeEach(() => {
    target = uri('/workspace/docs/手順.zip');
    dialog = undefined;
    failRename = false;
    writes = [];
    renames = [];
    deletes = [];
    notices = [];
});

test('Markdown ZIP export bundles local images under images/, rewrites paths, and uses atomic replacement', async () => {
    const source = [
        '---',
        'title: 手順書',
        '---',
        '',
        '# 手順',
        '',
        '![図1|320](./images/手順/図%201.png "キャプション")',
        '![共有](../shared/logo.svg)',
        '',
        '```markdown',
        '![コード内](./ignored.png)',
        '```',
    ].join('\r\n');

    const requested = [];
    await exportMarkdownZip(sourceUri, async () => ({ source }), async imagePath => {
        requested.push(imagePath);
        if (imagePath === './images/手順/図%201.png') { return pngDataUrl; }
        if (imagePath === '../shared/logo.svg') { return svgDataUrl; }
        return null;
    });

    assert.equal(dialog.defaultUri.path, '/workspace/docs/手順.zip');
    assert.deepEqual(dialog.filters, { 'Markdown ZIP': ['zip'] });
    assert.equal(dialog.saveLabel, 'Export Markdown ZIP');
    assert.deepEqual(notices, ['Markdown ZIP exported.']);
    assert.deepEqual(requested, ['./images/手順/図%201.png', '../shared/logo.svg']);

    assert.equal(writes.length, 1);
    assert.match(writes[0][0].path, /\.zip\..+\.tmp$/);
    assert.equal(renames[0][0], writes[0][0]);
    assert.equal(renames[0][1], target);
    assert.deepEqual(renames[0][2], { overwrite: true });

    const parts = unzipSync(writes[0][1]);
    assert.deepEqual(Object.keys(parts).sort(), [
        'images/logo.svg',
        'images/図 1.png',
        '手順.md',
    ]);
    assert.deepEqual(Buffer.from(parts['images/図 1.png']), pngBytes);
    assert.deepEqual(Buffer.from(parts['images/logo.svg']), svgBytes);

    const exportedMd = strFromU8(parts['手順.md']);
    assert.ok(exportedMd.includes('\r\n'), 'CRLF line endings are preserved');
    assert.ok(exportedMd.includes('![図1|320](images/%E5%9B%B3%201.png "キャプション")'));
    assert.ok(exportedMd.includes('![共有](images/logo.svg)'));
    assert.ok(exportedMd.includes('![コード内](./ignored.png)'), 'code blocks are untouched');
});

test('Markdown ZIP deduplicates identical images, preserves suffixes, and resolves name collisions case-insensitively', async () => {
    const source = [
        '![a](./sub/photo.png)',
        '![a-again](sub/photo.png#gh-dark-mode-only)',
        '![b](./other/photo.png)',
        '![c](./upper/Photo.png)',
        '![hash](./pic%231.png#frag)',
    ].join('\n\n');

    const requested = [];
    const { bytes, warnings } = await buildMarkdownZip(source, uri('/workspace/report.md'), async imagePath => {
        requested.push(imagePath);
        if (imagePath.includes('upper/Photo.png')) { return jpgDataUrl; }
        return pngDataUrl;
    });

    assert.deepEqual(warnings, []);
    assert.deepEqual(requested, [
        './sub/photo.png',
        './other/photo.png',
        './upper/Photo.png',
        './pic%231.png#frag',
    ]);

    const parts = unzipSync(bytes);
    assert.deepEqual(Object.keys(parts).sort(), [
        'images/Photo.jpg',
        'images/photo-2.png',
        'images/photo.png',
        'images/pic#1.png',
        'report.md',
    ]);

    const exportedMd = strFromU8(parts['report.md']);
    assert.ok(exportedMd.includes('![a](images/photo.png)'));
    assert.ok(exportedMd.includes('![a-again](images/photo.png#gh-dark-mode-only)'));
    assert.ok(exportedMd.includes('![b](images/photo-2.png)'));
    assert.ok(exportedMd.includes('![c](images/Photo.jpg)'));
    assert.ok(exportedMd.includes('![hash](images/pic%231.png#frag)'));
});

test('Markdown ZIP handles reference definitions, HTML img/srcset, angle-bracket paths, footnotes, and callouts', async () => {
    const source = [
        '![ref img][logo]',
        '',
        '![spaced](<./dir/my photo.png>)',
        '',
        '<img src="./html/pic.png" alt="html" srcset="./html/pic.png 1x, ./html/pic-2x.png 2x">',
        '',
        '脚注参照[^1]。',
        '',
        '[^1]: ![note img](./note/fig.png)',
        '',
        '```{note}',
        '![callout img](./callout/alert.png)',
        '```',
        '',
        '[logo]: ./assets/brand.svg',
    ].join('\n');

    const { bytes, warnings } = await buildMarkdownZip(source, uri('/workspace/guide.md'), async imagePath => {
        return imagePath.endsWith('.svg') ? svgDataUrl : pngDataUrl;
    });

    assert.deepEqual(warnings, []);
    const parts = unzipSync(bytes);
    assert.deepEqual(Object.keys(parts).sort(), [
        'guide.md',
        'images/alert.png',
        'images/brand.svg',
        'images/fig.png',
        'images/my photo.png',
        'images/pic-2x.png',
        'images/pic.png',
    ]);

    const exportedMd = strFromU8(parts['guide.md']);
    assert.ok(exportedMd.includes('[logo]: images/brand.svg'));
    assert.ok(exportedMd.includes('![spaced](<images/my%20photo.png>)'));
    assert.ok(exportedMd.includes('<img src="images/pic.png" alt="html" srcset="images/pic.png 1x, images/pic-2x.png 2x">'));
    assert.ok(exportedMd.includes('[^1]: ![note img](images/fig.png)'));
    assert.ok(exportedMd.includes('![callout img](images/alert.png)'));
});

test('Markdown ZIP keeps inline data URLs untouched, bundles allowed remote images without leaking query tokens, and reports missing/blocked images', async () => {
    const source = [
        `![inline](${pngDataUrl})`,
        '![remote ok](https://example.com/cdn/banner?token=secret-123#hero)',
        '![remote blocked](https://blocked.example/pic.png)',
        '![missing](./absent.png)',
    ].join('\n\n');

    const requested = [];
    const { bytes, warnings } = await buildMarkdownZip(source, uri('/workspace/doc.md'), async imagePath => {
        requested.push(imagePath);
        if (imagePath.startsWith('https://example.com/cdn/banner')) {
            return jpgDataUrl;
        }
        return null;
    });

    assert.deepEqual(requested, [
        'https://example.com/cdn/banner?token=secret-123#hero',
        'https://blocked.example/pic.png',
        './absent.png',
    ]);
    assert.deepEqual(warnings, [
        'Image unavailable or blocked: https://blocked.example/pic.png',
        'Image unavailable or blocked: ./absent.png',
    ]);

    const parts = unzipSync(bytes);
    assert.deepEqual(Object.keys(parts).sort(), [
        'doc.md',
        'images/banner.jpg',
    ]);
    assert.deepEqual(Buffer.from(parts['images/banner.jpg']), jpgBytes);

    const exportedMd = strFromU8(parts['doc.md']);
    assert.ok(exportedMd.includes(`![inline](${pngDataUrl})`), 'inline data URL stays untouched');
    assert.ok(exportedMd.includes('![remote ok](images/banner.jpg#hero)'), 'remote query params are not leaked into local link');
    assert.ok(exportedMd.includes('![remote blocked](https://blocked.example/pic.png)'), 'blocked remote URL stays intact');
    assert.ok(exportedMd.includes('![missing](./absent.png)'), 'missing local link stays intact');
});

test('Markdown ZIP exports cleanly when there are no images', async () => {
    await exportMarkdownZip(sourceUri, async () => ({ source: '# Title\n\nJust text.\n' }), async () => {
        assert.fail('resolveImage must not be called when there are no images');
    });

    const parts = unzipSync(writes[0][1]);
    assert.deepEqual(Object.keys(parts), ['手順.md']);
    assert.equal(strFromU8(parts['手順.md']), '# Title\n\nJust text.\n');
    assert.deepEqual(notices, ['Markdown ZIP exported.']);
});

test('cancellation, invalid extension, capture failure, and save failure behave safely', async () => {
    const capture = () => assert.fail('Capture is unnecessary');
    target = undefined;
    await exportMarkdownZip(sourceUri, capture, async () => null);
    target = sourceUri;
    await assert.rejects(exportMarkdownZip(sourceUri, capture, async () => null), /ending in \.zip/);
    assert.equal(writes.length, 0);

    target = uri('/workspace/docs/手順.zip');
    await assert.rejects(
        exportMarkdownZip(sourceUri, async () => { throw new Error('Edit conflict'); }, async () => null),
        /Edit conflict/
    );
    assert.equal(writes.length, 0);

    failRename = true;
    await assert.rejects(
        exportMarkdownZip(sourceUri, async () => ({ source: 'Text' }), async () => null),
        /Save failed/
    );
    assert.equal(deletes[0], writes[0][0]);
    assert.deepEqual(notices, []);
});

test('missing image warnings are shown to the user after saving', async () => {
    await exportMarkdownZip(sourceUri, async () => ({ source: '![missing](./absent.png)' }), async () => null);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /^Markdown ZIP exported\. Image unavailable or blocked: \.\/absent\.png$/);
});
