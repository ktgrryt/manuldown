const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { createWindow } = require('@mixmark-io/domino');

function createUri(uriPath) {
    return {
        scheme: 'file', authority: '', path: uriPath, fsPath: uriPath,
        toString: () => `file://${uriPath}`,
        with: changes => createUri(changes.path ?? uriPath),
    };
}

function loadModules() {
    const originalLoad = Module._load;
    const vscodeMock = {
        EndOfLine: { LF: 1, CRLF: 2 },
        Uri: {
            file: createUri,
            joinPath: (base, ...segments) => createUri(path.posix.join(base.path, ...segments)),
        },
        workspace: {
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        },
    };
    Module._load = function (request, ...args) {
        return request === 'vscode' ? vscodeMock : originalLoad.call(this, request, ...args);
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

const { MarkdownDocument, MarkdownEditorProvider } = loadModules();

function render(source) {
    const document = { getText: () => source, uri: createUri('/workspace/document.md') };
    const html = new MarkdownDocument(document).toHtml();
    const dom = createWindow(html).document;
    const blocks = Array.from(dom.querySelectorAll('[data-mdw-opaque-kind="raw-html-block"]'), node =>
        Buffer.from(node.getAttribute('data-mdw-opaque-source'), 'base64').toString('utf8'));
    assert.equal(new MarkdownEditorProvider({}).htmlToMarkdown(html, document), source.replace(/\r\n?/g, '\n'));
    // Raw HTML remains inert source, including when the input is malformed.
    assert.equal(dom.querySelectorAll('div, section, box, div\\:item, div-other').length, 0);
    return { html, blocks };
}

test('raw HTML pairing preserves nesting, case, and trailing blank lines', () => {
    for (const source of [
        '<DiV>\n<dIv>\ninner\n</DIV>\n\nafter\n</div>\n\n',
        '<div>\r\n\r\ninner\r\n</div>\r\n\r\n\r\n',
    ]) {
        assert.deepEqual(render(source).blocks, [source]);
    }
});

test('crossed tags and an unmatched parent retain their original raw block boundaries', () => {
    assert.deepEqual(render('<div>\n<section>\ninner\n</div>\n</section>\n').blocks, [
        '<div>\n<section>\ninner\n</div>\n', '</section>\n',
    ]);
    assert.deepEqual(render('<div>\n<div>\ninner\n</div>\n').blocks, [
        '<div>\n\n', '<div>\ninner\n</div>\n',
    ]);
});

test('hyphen and colon tag prefixes retain the existing word-boundary pairing', () => {
    for (const child of ['div-other', 'div:item']) {
        const source = `<div>\n<${child}>\ninner\n</div>\n</div>\n`;
        assert.deepEqual(render(source).blocks, [source]);
        assert.deepEqual(render(`<div>\n<${child}>\ninner\n</${child}>\n</div>\n`).blocks, [
            '<div>\n\n', `<${child}>\ninner\n</${child}>\n`, '</div>\n',
        ]);
    }
});

test('raw HTML includes fence-like contents while a fenced HTML example stays code', () => {
    const source = '<div>\n\n```html\n<div>\n```\n\n</div>\n</div>\n';
    assert.deepEqual(render(source).blocks, [source]);
    const example = render('```html\n<div>\ninner\n</div>\n```\n');
    assert.deepEqual(example.blocks, []);
    assert.match(example.html, /<code class="language-html">/);
});

test('large unmatched HTML inputs finish rendering in a bounded child process', () => {
    // An external process can be terminated even if a synchronous renderer blocks
    // its event loop. The old suffix scan grows quadratically with this input;
    // the generous deadline avoids asserting timing ratios on shared CI hosts.
    const worker = `
        const assert = require('node:assert/strict');
        const Module = require('node:module');
        const originalLoad = Module._load;
        Module._load = function (request, ...args) {
            return request === 'vscode' ? {} : originalLoad.call(this, request, ...args);
        };
        const { MarkdownDocument } = require('./out/editor/MarkdownDocument');
        const sources = [
            '<div>\\n'.repeat(32000),
            Array.from({ length: 8000 }, (_, i) => '<tag' + i + '>\\n').join(''),
            ('<a' + '-branch:leaf'.repeat(300) + '>\\n').repeat(50),
        ];
        for (const [index, source] of sources.entries()) {
            const html = new MarkdownDocument({
                getText: () => source, uri: { fsPath: '/workspace/document.md' },
            }).toHtml();
            if (index === 0) {
                assert.ok(html.includes('data-mdw-opaque-kind="raw-html-block"'));
            }
            assert.ok(html.length >= source.length);
            assert.doesNotMatch(html, /<(?:div|tag[0-9]+|a-branch)\\b/i);
        }
        process.stdout.write('rendered');
    `;
    const result = spawnSync(process.execPath, ['-e', worker], {
        cwd: path.join(__dirname, '..'), timeout: 10000, encoding: 'utf8', maxBuffer: 64 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'rendered');
});

test('CRLF top-level raw HTML and comments preserve blank lines when editing elsewhere', () => {
    for (const source of [
        '<details>\r\n<summary>Click</summary>\r\n\r\nHidden **text**\r\n\r\n</details>\r\n\r\nAfter\r\n',
        '<!--\r\nmulti-line\r\ncomment\r\n-->\r\n\r\nBody\r\n',
    ]) {
        const document = { getText: () => source, eol: 2, uri: createUri('/workspace/crlf.md') };
        const html = new MarkdownDocument(document).toHtml();
        const provider = new MarkdownEditorProvider({});
        const converted = provider.normalizeLineEndingsForDocument(
            provider.htmlToMarkdown(`${html}\n<p>Appended</p>`, document),
            document
        );
        assert.equal(converted, `${source}\r\nAppended\r\n`);
    }
});

test('multi-line opaque HTML/comments in blockquotes, lists, and CRLF paragraphs survive sibling edits', () => {
    const cases = [
        '> <details>\n> <summary>A</summary>\n> B\n> </details>\n>\n> target\n',
        '> <!--\n> multi\n> comment\n> -->\n>\n> target\n',
        '- Before <!--\n  line1\n  line2\n  --> target\n',
        'Before <!--\r\nline1\r\nline2\r\n--> target\r\n',
        '> <details>\r\n> <summary>A</summary>\r\n> B\r\n> </details>\r\n>\r\n> target\r\n',
    ];
    for (const source of cases) {
        const document = {
            getText: () => source,
            eol: source.includes('\r\n') ? 2 : 1,
            uri: createUri('/workspace/nested-opaque.md'),
        };
        const html = new MarkdownDocument(document).toHtml();
        const provider = new MarkdownEditorProvider({});
        const out = provider.normalizeLineEndingsForDocument(
            provider.htmlToMarkdown(html.replace('target', 'EDITED'), document),
            document
        );
        assert.doesNotMatch(out, /```markdown|`<!--/, source);
        assert.ok(out.includes('EDITED'), source);
    }
});

test('session-trusted opaque sources, footnotes, and callouts survive delete-sync-undo while forged metadata stays blocked', () => {
    const cases = [
        '<details>\n<summary>Click</summary>\n\nSecret\n\n</details>\n\nAfter\n',
        '<!-- important note -->\n\nAfter\n',
        'Hello <kbd>Ctrl</kbd> world\n',
        'See [Example][ex].\n\n[ex]: https://example.com "Title"\n',
        '> outer\n> > inner\n\nAfter\n',
        '> [!NOTE]\n> > [!TIP]\n> > inner\n\nAfter\n',
        'Text[^1].\n\n[^1]: Note with [ref][r].\n\n[r]: https://example.com\n',
        '<details>\r\n<summary>Click</summary>\r\n\r\nSecret\r\n\r\n</details>\r\n\r\nAfter\r\n',
    ];
    for (const source of cases) {
        const provider = new MarkdownEditorProvider({});
        const uri = createUri('/workspace/session-undo.md');
        const eol = source.includes('\r\n') ? 2 : 1;
        const originalDoc = { getText: () => source, eol, uri };
        const html = new MarkdownDocument(originalDoc).toHtml();
        provider.rememberTrustedSourcesFromHtml(uri.toString(), html);

        // Simulate delete synced to the TextDocument, then Undo restoring html.
        const emptyDoc = { getText: () => (eol === 2 ? '\r\n' : ''), eol, uri };
        const restored = provider.normalizeLineEndingsForDocument(
            provider.htmlToMarkdown(html, emptyDoc),
            emptyDoc
        );
        assert.doesNotMatch(restored, /```markdown|`(?:<kbd>|<!--)/, source);
        assert.ok(!restored.includes('> innerAfter'), 'quote-source keeps block separator before following paragraph');
        if (!source.includes('> > inner') && !source.includes('> > [!TIP]')) {
            assert.equal(restored.trim(), source.trim());
        } else {
            assert.ok(restored.includes(source.includes('[!TIP]') ? '> > [!TIP]' : '> > inner'));
            assert.ok(restored.endsWith('\n\nAfter\n'));
        }

        // Another document URI must not inherit this document's session trust.
        const otherDoc = { getText: () => '', eol: 1, uri: createUri('/workspace/other.md') };
        const crossDoc = provider.htmlToMarkdown(html, otherDoc);
        if (source.includes('<details>')) {
            assert.match(crossDoc, /```markdown/);
        }
    }
});

test('nested blockquote quote-source preserves paragraph separator when outer quote is edited', () => {
    const source = '> outer\n> > inner\n\nAfter\n';
    const document = { getText: () => source, eol: 1, uri: createUri('/workspace/quote.md') };
    const html = new MarkdownDocument(document).toHtml();
    const out = new MarkdownEditorProvider({}).htmlToMarkdown(html.replace('outer', 'EDITED'), document);
    assert.equal(out, '> EDITED\n> \n> > inner\n\nAfter\n');
});

test('non-ASCII link target spelling survives delete-sync-undo in the same document session', () => {
    const source = 'See [記事](https://ja.wikipedia.org/wiki/日本) here.\n';
    const uri = createUri('/workspace/japanese-link.md');
    const provider = new MarkdownEditorProvider({});
    const html = new MarkdownDocument({ getText: () => source, eol: 1, uri }).toHtml();
    provider.rememberTrustedSourcesFromHtml(uri.toString(), html, source);

    const restored = provider.htmlToMarkdown(html, { getText: () => '', eol: 1, uri });
    assert.equal(restored, source);

    // Other document URIs do not inherit this session's non-ASCII link spellings.
    const other = provider.htmlToMarkdown(html, { getText: () => '', eol: 1, uri: createUri('/workspace/other.md') });
    assert.match(other, /%E6%97%A5%E6%9C%AC/);
});
