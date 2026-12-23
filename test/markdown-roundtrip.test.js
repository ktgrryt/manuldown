const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const path = require('node:path');
const { editorLoading } = require('./helpers/editor-loading');

function createMockUri(uriPath, scheme = 'file', authority = '') {
    return {
        fsPath: scheme === 'file' ? uriPath : '',
        path: uriPath,
        scheme,
        authority,
        toString: () => scheme === 'file'
            ? `file://${uriPath}`
            : `${scheme}://${authority}${uriPath}`,
        with: (changes) => createMockUri(
            changes.path ?? uriPath,
            changes.scheme ?? scheme,
            changes.authority ?? authority
        ),
    };
}

function loadExtensionModules() {
    const originalLoad = Module._load;
    const vscodeMock = {
        Uri: {
            file: (fsPath) => createMockUri(fsPath),
            parse: (value) => {
                const parsed = new URL(value);
                return createMockUri(parsed.pathname, parsed.protocol.slice(0, -1), parsed.host);
            },
            joinPath: (base, ...segments) => createMockUri(
                path.posix.join(base.path, ...segments),
                base.scheme,
                base.authority
            ),
        },
        workspace: {
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({
                get: (_key, defaultValue) => defaultValue,
            }),
        },
        window: {},
    };

    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') {
            return vscodeMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return {
            MarkdownDocument: require('../out/editor/MarkdownDocument').MarkdownDocument,
            MarkdownEditorProvider: require('../out/editor/MarkdownEditorProvider').MarkdownEditorProvider,
        };
    } finally {
        Module._load = originalLoad;
    }
}

const { MarkdownDocument, MarkdownEditorProvider } = loadExtensionModules();

function createTextDocument(text) {
    return {
        getText: () => text,
        uri: createMockUri('/workspace/document.md'),
    };
}

function convert(source) {
    const textDocument = createTextDocument(source);
    const html = new MarkdownDocument(textDocument).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, textDocument);
    return { html, markdown };
}

function visibleText(html) {
    return html.replace(/<[^>]*>/g, '');
}

test('live table of contents saves readable Markdown and reopens as one object', () => {
    const provider = new MarkdownEditorProvider({});
    const input = '<div class="mdw-toc-block" data-mdw-toc="true" contenteditable="false"><ul><li>stale</li></ul></div>' +
        '<h1>Plan</h1><h3>日本語 [draft]</h3><h2>Plan</h2>';
    const saved = provider.htmlToMarkdown(input, createTextDocument(''));
    assert.match(saved, /<!-- manuldown:toc -->\n- \[Plan\]\(#plan\)\n  - \[日本語 \\\[draft\\\]\]\(#日本語-draft\)\n  - \[Plan\]\(#plan-1\)\n\n<!-- \/manuldown:toc -->/);
    assert.doesNotMatch(saved, /stale|data-mdw-toc/);
    const reopened = convert(saved);
    assert.match(reopened.html, /class="mdw-toc-block" data-mdw-toc="true" contenteditable="false"/);
    assert.equal(reopened.markdown, saved);
});

test('live table of contents regenerates after heading changes while retaining surrounding Markdown', () => {
    const source = '_keep_\n\n<!-- manuldown:toc -->\n- [Old](#old)\n<!-- /manuldown:toc -->\n\n## Old\n\n```js\nconst value = 1;\n```\n';
    const provider = new MarkdownEditorProvider({});
    const html = new MarkdownDocument(createTextDocument(source)).toHtml().replace('>Old</h2>', '>New</h2>');
    const saved = provider.htmlToMarkdown(html, createTextDocument(source));
    assert.match(saved, /^_keep_\n\n<!-- manuldown:toc -->\n- \[New\]\(#new\)/);
    assert.match(saved, /## New\n\n```js\nconst value = 1;\n```\n$/);
    assert.doesNotMatch(saved, /\[Old\]/);
    assert.equal(convert(saved).markdown, saved);
});

test('live table of contents survives having no headings and supports multiple instances', () => {
    const source = '<!-- manuldown:toc -->\n<!-- /manuldown:toc -->\n\nText\n\n<!-- manuldown:toc -->\n<!-- /manuldown:toc -->\n';
    const converted = convert(source);
    assert.equal((converted.html.match(/data-mdw-toc="true"/g) || []).length, 2);
    assert.match(converted.html, /No headings yet/);
    assert.equal((converted.markdown.match(/<!-- manuldown:toc -->/g) || []).length, 2);
    assert.doesNotMatch(converted.markdown, /No headings yet/);
    assert.equal(convert(converted.markdown).markdown, converted.markdown);
});

test('TOC marker examples in fenced and indented code and raw HTML stay literal', () => {
    const markers = '<!-- manuldown:toc -->\n- [Example](#example)\n<!-- /manuldown:toc -->';
    for (const source of [
        `\`\`\`md\n${markers}\n\`\`\`\n`,
        markers.split('\n').map(line => `    ${line}`).join('\n') + '\n',
        `<div>\n\n${markers}\n\n</div>\n`,
        `<script>literal\n${markers}\n</script>\n`,
    ]) {
        const result = convert(source);
        assert.doesNotMatch(result.html, /data-mdw-toc="true"/);
        assert.ok(result.markdown.includes(source.trim()));
    }
});

test('existing ordinary Markdown lists do not become automatic TOCs', () => {
    const result = convert('- [Plan](#plan)\n\n# Plan\n');
    assert.doesNotMatch(result.html, /data-mdw-toc/);
    assert.equal(result.markdown, '- [Plan](#plan)\n\n# Plan\n');
});

test('Copy as Markdown exports a TOC-only fragment as its visible links', () => {
    const provider = new MarkdownEditorProvider({});
    const html = '<div data-mdw-toc="true" contenteditable="false"><ul><li><a href="#日本語">日本語</a>' +
        '<ul><li><a href="#child">Child</a></li></ul></li></ul></div>';
    const clipboard = provider.htmlToClipboardMarkdown(html, createTextDocument('# 日本語\n\n## Child\n'));
    assert.equal(clipboard, '* [日本語](#日本語)\n  * [Child](#child)');
    assert.doesNotMatch(clipboard, /manuldown:toc|No headings yet/);
});

test('live TOCs reflect heading insertion, reordering and deletion on save', () => {
    const provider = new MarkdownEditorProvider({});
    const source = '<!-- manuldown:toc -->\n- [Old](#old)\n\n<!-- /manuldown:toc -->\n\n# Old\n';
    const domino = require('@mixmark-io/domino');
    const root = domino.createWindow(new MarkdownDocument(createTextDocument(source)).toHtml()).document;
    root.querySelector('h1').outerHTML = '<h2>Second</h2><h1>First</h1><h3>Second</h3>';
    const saved = provider.htmlToMarkdown(root.body.innerHTML, createTextDocument(source));
    assert.match(saved, /- \[Second\]\(#second\)\n- \[First\]\(#first\)\n  - \[Second\]\(#second-1\)/);
    root.querySelectorAll('h1,h2,h3').forEach(node => node.remove());
    const empty = provider.htmlToMarkdown(root.body.innerHTML, createTextDocument(saved));
    assert.match(empty, /<!-- manuldown:toc -->\n<!-- \/manuldown:toc -->/);
    assert.doesNotMatch(empty, /\[Second\]|\[First\]/);
});

test('live TOCs reopen in CRLF documents without consuming neighboring text', () => {
    const source = 'Before\r\n\r\n<!-- manuldown:toc -->\r\n- [Title](#title)\r\n\r\n' +
        '<!-- /manuldown:toc -->\r\n\r\n# Title\r\n\r\nAfter\r\n';
    const result = convert(source);
    assert.match(result.html, /data-mdw-toc="true"/);
    assert.match(result.markdown, /^Before\n\n<!-- manuldown:toc -->/);
    assert.match(result.markdown, /# Title\n\nAfter\n$/);
    assert.equal(convert(result.markdown).markdown, result.markdown);
});

test('generated TOC labels keep literal HTML and entity-like heading text literal', () => {
    const provider = new MarkdownEditorProvider({});
    const input = '<div data-mdw-toc="true"></div><h1>&lt;img src=x&gt; &amp;copy; &amp;</h1>';
    const saved = provider.htmlToMarkdown(input, createTextDocument(''));
    assert.match(saved, /\[&lt;img src=x&gt; &amp;copy; &amp;\]/);
    const domino = require('@mixmark-io/domino');
    const root = domino.createWindow(new MarkdownDocument(createTextDocument(saved)).toHtml()).document;
    assert.equal(root.querySelector('[data-mdw-toc] a').textContent, '<img src=x> &copy; &');
    assert.equal(root.querySelector('h1').textContent, '<img src=x> &copy; &');
    assert.equal(root.querySelectorAll('img').length, 0);
});

test('an unpaired TOC opening cannot consume a closing-marker code example', () => {
    const source = '<!-- manuldown:toc -->\n\n```md\n<!-- /manuldown:toc -->\n```\n\n# Title\n';
    const result = convert(source);
    assert.doesNotMatch(result.html, /data-mdw-toc="true"/);
    assert.match(result.markdown, /```md\n<!-- \/manuldown:toc -->\n```/);
});

test('live TOCs inside blockquotes retain quote prefixes and reopen as objects', () => {
    const source = '> Before\n>\n> <!-- manuldown:toc -->\n> - [Old](#old)\n>\n> <!-- /manuldown:toc -->\n>\n> After\n\n# Title\n';
    const converted = convert(source);
    assert.match(converted.html, /<blockquote>[\s\S]*data-mdw-toc="true"/);
    assert.match(converted.markdown, /> <!-- manuldown:toc -->\n> - \[Title\]\(#title\)\n>\s*\n> <!-- \/manuldown:toc -->/);
    assert.match(converted.markdown, /> Before\n/);
    assert.match(converted.markdown, /> After\n/);
    assert.equal(convert(converted.markdown).markdown, converted.markdown);
});

test('live TOCs inside footnotes retain definition indentation and reopen as objects', () => {
    for (const prefix of ['[^note]: ', '[^note]: Before\n\n    ']) {
        const source = 'Body[^note]\n\n# Title\n\n' + prefix + '<!-- manuldown:toc -->\n' +
            '    - [Old](#old)\n\n    <!-- /manuldown:toc -->\n';
        const converted = convert(source);
        assert.match(converted.html, /data-mdw-footnote-definition="note"[\s\S]*data-mdw-toc="true"/);
        assert.match(converted.markdown, /\n    - \[Title\]\(#title\)\n\s*\n    <!-- \/manuldown:toc -->/);
        assert.equal(convert(converted.markdown).markdown, converted.markdown);
    }
});

test('live TOCs default to H1-H3 and round-trip explicit max-level attributes per block', () => {
    const provider = new MarkdownEditorProvider({});
    const headings = '# H1\n\n## H2\n\n### H3\n\n#### H4\n\n##### H5\n\n###### H6\n';
    const source = [
        '<!-- manuldown:toc -->',
        '- [Old](#old)',
        '',
        '<!-- /manuldown:toc -->',
        '',
        '<!-- manuldown:toc max-level="2" -->',
        '- [Old](#old)',
        '',
        '<!-- /manuldown:toc -->',
        '',
        '<!-- manuldown:toc max-level="5" -->',
        '- [Old](#old)',
        '',
        '<!-- /manuldown:toc -->',
        '',
        headings
    ].join('\n');

    const converted = convert(source);
    assert.match(converted.markdown, /<!-- manuldown:toc -->\n- \[H1\]\(#h1\)\n  - \[H2\]\(#h2\)\n    - \[H3\]\(#h3\)\n\n<!-- \/manuldown:toc -->/);
    assert.match(converted.markdown, /<!-- manuldown:toc max-level="2" -->\n- \[H1\]\(#h1\)\n  - \[H2\]\(#h2\)\n\n<!-- \/manuldown:toc -->/);
    assert.match(converted.markdown, /<!-- manuldown:toc max-level="5" -->\n- \[H1\]\(#h1\)\n  - \[H2\]\(#h2\)\n    - \[H3\]\(#h3\)\n      - \[H4\]\(#h4\)\n        - \[H5\]\(#h5\)\n\n<!-- \/manuldown:toc -->/);
    assert.doesNotMatch(converted.markdown, /\[H6\]/);
    assert.equal(convert(converted.markdown).markdown, converted.markdown);

    // Webview options button markup must not leak into saved Markdown or clipboard Markdown.
    const tocFragmentWithButton = '<div class="mdw-toc-block" data-mdw-toc="true" contenteditable="false" data-mdw-toc-max-level="4">' +
        '<button type="button" class="mdw-toc-options-toggle" contenteditable="false" data-exclude-from-markdown="true"></button>' +
        '<ul><li><a href="#h1">H1</a></li></ul></div>';
    const saved = provider.htmlToMarkdown(`${tocFragmentWithButton}<h1>H1</h1><h4>H4</h4><h5>H5</h5>`, createTextDocument(''));
    assert.match(saved, /<!-- manuldown:toc max-level="4" -->\n- \[H1\]\(#h1\)\n  - \[H4\]\(#h4\)\n\n<!-- \/manuldown:toc -->/);
    const clipboard = provider.htmlToClipboardMarkdown(tocFragmentWithButton, createTextDocument(''));
    assert.equal(clipboard, '* [H1](#h1)');

    // Invalid TOC attributes are not treated as live TOC blocks.
    for (const invalid of [
        '<!-- manuldown:toc max-level="7" -->\n- [H1](#h1)\n<!-- /manuldown:toc -->\n\n# H1\n',
        '<!-- manuldown:toc unknown="2" -->\n- [H1](#h1)\n<!-- /manuldown:toc -->\n\n# H1\n',
    ]) {
        const result = convert(invalid);
        assert.doesNotMatch(result.html, /data-mdw-toc="true"/);
    }
});

test('empty external tables cannot block saving the rest of the document', () => {
    const provider = new MarkdownEditorProvider({});
    for (const table of ['<table></table>', '<table><colgroup><col></colgroup></table>']) {
        const saved = provider.htmlToMarkdown(`<p>Before</p>${table}<p>After</p>`, createTextDocument(''));
        assert.equal(saved, 'Before\n\nAfter\n');
        const html = new MarkdownDocument(createTextDocument(saved)).toHtml().replace('After', 'Changed');
        assert.equal(provider.htmlToMarkdown(html, createTextDocument(saved)), 'Before\n\nChanged\n');
    }
});

test('external TD-only tables remain editable tables after saving and reopening', () => {
    const provider = new MarkdownEditorProvider({});
    const input = '<table><tbody><tr> <td align="right">Heading</td> <td>Other</td> </tr><tr><td>one</td><td>two</td></tr></tbody></table><p>After</p>';
    const saved = provider.htmlToMarkdown(input, createTextDocument(''));
    assert.match(saved, /^\| Heading \| Other \|\n\| --: \| --- \|/);
    const domino = require('@mixmark-io/domino');
    const root = domino.createWindow(new MarkdownDocument(createTextDocument(saved)).toHtml()).document;
    assert.equal(root.querySelectorAll('table').length, 1);
    assert.equal(root.querySelectorAll('.mdw-opaque-source').length, 0);
    root.querySelector('td').textContent = 'Changed';
    const changed = provider.htmlToMarkdown(root.body.innerHTML, createTextDocument(saved));
    assert.match(changed, /\| Changed \| two \|/);
});

test('new links encode whitespace and retain their labels and titles after reopening', () => {
    const provider = new MarkdownEditorProvider({});
    const domino = require('@mixmark-io/domino');
    for (const href of ['./Meeting notes.md', 'https://example.com/a b', './日本 語.md', './a%20b.md']) {
        const html = `<p><a href="${href}" title="A &quot;title&quot;">Meeting notes</a></p>`;
        const saved = provider.htmlToMarkdown(html, createTextDocument(''));
        const root = domino.createWindow(new MarkdownDocument(createTextDocument(saved)).toHtml()).document;
        const link = root.querySelector('a');
        assert.ok(link, saved);
        assert.equal(link.textContent, 'Meeting notes');
        assert.equal(decodeURI(link.getAttribute('href')), decodeURI(href));
        assert.equal(link.getAttribute('title'), 'A "title"');
        assert.equal(provider.htmlToMarkdown(root.body.innerHTML, createTextDocument(saved)), saved);
    }
});

test('editing text beside a local image preserves ampersands and encoded filename characters', () => {
    const domino = require('@mixmark-io/domino');
    for (const destination of ['foo&bar.png', 'foo%26bar.png', 'foo%22bar.png', 'foo%2520bar.png']) {
        const source = `![pic](${destination}) hello\n`;
        const document = createTextDocument(source);
        const resolved = [];
        const webview = { asWebviewUri: uri => {
            resolved.push(uri.fsPath);
            return `webview-resource:${encodeURI(uri.fsPath)}`;
        } };
        const html = new MarkdownDocument(document, webview).toHtml();
        const window = domino.createWindow(html);
        assert.deepEqual(resolved, [], 'local paths must await host validation');
        assert.equal(window.document.querySelector('img').getAttribute('src'), null);
        assert.equal(window.document.querySelector('img').getAttribute('data-md-path'), destination);
        window.document.querySelector('p').lastChild.nodeValue = ' changed';
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(window.document.body.innerHTML, document);
        assert.equal(output, `![pic](${destination}) changed\n`);
    }
});

test('merged and ragged external tables retain every cell after reopening and editing', () => {
    const provider = new MarkdownEditorProvider({});
    const domino = require('@mixmark-io/domino');
    for (const [html, expected] of [
        ['<table><tr><th colspan="2">Group</th></tr><tr><td>first</td><td>SECOND</td></tr></table>', [['Group', ''], ['first', 'SECOND']]],
        ['<table><tr><td>Group</td></tr><tr><td>first</td><td>SECOND</td></tr></table>', [['Group', ''], ['first', 'SECOND']]],
        ['<table><tr><th>A</th><th>B</th></tr><tr><td rowspan="2">Group</td><td>first</td></tr><tr><td>SECOND</td></tr></table>', [['A', 'B'], ['Group', 'first'], ['', 'SECOND']]],
        ['<table><tr><th>A</th><th>B</th></tr><tr><td rowspan="0">Group</td><td>first</td></tr><tr><td>SECOND</td></tr></table>', [['A', 'B'], ['Group', 'first'], ['', 'SECOND']]],
    ]) {
        const saved = provider.htmlToMarkdown(html, createTextDocument(''));
        const doc = domino.createWindow(new MarkdownDocument(createTextDocument(saved)).toHtml()).document;
        assert.deepEqual(Array.from(doc.querySelectorAll('tr'), row => Array.from(row.cells, cell => cell.textContent)), expected, saved);
        doc.querySelector('td').textContent += ' edited';
        const resaved = provider.htmlToMarkdown(doc.body.innerHTML, createTextDocument(saved));
        assert.ok(resaved.includes('SECOND'), resaved);
        assert.equal(provider.htmlToMarkdown(new MarkdownDocument(createTextDocument(resaved)).toHtml(), createTextDocument(resaved)), resaved);
    }
});

test('extreme table spans are flattened without multiplying content or losing cells', () => {
    const provider = new MarkdownEditorProvider({});
    const html = '<table><tr><th colspan="1000" rowspan="200">Group</th></tr>' +
        Array.from({ length: 199 }, (_, i) => `<tr><td>cell-${i}</td></tr>`).join('') + '</table>';
    const saved = provider.htmlToMarkdown(html, createTextDocument(''));
    assert.ok(saved.length < 10_000);
    for (let i = 0; i < 199; i++) assert.ok(saved.includes(`cell-${i}`));
    const loaded = new MarkdownDocument(createTextDocument(saved)).toHtml();
    assert.equal(provider.htmlToMarkdown(loaded, createTextDocument(saved)), saved);
});

test('Markdown clipboard output includes formatting, structure, code and math without a document-ending newline', () => {
    const provider = new MarkdownEditorProvider({});
    const html = '<h2>Heading</h2><p><strong>bold</strong> <em>italic</em> <a href="./note.md">link</a> <code>code</code></p><ul><li>item<ul><li>nested</li></ul></li></ul><pre><code class="language-js">let a = 1;\n</code></pre><p><span data-mdw-math="inline">x^2</span></p><table><thead><tr><th>H</th></tr></thead><tbody><tr><td>V</td></tr></tbody></table>';
    const markdown = provider.htmlToClipboardMarkdown(html, createTextDocument(''));
    assert.match(markdown, /^## Heading\n/);
    assert.match(markdown, /\*\*bold\*\* \*italic\* \[link\]\(\.\/note\.md\) `code`/);
    assert.match(markdown, /[*-] item\n  [*-] nested/);
    assert.match(markdown, /```js\nlet a = 1;\n```/);
    assert.match(markdown, /\$x\^2\$/);
    assert.match(markdown, /\| H \|\n\| --- \|\n\| V \|/);
    assert.equal(markdown.endsWith('\n'), false);
});

test('Markdown clipboard links and images are self-contained even when the document uses references', () => {
    const source = '[link][ref] and ![image][img]\n\n[ref]: ./note.md "Title"\n[img]: ./image.png\n';
    const document = createTextDocument(source);
    const html = new MarkdownDocument(document).toHtml();
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToClipboardMarkdown(html.replace(/<pre\b[\s\S]*?<\/pre>/g, ''), document);
    assert.match(markdown, /\[link\]\(\.\/note\.md "Title"\)/);
    assert.match(markdown, /!\[image\]\(\.\/image\.png\)/);
    assert.doesNotMatch(markdown, /\[ref\]|\[img\]|MDW/);
});

test('resizing reference images keeps their sizes and original targets across editor snapshots', async () => {
    const imagePath = encodeURI('images/手順書/日本語の画面.png');
    for (const [original, resized] of [
        ['![図][画像]', '![図|96x48][画像]'],
        ['![画像][]', '![画像|96x48][画像]'],
        ['![画像]', '![画像|96x48][画像]'],
        ['[![図][画像]][資料]', '[![図|96x48][画像]][資料]'],
        ['| 列 |\n| --- |\n| ![図][画像] |', '| 列 |\n| --- |\n| ![図\\|96x48][画像] |'],
    ]) {
        const definitions = `\n\n[画像]: ${imagePath} "設定画面"\n[資料]: https://example.com/\n`;
        const source = original + definitions;
        await withEditableDocument(source, (editor, domUtils) => {
            const image = editor.querySelector('img');
            image.alt += '|96x48';
            image.setAttribute('width', '96');
            const provider = new MarkdownEditorProvider({});
            const snapshot = domUtils.getCleanedHTML({ canonicalImages: true });
            const saved = provider.htmlToMarkdown(snapshot, createTextDocument(source));
            assert.equal(saved, resized + definitions);
            assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(saved)), saved);
            const reopened = convert(saved);
            assert.match(reopened.html, /alt="[^"]*\|96x48"/);
            assert.equal(reopened.markdown, saved);
        });
    }
});

test('Markdown clipboard footnotes keep their body and inline reference links', () => {
    const source = 'body[^a]\n\n[^a]: see [link][ref]\n\n[ref]: ./note.md\n';
    const document = createTextDocument(source);
    const html = new MarkdownDocument(document).toHtml().replace(/<pre\b[\s\S]*?<\/pre>/g, '');
    const markdown = new MarkdownEditorProvider({}).htmlToClipboardMarkdown(html, document);
    assert.match(markdown, /body\[\^a\]/);
    assert.match(markdown, /\[\^a\]: see \[link\]\(\.\/note\.md\)/);
    assert.doesNotMatch(markdown, /\[ref\]|MDW/);
});

async function withEditableDocument(source, callback) {
    const fs = require('node:fs');
    const domino = require('@mixmark-io/domino');
    const moduleSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'DOMUtils.js'), 'utf8');
    const { DOMUtils } = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`);
    const html = new MarkdownDocument(createTextDocument(source)).toHtml();
    const window = domino.createWindow(`<div id="editor">${html}</div>`);
    window.getSelection = () => null;
    const editor = window.document.getElementById('editor');
    Object.getPrototypeOf(editor.querySelectorAll('a')).forEach = Array.prototype.forEach;
    const previous = { Node: global.Node, NodeFilter: global.NodeFilter, document: global.document, window: global.window };
    Object.assign(global, { Node: window.Node, NodeFilter: window.NodeFilter, document: window.document, window });
    try {
        // Include sanitization and task normalization, which run before the
        // editor becomes editable and must not change the document's meaning.
        const domUtils = new DOMUtils(editor);
        const loading = editorLoading(editor, domUtils);
        loading.initialize();
        return await callback(editor, domUtils, window.document, loading.cleanup);
    } finally {
        Object.assign(global, previous);
    }
}

for (const { name, source } of require('./fixtures/markdown-source.json')) {
    test(`original Markdown survives editor cleanup and repeated conversion: ${name}`, async () => {
        await withEditableDocument(source, (editor, domUtils) => {
            const provider = new MarkdownEditorProvider({});
            const snapshot = domUtils.getCleanedHTML();
            const markdown = provider.htmlToMarkdown(snapshot, createTextDocument(source));
            assert.equal(markdown, source);
            assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(markdown)), source);
        });
    });
    if (name !== 'unterminated fence') {
        test(`editing another paragraph preserves existing source: ${name}`, async () => {
            const input = `${source}\n\nEDIT TARGET\n`;
            await withEditableDocument(input, (editor, domUtils) => {
                const paragraphs = editor.querySelectorAll('p');
                const target = Array.from(paragraphs).find(node => node.textContent === 'EDIT TARGET');
                assert.ok(target, 'The editable paragraph must be outside the original block');
                target.textContent = 'Changed';
                const provider = new MarkdownEditorProvider({});
                const snapshot = domUtils.getCleanedHTML();
                const output = provider.htmlToMarkdown(snapshot, createTextDocument(input));
                assert.equal(output, `${source}\n\nChanged\n`);
                assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(output)), output);
            });
        });
    }
}

test('editing prose retains unchanged inline syntax and necessary escaping', async () => {
    const source = 'Before _italic_ and foo_bar _ with `code_x` and ![a\\]b](./画像.png).\n';
    await withEditableDocument(source, (editor, domUtils) => {
        editor.querySelector('p').firstChild.nodeValue = 'After ';
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.equal(output, source.replace('Before', 'After'));
    });
});

test('loading literal task markers never turns text or inline code into checkboxes', async () => {
    for (const literal of ['\\[x\\] literal', '`[x] literal`', '**[ ] literal**']) {
        const source = `- ${literal}\n\nBody\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            assert.equal(editor.querySelectorAll('input').length, 0, source);
            editor.lastElementChild.textContent = 'Changed';
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            assert.equal(output, source.replace('Body', 'Changed'));
            assert.equal(convert(output).markdown, output);
        });
    }
});

test('loaded blocked links stay inert and retain their destinations across unrelated edits', async () => {
    for (const href of ['tel:+8112345678', 'vscode://file/workspace/a.md', 'ftp://example.com/file.zip', 'javascript:alert(1)', 'data:text/html,example']) {
        for (const reference of [false, true]) {
            const source = (reference ? `[link][ref]\n\n[ref]: ${href}\n` : `[link](${href})\n`) + '\nBody\n';
            await withEditableDocument(source, (editor, domUtils) => {
                const link = editor.querySelector('a');
                assert.ok(link, source);
                assert.equal(link.getAttribute('href'), null);
                assert.equal(link.getAttribute('data-mdw-preserved-href'), href);
                editor.lastElementChild.textContent = 'Changed';
                const provider = new MarkdownEditorProvider({});
                const output = provider.htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
                assert.equal(output, source.replace('Body', 'Changed'));
                assert.equal(convert(output).markdown, output);
            });
        }
    }
});

test('untrusted clipboard HTML cannot retain blocked destinations through private metadata', async () => {
    await withEditableDocument('Body\n', (editor, domUtils, document) => {
        const fragment = document.createElement('div');
        fragment.innerHTML = '<a href="javascript:alert(1)" data-mdw-preserved-href="javascript:alert(1)">first</a>' +
            '<a data-mdw-preserved-href="tel:123">second</a>';
        editorLoading(editor, domUtils).sanitize(fragment);
        assert.equal(fragment.querySelectorAll('a,[data-mdw-preserved-href]').length, 0);
        assert.equal(fragment.textContent, 'firstsecond');
    });
});

test('changing a formerly blocked link keeps the newly selected destination', async () => {
    const source = '[link](tel:123)\n';
    await withEditableDocument(source, (editor, domUtils) => {
        editor.querySelector('a').setAttribute('href', 'https://example.com');
        assert.equal(new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source)),
            '[link](https://example.com)\n');
    });
});

test('existing empty-label and empty-destination links survive loading and editing', async () => {
    for (const link of ['[](./important.md)', '[ ](./important.md)', '[self]()']) {
        const source = `${link}\n\nBody\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            assert.equal(editor.querySelectorAll('a').length, 1);
            editor.lastElementChild.textContent = 'Changed';
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            assert.equal(output, source.replace('Body', 'Changed'));
        });
    }
    const provider = new MarkdownEditorProvider({});
    assert.equal(provider.htmlToMarkdown('<p>before<a href="./important.md"></a>after</p>', createTextDocument('')),
        'before[](./important.md)after\n');
});

test('editing literal dollars and escaped HTML keeps them literal after reopening', async () => {
    for (const source of ['Literal \\$x\\$ keep\n', 'Literal \\<T> keep\n', 'Literal \\<kbd>Ctrl\\</kbd> keep\n']) {
        await withEditableDocument(source, (editor, domUtils, document) => {
            const expected = editor.querySelector('p').textContent + ' changed';
            editor.querySelector('p').appendChild(document.createTextNode(' changed'));
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            const root = require('@mixmark-io/domino').createWindow(convert(output).html).document;
            assert.equal(root.querySelector('p').textContent, expected);
            assert.equal(root.querySelectorAll('[data-mdw-math],[data-mdw-opaque-source]').length, 0, output);
            assert.equal(convert(output).markdown, output);
        });
    }
});

test('blocking remote images keeps their original alt text and Markdown paths', async () => {
    for (const alt of ['', ' ', 'caption']) {
        const source = `![${alt}](https://example.com/image.png)\n\nBody\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            assert.equal(editor.querySelector('img').getAttribute('alt'), alt);
            editor.lastElementChild.textContent = 'Changed';
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            assert.equal(output, source.replace('Body', 'Changed'));
        });
    }
});

test('editing link labels retains literal backslashes, quotes and whitespace in titles', async () => {
    for (const title of ['a\\\\_b', 'a\\\\\\"b', 'a  b', 'a\tb']) {
        const source = `[link](./a.md "${title}")\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            const expected = editor.querySelector('a').getAttribute('title');
            editor.querySelector('a').textContent = 'Changed';
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            const root = require('@mixmark-io/domino').createWindow(convert(output).html).document;
            assert.equal(root.querySelector('a').getAttribute('title'), expected, output);
            assert.equal(convert(output).markdown, output);
        });
    }
});

test('editing prose keeps existing literal punctuation and Windows paths without added escapes', async () => {
    for (const [source, updated] of [
        ['a * b, [x], #tag, 1. word\n', 'a * b, [x], #tag, 1. word changed'],
        ['a * b, [x], #tag, 1. word\n', 'a * c, [x], #tag, 1. word'],
        ['C:\\Users\\name\\file.md\n', 'C:\\Users\\name\\file.md changed'],
        ['C:\\Users\\name\\file.md\n', 'C:\\Users\\name\\other.md'],
    ]) {
        await withEditableDocument(source, (editor, domUtils) => {
            editor.querySelector('p').textContent = updated;
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            assert.equal(output, `${updated}\n`);
            assert.equal(convert(output).markdown, output);
        });
    }
});

test('literal spelling preservation keeps required escapes when neighboring text gains syntax', async () => {
    const source = 'a * b, [x]\n\n[r]: ./target.md\n';
    for (const updated of ['a *b* [x](u)', '* item', '***', '[r]']) {
        await withEditableDocument(source, (editor, domUtils) => {
            editor.querySelector('p').textContent = updated;
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            const root = require('@mixmark-io/domino').createWindow(convert(output).html).document;
            assert.equal(root.querySelector('p').textContent, updated, output);
            assert.equal(root.querySelectorAll('em,strong,a,ul,hr').length, 0, output);
        });
    }
});

test('literal spelling preservation leaves unchanged escaped blocks, inline code and destinations intact', async () => {
    const source = 'a * b [x] with `literal \\\\Users` and [link](a%5Cb.md)\n\n' +
        'Keep \\* and \\[x\\] exactly.\n\n```text\n\\\\Users\n```\n';
    await withEditableDocument(source, (editor, domUtils, document) => {
        editor.querySelector('p').appendChild(document.createTextNode(' changed'));
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.equal(output, source.replace('](a%5Cb.md)\n', '](a%5Cb.md) changed\n'));
        assert.equal(convert(output).markdown, output);
    });
});

test('replacing a selected anchor with the same Unicode character keeps the user replacement', async () => {
    await withEditableDocument('Body\n', (editor, domUtils, document, cleanup) => {
        const node = document.createTextNode('\u200b');
        node.mdwCaretAnchor = '\u200b';
        const paragraph = editor.querySelector('p');
        paragraph.textContent = '';
        paragraph.appendChild(node);
        domUtils.recordCaretAnchorInput({
            startContainer: node, endContainer: node, commonAncestorContainer: node,
            startOffset: 0, endOffset: 1, collapsed: false,
        }, 'insertFromPaste', '\u200b');
        // Saving the beforeinput checkpoint still excludes the original anchor.
        assert.equal(domUtils.getCleanedHTML(), '<p></p>');
        node.nodeValue = '\u200b';
        domUtils.commitCaretAnchorInput();
        cleanup();
        assert.equal(node.textContent, '\u200b');
        assert.match(domUtils.getCleanedHTML(), /\u200b/);
    });
});

test('typing before an anchor tracks its position without deleting a matching user character', async () => {
    await withEditableDocument('Body\n', (editor, domUtils, document, cleanup) => {
        const node = document.createTextNode('\u200b');
        node.mdwCaretAnchor = '\u200b';
        const paragraph = editor.querySelector('p');
        paragraph.textContent = '';
        paragraph.appendChild(node);
        domUtils.recordCaretAnchorInput({
            startContainer: node, endContainer: node, commonAncestorContainer: node,
            startOffset: 0, endOffset: 0, collapsed: true,
        }, 'insertText', '\u200btext');
        assert.equal(domUtils.getCleanedHTML(), '<p></p>');
        node.nodeValue = '\u200btext\u200b';
        domUtils.commitCaretAnchorInput();
        assert.equal(domUtils.getCleanedHTML(), '<p>\u200btext</p>');
        cleanup();
        assert.equal(node.textContent, '\u200btext');
    });
});

test('Undo and Redo retain caret provenance without deleting user zero-width text', async () => {
    const fs = require('node:fs');
    const moduleSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/StateManager.js'), 'utf8');
    const { StateManager } = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`);
    const source = '`a\u200bb\u2060c\ufeffd`\n\nBody\n';
    await withEditableDocument(source, (editor, domUtils, document, cleanup) => {
        const paragraph = editor.lastElementChild;
        const node = document.createTextNode('\u200bBody');
        node.mdwCaretAnchor = { character: '\u200b', text: '\u200b', offset: 0 };
        paragraph.textContent = '';
        paragraph.appendChild(node);
        editor.focus = () => {};
        const history = new StateManager(editor, {}, {
            getComparableHtml: () => domUtils.getCleanedHTML({ historyComparable: true }),
        });
        history.saveSelection = () => null;
        const provider = new MarkdownEditorProvider({});
        const normalize = () => { cleanup(); domUtils.ensureInlineCodeSpaces(); };
        const markdown = () => provider.htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        try {
            history.seedState();
            node.nodeValue = '\u200bEdited';
            history.saveState();
            for (let pass = 0; pass < 2; pass++) {
                assert.equal(history.performUndo(normalize), true);
                assert.equal(markdown(), source);
                assert.equal(history.performRedo(normalize), true);
                assert.equal(markdown(), source.replace('Body', 'Edited'));
            }
            assert.equal(history.undoHistoryBytes,
                history.undoStack.reduce((bytes, state) => bytes + history.getStateByteSize(state), 0));
        } finally {
            history.clearHistory();
        }
    });
});

test('new literal punctuation remains literal instead of becoming Markdown structure', () => {
    const provider = new MarkdownEditorProvider({});
    for (const literal of ['- item', '`foo`', '[ ]', '[x]', 'foo\\_bar']) {
        const output = provider.htmlToMarkdown(`<p>${literal}</p>`, createTextDocument(''));
        const html = new MarkdownDocument(createTextDocument(output)).toHtml();
        assert.doesNotMatch(html, /<(?:ul|pre|code|input)\b/);
        assert.equal(require('@mixmark-io/domino').createWindow(html).document.body.textContent.trim(), literal);
    }
});

for (const [tag, renderedTag] of [['strong', 'strong'], ['b', 'strong'], ['em', 'em'], ['i', 'em']]) {
    test(`${tag} uses readable punctuation boundaries without changing visible text on reload`, () => {
        const provider = new MarkdownEditorProvider({});
        for (const [before, selected, after] of [
            ['前', '「文字」', '後'], ['前', '「文字', '後'], ['前', '文字」', '後'],
            ['前', '【必須】', '後'], ['前', '『文字』', '後'], ['a', '(text)', 'b'],
            ['前', '[文字]', '後'], ['前', '`文字`', '後'], ['前', '「', '後'],
            ['😀', '「文字」', '😺'], ['', '「文字」', ''], ['前 ', '「文字」', ' 後'],
            ['、', '「文字」', '。'], ['前', 'plain', '後'], ['前', '😀文字', '後']
        ]) {
            const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const html = `<p>${escape(before)}<${tag}>${escape(selected)}</${tag}>${escape(after)}</p>`;
            const source = `${before}${selected}${after}\n`;
            const markdown = provider.htmlToMarkdown(html, createTextDocument(source));
            const rendered = require('@mixmark-io/domino').createWindow(
                new MarkdownDocument(createTextDocument(markdown)).toHtml()
            ).document;
            assert.equal(rendered.querySelector('p').textContent, before + selected + after, markdown);
            const punctuation = /[\p{P}\p{S}]/u;
            const ordinaryOutside = (text, opening) => !!text && ((opening && text.length > 1) || (!/\s/u.test(text) && !punctuation.test(text)));
            const unsafe = (punctuation.test(Array.from(selected)[0]) && ordinaryOutside(Array.from(before).at(-1), true)) ||
                (punctuation.test(Array.from(selected).at(-1)) && ordinaryOutside(Array.from(after)[0], false));
            const expected = unsafe
                ? selected.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '') : selected;
            const formatted = selected.startsWith('`') && unsafe ? '' : expected;
            assert.equal(rendered.querySelector(renderedTag)?.textContent || '', formatted, markdown);
            assert.doesNotMatch(markdown, /MDW|&#\d+;|<(?:strong|b|em|i)\b/);

            const reloaded = provider.htmlToMarkdown(rendered.body.innerHTML, createTextDocument(markdown));
            assert.equal(reloaded, markdown, 'Reload must keep the readable boundary spelling');
        }
    });
}

test('punctuation emphasis keeps nested formatting, links and adjacent code after reload', () => {
    const cases = [
        ['<p>外<strong>前<em>「文字」</em>後</strong>文</p>', '外前「文字」後文', 'strong em', '文字'],
        ['<p>前<strong><em>「文字」</em></strong>後</p>', '前「文字」後', 'strong', '文字'],
        ['<p>X<em>a</em><strong>「b」</strong>Y</p>', 'Xa「b」Y', 'strong', 'b'],
        ['<p>前<strong><a href="./note.md">「文字」</a></strong>後</p>', '前「文字」後', 'a', '「文字」'],
        ['<p><code>前</code><strong>「文字」</strong><code>後</code></p>', '前「文字」後', 'strong', '「文字」']
    ];
    for (const [html, text, selector, selected] of cases) {
        const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, createTextDocument(''));
        const root = require('@mixmark-io/domino').createWindow(new MarkdownDocument(createTextDocument(markdown)).toHtml()).document;
        assert.equal(root.querySelector('p').textContent, text, markdown);
        assert.equal(root.querySelector(selector)?.textContent, selected, markdown);
        if (html.includes('<code>')) {
            assert.deepEqual(Array.from(root.querySelectorAll('code')).map(code => code.textContent), ['前', '後']);
        }
        if (html.includes('<a ')) assert.equal(root.querySelector('a').getAttribute('href'), './note.md');
        if (html.includes('<em>a</em>')) assert.equal(root.querySelector('em')?.textContent, 'a');
        if (html.includes('<strong><em>')) assert.equal(root.querySelector('em')?.textContent, '文字');
        assert.doesNotMatch(markdown, /&#\d+;/);
    }
});

test('punctuation bold survives editing in lists and table cells and copying as Markdown', () => {
    const provider = new MarkdownEditorProvider({});
    const fragments = [
        '<ul><li>前<strong>「文字」</strong>後</li></ul>',
        '<table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>前<strong>「文字」</strong>後</td></tr></tbody></table>'
    ];
    for (const html of fragments) {
        const markdown = provider.htmlToMarkdown(html, createTextDocument(''));
        const rendered = require('@mixmark-io/domino').createWindow(new MarkdownDocument(createTextDocument(markdown)).toHtml()).document;
        const element = rendered.querySelector(html.startsWith('<ul>') ? 'li' : 'td');
        assert.equal(element.textContent, '前「文字」後', markdown);
        assert.equal(element.querySelector('strong')?.textContent, '文字', markdown);
        const edited = provider.htmlToMarkdown(rendered.body.innerHTML + '<p>追記</p>', createTextDocument(markdown));
        const reloaded = require('@mixmark-io/domino').createWindow(convert(edited).html).document;
        assert.equal(reloaded.querySelector('strong')?.textContent, '文字', edited);
    }
    const clipboard = provider.htmlToClipboardMarkdown('<p>前<strong>「文字」</strong>後</p>', createTextDocument(''));
    assert.equal(require('@mixmark-io/domino').createWindow(convert(clipboard).html).document.querySelector('strong')?.textContent, '文字');
});

test('fixing new punctuation emphasis leaves code and preserved literal Markdown untouched', () => {
    const source = '前「文字」後\n\n`前**「literal」**後`\n\n```text\n前**「literal」**後\n```\n';
    const document = createTextDocument(source);
    const root = require('@mixmark-io/domino').createWindow(new MarkdownDocument(document).toHtml()).document;
    root.querySelector('p').innerHTML = '前<strong>「文字」</strong>後';
    const output = new MarkdownEditorProvider({}).htmlToMarkdown(root.body.innerHTML, document);
    assert.ok(output.includes('`前**「literal」**後`'));
    assert.ok(output.includes('```text\n前**「literal」**後\n```'));
    const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
    assert.equal(rendered.querySelector('strong')?.textContent, '文字');
    assert.deepEqual(Array.from(rendered.querySelectorAll('code')).map(code => code.textContent),
        ['前**「literal」**後', '前**「literal」**後\n']);
});

test('bracket bold saves readable Japanese without encoding neighbors or deleting literal stars', () => {
    const provider = new MarkdownEditorProvider({});
    assert.equal(provider.htmlToMarkdown('<p>これは<strong>「テスト」</strong>です</p>', createTextDocument('')),
        'これは「**テスト**」です\n');
    const markdown = provider.htmlToMarkdown('<p>これは<strong>**「テスト」**</strong>です</p>', createTextDocument(''));
    assert.doesNotMatch(markdown, /&#\d+;/);
    const root = require('@mixmark-io/domino').createWindow(convert(markdown).html).document;
    assert.equal(root.querySelector('p').textContent, 'これは**「テスト」**です');
    assert.equal(root.querySelector('strong')?.textContent, 'テスト');
});

test('new images escape alt brackets, backslashes and quoted titles', () => {
    const html = '<p><img src="./x.png" alt="a]b\\c[d" title="a &quot;quote&quot;"></p>';
    const output = new MarkdownEditorProvider({}).htmlToMarkdown(html, createTextDocument(''));
    const rendered = new MarkdownDocument(createTextDocument(output)).toHtml();
    const image = require('@mixmark-io/domino').createWindow(rendered).document.querySelector('img');
    assert.ok(image);
    assert.equal(image.getAttribute('alt'), 'a]b\\c[d');
    assert.equal(image.getAttribute('title'), 'a "quote"');
});

test('literal punctuation beside links and strikethrough stays literal after saving', () => {
    const domino = require('@mixmark-io/domino');
    for (const [html, selector, text] of [
        ['<p>!<a href="foo">x</a> hello</p>', 'a', '!x hello'],
        ['<p><span>!</span><span><a href="foo">x</a></span> hello</p>', 'a', '!x hello'],
        ['<p>~<del>x</del> hello</p>', 'del', '~x hello'],
        ['<p>~~<del>x</del>~~ hello</p>', 'del', '~~x~~ hello'],
        ['<p><span>~</span><s>x</s><span>~</span> hello</p>', 'del', '~x~ hello'],
    ]) {
        for (const source of ['', selector === 'a' ? '[x](foo) hello\n' : '~~x~~ hello\n']) {
            const provider = new MarkdownEditorProvider({});
            const markdown = provider.htmlToMarkdown(html, createTextDocument(source));
            const root = domino.createWindow(new MarkdownDocument(createTextDocument(markdown)).toHtml()).document;
            assert.equal(root.querySelector('p')?.textContent, text, markdown);
            assert.equal(root.querySelector(selector)?.textContent, 'x', markdown);
            assert.ok(!root.querySelector('img,pre'), markdown);
            assert.equal(provider.htmlToMarkdown(root.body.innerHTML, createTextDocument(markdown)), markdown);
        }
    }
});

test('literal punctuation protection leaves ordinary text, code, images and destinations intact', () => {
    const source = 'Hello! ~text~ ![image](a!~b.png) [link](a!~b.md) `!~`\n\n```text\n!~\n```\n';
    const document = createTextDocument(source);
    const html = new MarkdownDocument(document).toHtml();
    assert.equal(new MarkdownEditorProvider({}).htmlToMarkdown(html, document), source);
    const rendered = require('@mixmark-io/domino').createWindow(html).document;
    rendered.querySelector('p').appendChild(rendered.createTextNode(' added!'));
    const output = new MarkdownEditorProvider({}).htmlToMarkdown(rendered.body.innerHTML, document);
    assert.match(output, /^Hello! ~text~ /);
    assert.match(output, /!\[image\]\(a!~b\.png\) \[link\]\(a!~b\.md\) `!~` added!/);
    assert.match(output, /```text\n!~\n```/);
});

test('editing literal tildes does not introduce strikethrough after saving', () => {
    const domino = require('@mixmark-io/domino');
    for (const source of ['~ foo~ after\n', '~ [x](u)~ after\n', '~ $x$~ after\n']) {
        const document = createTextDocument(source);
        const root = domino.createWindow(new MarkdownDocument(document).toHtml()).document;
        const paragraph = root.querySelector('p');
        assert.equal(root.querySelectorAll('del').length, 0);
        paragraph.firstChild.data = paragraph.firstChild.data.replace('~ ', '~');
        const expected = paragraph.textContent;
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(root.body.innerHTML, document);
        const reopened = domino.createWindow(convert(output).html).document;
        assert.equal(reopened.querySelectorAll('del').length, 0, output);
        assert.equal(reopened.querySelector('p').textContent, expected, output);
        if (source.includes('[x]')) assert.equal(reopened.querySelector('a')?.textContent, 'x', output);
        if (source.includes('$x$')) assert.equal(reopened.querySelector('[data-mdw-math]')?.textContent, 'x', output);
        assert.equal(new MarkdownEditorProvider({}).htmlToMarkdown(reopened.body.innerHTML, createTextDocument(output)), output);
    }
});

test('new literal tildes stay literal across text nodes, links, math and tables', () => {
    const domino = require('@mixmark-io/domino');
    const formula = '<span data-mdw-math="inline" contenteditable="false">x</span>';
    for (const content of ['~foo~', '<span>~</span>foo<span>~</span>', '~<a href="u">x</a>~', `~${formula}~`]) {
        for (const html of [`<p>${content}</p>`, `<table><thead><tr><th>H</th></tr></thead><tbody><tr><td>${content}</td></tr></tbody></table>`]) {
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(html, createTextDocument(''));
            const reopened = domino.createWindow(convert(output).html).document;
            assert.equal(reopened.querySelectorAll('del').length, 0, output);
            assert.equal(reopened.querySelector(html.startsWith('<p>') ? 'p' : 'td').textContent,
                content.includes('foo') ? '~foo~' : '~x~', output);
        }
    }
    const formatted = new MarkdownEditorProvider({}).htmlToMarkdown('<p><del>foo</del> ~ bar ~</p>', createTextDocument(''));
    const root = domino.createWindow(convert(formatted).html).document;
    assert.equal(root.querySelector('del')?.textContent, 'foo');
    assert.equal(root.querySelector('p').textContent, 'foo ~ bar ~');
});

test('literal bangs before reference links do not turn them into reference images', () => {
    const source = '[x][ref] hello\n\n[ref]: foo\n';
    const document = createTextDocument(source);
    const root = require('@mixmark-io/domino').createWindow(new MarkdownDocument(document).toHtml()).document;
    const paragraph = root.querySelector('p');
    paragraph.insertBefore(root.createTextNode('!'), paragraph.firstChild);
    const output = new MarkdownEditorProvider({}).htmlToMarkdown(root.body.innerHTML, document);
    const reopened = require('@mixmark-io/domino').createWindow(convert(output).html).document;
    assert.equal(reopened.querySelector('a')?.textContent, 'x', output);
    assert.equal(reopened.querySelector('p').textContent, '!x hello', output);
    assert.ok(!reopened.querySelector('img'), output);
    assert.ok(output.includes('[ref]: foo'));
});

test('changing code preserves original zero-width characters while caret anchors are removed', async () => {
    const source = '`a\u200bb`\n\n```text\na\u2060b\ufeffc\n```\n';
    await withEditableDocument(source, (editor, domUtils, document) => {
        editor.querySelector('pre code').textContent += 'Changed\n';
        const anchor = document.createTextNode('\u200b');
        anchor.mdwCaretAnchor = '\u200b';
        editor.querySelector('p').appendChild(anchor);
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.equal(output, '`a\u200bb`\n\n```text\na\u2060b\ufeffc\nChanged\n```\n');
    });
});

test('editing a table preserves pipes in unchanged code, emphasis, links and images', async () => {
    for (const inline of ['`x\\|y`', '**x\\|y**', '[x\\|y](a.md)', '![x\\|y](a.png)']) {
        const source = `| a | b |\n| --- | --- |\n| ${inline} | z |\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            editor.querySelector('th').textContent = 'Changed';
            const provider = new MarkdownEditorProvider({});
            const snapshot = domUtils.getCleanedHTML();
            const output = provider.htmlToMarkdown(snapshot, createTextDocument(source));
            assert.equal(output, source.replace('| a |', '| Changed |'));
            const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
            assert.equal(rendered.querySelectorAll('td').length, 2);
            assert.equal(rendered.querySelectorAll('td')[1].textContent, 'z');
            assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(output)), output);
        });
    }
});

test('moving existing prose code into a table escapes its pipes for the new context', async () => {
    const source = '`x|y`\n\n| a |\n| --- |\n| z |\n';
    await withEditableDocument(source, (editor, domUtils) => {
        const code = editor.querySelector('code');
        const cell = editor.querySelector('td');
        cell.textContent = '';
        cell.appendChild(code.cloneNode(true));
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
        assert.equal(rendered.querySelectorAll('td').length, 1);
        assert.equal(rendered.querySelector('td code').textContent, 'x|y');
    });
});

test('editing around underscore emphasis retains formatting after reload', async () => {
    for (const [inline, tag] of [['_italic_', 'em'], ['__bold__', 'strong']]) {
        for (const side of ['before', 'after']) {
            const source = `a ${inline} b\n`;
            await withEditableDocument(source, (editor, domUtils) => {
                const paragraph = editor.querySelector('p');
                if (side === 'before') paragraph.firstChild.nodeValue = 'a';
                else paragraph.lastChild.nodeValue = 'b';
                const provider = new MarkdownEditorProvider({});
                const snapshot = domUtils.getCleanedHTML();
                const output = provider.htmlToMarkdown(snapshot, createTextDocument(source));
                const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
                assert.equal(rendered.querySelector(tag).textContent, tag === 'em' ? 'italic' : 'bold');
                assert.equal(rendered.querySelector('p').textContent, paragraph.textContent);
                assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(output)), output);
            });
        }
    }
});

test('list continuation breaks survive unrelated edits and editing the list itself', async () => {
    for (const breakPrefix of ['', '  ', '\\']) {
        const source = `- one${breakPrefix}\n  two\n\nEDIT TARGET\n`;
        for (const editList of [false, true]) {
            await withEditableDocument(source, (editor, domUtils) => {
                if (editList) editor.querySelector('li').firstChild.nodeValue = 'Changed';
                else editor.querySelector('p').textContent = 'Changed';
                const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
                assert.equal(output, source.replace(editList ? 'one' : 'EDIT TARGET', 'Changed'));
                const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
                assert.ok(rendered.querySelector('li br'));
                assert.equal(rendered.querySelector('li').textContent, editList ? 'Changedtwo' : 'onetwo');
            });
        }
    }
});

test('newly pasted zero-width characters survive input cleanup, code normalization and saving', async () => {
    const text = 'a\u200bb\u2060c\ufeffd';
    for (const [source, selector, expected] of [
        ['ab\n', 'p', `${text}\n`],
        ['`ab`\n', 'code', `\`${text}\`\n`],
        ['```text\nab\n```\n', 'code', `\`\`\`text\n${text}\n\`\`\`\n`],
        ['| H |\n| --- |\n| ab |\n', 'td', `| H |\n| --- |\n| ${text} |\n`],
        ['| H |\n| --- |\n| `ab` |\n', 'code', `| H |\n| --- |\n| \`${text}\` |\n`],
    ]) {
        await withEditableDocument(source, (editor, domUtils, _document, cleanup) => {
            editor.querySelector(selector).textContent = text + (source.startsWith('```') ? '\n' : '');
            cleanup();
            domUtils.ensureInlineCodeSpaces();
            const snapshot = domUtils.getCleanedHTML();
            const provider = new MarkdownEditorProvider({});
            const output = provider.htmlToMarkdown(snapshot, createTextDocument(source));
            assert.equal(output, expected);
            assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(output)), output);
        });
    }
});

test('only the generated anchor is removed when user zero-width characters share its node', async () => {
    const text = 'a\u200bb\u2060c\ufeffd';
    await withEditableDocument('Body\n', (editor, domUtils, document, cleanup) => {
        const node = document.createTextNode('\u200b' + text);
        node.mdwCaretAnchor = '\u200b';
        const paragraph = editor.querySelector('p');
        paragraph.textContent = '';
        paragraph.appendChild(node);
        assert.equal(new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument('Body\n')), text + '\n');
        // A snapshot must not mutate the live caret or its provenance.
        assert.equal(node.textContent, '\u200b' + text);
        cleanup();
        assert.equal(node.textContent, text);
    });
});

test('new content containing only a zero-width character is preserved instead of treated as empty', async () => {
    for (const character of ['\u200b', '\u2060', '\ufeff']) {
        for (const [source, selector, expected] of [
            ['Body\n', 'p', `${character}\n`],
            ['`Body`\n', 'code', `\`${character}\`\n`],
            ['[Body](./x)\n', 'a', `[${character}](./x)\n`],
            ['- Body\n', 'li', `- ${character}\n`],
            ['| H |\n| --- |\n| Body |\n', 'td', `| H |\n| --- |\n| ${character} |\n`],
        ]) {
            await withEditableDocument(source, (editor, domUtils, _document, cleanup) => {
                editor.querySelector(selector).textContent = character;
                cleanup();
                domUtils.ensureInlineCodeSpaces();
                const snapshot = domUtils.getCleanedHTML();
                const provider = new MarkdownEditorProvider({});
                const output = provider.htmlToMarkdown(snapshot, createTextDocument(source));
                assert.equal(output, expected);
                assert.equal(provider.htmlToMarkdown(snapshot, createTextDocument(output)), output);
            });
        }
    }
});

test('escaped-character spans save as literal Markdown and survive cleanup', async () => {
    for (const literal of ['-', '*', '_', '`', '[']) {
        await withEditableDocument('Body\n', (editor, domUtils) => {
            editor.querySelector('p').innerHTML = `<span data-mdw-escaped-character="true">${literal}</span> item`;
            domUtils.cleanupGhostStyles();
            assert.ok(editor.querySelector('[data-mdw-escaped-character]'));
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument('Body\n'));
            const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
            assert.equal(rendered.querySelector('p').textContent, `${literal} item`);
            assert.ok(!rendered.querySelector('ul,em,strong,code'));
        });
    }
});

test('edited tilde code fences retain backticks in info strings and enclose tilde runs safely', async () => {
    const source = '~~~js title=`x`\noriginal\n~~~\n';
    await withEditableDocument(source, (editor, domUtils) => {
        editor.querySelector('code').textContent = 'original\n~~~\nchanged\n';
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.equal(output, '~~~~js title=`x`\noriginal\n~~~\nchanged\n~~~~\n');
        assert.match(convert(output).html, /original\n~~~\nchanged\n/);
    });
});

test('typing into leading and trailing blank paragraphs consumes those blank lines', async () => {
    const source = '\n\nBody\n\n\n';
    await withEditableDocument(source, (editor, domUtils) => {
        assert.equal(editor.querySelectorAll('[data-mdw-blankline]').length, 2);
        editor.firstElementChild.textContent = 'Start';
        editor.lastElementChild.textContent = 'End';
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.equal(output, 'Start\n\nBody\n\nEnd\n');
    });
});

test('changed link destinations, table alignment and formatting are written instead of restoring stale source', async () => {
    const source = '[label](old.md)\n\n| a |\n| --- |\n| data |\n\nPlain\n';
    await withEditableDocument(source, (editor, domUtils) => {
        editor.querySelector('a').setAttribute('href', 'new.md');
        editor.querySelector('th').style.textAlign = 'right';
        const last = editor.lastElementChild;
        last.innerHTML = '<strong>Plain</strong>';
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.match(output, /\[label\]\(new\.md\)/);
        assert.match(output, /\*\*Plain\*\*/);
        const table = require('@mixmark-io/domino').createWindow(convert(output).html).document.querySelector('th');
        assert.equal(table.getAttribute('align'), 'right');
    });
});

test('editing either adjacent list keeps different markers and separate list structure', async () => {
    for (const source of ['- one\n\n* two\n', '* one\n\n+ two\n', '1) one\n\n2. two\n', '1. one\n\n2) two\n']) {
        for (const index of [0, 1]) {
            await withEditableDocument(source, (editor, domUtils) => {
                editor.querySelectorAll('li')[index].firstChild.nodeValue = 'Changed';
                const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
                assert.equal(output, source.replace(index === 0 ? 'one' : 'two', 'Changed'));
                const rendered = require('@mixmark-io/domino').createWindow(convert(output).html).document;
                assert.equal(rendered.querySelectorAll('ul,ol').length, 2);
            });
        }
    }
});

test('a generated table of contents saves as nested Markdown links and round trips', async () => {
    const fs = require('node:fs');
    const domino = require('@mixmark-io/domino');
    const source = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'MarkdownHeadingSlug.js'), 'utf8');
    const { createMarkdownTableOfContents } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const document = domino.createWindow('<h1>Plan</h1><h2>TODO項目</h2><h3>Details [draft]</h3><h2>TODO項目</h2>').document;
    const toc = createMarkdownTableOfContents(document.querySelectorAll('h1, h2, h3'), document);
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(toc.outerHTML, createTextDocument('- existing\n'));
    assert.equal(markdown, [
        '- [Plan](#plan)',
        '  - [TODO項目](#todo項目)',
        '    - [Details \\[draft\\]](#details-draft)',
        '  - [TODO項目](#todo項目-1)',
        ''
    ].join('\n'));
    assert.equal(convert(markdown).markdown, markdown);
});

test('Japanese heading links remain readable on reload, including previously encoded links', () => {
    for (const fragment of ['#6-テーブル', '#6-%E3%83%86%E3%83%BC%E3%83%96%E3%83%AB']) {
        const { html, markdown } = convert(`[テーブル](${fragment} "表へ移動")\n\n## 6 テーブル\n`);
        assert.match(html, /href="#6-テーブル" title="表へ移動"/);
        assert.equal(markdown, `[テーブル](${fragment} "表へ移動")\n\n## 6 テーブル\n`);
        assert.equal(convert(markdown).markdown, markdown);
    }
});

test('readable heading rendering keeps reserved escapes and malformed fragments intact', () => {
    for (const fragment of ['#a%23b', '#a%2Fb', '#a%22b', '#a%3Cb', '#a%20b', '#a%62', '#bad%E3']) {
        assert.equal(convert(`[link](${fragment})\n`).markdown, `[link](${fragment})\n`);
    }
});

test('ATX headings keep numbered titles without escaping their periods', () => {
    for (let level = 1; level <= 6; level++) {
        for (const title of ['1. 概要', '10. セットアップ', '1.2.3 詳細']) {
            const source = `${'#'.repeat(level)} ${title}\n`;
            const { html, markdown } = convert(source);
            assert.match(html, new RegExp(`<h${level}>`));
            assert.equal(markdown, source);
            assert.equal(convert(markdown).markdown, source);
        }
    }
    assert.equal(convert('## 1\\. 概要\n').markdown, '## 1\\. 概要\n');
});

test('numbered text inside heading formatting also keeps its periods', () => {
    for (const source of [
        '## **1. 概要**\n',
        '## *2. 詳細*\n',
        '## [3. ガイド](guide.md)\n',
        '## 概要 **強調**1. 詳細\n',
    ]) {
        assert.equal(convert(source).markdown, source);
        assert.equal(convert(convert(source).markdown).markdown, source);
    }
});

test('heading number normalization preserves code and link targets', () => {
    const source = '## 1. `1\\. literal` and [2. ガイド](https://example.com/1.txt)\n';
    assert.equal(convert(source).markdown, source);
    assert.equal(convert(convert(source).markdown).markdown, source);
});

test('ordered-list-like paragraphs and Setext headings keep required escaping', () => {
    for (const source of ['1\\. 本文\n', '1\\. 見出し\n---\n']) {
        const { html, markdown } = convert(source);
        assert.doesNotMatch(html, /<ol/);
        assert.equal(markdown, source);
        assert.equal(convert(markdown).markdown, source);
    }
});

test('list items that start with punctuation-led emphasis keep the emphasis', () => {
    const cases = [
        { source: '- **【必須】** 設定する\n' },
        { source: '- **(任意)** 設定する\n' },
        { source: '- **• List**: Unordered list\n' },
        { source: '- **[リンク](https://example.com)** の説明\n' },
        { source: '- *(optional)* flag\n' },
        // Existing delimiter spelling survives as well as the emphasis.
        { source: '- _italic_ item\n' },
        { source: '1. **(注)** 番号付き\n' },
    ];

    for (const { source, expected = source } of cases) {
        const { html, markdown } = convert(source);
        assert.match(html, /<(?:strong|em)>/, `emphasis must render for ${JSON.stringify(source)}`);
        assert.equal(markdown, expected);
    }
});

test('loose list items do not expose internal list markers', () => {
    const cases = [
        { source: '- one\n\n- two\n', texts: ['one', 'two'] },
        { source: '1. first\n\n2. second\n', texts: ['first', 'second'] },
        { source: '- item\n\n  continued paragraph\n', texts: ['item', 'continued paragraph'] },
        { source: '- item\n\n  ```js\n  x = 1\n  ```\n', texts: ['item', 'x = 1'] },
    ];

    for (const { source, texts } of cases) {
        const { html, markdown } = convert(source);
        assert.doesNotMatch(visibleText(html), /MDW/, `editor text must not show markers for ${JSON.stringify(source)}`);
        assert.match(html, /<li\b[^>]*data-mdw-source-indent="0"[^>]*>/);
        assert.doesNotMatch(markdown, /MDW/);
        for (const text of texts) {
            assert.ok(markdown.includes(text), `${JSON.stringify(text)} must survive in ${JSON.stringify(markdown)}`);
        }
    }
});

test('children of ordered items keep their nesting', () => {
    const sources = [
        '1. one\n   - sub\n',
        '1. one\n   1. sub\n2. two\n',
        '1. one\n   - a\n   - b\n2. two\n   - c\n',
        '1. one\n   - sub\n     - subsub\n2. two\n',
        '10. ten\n    - sub\n',
    ];

    for (const source of sources) {
        const { html, markdown } = convert(source);
        assert.match(html, /<ol[^>]*>\s*<li[^>]*>one|<ol[^>]*>\s*<li[^>]*>ten/);
        assert.doesNotMatch(html, /<\/ol>\s*<(?:ul|ol)/, `the child list must stay inside the item for ${JSON.stringify(source)}`);
        assert.equal(markdown, source);
    }
});

test('a list nested under an ordered item is written at the item content column', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<ol><li>one<ul><li>sub</li></ul></li><li>two</li></ol>',
        createTextDocument('')
    );
    // The bullet character depends on the document; the indent must be 3.
    assert.match(markdown, /^1\. one\n {3}[-*+] sub\n2\. two\n$/);
});

test('lists indented below images stay inside their parent after saving and reopening', async () => {
    const fs = require('node:fs');
    const moduleSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'ListManager.js'), 'utf8');
    const { ListManager } = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`);
    const domino = require('@mixmark-io/domino');
    for (const [marker, indent] of [['-', '  '], ['1.', '   '], ['10.', '    ']]) {
        const source = `${marker} top\n\n${indent}![diagram](diagram.png)\n\n${marker} below\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            const list = editor.querySelector('ul, ol');
            const parent = list.firstElementChild;
            const target = list.lastElementChild;
            const manager = new ListManager(editor, domUtils, { deferCaretPlacement: () => {} });
            manager.indentListItem(target);
            assert.equal(target.parentElement.parentElement, parent);
            let saved = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            for (let cycle = 0; cycle < 2; cycle++) {
                const { html, markdown } = convert(saved);
                const root = domino.createWindow(html).document;
                const image = root.querySelector('img');
                const child = Array.from(root.querySelectorAll('li')).find(li =>
                    !li.querySelector('ul, ol') && li.textContent.trim() === 'below');
                assert.ok(child, saved);
                assert.ok(child.parentElement.parentElement === image.closest('li'), saved);
                assert.equal(root.querySelectorAll('[data-mdw-indent-wrapper]').length, 0, saved);
                assert.equal(markdown, saved);
                saved = markdown;
            }
        });
    }
});

test('making an image a list item with a typed marker saves without an empty item above it', async () => {
    const source = '![diagram](images/diagram.png)\n';
    const moduleSource = require('node:fs').readFileSync(
        path.join(__dirname, '..', 'media', 'modules', 'MarkdownConverter.js'), 'utf8');
    const { MarkdownConverter } = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`);
    await withEditableDocument(source, (editor, domUtils, document) => {
        const image = editor.querySelector('img');
        const marker = document.createTextNode('- ');
        image.parentNode.insertBefore(marker, image);
        let range = { startContainer: marker, startOffset: 2, commonAncestorContainer: marker, collapsed: true };
        const selection = {
            rangeCount: 1, getRangeAt: () => range,
            removeAllRanges() {}, addRange(next) { range = next; },
        };
        window.getSelection = () => selection;
        document.createRange = () => ({
            setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
            collapse() { this.collapsed = true; },
        });
        assert.equal(new MarkdownConverter(editor, domUtils).convertMarkdownSyntax(null, { insertedText: ' ' }), true);
        assert.ok(image.closest('li'));
        const saved = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.match(saved, /^[*-] !\[diagram\]\(images\/diagram\.png\)\n$/);
        const reopened = require('@mixmark-io/domino').createWindow(new MarkdownDocument(createTextDocument(saved)).toHtml());
        assert.equal(reopened.document.querySelectorAll('li').length, 1);
        assert.ok(reopened.document.querySelector('li > img'));
    });
});

test('loose list round trips reach a fixed point', () => {
    const sources = [
        '- one\n\n- two\n\n## Next\n',
        '1. Step one\n\n   Details for step one.\n\n2. Step two\n\n## Next\n',
    ];

    for (const source of sources) {
        const first = convert(source).markdown;
        assert.equal(convert(first).markdown, first, `second pass must not change ${JSON.stringify(first)}`);
        assert.doesNotMatch(first, /^[ \t]+$/m, 'no indentation-only lines');
    }
});

test('text shown literally stays literal: entities and tag-like text', () => {
    const cases = [
        { source: 'Generic &lt;T&gt; type\n' },
        { source: 'Write &amp;copy; to show the code\n' },
        // Tag-like text the document writes as it is stays as it is.
        { source: 'Replace <your-token> and a < b > c\n' },
        { source: '`&copy; <T>` in code\n' },
        { source: 'Use <kbd>Ctrl</kbd>\n' },
    ];
    for (const { source } of cases) {
        assert.equal(convert(source).markdown, source);
    }

    // Text typed in the editor that looks like HTML or an entity.
    const provider = new MarkdownEditorProvider({});
    assert.equal(
        provider.htmlToMarkdown('<p>&lt;div&gt; and &amp;copy;</p>', createTextDocument('')),
        '&lt;div> and &amp;copy;\n'
    );
});

test('fence info strings and non-ASCII link targets keep their spelling', () => {
    const sources = [
        '```js title="a.js"\nx\n```\n',
        '```ts {1,3}\ny\n```\n',
        '[wiki](https://ja.wikipedia.org/wiki/日本)\n',
        '[encoded](https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC)\n',
    ];
    for (const source of sources) {
        assert.equal(convert(source).markdown, source);
    }

    // After the language is changed in the editor, the old info string is dropped.
    const provider = new MarkdownEditorProvider({});
    assert.equal(
        provider.htmlToMarkdown(
            '<pre><code class="language-ts" data-mdw-code-info="js title=&quot;a.js&quot;">x\n</code></pre>',
            createTextDocument('')
        ),
        '```ts\nx\n```\n'
    );
});

test('empty list items keep their place in the list', () => {
    assert.equal(convert('- a\n- \n- c\n').markdown, '- a\n- \n- c\n');
    assert.equal(convert('1. a\n2.\n3. c\n').markdown, '1. a\n2.\n3. c\n');

    // An empty item made in the editor does not pull the next item under it.
    const provider = new MarkdownEditorProvider({});
    assert.equal(
        provider.htmlToMarkdown('<ul><li>a</li><li><br></li><li>c</li></ul>', createTextDocument('- a\n- c\n')),
        '- a\n- \n- c\n'
    );
});

test('a list item holding an image but no text keeps its marker', () => {
    const provider = new MarkdownEditorProvider({});
    const image = '<img alt="image" src="images/shot.png">';
    const cases = [
        [`<ul><li>a</li><li>${image}</li><li>c</li></ul>`, '- a\n- ![image](images/shot.png)\n- c\n'],
        [`<ul><li><p>${image}</p></li></ul>`, '- ![image](images/shot.png)\n'],
        [`<ol><li>a</li><li>${image}</li></ol>`, '1. a\n2. ![image](images/shot.png)\n'],
        [`<ul><li><input type="checkbox">${image}</li></ul>`, '- [ ] ![image](images/shot.png)\n'],
        [`<ul><li>${image}<ul><li>x</li></ul></li></ul>`, '- ![image](images/shot.png)\n  - x\n'],
    ];

    for (const [html, expected] of cases) {
        assert.equal(provider.htmlToMarkdown(html, createTextDocument('- a\n- c\n')), expected, html);
    }
});

test('an image pasted below the text of a list item stays in that item', () => {
    const provider = new MarkdownEditorProvider({});
    const image = '<img alt="image" src="images/shot.png">';
    const markdown = provider.htmlToMarkdown(
        `<ul><li>a<p>${image}</p></li><li>b</li></ul>`,
        createTextDocument('- a\n- b\n')
    );

    assert.equal(markdown, '- a\n\n  ![image](images/shot.png)\n\n- b\n');
    assert.equal(convert(markdown).markdown, markdown);
});

test('tabs inside fenced code blocks survive the round trip', () => {
    const sources = [
        '```make\nall:\n\tgo build ./...\n```\n',
        '```go\nfunc main() {\n\tif ok {\n\t\treturn\n\t}\n}\n```\n',
        '<div>\n\n```\n\tinside raw html\n```\n\n</div>\n',
    ];

    for (const source of sources) {
        const { html, markdown } = convert(source);
        assert.doesNotMatch(visibleText(html), /MDW/);
        assert.equal(markdown, source);
    }
});

test('editing quoted fenced code preserves recipe tabs and quote indentation', async () => {
    for (const prefix of ['> ', '  > ', '>\t']) {
        const source = `${prefix}\`\`\`make\n${prefix}target:\n${prefix}\tcommand\n${prefix}\`\`\`\n`;
        await withEditableDocument(source, (editor, domUtils) => {
            const code = editor.querySelector('pre code');
            assert.equal(code.textContent, 'target:\n\tcommand\n');
            code.textContent = code.textContent.replace('command', 'new-command');
            const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
            const rendered = require('@mixmark-io/domino').createWindow(new MarkdownDocument(createTextDocument(output)).toHtml());
            assert.equal(rendered.document.querySelector('pre code').textContent, 'target:\n\tnew-command\n');
            assert.equal(rendered.document.querySelectorAll('blockquote').length, 1);
        });
    }
});

test('quoted code fences keep blank lines when loaded, edited and saved', async () => {
    for (const prefix of ['> ', '  > ', '>\t']) {
        for (const fence of ['```', '~~~']) {
            for (const blankPrefix of [prefix.trimEnd(), prefix]) {
                const source = `${prefix}${fence}make\n${prefix}target:\n${blankPrefix}\n${prefix}\tcommand\n${prefix}${fence}\n`;
                await withEditableDocument(source, (editor, domUtils) => {
                    const code = editor.querySelector('pre code');
                    assert.equal(code.textContent, 'target:\n\n\tcommand\n', source);
                    const provider = new MarkdownEditorProvider({});
                    assert.equal(provider.htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source)), source);
                    code.textContent = code.textContent.replace('command', 'new-command');
                    const output = provider.htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
                    const rendered = require('@mixmark-io/domino').createWindow(new MarkdownDocument(createTextDocument(output)).toHtml());
                    assert.equal(rendered.document.querySelector('pre code').textContent, 'target:\n\n\tnew-command\n');
                    assert.doesNotMatch(output, /MDW_/);
                    assert.equal(convert(output).markdown, output);
                });
            }
        }
    }
});

test('top-level code keeps quote-looking content and tabs after a quoted fence closes', () => {
    const source = '> ```make\n> \tcommand\n> ```\n\n```text\n> \tcontent\n>\n> ```make\n>\n```\n';
    const { html, markdown } = convert(source);
    const root = require('@mixmark-io/domino').createWindow(html).document;
    assert.deepEqual(Array.from(root.querySelectorAll('pre code'), code => code.textContent), ['\tcommand\n', '> \tcontent\n>\n> ```make\n>\n']);
    assert.equal(markdown, source);
});

test('an unclosed quoted fence stops protecting blank lines when its quote ends', async () => {
    const source = '> ```make\n> target:\n>\n> \tcommand\n\nOutside\n\n> \n> Next\n';
    await withEditableDocument(source, (editor, domUtils) => {
        const code = editor.querySelector('pre code');
        assert.equal(code.textContent, 'target:\n\n\tcommand\n');
        code.textContent = code.textContent.replace('command', 'new-command');
        const output = new MarkdownEditorProvider({}).htmlToMarkdown(domUtils.getCleanedHTML(), createTextDocument(source));
        assert.match(output, /\nOutside\n\n> \n> Next\n$/);
        assert.doesNotMatch(output, /MDW_/);
        assert.equal(convert(output).markdown, output);
    });
});

test('table cells that hold only an image keep the image', () => {
    const sources = [
        '| icon | name |\n| --- | --- |\n| ![home](img/home.png) | Home |\n',
        '| badge |\n| --- |\n| [![build](https://example.com/b.svg)](https://example.com) |\n',
        '| a | b |\n| --- | --- |\n|  | 2 |\n',
    ];

    for (const source of sources) {
        assert.equal(convert(source).markdown, source);
    }
});

test('footnote references and definitions round-trip unchanged', () => {
    const sources = [
        'Text with note.[^1]\n\n[^1]: The note.\n',
        'First[^a] and second[^b].\n\n[^a]: Alpha.\n[^b]: Beta\ncontinues here.\n\nAfter the notes.\n',
        'Note[^long].\n\n[^long]: First paragraph.\n\n    Second paragraph of the note.\n\nBody text.\n',
    ];

    for (const source of sources) {
        const { html, markdown } = convert(source);
        assert.doesNotMatch(visibleText(html), /MDW/);
        assert.equal(markdown, source);
    }
});

test('escaped footnote-like text stays escaped', () => {
    const source = 'Literal \\[^1\\] text\n';
    assert.equal(convert(source).markdown, source);
});

test('footnotes render editable bodies and stable numbers for repeated and named references', () => {
    const source = 'First[^注釈] then second[^b] and first again[^注釈].\n\n[^b]: **Bold** note.\n\n[^注釈]: 日本語の注釈。\n';
    const { html, markdown } = convert(source);
    const root = require('@mixmark-io/domino').createWindow(html).document;
    assert.deepEqual(Array.from(root.querySelectorAll('sup a')).map(node => node.textContent), ['1', '2', '1']);
    assert.equal(root.querySelectorAll('.mdw-footnote-content').length, 2);
    assert.equal(root.querySelector('.mdw-footnote-content strong').textContent, 'Bold');
    assert.equal(root.querySelector('sup').getAttribute('contenteditable'), 'false');
    assert.equal(root.querySelector('.mdw-footnote-content').getAttribute('contenteditable'), null);
    assert.deepEqual(Array.from(root.querySelectorAll('[data-mdw-footnote-definition]'))
        .map(node => node.getAttribute('data-mdw-footnote-definition')), [encodeURIComponent('注釈'), 'b']);
    assert.equal(markdown, source);
    assert.equal(convert(markdown).markdown, markdown);
});

test('identical definitions of one footnote render once while preserving the original Markdown', () => {
    const source = 'Body[^1] and again[^1].\n\n[^1]: aaa\n\n[^1]: aaa\n';
    const { html, markdown } = convert(source);
    const root = require('@mixmark-io/domino').createWindow(html).document;
    assert.equal(root.querySelectorAll('[data-mdw-footnote-definition]').length, 1);
    assert.deepEqual(Array.from(root.querySelectorAll('sup a')).map(node => node.textContent), ['1', '1']);
    assert.equal(root.querySelector('.mdw-footnote-content').textContent.trim(), 'aaa');
    assert.equal(markdown, source);
    assert.equal(convert(markdown).markdown, source);
});

test('saving a duplicated note row cannot add another definition to the Markdown', () => {
    const source = 'Body[^a].\n\n[^a]: aaa\n';
    const document = require('@mixmark-io/domino').createWindow(`<div id="root">${convert(source).html}</div>`).document;
    const root = document.getElementById('root');
    const note = root.querySelector('[data-mdw-footnote-definition]');
    root.querySelector('p').firstChild.data = 'Edited';
    root.appendChild(note.cloneNode(true));
    const provider = new MarkdownEditorProvider({});
    const saved = provider.htmlToMarkdown(root.innerHTML, createTextDocument(source));
    assert.equal(saved, 'Edited[^a].\n\n[^a]: aaa\n');
    assert.equal(provider.htmlToMarkdown(root.innerHTML, createTextDocument(saved)), saved);
    assert.equal(convert(saved).markdown, saved);
});

test('deduplicating notes preserves different bodies, formatting and labels', () => {
    for (const definitions of [
        '[^a]: aaa\n\n[^a]: bbb\n',
        '[^a]: aaa\n\n[^a]: **aaa**\n',
        '[^a]: aaa\n\n[^b]: aaa\n',
    ]) {
        const source = 'Body[^a] and [^b].\n\n' + definitions;
        const { html, markdown } = convert(source);
        const root = require('@mixmark-io/domino').createWindow(html).document;
        assert.equal(root.querySelectorAll('[data-mdw-footnote-definition]').length, 2);
        assert.equal(markdown, source);
    }
});

test('editing a footnote saves rich text and multiple indented paragraphs without navigation labels', () => {
    const source = 'Body[^note].\n\n[^note]: Original.\n';
    const textDocument = createTextDocument(source);
    const html = new MarkdownDocument(textDocument).toHtml();
    const document = require('@mixmark-io/domino').createWindow(`<div id="root">${html}</div>`).document;
    document.querySelector('.mdw-footnote-content').innerHTML = '<p>Edited <strong>note</strong>.</p><p>Second paragraph.</p><ul><li>Item</li></ul>';
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(document.getElementById('root').innerHTML, textDocument);
    assert.equal(markdown, 'Body[^note].\n\n[^note]: Edited **note**.\n\n    Second paragraph.\n\n    * Item\n');
    assert.equal(convert(markdown).markdown, markdown);
    assert.doesNotMatch(markdown, /↩|mdw-fn|data-mdw/);
});

test('reordered footnotes save their content and keep following body text separate on reload', () => {
    const source = 'First[^b] then second[^a].\n\n[^a]: _Alpha_.\n\nFollowing body.\n\n[^b]: **Beta**.';
    const { html, markdown } = convert(source);
    const root = require('@mixmark-io/domino').createWindow(html).document;
    assert.deepEqual(Array.from(root.querySelectorAll('.mdw-footnote-backref')).map(node => node.textContent), ['1 ↩', '2 ↩']);
    assert.equal(root.querySelector('.mdw-footnote-content strong').textContent, 'Beta');
    assert.equal(markdown, source);
    assert.equal(convert(markdown).markdown, markdown);
    const reloaded = require('@mixmark-io/domino').createWindow(convert(markdown).html).document;
    assert.deepEqual(Array.from(reloaded.querySelectorAll('.mdw-footnote-content')).map(node => node.textContent.trim()), ['Beta.', 'Alpha.']);
});

test('a note originally at EOF stays separate from the next definition after sorting', () => {
    const source = 'First[^b] then second[^a].\n\n[^a]: Alpha.\n\n[^b]: Beta.';
    const { markdown } = convert(source);
    assert.equal(markdown, source);
    assert.equal(convert(markdown).markdown, markdown);
});

test('new footnotes and empty notes save without escaping or disappearing', () => {
    const source = 'Body.\n';
    const html = '<p>Body.<sup data-mdw-footnote-ref="1" contenteditable="false"><a href="#mdw-fn-1">1</a></sup></p>' +
        '<div data-mdw-footnote-definition="1"><a data-mdw-footnote-backref="1">1 ↩</a><div class="mdw-footnote-content"><p><br></p></div></div>';
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, createTextDocument(source));
    assert.equal(markdown, 'Body.[^1]\n\n[^1]: \n');
    assert.equal(convert(markdown).markdown, markdown);
});

test('editing a definition before body text keeps that text outside the note', () => {
    const source = 'Body[^a].\n\n[^a]: Original.\n\nFollowing body.\n';
    const document = require('@mixmark-io/domino').createWindow(`<div id="root">${convert(source).html}</div>`).document;
    document.querySelector('.mdw-footnote-content p').textContent = 'Edited.';
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(document.getElementById('root').innerHTML, createTextDocument(source));
    assert.equal(markdown, source.replace('Original.', 'Edited.'));
    const reloaded = require('@mixmark-io/domino').createWindow(convert(markdown).html).document;
    assert.equal(reloaded.querySelector('.mdw-footnote-content').textContent.trim(), 'Edited.');
    assert.equal(reloaded.querySelectorAll('.mdw-footnote-content p').length, 1);
});

test('code and escaped literals do not become footnote references', () => {
    const source = 'Literal \\[^a] and `[^a]` with real[^a].\n\n```md\n[^a]: code\n[^a]\n```\n\n[^a]: Note.\n';
    const { html, markdown } = convert(source);
    const document = require('@mixmark-io/domino').createWindow(html).document;
    assert.equal(document.querySelectorAll('sup[data-mdw-footnote-ref]').length, 1);
    assert.equal(document.querySelector('pre code').textContent, '[^a]: code\n[^a]\n');
    assert.equal(markdown, source);
    assert.equal(convert(markdown).markdown, markdown);
});

test('footnote sources preserve formatting, hard breaks and code when unchanged', () => {
    for (const source of [
        'Body[^a].\n\n[^a]: _emphasis_ and **bold**.\n\n    Second paragraph.\n\n    ```js\n    console.log("note");\n    ```\n',
        'Body[^a].\n\n[^a]: First  \n    second\n',
        'Body[^a].\n\n[^a]:\n\tA note.\n',
        'Body[^a].\n\n[^a]: Note.\n\n\nAfter.\n'
    ]) assert.equal(convert(source).markdown, source);
});

test('footnotes retain safe raw HTML handling and flag missing definitions', () => {
    const source = 'Body[^missing] and note[^a].\n\n[^a]: <script>alert(1)</script> and text.\n';
    const { html, markdown } = convert(source);
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /mdw-footnote-missing/);
    assert.match(html, /&lt;script&gt;/);
    assert.equal(markdown, source);
});

test('footnotes resolve document reference links and images and preserve their spelling on edits', () => {
    const source = 'Body[^a].\n\n[^a]: _Original_ [site][url] and ![photo][img].\n\n[url]: https://example.com "Site"\n[img]: images/photo.png\n';
    const { html, markdown } = convert(source);
    const root = require('@mixmark-io/domino').createWindow(`<div id="root">${html}</div>`).document;
    const content = root.querySelector('.mdw-footnote-content');
    assert.equal(content.querySelector('a').getAttribute('href'), 'https://example.com');
    assert.equal(content.querySelector('img').getAttribute('src'), 'images/photo.png');
    assert.equal(markdown, source);
    content.querySelector('em').textContent = 'Edited';
    const edited = new MarkdownEditorProvider({}).htmlToMarkdown(root.getElementById('root').innerHTML, createTextDocument(source));
    assert.match(edited, /\[site\]\[url\] and !\[photo\]\[img\]/);
    assert.equal(convert(edited).markdown, edited);
});

test('editing footnote prose keeps multiline raw HTML and comments as their original source', () => {
    for (const block of ['<div>\nHTML\n</div>', '<!-- Comment\nmore -->']) {
        for (const indentation of ['    ', '\t']) {
            const source = `Body[^a].\n\n[^a]: Original.\n\n${block.split('\n').map(line => indentation + line).join('\n')}\n`;
            const root = require('@mixmark-io/domino').createWindow(`<div id="root">${convert(source).html}</div>`).document;
            root.querySelector('.mdw-footnote-content p').textContent = 'Edited.';
            const edited = new MarkdownEditorProvider({}).htmlToMarkdown(root.getElementById('root').innerHTML, createTextDocument(source));
            assert.equal(edited, source.replace('Original.', 'Edited.').replace(/\t/g, '    '));
            assert.doesNotMatch(edited, /```/);
            assert.equal(convert(edited).markdown, edited);
        }
    }
});

test('deeply nested footnote definitions have bounded editable expansion and retain their source', () => {
    const source = 'Body[^n0].\n\n' + Array.from({ length: 200 }, (_, index) =>
        `${' '.repeat(index * 4)}[^n${index}]: note${index}\n`).join('\n');
    const { html, markdown } = convert(source);
    const root = require('@mixmark-io/domino').createWindow(html).document;
    assert.equal(root.querySelectorAll('.mdw-footnote-definition').length, 4);
    assert.equal(root.querySelectorAll('[data-mdw-opaque-kind="footnote-definition"]').length, 1);
    assert.ok(html.length < source.length * 16, 'Source expansion is bounded by the fixed depth');
    assert.equal(markdown, source);
});

test('the deepest editable footnote still saves references when its prose changes', () => {
    const source = 'Body[^n0].\n\n' + Array.from({ length: 4 }, (_, index) =>
        `${' '.repeat(index * 4)}[^n${index}]: Level ${index}[^shared].\n`).join('\n') + '\n[^shared]: Shared.\n';
    const root = require('@mixmark-io/domino').createWindow(`<div id="root">${convert(source).html}</div>`).document;
    root.querySelector('[data-mdw-footnote-definition="n3"] p').firstChild.data = 'Edited';
    const edited = new MarkdownEditorProvider({}).htmlToMarkdown(root.getElementById('root').innerHTML, createTextDocument(source));
    assert.match(edited, /Edited\[\^shared\]\./);
    assert.doesNotMatch(edited, /mdw-fn/);
    assert.equal(convert(edited).markdown, edited);
});

test('forged footnote source cannot grant trust to an opaque block not in the document', () => {
    const original = 'Body[^a].\n\n[^a]: Original.\n';
    const forged = '[^a]: <script>forged()</script>\n';
    const html = '<p>Body.</p><div data-mdw-footnote-definition="a" data-mdw-footnote-source="' + Buffer.from(forged).toString('base64') + '">' +
        '<div class="mdw-footnote-content"><code data-mdw-opaque-kind="raw-html-inline" data-mdw-opaque-source="' +
        Buffer.from('<script>forged()</script>').toString('base64') + '">Visible</code></div></div>';
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, createTextDocument(original));
    assert.doesNotMatch(markdown, /forged|<script>/);
    assert.match(markdown, /`Visible`/);
});

test('a raw HTML block directly after paragraph text keeps its source', () => {
    const { html, markdown } = convert('Some text\n<div>\nInner\n</div>\n');
    assert.doesNotMatch(visibleText(html), /MDW/);
    assert.ok(markdown.includes('Some text'));
    assert.ok(markdown.includes('<div>\nInner\n</div>\n'));
    assert.doesNotMatch(markdown, /MDW/);
});

test('a reference definition that continues a paragraph does not leak its marker', () => {
    const { html, markdown } = convert('Some text\n[a]: https://example.com\n');
    assert.doesNotMatch(visibleText(html), /MDW/);
    assert.doesNotMatch(markdown, /MDW/);
    assert.ok(markdown.includes('Some text'));
});

test('emptied blocks inside lists, quotes and table cells convert without leftover markers', () => {
    const provider = new MarkdownEditorProvider({});
    const cases = [
        {
            html: '<ul><li data-mdw-source-indent="0"><p>a</p></li><li data-mdw-source-indent="0"><p><br></p></li></ul>',
            source: '- a\n\n- b\n',
            expected: /^- a\n\n- ?\n$/,
        },
        {
            html: '<ol><li data-mdw-source-indent="0"><p>a</p></li><li data-mdw-source-indent="0"><p><br></p></li></ol>',
            source: '1. a\n\n2. b\n',
            expected: /^1\. a\n\n2\. ?\n$/,
        },
        {
            html: '<ul><li>x<blockquote><p></p></blockquote></li></ul>',
            source: '- x\n',
            expected: /^- x\n\n {2}>\n$/,
        },
        {
            html: '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td><p><br></p></td><td>2</td></tr></tbody></table>',
            source: '| a | b |\n| --- | --- |\n| x | 2 |\n',
            expected: /^\| a \| b \|\n\| --- \| --- \|\n\| +\| 2 \|\n$/,
        },
    ];

    for (const { html, source, expected } of cases) {
        const markdown = provider.htmlToMarkdown(html, createTextDocument(source));
        assert.match(markdown, expected);
        assert.doesNotMatch(markdown, /MDW/);
    }
});

test('an image hard break inside a list item converts without leftover markers', () => {
    const sources = [
        '- ![img](a.png)  \n  text\n',
        '1. ![img](a.png)  \n   caption\n',
        '> - ![img](a.png)  \n>   text\n',
    ];

    for (const source of sources) {
        assert.equal(convert(source).markdown, source);
    }
});

test('an image hard break followed by a blank line does not grow on each round trip', () => {
    const source = '# Title\n\n![image](images/a.png)  \n\n## Features\n';
    const first = convert(source).markdown;
    assert.equal(convert(first).markdown, first);
    assert.doesNotMatch(first, /\n\n\n/);
});

test('newly typed identifiers that start with MDW_ are not mistaken for markers', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<p>MDW_CONFIGURATION_SETTING_FOR_PRODUCTION_ENV</p>',
        createTextDocument('')
    );
    assert.equal(markdown, 'MDW_CONFIGURATION_SETTING_FOR_PRODUCTION_ENV\n');
});

test('htmlToMarkdown refuses output that contains an unrestored internal marker', (t) => {
    t.mock.method(console, 'error', () => {});
    const provider = new MarkdownEditorProvider({});
    const nonce = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z';
    const leakedHtml = `<ul><li>MDW_LIST_INDENT_${nonce}0END item</li></ul>`;

    assert.throws(
        () => provider.htmlToMarkdown(leakedHtml, createTextDocument('- item\n')),
        /Internal placeholder was not restored/
    );
});

test('the placeholder check ignores marker-like text the document already contains', () => {
    const provider = new MarkdownEditorProvider({});
    const nonce = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z';
    const documentText = `Token MDW_LIST_INDENT_${nonce}0END is documented here.\n`;
    const html = new MarkdownDocument(createTextDocument(documentText)).toHtml();

    assert.doesNotThrow(() => provider.htmlToMarkdown(html, createTextDocument(documentText)));
});

test('the placeholder check ignores MDW inside other long tokens', () => {
    const provider = new MarkdownEditorProvider({});
    const html = '<p>data:image/png;base64,iVBORw0KGgoAAAANSUhEUgMDWAbCdEfGhIjKlMnOpQrStUvWxYz0123456789</p>';

    assert.doesNotThrow(() => provider.htmlToMarkdown(html, createTextDocument('')));
});

test('blockquote blank lines do not multiply across repeated edits, reloads, or trailing-whitespace trimming', () => {
    const provider = new MarkdownEditorProvider({});
    const cases = [
        { name: 'paragraph separator', source: '> A\n>\n> B\n', expectedEmptyP: 0, expectedBlankQuoteLines: 1 },
        { name: 'one explicit blank line', source: '> A\n>\n>\n> B\n', expectedEmptyP: 1, expectedBlankQuoteLines: 2 },
        { name: 'two explicit blank lines', source: '> A\n>\n>\n>\n> B\n', expectedEmptyP: 2, expectedBlankQuoteLines: 3 },
        { name: 'leading blank line', source: '>\n> A\n', expectedEmptyP: 1, expectedBlankQuoteLines: 1 },
        { name: 'trailing blank line', source: '> A\n>\n', expectedEmptyP: 1, expectedBlankQuoteLines: 1 },
        { name: 'list-item quote separator', source: '- > A\n  >\n  > B\n', expectedEmptyP: 0, expectedBlankQuoteLines: 1 },
        { name: 'list-item quote explicit blank line', source: '- > A\n  >\n  >\n  > B\n', expectedEmptyP: 1, expectedBlankQuoteLines: 2 },
        { name: 'list-item quote trailing blank line', source: '- > A\n  >\n', expectedEmptyP: 1, expectedBlankQuoteLines: 1 },
        { name: 'ordered-list quote separator', source: '1. > A\n   >\n   > B\n', expectedEmptyP: 0, expectedBlankQuoteLines: 1 },
    ];

    for (const trimTrailing of [false, true]) {
        for (const entry of cases) {
            let current = entry.source;
            for (let round = 1; round <= 4; round++) {
                const document = createTextDocument(current);
                let html = new MarkdownDocument(document).toHtml();
                const emptyPCount = (html.match(/<p><br><\/p>/g) || []).length;
                assert.equal(emptyPCount, entry.expectedEmptyP, `${entry.name} (trim=${trimTrailing}, round=${round})`);
                html = html.replace(/<p>A\d*<\/p>/, `<p>A${round}</p>`);
                current = provider.htmlToMarkdown(html, document);
                if (trimTrailing) {
                    current = current.replace(/[ \t]+$/gm, '');
                }
                const blankQuoteLines = current.split('\n').filter(line => /^\s*>[ \t]*$/.test(line)).length;
                assert.equal(blankQuoteLines, entry.expectedBlankQuoteLines, `${entry.name} (trim=${trimTrailing}, round=${round}): ${JSON.stringify(current)}`);
            }
        }
    }
});

test('empty-only blockquotes keep their exact line count across repeated conversions', () => {
    const provider = new MarkdownEditorProvider({});
    for (const count of [1, 2, 3]) {
        let current = `${'>\n'.repeat(count)}`;
        for (let round = 1; round <= 4; round++) {
            const document = createTextDocument(current);
            const html = new MarkdownDocument(document).toHtml();
            assert.equal((html.match(/<p><br><\/p>/g) || []).length, count, `count=${count}, round=${round}`);
            current = provider.htmlToMarkdown(html, document, { depth: 0, preserveSource: false });
            const blankQuoteLines = current.split('\n').filter(line => /^>[ \t]*$/.test(line)).length;
            assert.equal(blankQuoteLines, count, `count=${count}, round=${round}: ${JSON.stringify(current)}`);
        }
    }
});

test('Phase 2 roundtrip regressions: raw HTML comments, details, math, ReDoS, tables, empty code, refs, blank lines, and inline edges', () => {
    const provider = new MarkdownEditorProvider({});

    // C-3: multi-line HTML comments, <details><summary>, and $$ blocks survive pre-lexer passes
    for (const source of [
        '<!--\n```js title="a.js"\nalert(1)\n```\n-->\n\nHello\n',
        '<!--\n- item 1\n- item 2\n-->\n\nHello\n',
        '<!--\n```go\n\tfmt.Println()\n```\n-->\n\nHello\n',
        '<details><summary>Click</summary>\n- item 1\n</details>\n\nHello\n',
        '$$\n```js title="a"\nx = 1\n$$\n\nHello\n',
    ]) {
        const doc = createTextDocument(source);
        const html = new MarkdownDocument(doc).toHtml();
        const saved = provider.htmlToMarkdown(html.replace('<p>Hello</p>', '<p>World</p>'), doc);
        assert.equal(saved, source.replace('Hello', 'World'));
    }

    // C-2: ReDoS regression on repeated U+00A0 completes quickly
    const nbspSource = `> [!NOTE]\n> ${'\u00A0'.repeat(40)}x\n`;
    const nbspDoc = createTextDocument(nbspSource);
    const nbspHtml = new MarkdownDocument(nbspDoc).toHtml();
    const startMs = Date.now();
    provider.htmlToMarkdown(nbspHtml.replace('x', 'y'), nbspDoc, { depth: 0, preserveSource: false });
    assert.ok(Date.now() - startMs < 1000, 'htmlToMarkdown must remain linear on repeated U+00A0');

    // H-6 & H-7: table cell <br>, escaped pipe, and checkbox-only cell
    const emptyDoc = createTextDocument('');
    assert.equal(
        provider.htmlToMarkdown(
            '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>line1<br>line2</td></tr></tbody></table>',
            emptyDoc
        ),
        '| A |\n| --- |\n| line1<br>line2 |\n'
    );
    assert.equal(
        provider.htmlToMarkdown(
            '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>a <span data-mdw-escaped-character="true">|</span> b</td></tr></tbody></table>',
            emptyDoc
        ),
        '| A |\n| --- |\n| a \\| b |\n'
    );
    assert.equal(
        provider.htmlToMarkdown(
            '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td><input type="checkbox" checked=""></td></tr></tbody></table>',
            emptyDoc
        ),
        '| A |\n| --- |\n| [x] |\n'
    );

    // H-8: empty c++ code block, blockquoted empty code block, and info string preservation
    assert.equal(
        provider.htmlToMarkdown('<pre><code class="language-c++"></code></pre>', emptyDoc),
        '```c++\n\n```\n'
    );
    assert.equal(
        provider.htmlToMarkdown('<blockquote><pre><code class="language-js"></code></pre></blockquote>', emptyDoc),
        '> ```js\n> \n> ```\n'
    );
    assert.equal(
        provider.htmlToMarkdown('<pre><code class="language-js" data-mdw-code-info="js title=&quot;a.js&quot;"></code></pre>', emptyDoc),
        '```js title="a.js"\n\n```\n'
    );

    // H-9: closing HTML tag inside code fence must not split the code block and corrupt following text
    const fenceSource = '<div>\nhello\n\n```html\n</div>\n```\n\nworld\n</div>\n\nAfter\n';
    const fenceDoc = createTextDocument(fenceSource);
    const fenceHtml = new MarkdownDocument(fenceDoc).toHtml();
    assert.match(fenceHtml, /<p>After<\/p>/);
    assert.doesNotMatch(fenceHtml, /<pre><code>[\s\S]*world/);
    assert.equal(
        provider.htmlToMarkdown(fenceHtml.replace('<p>After</p>', '<p>After edited</p>'), fenceDoc),
        fenceSource.replace('After', 'After edited')
    );

    // H-10: multiline reference link definition survives edits
    const refSource = '[foo]\n\n[foo]:\n  https://example.com\n\nHello\n';
    const refDoc = createTextDocument(refSource);
    const refHtml = new MarkdownDocument(refDoc).toHtml();
    assert.equal(
        provider.htmlToMarkdown(refHtml.replace('<p>Hello</p>', '<p>World</p>'), refDoc),
        '[foo]\n\n[foo]:\n  https://example.com\n\nWorld\n'
    );

    // H-11: inserted blank lines between unchanged blocks and at start/end survive save
    const twoParaDoc = createTextDocument('Paragraph 1\n\nParagraph 2\n');
    assert.equal(
        provider.htmlToMarkdown('<p>Paragraph 1</p><p><br></p><p>Paragraph 2</p>', twoParaDoc),
        'Paragraph 1\n\n\nParagraph 2\n'
    );
    const oneParaDoc = createTextDocument('Paragraph 1\n');
    assert.equal(
        provider.htmlToMarkdown('<p><br></p><p>Paragraph 1</p><p><br></p>', oneParaDoc),
        '\nParagraph 1\n\n'
    );

    // M-11: inline HTML inside an edited link stays raw HTML
    const linkRawSource = '[Click <span>here</span>](https://example.com)\n';
    const linkRawDoc = createTextDocument(linkRawSource);
    const linkRawHtml = new MarkdownDocument(linkRawDoc).toHtml();
    assert.equal(
        provider.htmlToMarkdown(linkRawHtml.replace('Click ', 'Tap '), linkRawDoc),
        '[Tap <span>here</span>](https://example.com)\n'
    );

    // M-12: literal text mentioning internal attribute names is preserved
    assert.equal(
        provider.htmlToMarkdown(
            '<p>Use data-mdw-opaque-kind="foo" and data-mdw-code-whitespace="bar"</p>',
            emptyDoc
        ),
        'Use data-mdw-opaque-kind="foo" and data-mdw-code-whitespace="bar"\n'
    );

    // M-14, M-15, M-16, M-17: underscore adjacent to code, adjacent emphasis, heading <br>, trailing backslash math
    assert.equal(
        provider.htmlToMarkdown('<p>hello _<code>x</code>_ world</p>', emptyDoc),
        'hello \\_`x`\\_ world\n'
    );
    assert.equal(
        provider.htmlToMarkdown('<p><em>a</em><em>b</em> and <strong>c</strong><strong>d</strong></p>', emptyDoc),
        '*ab* and **cd**\n'
    );
    assert.equal(
        provider.htmlToMarkdown('<h1>Title<br>Subtitle</h1>', emptyDoc),
        '# Title<br>Subtitle\n'
    );
    const mathSaved = provider.htmlToMarkdown('<p><span class="mdw-math" data-mdw-math="inline">x\\</span> and $y$</p>', emptyDoc);
    const mathReopened = new MarkdownDocument(createTextDocument(mathSaved)).toHtml();
    assert.match(mathReopened, /and \$y\$/);

    // M-18: footnote definition followed by --- does not swallow thematic break
    const fnHrHtml = new MarkdownDocument(createTextDocument('Text[^1]\n\n[^1]: Note text\n---\nNext paragraph\n')).toHtml();
    assert.match(fnHrHtml, /<hr>/);
    assert.doesNotMatch(fnHrHtml, /data-mdw-heading-style="setext"/);

    // Diff audit regressions: nested adjacent emphasis, underscore preservation in code/math,
    // quote-aware private attr stripping, and linear inline math masking.
    assert.equal(
        provider.htmlToMarkdown('<p><strong><em>a</em></strong><strong><em>b</em></strong></p>', emptyDoc),
        '***ab***\n'
    );
    assert.equal(
        provider.htmlToMarkdown('<p><code>a \\_ b</code> and <span class="mdw-math" data-mdw-math="inline">a \\_ b</span> and _ alone</p>', emptyDoc),
        '`a \\_ b` and $a \\_ b$ and _ alone\n'
    );
    assert.equal(
        provider.htmlToMarkdown('<p><code title="a>b" data-mdw-code-whitespace="48656c6c6f">safe</code></p>', emptyDoc),
        '`safe`\n'
    );
    const mathMaskStartMs = Date.now();
    new MarkdownDocument(createTextDocument('$' + '\\\\'.repeat(30) + 'a <foo> <bar>\n')).toHtml();
    assert.ok(Date.now() - mathMaskStartMs < 1000, 'inline math masking must not catastrophically backtrack');
});

test('what the editor writes for empty tasks and line breaks opens the same way', () => {
    const provider = new MarkdownEditorProvider({});
    const open = source => new MarkdownDocument(createTextDocument(source)).toHtml();
    const save = html => provider.htmlToMarkdown(html, createTextDocument('- a\n'));

    // An empty task at the end of a list has no space after its brackets.
    for (const [source, checkboxes] of [
        ['- [ ] a\n- [ ]\n', 2], ['- [x]\n', 1], ['1. [X]\n2. b\n', 1], ['> - [ ]\n', 1], ['- a\n  - [ ]\n', 1],
        ['- \\[ \\]\n', 0], ['- [x]: b\n', 0], ['- [ ](a.md)\n', 0], ['-     [ ]\n', 0],
    ]) {
        assert.equal((open(source).match(/<input /g) || []).length, checkboxes, source);
    }
    assert.equal(save('<ul><li><input type="checkbox"> a</li><li><input type="checkbox"> </li></ul>'), '- [ ]  a\n- [ ]\n');

    // "<br>" is the only line break a table cell or a heading can have.
    assert.equal(save('<h2>a<br>b</h2>'), '## a<br>b\n');
    assert.match(open('## a<br>b\n'), /<h2>a<br>b<\/h2>/);
    const cells = open('| a<br>b | **c<br/>d** `<br>` <b>e</b> |\n| --- | --- |\n| f<BR />g | h |\n');
    assert.match(cells, /<th>a<br>b<\/th>/);
    assert.match(cells, /<strong>c<br>d<\/strong> <code>&lt;br&gt;<\/code>/);
    assert.match(cells, /<td>f<br>g<\/td>/);
    assert.equal((cells.match(/data-mdw-opaque-kind="raw-html-inline"/g) || []).length, 2, 'other HTML stays source');
    assert.match(open('a <br> b\n'), /data-mdw-opaque-kind="raw-html-inline"/, 'elsewhere "<br>" stays source');

    // A backslash is a line break only when text follows it in the paragraph.
    const backslash = '<br data-mdw-break-prefix="5c">';
    for (const [html, expected] of [
        [`<p>a${backslash}b</p>`, 'a\\\nb\n'],
        [`<p>a${backslash}<img src="b.png" alt="b"></p>`, 'a\\\n![b](b.png)\n'],
        [`<p><strong>a${backslash}</strong>b</p>`, '**a**\\\nb\n'],
    ]) {
        assert.equal(save(html), expected, html);
    }
    for (const html of [`<p>a${backslash}</p><p>b</p>`, `<p>a${backslash}<br></p><p>b</p>`,
        `<p><strong>a${backslash}</strong></p>`, `<ul><li>a${backslash}<ul><li>b</li></ul></li></ul>`]) {
        assert.doesNotMatch(save(html), /\\/, html);
    }
});

test('spaces typed in the editor are saved as ordinary spaces, and authored no-break spaces stay', () => {
    const provider = new MarkdownEditorProvider({});
    const open = source => new MarkdownDocument(createTextDocument(source)).toHtml();
    const save = (html, original = '') => provider.htmlToMarkdown(html, createTextDocument(original));
    const N = '\u00a0';

    // What Chromium leaves in the editor, and what was typed.
    for (const [html, expected] of [
        [`<p>aa${N}bb</p>`, 'aa bb\n'],
        ['<p>aa&nbsp;bb</p>', 'aa bb\n'],
        [`<p>aa${N}</p><p>${N}bb</p>`, 'aa\n\nbb\n'],
        [`<p>aa.${N} bb</p>`, 'aa.  bb\n'],
        [`<p>aa ${N} ${N}bb</p>`, 'aa    bb\n'],
        [`<p>aa${N}<strong>bb</strong>${N}cc</p>`, 'aa **bb** cc\n'],
        [`<p><strong>aa</strong>${N}<em>bb</em></p>`, '**aa** *bb*\n'],
        [`<p>aa${N}<br>${N}bb</p>`, 'aa  \nbb\n'],
        [`<p><code>a${N}b</code> <code>c${N}</code></p>`, '`a b` `c `\n'],
        [`<ul><li>aa${N}</li><li>bb${N}<ul><li>${N}cc</li></ul></li></ul>`, '* aa\n* bb\n  * cc\n'],
        [`<p>aa<br>${N} <img src="b.png" alt="b">${N}cc</p>`, 'aa  \n![b](b.png) cc\n'],
        [`<h2>aa${N}bb${N}</h2>`, '## aa bb\n'],
        [`<table><thead><tr><th>a${N}b</th></tr></thead><tbody><tr><td>c${N}</td></tr></tbody></table>`,
            '| a b |\n| --- |\n| c |\n'],
        // An indent has no other spelling, and four ordinary spaces would make code.
        [`<p>${N} ${N} aa</p>`, `${N} ${N} aa\n`],
        [`<pre><code>a${N}b</code></pre>`, `\`\`\`\na${N}b\n\`\`\`\n`],
    ]) {
        assert.equal(save(html), expected, JSON.stringify(html));
    }

    // The bodies of callouts and footnotes, including a run of spaces.
    for (const source of ['> [!NOTE]\n> aa bb\n', 'x[^1]\n\n[^1]: aa bb\n']) {
        assert.equal(save(open(source).replace('aa bb', `aa${N}cc. ${N}bb`), source), source.replace('aa bb', 'aa cc.  bb'));
    }

    // An edit elsewhere in the paragraph, and one that splits or joins it.
    const authored = `10${N}km and 20${N}km\n\nother text\n`;
    const html = open(authored);
    assert.equal(save(html, authored), authored);
    for (const [from, to, expected] of [
        ['other text', `other${N}new text`, `10${N}km and 20${N}km\n\nother new text\n`],
        ['and', `and${N}then`, `10${N}km and then 20${N}km\n\nother text\n`],
        [`10${N}km`, `100${N}km`, `100${N}km and 20${N}km\n\nother text\n`],
        [' and ', `${N}</p><p>and `, `10${N}km\n\nand 20${N}km\n\nother text\n`],
        ['</p>\n<p>', '', `10${N}km and 20${N}kmother text\n`],
    ]) {
        assert.ok(html.includes(from), from);
        assert.equal(save(html.replace(from, to), authored), expected);
    }
    // Typing next to a space must not change how the rest of the file is spelled.
    assert.equal(save(open('a b\n\n* x\n').replace('a b', `a${N}b`), 'a b\n\n* x\n'), 'a b\n\n* x\n');
});
