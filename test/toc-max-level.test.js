const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');
const manifest = require('../package.json');

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const headingSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/MarkdownHeadingSlug.js'), 'utf8');
const managerSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/TableOfContentsManager.js'), 'utf8')
    .replace("'./MarkdownHeadingSlug.js'", JSON.stringify(moduleUrl(headingSource)));
const managerModule = import(moduleUrl(managerSource));

async function withDomFixture(editorHtml, options, callback) {
    const mod = await managerModule;
    const win = domino.createWindow(
        `<div id="editor">${editorHtml}</div>` +
        '<div id="toc-container" class="hidden"><div id="toc-content"></div></div>'
    );
    const editor = win.document.getElementById('editor');
    const tocContainer = win.document.getElementById('toc-container');
    const tocContent = win.document.getElementById('toc-content');
    win.document.body.dataset = {};
    const originalCreateElement = win.document.createElement.bind(win.document);
    win.document.createElement = (tagName) => {
        const element = originalCreateElement(tagName);
        if (!element.dataset) element.dataset = {};
        return element;
    };
    Object.defineProperties(tocContainer, { clientWidth: { value: 180, configurable: true } });
    Object.defineProperties(tocContent, { clientHeight: { value: 300 }, scrollHeight: { value: 300 }, clientTop: { value: 0 } });
    tocContent.scrollTop = 0;
    tocContent.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300 });
    Object.defineProperties(editor, { clientWidth: { value: 600 }, scrollHeight: { value: 1200 } });
    editor.scrollTop = 0;
    editor.getBoundingClientRect = () => ({ top: 0, bottom: 600, height: 600 });
    Array.from(editor.querySelectorAll('h1, h2, h3, h4, h5, h6')).forEach((heading, index) => {
        heading.getBoundingClientRect = () => ({ top: index * 100, bottom: index * 100 + 24, height: 24 });
    });

    const rafQueue = [];
    const prevWindow = global.window;
    const prevDocument = global.document;
    const prevRaf = global.requestAnimationFrame;
    const prevCancelRaf = global.cancelAnimationFrame;
    global.window = win;
    global.document = win.document;
    global.requestAnimationFrame = (fn) => {
        const id = rafQueue.length + 1;
        rafQueue.push({ id, fn, cancelled: false });
        return id;
    };
    global.cancelAnimationFrame = (id) => {
        const entry = rafQueue.find(item => item.id === id);
        if (entry) entry.cancelled = true;
    };

    const flushRaf = () => {
        while (rafQueue.length > 0) {
            const entry = rafQueue.shift();
            if (!entry.cancelled) entry.fn();
        }
    };

    try {
        const manager = new mod.TableOfContentsManager(editor, tocContainer, tocContent, null, options);
        await callback({ ...mod, win, editor, tocContainer, tocContent, manager, flushRaf });
    } finally {
        global.window = prevWindow;
        global.document = prevDocument;
        global.requestAnimationFrame = prevRaf;
        global.cancelAnimationFrame = prevCancelRaf;
    }
}

test('manulDown.toc.maxLevel setting defaults to 4 and allows levels 1 through 6', () => {
    const setting = manifest.contributes.configuration.properties['manulDown.toc.maxLevel'];
    assert.ok(setting);
    assert.equal(setting.type, 'integer');
    assert.equal(setting.default, 4);
    assert.equal(setting.minimum, 1);
    assert.equal(setting.maximum, 6);
    assert.deepEqual(setting.enum, [1, 2, 3, 4, 5, 6]);
    assert.equal(setting.enumDescriptions.length, 6);
    assert.ok(setting.description);
});

test('TableOfContentsManager defaults maxLevel to 4 and still assigns stable IDs to deeper headings', async () => {
    const html = '<h1>Title</h1><h2>Section</h2><h3>Subsection</h3><h4>Detail</h4><h5>Subdetail</h5><h6>Note</h6><h4>Detail</h4>';
    await withDomFixture(html, {}, ({ manager, editor, tocContent }) => {
        assert.equal(manager.maxLevel, 4);
        manager.update();

        const items = Array.from(tocContent.querySelectorAll('.toc-item'));
        assert.deepEqual(items.map(item => item.textContent), ['Title', 'Section', 'Subsection', 'Detail', 'Detail']);
        assert.deepEqual(items.map(item => item.className), [
            'toc-item level-1 active',
            'toc-item level-2',
            'toc-item level-3',
            'toc-item level-4',
            'toc-item level-4',
        ]);

        // Deeper headings omitted from the sidebar still receive stable IDs.
        const h4s = editor.querySelectorAll('h4');
        assert.equal(h4s[0].getAttribute('data-mdw-heading-id'), 'detail');
        assert.equal(h4s[1].getAttribute('data-mdw-heading-id'), 'detail-1');
        assert.equal(editor.querySelector('h5').getAttribute('data-mdw-heading-id'), 'subdetail');
        assert.equal(editor.querySelector('h6').getAttribute('data-mdw-heading-id'), 'note');
    });
});

test('setMaxLevel updates displayed sidebar headings dynamically and normalizes invalid inputs to 4', async () => {
    const html = '<h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>';
    await withDomFixture(html, { maxLevel: 2 }, ({ manager, tocContent, normalizeTocMaxLevel }) => {
        manager.update();
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['One', 'Two']
        );

        manager.setMaxLevel(5);
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['One', 'Two', 'Three', 'Four', 'Five']
        );

        manager.setMaxLevel(1);
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['One']
        );

        manager.setMaxLevel(6);
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['One', 'Two', 'Three', 'Four', 'Five', 'Six']
        );

        for (const invalid of [0, 7, -2, 3.5, Number.NaN, '3', null, undefined]) {
            assert.equal(normalizeTocMaxLevel(invalid), 4);
        }
        manager.setMaxLevel(99);
        assert.equal(manager.maxLevel, 4);
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['One', 'Two', 'Three', 'Four']
        );
    });
});

test('sidebar hides when all headings exceed maxLevel and reveals when maxLevel increases', async () => {
    const html = '<h4>Deep Only</h4><h5>Deeper</h5>';
    await withDomFixture(html, { maxLevel: 3 }, ({ manager, editor, tocContainer, tocContent, flushRaf }) => {
        manager.update();
        flushRaf();
        assert.equal(tocContainer.classList.contains('hidden'), true);
        assert.equal(tocContainer.classList.contains('no-headings'), true);
        assert.equal(editor.querySelector('h4').getAttribute('data-mdw-heading-id'), 'deep-only');

        manager.setMaxLevel(4);
        flushRaf();
        assert.equal(tocContainer.classList.contains('hidden'), false);
        assert.equal(tocContainer.classList.contains('no-headings'), false);
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['Deep Only']
        );

        manager.setMaxLevel(3);
        flushRaf();
        assert.equal(tocContainer.classList.contains('hidden'), true);
        assert.equal(tocContainer.classList.contains('no-headings'), true);
    });
});

test('setMaxLevel does not reveal a disabled sidebar until enabled', async () => {
    const html = '<h1>One</h1><h4>Four</h4>';
    await withDomFixture(html, { enabled: false, maxLevel: 3 }, ({ manager, tocContainer, tocContent, flushRaf }) => {
        manager.update();
        manager.setMaxLevel(4);
        flushRaf();
        assert.equal(tocContainer.classList.contains('hidden'), true);

        manager.setEnabled(true);
        flushRaf();
        assert.equal(tocContainer.classList.contains('hidden'), false);
        assert.deepEqual(
            Array.from(tocContent.querySelectorAll('.toc-item')).map(item => item.textContent),
            ['One', 'Four']
        );
    });
});
