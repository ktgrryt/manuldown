const test = require('node:test');
const { runEditingMatrix } = require('../helpers/editing-matrix');

test('edits at every kind of caret position keep the text, caret, and file intact: text and inline formatting', { timeout: 240_000 }, t => runEditingMatrix(t, {
    formatting: 'Hello **bold** and `code` and [link](https://a.b) *it* ~~del~~ end\n\nNext para\n',
    headings: '# Title\n\nText\n\n## Sub `c`\n\nend\n',
    japanese: '日本語の**太字**と`コード`です。絵文字😀も。\n\n次の段落\n',
    breaks: 'line one  \nline two\\\nline three\nsoft\n\nend\n',
}));
