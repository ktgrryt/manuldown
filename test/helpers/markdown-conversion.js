const Module = require('node:module');
const path = require('node:path');

const repository = path.resolve(__dirname, '../..');

const uri = uriPath => ({
    fsPath: uriPath, path: uriPath, scheme: 'file', authority: '',
    toString: () => `file://${uriPath}`,
    with: changes => uri(changes.path ?? uriPath),
});

function loadEditorModules() {
    const original = Module._load;
    const vscode = {
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.posix.join(base.path, ...parts)) },
        workspace: {
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        },
        window: {},
    };
    Module._load = function (name, ...args) {
        return name === 'vscode' ? vscode : original.call(this, name, ...args);
    };
    try {
        return {
            MarkdownEditorProvider: require(`${repository}/out/editor/MarkdownEditorProvider`).MarkdownEditorProvider,
            MarkdownDocument: require(`${repository}/out/editor/MarkdownDocument`).MarkdownDocument,
        };
    } finally {
        Module._load = original;
    }
}

const { MarkdownEditorProvider, MarkdownDocument } = loadEditorModules();
const provider = new MarkdownEditorProvider({});
const documentOf = markdown => ({ uri: uri('/workspace/notes.md'), getText: () => markdown });

/** The HTML the editor shows for a file. */
const render = markdown => new MarkdownDocument(documentOf(markdown)).toHtml();

/** The file the extension writes for the editor's HTML, when `original` is the file so far. */
const save = (html, original = '') => provider.htmlToMarkdown(html, documentOf(original));

module.exports = { render, save };
