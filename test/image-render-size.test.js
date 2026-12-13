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
const imageResizeSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'modules', 'ImageResizeController.js'),
    'utf8'
);
const editorCss = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'editor.css'),
    'utf8'
);

function extractEditorFunction(name, indent = '    ') {
    for (const [src, ind] of [[editorSource, indent], [imageResizeSource, '    ']]) {
        const start = src.indexOf(`${ind}function ${name}(`);
        if (start !== -1) {
            const end = src.indexOf(`\n${ind}}\n`, start);
            assert.notEqual(end, -1, `${name} closing brace found`);
            return src.slice(start, end + `\n${ind}}`.length);
        }
    }
    assert.fail(`${name} is defined`);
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
    ].map(name => extractEditorFunction(name)).join('\n\n');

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

test('image resize overlay suppresses duplicate whole-block selection outline while active', async () => {
    assert.match(
        editorCss,
        /#editor img\.md-image-resize-active\.md-block-whole-selected\s*\{\s*outline:\s*none;/
    );

    const blockSelectionSource = fs.readFileSync(
        path.join(__dirname, '..', 'media', 'modules', 'BlockObjectSelection.js'),
        'utf8'
    );
    const { BlockObjectSelection } = await import(
        `data:text/javascript;base64,${Buffer.from(blockSelectionSource).toString('base64')}`
    );

    const window = domino.createWindow(
        '<div id="editor"><p><img id="first" src="a.png"></p><p><img id="second" src="b.png"></p></div>'
    );
    const document = window.document;
    const editor = document.getElementById('editor');
    const nodeListProto = Object.getPrototypeOf(editor.querySelectorAll('img'));
    if (typeof nodeListProto.forEach !== 'function') {
        nodeListProto.forEach = Array.prototype.forEach;
    }

    const first = document.getElementById('first');
    const second = document.getElementById('second');
    for (const img of [first, second]) {
        img.getBoundingClientRect = () => ({ top: 10, left: 20, width: 120, height: 80 });
    }

    let selectedTarget = null;
    const selection = {
        get rangeCount() { return selectedTarget ? 1 : 0; },
        getRangeAt() {
            const parent = selectedTarget.parentNode;
            const index = Array.prototype.indexOf.call(parent.childNodes, selectedTarget);
            return {
                collapsed: false,
                startContainer: parent,
                startOffset: index,
                endContainer: parent,
                endOffset: index + 1,
                isPointInRange(node, offset) {
                    return node === parent && (offset === index || offset === index + 1);
                },
            };
        },
    };
    window.getSelection = () => selection;
    window.scrollX = 0;
    window.scrollY = 0;

    const blockObjectSelection = new BlockObjectSelection(editor);
    const overlay = document.createElement('div');
    overlay.style.display = 'none';

    const sources = [
        extractEditorFunction('clearImageResizeActiveClass', '    '),
        extractEditorFunction('hideImageResizeOverlay', '    '),
        extractEditorFunction('syncImageResizeOverlayPosition', '        '),
        extractEditorFunction('showImageResizeOverlay', '        '),
    ].join('\n\n');

    const controls = new Function(
        'editor',
        'document',
        'window',
        'overlay',
        'onSelectImage',
        `const IMAGE_RESIZE_ACTIVE_CLASS = 'md-image-resize-active';
        let imageResizeOverlay = overlay;
        let activeResizeImage = null;
        let imageResizeState = null;
        const imageResizeRefs = {
            get imageResizeOverlay() { return imageResizeOverlay; },
            set imageResizeOverlay(v) { imageResizeOverlay = v; },
            get activeResizeImage() { return activeResizeImage; },
            set activeResizeImage(v) { activeResizeImage = v; },
            get imageResizeState() { return imageResizeState; },
            set imageResizeState(v) { imageResizeState = v; },
        };
        function ensureImageResizeOverlay() { return imageResizeOverlay; }
        function focusEditorWithoutScroll() {}
        function selectImageNode(image) { onSelectImage(image); return true; }
        ${sources}
        return { showImageResizeOverlay, hideImageResizeOverlay, syncImageResizeOverlayPosition };`
    )(editor, document, window, overlay, (image) => {
        selectedTarget = image;
        blockObjectSelection.update();
    });

    // Clicking the first image shows the resize overlay and marks only that image active,
    // so CSS suppresses its outer .md-block-whole-selected outline instead of drawing two frames.
    controls.showImageResizeOverlay(first);
    assert.equal(overlay.style.display, 'block');
    assert.equal(first.classList.contains('md-block-whole-selected'), true);
    assert.equal(first.classList.contains('md-image-resize-active'), true);
    assert.equal(second.classList.contains('md-image-resize-active'), false);

    // Switching to the second image moves the active marker cleanly.
    controls.showImageResizeOverlay(second);
    assert.equal(first.hasAttribute('class'), false);
    assert.equal(second.classList.contains('md-block-whole-selected'), true);
    assert.equal(second.classList.contains('md-image-resize-active'), true);

    // Dismissing the resize overlay (e.g. Escape) restores the single whole-block outline.
    controls.hideImageResizeOverlay();
    assert.equal(overlay.style.display, 'none');
    assert.equal(second.classList.contains('md-image-resize-active'), false);
    assert.equal(second.classList.contains('md-block-whole-selected'), true);

    // Removing an active image from the DOM also clears the active resize class.
    controls.showImageResizeOverlay(second);
    second.remove();
    controls.syncImageResizeOverlayPosition();
    assert.equal(overlay.style.display, 'none');
    assert.equal(second.classList.contains('md-image-resize-active'), false);
});

test('image selection suppresses native selection tint and syncs block selection immediately', async () => {
    assert.match(
        editorCss,
        /#editor img::selection\s*\{[^}]*background-color:\s*transparent;/
    );

    const blockSelectionSource = fs.readFileSync(
        path.join(__dirname, '..', 'media', 'modules', 'BlockObjectSelection.js'),
        'utf8'
    );
    const { BlockObjectSelection } = await import(
        `data:text/javascript;base64,${Buffer.from(blockSelectionSource).toString('base64')}`
    );

    const window = domino.createWindow(
        '<div id="editor"><p><img id="photo" src="a.png"></p></div>'
    );
    const document = window.document;
    const editor = document.getElementById('editor');
    const photo = document.getElementById('photo');
    let currentRange = null;
    const selection = {
        get rangeCount() { return currentRange ? 1 : 0; },
        getRangeAt() { return currentRange; },
        removeAllRanges() { currentRange = null; },
        addRange(range) { currentRange = range; },
    };
    window.getSelection = () => selection;
    document.createRange = () => ({
        collapsed: true,
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        selectNode(node) {
            const parent = node.parentNode;
            const index = Array.prototype.indexOf.call(parent.childNodes, node);
            this.collapsed = false;
            this.startContainer = parent;
            this.startOffset = index;
            this.endContainer = parent;
            this.endOffset = index + 1;
        },
        isPointInRange(node, offset) {
            return node === this.startContainer && (offset === this.startOffset || offset === this.endOffset);
        },
    });

    const blockObjectSelection = new BlockObjectSelection(editor);
    const selectImageNode = new Function(
        'editor',
        'document',
        'window',
        'blockObjectSelection',
        `function updateImageCaretEdgeIndicators() {}
        ${extractEditorFunction('selectImageNode', '    ')}
        return selectImageNode;`
    )(editor, document, window, blockObjectSelection);

    assert.equal(photo.classList.contains('md-block-whole-selected'), false);
    assert.equal(selectImageNode(photo), true);
    assert.equal(
        photo.classList.contains('md-block-whole-selected'),
        true,
        'selectImageNode updates block selection synchronously without waiting for selectionchange'
    );
});
