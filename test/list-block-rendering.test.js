const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const domino = require('@mixmark-io/domino');

function loadModules() {
    const originalLoad = Module._load;
    const vscode = {
        workspace: {
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        },
        window: {},
    };
    Module._load = function (request, parent, isMain) {
        return request === 'vscode' ? vscode : originalLoad.call(this, request, parent, isMain);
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
const textDocument = source => ({
    getText: () => source,
    uri: { scheme: 'file', path: '/workspace/document.md', fsPath: '/workspace/document.md', authority: '' },
});
const render = source => domino.createWindow(new MarkdownDocument(textDocument(source)).toHtml()).document;

for (const [name, paragraph] of [
    ['an ordered marker after a soft break', 'Body\n2. ordinary text'],
    ['a parenthesized ordered marker', 'Body\n2) ordinary text'],
    ['an ordered marker after a hard break', 'Body  \n2. ordinary text'],
    ['an ordered marker inside a quote', '> Body\n> 2. ordinary text'],
    ['a quote-like line after a nonbreaking space', '\u00a0> - ordinary text'],
]) {
    test(`${name} stays editable after reopening`, () => {
        const source = `${paragraph}\n\nEdit target\n`;
        const provider = new MarkdownEditorProvider({});
        const root = render(source);
        assert.doesNotMatch(root.body.textContent, /MDW_/);
        assert.equal(root.querySelectorAll('li').length, 0);
        assert.equal(provider.htmlToMarkdown(root.body.innerHTML, textDocument(source)), source);

        root.body.lastElementChild.textContent = 'Changed';
        const saved = provider.htmlToMarkdown(root.body.innerHTML, textDocument(source));
        assert.equal(saved, source.replace('Edit target', 'Changed'));
        const reopened = render(saved);
        assert.doesNotMatch(reopened.body.textContent, /MDW_/);
        reopened.body.lastElementChild.textContent = 'Changed again';
        assert.equal(provider.htmlToMarkdown(reopened.body.innerHTML, textDocument(saved)),
            source.replace('Edit target', 'Changed again'));
    });
}

test('a multiline Word paragraph can be saved and edited again after reopening', () => {
    const provider = new MarkdownEditorProvider({});
    const pasted = '<p class="MsoNormal">Body<br>2) ordinary text</p><p>Edit target</p>';
    const saved = provider.htmlToMarkdown(pasted, textDocument(''));
    assert.equal(saved, 'Body  \n2) ordinary text\n\nEdit target\n');
    const reopened = render(saved);
    assert.doesNotMatch(reopened.body.textContent, /MDW_/);
    reopened.body.lastElementChild.textContent = 'Changed';
    assert.equal(provider.htmlToMarkdown(reopened.body.innerHTML, textDocument(saved)),
        saved.replace('Edit target', 'Changed'));
    reopened.body.firstElementChild.lastChild.nodeValue = '2) updated text';
    assert.equal(provider.htmlToMarkdown(reopened.body.innerHTML, textDocument(saved)),
        saved.replace('ordinary text', 'updated text').replace('Edit target', 'Changed'));
});

for (const [name, source, selector, text] of [
    ['quote', '- > quote\n', 'li blockquote p', 'quote'],
    ['ordered quote', '3. > quote\n', 'li blockquote p', 'quote'],
    ['nested quote', '- parent\n  - > quote\n', 'li li blockquote p', 'quote'],
    ['heading', '- # heading\n', 'li h1', 'heading'],
    ['task quote', '- [ ] > quote\n', 'li blockquote p', 'quote'],
    ['loose task quote', '- [x] > quote\n\n- next\n', 'li blockquote p', 'quote'],
    ['code', '- ```js\n  const x = 1;\n  ```\n', 'li pre code', 'const x = 1;\n'],
    ['task code', '- [ ] ```md\n  - literal\n  ```\n', 'li pre code', '- literal\n'],
    ['ordered code', '3. ```js\n   const x = 1;\n   ```\n', 'li pre code', 'const x = 1;\n'],
    ['nested code', '- parent\n  - ~~~js\n    const x = 1;\n    ~~~\n', 'li li pre code', 'const x = 1;\n'],
    ['code with Markdown-looking content', '- ```md\n  - literal\n  > quote\n\n  <NAME> <VALUE>\n  ```\n', 'li pre code', '- literal\n> quote\n\n<NAME> <VALUE>\n'],
    ['code with repeated blank lines', '- ```text\n  before\n\n\n  after\n  ```\n', 'li pre code', 'before\n\n\nafter\n'],
    ['code with literal HTML', '- ```html\n  <div>\n\n  text\n  </div>\n  ```\n', 'li pre code', '<div>\n\ntext\n</div>\n'],
    ['code with literal references', '- ```md\n  [ref]: target.md\n\n  literal\n  ```\n', 'li pre code', '[ref]: target.md\n\nliteral\n'],
    ['quoted code with tabs and blank lines', '- > ```make\n  > target:\n  >\n  > \tcommand\n  > ```\n', 'li blockquote pre code', 'target:\n\n\tcommand\n'],
    ['task quoted code', '- [x] > ```make\n  > target:\n  >\n  > \tcommand\n  > ```\n', 'li blockquote pre code', 'target:\n\n\tcommand\n'],
    ['indented code', '-     echo hello\n', 'li pre code', 'echo hello\n'],
    ['ordered indented code', '1.     echo hello\n', 'li pre code', 'echo hello\n'],
    ['indented code with a literal checkbox', '-     [ ] echo hello\n', 'li pre code', '[ ] echo hello\n'],
    ['indented code with extra content indentation', '-       echo hello\n', 'li pre code', '  echo hello\n'],
    ['indented code with Markdown-looking continuation', '-     echo hello\n      - literal\n      > quote\n', 'li pre code', 'echo hello\n- literal\n> quote\n'],
    ['quoted indented code', '> -     echo hello\n>       - literal\n', 'li pre code', 'echo hello\n- literal\n'],
    ['nested indented code', '- parent\n    -     echo hello\n', 'li li pre code', 'echo hello\n'],
    ['four-space nested code with tabs', '- parent\n    - ```make\n      \tcommand\n      ```\n', 'li li pre code', '\tcommand\n'],
    ['deeply nested code with tabs', '- parent\n    - child\n        - ```make\n          \tcommand\n          ```\n', 'li li li pre code', '\tcommand\n'],
    ['four-space nested quoted code', '- parent\n    - > ```make\n      > target:\n      >\n      > \tcommand\n      > ```\n', 'li li blockquote pre code', 'target:\n\n\tcommand\n'],
]) {
    test(`list-leading ${name} survives loading, editing and saving`, () => {
        const document = textDocument(source);
        const root = render(source);
        const target = root.querySelector(selector);
        assert.ok(target, source);
        assert.equal(target.textContent, text, source);
        assert.doesNotMatch(root.body.textContent, /MDW_/);
        const hadCheckbox = !!root.querySelector('li input[type="checkbox"]');
        const provider = new MarkdownEditorProvider({});
        assert.equal(provider.htmlToMarkdown(root.body.innerHTML, document), source);
        target.textContent = text.replace(/\n$/, '') + ' changed' + (text.endsWith('\n') ? '\n' : '');
        const saved = provider.htmlToMarkdown(root.body.innerHTML, document);
        const reopened = render(saved);
        assert.equal(reopened.querySelector(selector)?.textContent, target.textContent, saved);
        assert.doesNotMatch(saved, /MDW_/);
        assert.equal(provider.htmlToMarkdown(reopened.body.innerHTML, textDocument(saved)), saved);
        assert.equal(!!reopened.querySelector('li input[type="checkbox"]'), hadCheckbox);
    });
}

test('triple-backtick inline code with backticks does not become a block fence', () => {
    for (const prefix of ['', '- ', '1. ']) {
        const source = `${prefix}\`\`\`a \`b\` c\`\`\`\n\nHello\n`;
        const document = textDocument(source);
        const root = render(source);
        const code = root.querySelector('code');
        assert.equal(code.textContent, 'a `b` c', source);
        assert.ok(!root.querySelector('pre'), source);
        assert.equal(root.querySelectorAll('p').length, prefix ? 1 : 2);
        const provider = new MarkdownEditorProvider({});
        assert.equal(provider.htmlToMarkdown(root.body.innerHTML, document), source);
        code.textContent = 'a `new-b` c';
        const saved = provider.htmlToMarkdown(root.body.innerHTML, document);
        const reopened = render(saved);
        assert.equal(reopened.querySelector('code').textContent, 'a `new-b` c');
        assert.ok(!reopened.querySelector('pre'), saved);
        assert.equal(reopened.querySelector('p:last-child').textContent, 'Hello');
        assert.doesNotMatch(saved, /MDW_/);
    }
});

test('a fence-looking indented code line does not protect later ordinary blocks', () => {
    const source = '-     ```js\n      echo hello\n      ```\n\n> quote\n>\n>\n> next\n';
    const root = render(source);
    assert.equal(root.querySelector('li pre code').textContent, '```js\necho hello\n```\n');
    assert.equal(root.querySelectorAll('blockquote p').length, 3);
    assert.doesNotMatch(root.body.textContent, /MDW_/);
    root.querySelector('li pre code').textContent += 'changed\n';
    const saved = new MarkdownEditorProvider({}).htmlToMarkdown(root.body.innerHTML, textDocument(source));
    assert.equal(render(saved).querySelector('li pre code').textContent, '```js\necho hello\n```\nchanged\n');
    assert.equal(render(saved).querySelectorAll('blockquote p').length, 3);
});

test('a line that is not indented below a heading, a rule, or HTML that starts an item is not part of the item', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    for (const start of ['- # a', '- ## a ##', '- #', '+ ***', '- * * *', '- ___', '1. # a', '10) ***', '-\t# a', '- x\n- # a', '- x\n  - # a',
        '  - # a', '- x\n    - ***', '- - # a', '- > # a', '> - # a', '- <!-- a -->', '- <div>', '- <div>a</div>']) {
        const quote = start.startsWith('>') ? '> ' : '';
        const file = `${start}\n${quote}after\n\nmore\n`;
        const html = render(file);
        assert.match(html, quote ? /<p>after<\/p>\s*<\/blockquote>\s*<p>more<\/p>/ : /<\/[uo]l>\s*<p>after<\/p>\s*<p>more<\/p>\s*$/, `${file}\n${html}`);
        assert.doesNotMatch(html, /MDW_/);
        assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
        assert.equal(save(html.replace('>after<', '>after!<'), file), file.replace('after', 'after!'));
    }
});

test('a line that is not indented still continues the text of an item', () => {
    const { render } = require('./helpers/markdown-conversion');
    for (const start of ['- a', '- #a', '- **a**', '- <b>a</b>', '- [ ] a', '- > a', '- x\n  - a', '1. a', '- # a\n  b']) {
        assert.match(render(`${start}\nafter\n`), /<br[^>]*>after/, start);
    }
});

test('lines that look like list items in an HTML block stay as they are', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    for (const block of ['<div>\n- b', '<div>\n      - b', '</div>\n- b\n  - c', '<div>\n1. b\n2. c', '<div>\ntext\n- b', '<br>\n- b', '<p>\n* b', '<div>\n-\n---', '<div>\n- [ ] t\n-   ',
        '<details>\n<summary>S</summary>\n- b', '<div>\n- ```\n  a', '<div>\n- [x]: /a', '<div>\n> - b', '<div>\n- <b>x</b>', '<div>\n-\tb', '> <div>\n> - b', '- x\n\n  <div>\n  - b',
        '- b\n\n<div>\n- b\n\n- b', '  - a\n\n  <div>\n  - b', 'text <b\n2) c>x</b>', '[a\n2) b][x]\n\n[x]: /a']) {
        for (const file of [`${block}\n\nmore\n`, `- b\n\ntext\n\n${block}\n\n- b\n\nmore\n`]) {
            const html = render(file);
            assert.doesNotMatch(html, /MDW_/);
            for (const [, source] of html.matchAll(/data-mdw-opaque-source="([^"]*)"/g)) {
                assert.doesNotMatch(Buffer.from(source, 'base64').toString(), /MDW_/, file);
            }
            assert.equal(save(html, file), file);
            assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
        }
    }
    // Only the lines in the HTML block are not items.
    const items = render('- b\n\n<div>\n- b\n\n- b\n').match(/<li data-mdw-source-indent="0"/g);
    assert.equal(items.length, 2);
});

test('text below an indented list is not part of the list, and the list stays as it is', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    const { createWindow } = require('@mixmark-io/domino');
    const blocks = ['after', 'after\n  b\n\n  c', '# after', '***', '> after', '```\n  after\n  ```', '| after |\n  | --- |', '$$\n  after\n  $$', '<!-- after -->', '![after](a.png)'];
    for (const [list, indents] of [['  - a', [1, 2, 3]], ['   - a', [2, 3]], ['  1. a', [2, 3]], ['  - a\n  - b', [2]], ['  - a\n    - b', [2]], ['  - # a', [2]],
        ['  - ```\n    a\n    ```', [2]], ['  - a\n\n    b', [2]], ['  - a\n\n  - b', [2]], ['  - [ ] a', [2]], ['  - <!-- a -->', [2]]]) {
        for (const indent of indents) {
            for (const block of blocks) {
                const file = `${list}\n\n${' '.repeat(indent)}${block}\n\nmore\n`;
                const html = render(file);
                assert.doesNotMatch(html, /MDW_/);
                const main = createWindow(`<main>${html}</main>`).document.querySelector('main');
                assert.match(main.firstElementChild.nodeName, /^[UO]L$/, file);
                assert.ok(main.children.length > 2, `${file}\n${html}`);
                assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
            }
        }
    }
});

test('a line directly below an indented list ends it only where it does not continue text', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    for (const [list, end] of [['  - # a', 1], ['  - ***', 1], ['  - ```\n    a\n    ```', 1], ['  - ```\n    a', 1], ['  - <!-- a -->', 1], ['  - a', 0], ['  - a\n  - b', 0], ['  - <b>a</b>', 0]]) {
        for (const indent of ['', ' ', '  ', '   ']) {
            const file = `${list}\n${indent}after\n\nmore\n`;
            const html = render(file);
            assert.match(html, end ? /<\/ul>\s*<p>after<\/p>\s*<p>more<\/p>\s*$/ : /<br[^>]*>after\s*<\/li>/, `${file}\n${html}`);
            assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
        }
    }
});

test('a link definition that starts an item is kept, and links can use it', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    for (const definition of ['- [x]: /a', '1. [x]: /a', '- [x]: </a> "title"', '- [x]:\n  /a', '- [x]: /a\n  "title"', '- [x]: /a\n  text', '- [x]: /a\n\n  text',
        '- [x]: /a\n  [y]: /b', '- [x]: /a\n  [y]: /b\n  text', '- [x]: /a\n  [y]: /b\n\n  text', '10. [x]: /a\n    [y]: /b\n    text', '- [x]: /a\n\n  [y]: /b\n\n  text', '- [x]: /a\n- b', '- b\n- [x]: /a', '- b\n  - [x]: /a', '  - [x]: /a', '- [x]: /a\n  - b', '> - [x]: /a', '-\t[x]: /a']) {
        const file = `${definition}\n\nsee [x] more\n`;
        const html = render(file);
        assert.match(html, /<li[^>]*><pre[^>]*data-mdw-opaque-kind="reference-definition"/, file);
        assert.match(html, /see <a href="\/a"/, file);
        if (definition.includes('[y]')) {
            assert.equal(html.match(/\[y\]: \/b/g)?.length, 1, `${file}\n${html}`);
        }
        assert.doesNotMatch(html, /MDW_/);
        assert.equal(save(html, file), file);
        assert.equal(save(html.replace(' more<', ' more!<'), file), file.replace('more', 'more!'));
        if (definition.includes('text')) {
            assert.equal(save(html.replace(/text(?=\s*<)/, 'text!'), file), file.replace('text', 'text!'));
        }
    }
});

test('text that only looks like a link definition stays text in an item', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    for (const text of ['- [x]: a b c', '- [x] : /a', '- [ ] [x]: /a', '- a\n  [x]: /a', 'a\n2) [x]: /a', '- `[x]: /a`', '- \\[x]: /a', '- [^1]: a']) {
        const file = `${text}\n\nmore\n`;
        const html = render(file);
        assert.doesNotMatch(html, /reference-definition/, file);
        assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
    }
    assert.match(render('- [x]:\n  ```\n  a\n  ```\n'), /\[x\]:<pre><code>a\n<\/code>/);
});

test('text below an indented list stays out of it, whatever is above the list', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    const lists = ['  - a\n\n  after', '  - a\n  > after', '   1. a\n\n   after', '    - a\n\n  after', '  - # a\n  after'];
    for (const above of ['one\ntwo\n\n', 'H\n===\n\n', 'H\n===\n', 'H\n---\n\n', '| a |\n| - |\n| 1 |\n\n', '> one\n> two\n\n', '- x\n\none\ntwo\n\n', '# H\none\ntwo\n\n']) {
        for (const list of lists) {
            const file = `first\n\n${above}${list}\n`;
            const html = render(file);
            assert.match(html, /<\/ul>\s*<\/li>\s*<\/ul>\s*<(?:p|blockquote)>|<\/ol>\s*<\/li>\s*<\/ol>\s*<(?:p|blockquote)>/, file);
            assert.equal(save(html.replace('>first<', '>first!<'), file), file.replace('first', 'first!'));
        }
    }
    // Unlike text, these do not continue the text of the item directly above them.
    for (const below of ['  # after', '  ***\n\n  after', '  ---\n\n  after', '  ___', '  > after']) {
        for (const list of ['  - a', '   1. a', '> x\n\n  - a\n  - b']) {
            const file = `first\n\n${list}\n${below}\n`;
            const html = render(file);
            assert.match(html, /<\/(ul|ol)>\s*<\/li>\s*<\/\1>\s*<(?:h1|hr|blockquote)/, file);
            assert.equal(save(html.replace('>first<', '>first!<'), file), file.replace('first', 'first!'));
        }
    }
    // The dashes underline a heading that is not in the list, and are no rule.
    const heading = 'first\n\n  - a\n    # h\nH\n---\n';
    assert.match(render(heading), /<h2[^>]*>H<\/h2>/);
    assert.equal(save(render(heading).replace('>first<', '>first!<'), heading), heading.replace('first', 'first!'));
    // Here, the line that is not indented continues the text of the outer item, which contains the list.
    for (const list of lists.slice(0, 2)) {
        const file = `first\n\n- x\ny\nz\n\n${list}\n`;
        assert.equal(save(render(file).replace('>first<', '>first!<'), file), file.replace('first', 'first!'));
    }
});

test('the last item of an indented list is an item in a file that does not end with a line break', () => {
    const { render, save } = require('./helpers/markdown-conversion');
    const files = [
        'first\n\n- a\n   - last', 'first\n\n  - last', 'first\n\n  1. last', 'first\n\n- a\n  - b\n\ntext\n\n- c\n    - last', 'first\n\n- a\n        - [ ] last',
        'first\n\n> - a\n>    - last', 'first\r\n\r\n- a\r\n   - last',
    ];
    for (const file of files) {
        const html = render(file);
        assert.equal(html.trimEnd(), render(`${file}\n`).trimEnd(), JSON.stringify(file));
        assert.match(html, /<li data-mdw-source-indent="\d+" data-mdw-list-marker="[-.]">(?:<input type="checkbox"> )?last<\/li>/, JSON.stringify(file));
        const lines = file.replace(/\r\n/g, '\n');
        assert.equal(save(html.replace('>first<', '>first!<'), file).replace(/\r\n/g, '\n'), lines.replace('first', 'first!'));
        assert.match(save(html.replace(/last<\/li>/, 'last!</li>'), file), /^(?:> )? *(?:-|1\.) (?:\[ \] )?last!\n?$/m);
    }
});
