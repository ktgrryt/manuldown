const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');
const { imageRenderMaxWidthPx, parseImageAltSizeSpec } = require('../out/editor/ImageSize');

const editorSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'editor.js'),
    'utf8'
);
const editorCss = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'editor.css'),
    'utf8'
);

function extractEditorFunction(name) {
    const start = editorSource.indexOf(`    function ${name}(`);
    assert.notEqual(start, -1, `${name} is defined in editor.js`);
    const end = editorSource.indexOf('\n    }\n', start);
    assert.notEqual(end, -1, `${name} closing brace found in editor.js`);
    return editorSource.slice(start, end + '\n    }'.length);
}

function createHarness({ clientWidth = 0, paddingLeft = 20, paddingRight = 20 } = {}) {
    const window = domino.createWindow('<div id="editor"></div>');
    const document = window.document;
    const editor = document.getElementById('editor');
    let currentClientWidth = clientWidth;
    let currentPaddingLeft = paddingLeft;
    let currentPaddingRight = paddingRight;

    Object.defineProperty(editor, 'clientWidth', {
        configurable: true,
        get: () => currentClientWidth,
    });
    const nodeListProto = Object.getPrototypeOf(editor.querySelectorAll('img'));
    if (typeof nodeListProto.forEach !== 'function') {
        nodeListProto.forEach = Array.prototype.forEach;
    }
    const mockWindow = {
        getComputedStyle: () => ({
            paddingLeft: `${currentPaddingLeft}px`,
            paddingRight: `${currentPaddingRight}px`,
        }),
    };

    const sources = [
        'getImageRenderMaxWidth',
        'applyImageRenderSizeFromAlt',
        'applyImageRenderSizes',
        'setImageRenderSize',
    ].map(extractEditorFunction).join('\n\n');

    const factory = new Function(
        'editor',
        'window',
        'Node',
        'imageRenderMaxWidthPx',
        'parseImageAltSizeSpec',
        `${sources}\nreturn { getImageRenderMaxWidth, applyImageRenderSizeFromAlt, applyImageRenderSizes, setImageRenderSize };`
    );

    const api = factory(editor, mockWindow, window.Node, imageRenderMaxWidthPx, parseImageAltSizeSpec);
    return {
        document,
        editor,
        ...api,
        setLayout({ width, left, right }) {
            if (width !== undefined) currentClientWidth = width;
            if (left !== undefined) currentPaddingLeft = left;
            if (right !== undefined) currentPaddingRight = right;
        },
        createImage(alt, { naturalWidth = 0, naturalHeight = 0 } = {}) {
            const img = document.createElement('img');
            img.setAttribute('alt', alt);
            Object.defineProperty(img, 'naturalWidth', { configurable: true, get: () => naturalWidth });
            Object.defineProperty(img, 'naturalHeight', { configurable: true, get: () => naturalHeight });
            editor.appendChild(img);
            return img;
        },
    };
}

test('applyImageRenderSizeFromAlt keeps alt width when editor is hidden (clientWidth === 0)', () => {
    const h = createHarness({ clientWidth: 0, paddingLeft: 20, paddingRight: 170 });
    const img = h.createImage('diagram|600x400', { naturalWidth: 1200, naturalHeight: 800 });

    h.applyImageRenderSizes();

    assert.equal(img.style.width, '600px');
    assert.equal(img.getAttribute('width'), '600');
    assert.equal(img.style.height, '');
    assert.equal(img.getAttribute('height'), null);
});

test('applyImageRenderSizeFromAlt does not bake a temporarily narrow editor width onto the image', () => {
    const h = createHarness({ clientWidth: 120, paddingLeft: 20, paddingRight: 20 });
    const img = h.createImage('diagram|500x300', { naturalWidth: 1000, naturalHeight: 600 });

    h.applyImageRenderSizeFromAlt(img);

    assert.equal(img.style.width, '500px');
    assert.equal(img.getAttribute('width'), '500');
});

test('applyImageRenderSizeFromAlt caps width at imageRenderMaxWidthPx and handles height-only or unsized images', () => {
    const h = createHarness({ clientWidth: 1000 });

    const oversized = h.createImage('wide|1600x900', { naturalWidth: 1600, naturalHeight: 900 });
    h.applyImageRenderSizeFromAlt(oversized);
    assert.equal(oversized.style.width, `${imageRenderMaxWidthPx}px`);
    assert.equal(oversized.getAttribute('width'), String(imageRenderMaxWidthPx));
    assert.equal(oversized.getAttribute('height'), null);

    const heightOnly = h.createImage('tall|x320', { naturalWidth: 640, naturalHeight: 640 });
    h.applyImageRenderSizeFromAlt(heightOnly);
    assert.equal(heightOnly.style.width, '');
    assert.equal(heightOnly.getAttribute('width'), null);
    assert.equal(heightOnly.style.height, '320px');
    assert.equal(heightOnly.getAttribute('height'), '320');

    const unsized = h.createImage('plain', { naturalWidth: 640, naturalHeight: 480 });
    unsized.style.width = '40px';
    unsized.setAttribute('width', '40');
    h.applyImageRenderSizeFromAlt(unsized);
    assert.equal(unsized.style.width, '');
    assert.equal(unsized.getAttribute('width'), null);
    assert.equal(unsized.style.height, '');
    assert.equal(unsized.getAttribute('height'), null);
});

test('getImageRenderMaxWidth and setImageRenderSize avoid collapsing to 40px when layout width is unavailable', () => {
    const h = createHarness({ clientWidth: 0, paddingLeft: 20, paddingRight: 170 });
    assert.equal(h.getImageRenderMaxWidth(), imageRenderMaxWidthPx);

    const img = h.createImage('diagram|600x400', { naturalWidth: 1200, naturalHeight: 800 });
    h.setImageRenderSize(img, 500, 333);
    assert.equal(img.style.width, '500px');
    assert.equal(img.getAttribute('width'), '500');

    // Padding transiently exceeding clientWidth also falls back instead of clamping to 40px.
    h.setLayout({ width: 100, left: 20, right: 170 });
    assert.equal(h.getImageRenderMaxWidth(), imageRenderMaxWidthPx);

    // A laid-out visible editor still bounds interactive resize to its content width (up to 820px).
    h.setLayout({ width: 500, left: 20, right: 20 });
    assert.equal(h.getImageRenderMaxWidth(), 460);

    h.setLayout({ width: 1200, left: 20, right: 20 });
    assert.equal(h.getImageRenderMaxWidth(), imageRenderMaxWidthPx);
});

test('editor.css constrains image-only list-item inline-block wrappers to the list item width', () => {
    assert.match(
        editorCss,
        /#editor li\.image-only-list-item>:is\(p, div, a, span, strong, em, del\):first-child:has\(img\)\s*\{\s*max-width:\s*100%;\s*\}/
    );
});
