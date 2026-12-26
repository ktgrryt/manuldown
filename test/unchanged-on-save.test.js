const assert = require('node:assert/strict');
const test = require('node:test');
const { render, save } = require('./helpers/markdown-conversion');

function renderUnchanged(file) {
    const html = render(file);
    assert.doesNotMatch(html, /MDW_/, file);
    assert.equal(save(html, file), file);
    assert.ok(html.includes('>first<'), html);
    assert.equal(save(html.replace('>first<', '>first!<'), file), file.replace('first', 'first!'));
    return html;
}

test('a file can be saved when a line that looks like a code fence is text', () => {
    // Only a list that starts with 1 can follow text directly, so these are not in an item.
    for (const block of [
        'text\n10. step\n    ```js title="a"\n    x\n    ```', 'text\n10. step\n    ~~~js  title="<a>"\n    x\n    ~~~', 'text\n2. ```js title="a"\n   x\n   ```',
        '- text\n  10. step\n      ```js title="a"\n      x\n      ```', '> text\n> 10. step\n>     ```js title="a"\n>     x\n>     ```',
        '- - [ ] ```js title="a"\n      x\n      ```', '1. - [ ] ~~~js title="a"\n        x\n        ~~~', '- a\n\n  10. b\n  12. - [ ] ```js title="a"',
    ]) {
        const html = renderUnchanged(`first\n\n${block}\n\nlast\n`);
        assert.match(html, /js ? ?title=(?:"|&quot;)/, block);
    }
    // The last fence opens code that contains the empty lines of the quotation.
    const quoted = 'text\n2. > 1. ```js title="a"\n   >    ```\n>\n>\n\nlast\n';
    assert.equal(save(render(quoted), quoted), quoted);
    // Changing the text itself keeps the rest of it, too.
    const file = 'text\n10. step\n    ~~~js title="<a>"\n';
    assert.match(save(render(file).replace('step', 'step!'), file), /10\\?\. step!\n[^]*~~~js title="\\?<a\\?>"/);
});

test('a footnote directly below a heading, a rule, a comment, or code is a footnote and stays there', () => {
    for (const block of ['# H', 'H\n---', 'H\n===', '---', '***', '<!-- c -->', '```\nx\n```', '```js title="a"\nx\n```', '- # H', '> # H', '- ```\n  x\n  ```', '- ```\n  x', '$$\nx\n$$']) {
        const file = `first\n\n${block}\n[^1]: note\n\nsee[^1]\n`;
        const html = renderUnchanged(file);
        assert.match(html, /data-mdw-footnote-definition="1"/, file);
        assert.equal(save(html.replace('>note<', '>note!<'), file), file.replace('note', 'note!'));
    }
    // These are still text.
    for (const block of ['text', '- text', '===', '> text', '| a |\n| - |\n| b |', '```\nx\n```\ntext']) {
        const html = renderUnchanged(`first\n\n${block}\n[^1]: note\n`);
        assert.doesNotMatch(html, /data-mdw-footnote-definition/, block);
    }
});

test('saving a file does not depend on the files that were saved before it', () => {
    const edit = file => save(render(file).replace('>first<', '>first!<'), file);
    // The same item is in another list there.
    edit('first\n\n| a |\n| - |\n| 1 |\n\n    - [ ] **c**\nafter\n\n1. x\n   y\n\n   1. b\n\n  - c\n');
    const file = 'first\n\none\ntwo\nthree\n\n\n      - **c**\n      - [ ] b\n      - # h\n   - c\n';
    assert.equal(edit(file), file.replace('first', 'first!'));
});
