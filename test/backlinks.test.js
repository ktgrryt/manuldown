const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { collectMarkdownLinkPaths } = require('../out/utils/markdownImagePaths');
const { backlinksHtml } = require('../out/editor/BacklinksPanelHtml');
const { transcriptionHtml } = require('../out/transcription/PanelHtml');

function createVscodeStub({ workspaceFolders = [], files = [], textDocuments = [] } = {}) {
    class MockUri {
        constructor(scheme, authority, uriPath, query = '', fragment = '') {
            this.scheme = scheme;
            this.authority = authority;
            this.path = uriPath;
            this.query = query;
            this.fragment = fragment;
        }
        get fsPath() {
            return this.path;
        }
        with(change) {
            return new MockUri(
                change.scheme !== undefined ? change.scheme : this.scheme,
                change.authority !== undefined ? change.authority : this.authority,
                change.path !== undefined ? change.path : this.path,
                change.query !== undefined ? change.query : this.query,
                change.fragment !== undefined ? change.fragment : this.fragment
            );
        }
        toString() {
            const auth = this.authority ? `//${this.authority}` : '';
            const prefix = this.scheme === 'file' ? 'file://' : `${this.scheme}:${auth}`;
            const q = this.query ? `?${this.query}` : '';
            const f = this.fragment ? `#${this.fragment}` : '';
            return `${prefix}${this.path}${q}${f}`;
        }
        static file(fsPath) {
            return new MockUri('file', '', fsPath.replace(/\\/g, '/'));
        }
        static parse(value) {
            const parsed = new URL(value);
            return new MockUri(
                parsed.protocol.replace(/:$/, ''),
                parsed.host,
                decodeURIComponent(parsed.pathname),
                parsed.search.replace(/^\?/, ''),
                parsed.hash.replace(/^#/, '')
            );
        }
        static joinPath(base, ...segments) {
            const joined = path.posix.normalize(path.posix.join(base.path, ...segments));
            return base.with({ path: joined, query: '', fragment: '' });
        }
    }

    const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };

    return {
        Uri: MockUri,
        FileType,
        RelativePattern: class RelativePattern {
            constructor(base, pattern) {
                this.base = base;
                this.pattern = pattern;
            }
        },
        workspace: {
            workspaceFolders,
            textDocuments,
            async findFiles() {
                return files;
            },
            fs: {
                async stat(uri) {
                    const st = await fs.promises.lstat(uri.fsPath);
                    let type = st.isDirectory() ? FileType.Directory : FileType.File;
                    if (st.isSymbolicLink()) type |= FileType.SymbolicLink;
                    return { type, size: st.size };
                },
                async readFile(uri) {
                    return fs.promises.readFile(uri.fsPath);
                },
            },
        },
    };
}

function loadBacklinksWithVscode(vscodeStub) {
    const modulePath = require.resolve('../out/editor/Backlinks');
    delete require.cache[modulePath];
    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
        if (request === 'vscode') return vscodeStub;
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        return require(modulePath);
    } finally {
        Module._load = originalLoad;
        delete require.cache[modulePath];
    }
}

test('collectMarkdownLinkPaths collects Markdown and HTML links while excluding images and code', () => {
    const md = [
        'See [Target](./target.md) and [Heading](./target.md#section).',
        'Image ![alt](./target.md) should be ignored.',
        'Inline `[ignored](./target.md)` and `<a href="./target.md">ignored</a>`.',
        '```markdown',
        '[fenced](./target.md)',
        '```',
        '<!-- <a href="./target.md">comment</a> -->',
        'Reference [ref][r1] and HTML <a href="./other.md">other</a>.',
        '',
        '[r1]: ../docs/target.md',
    ].join('\n');

    const paths = collectMarkdownLinkPaths(md).map(ref => ref.path);
    assert.deepEqual(paths, [
        './target.md',
        './target.md#section',
        './other.md',
        '../docs/target.md',
    ]);
});

test('panel HTML exposes side panel switcher triggers on both Transcription and Backlinks headers', () => {
    const transcript = transcriptionHtml();
    const backlinks = backlinksHtml();

    assert.match(transcript.panel, /data-side-panel-switcher="transcription"/);
    assert.match(transcript.panel, /aria-controls="side-panel-switcher-menu"/);
    assert.match(backlinks.panel, /data-side-panel-switcher="backlinks"/);
    assert.match(backlinks.panel, /aria-controls="side-panel-switcher-menu"/);
    assert.match(backlinks.button, /data-command="backlinks"/);
    assert.match(backlinks.button, /data-overflow-only/);
    assert.match(backlinks.button, /md-icon--text-link/);
    assert.match(backlinks.switcherMenu, /id="side-panel-switcher-menu"/);
    assert.match(backlinks.switcherMenu, /data-side-panel-view="transcription"/);
    assert.match(backlinks.switcherMenu, /data-side-panel-view="backlinks"/);

    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const openBacklinksKeybinding = pkg.contributes.keybindings.find(binding => binding.command === 'manulDown.openBacklinks');
    assert.deepEqual(openBacklinksKeybinding, {
        command: 'manulDown.openBacklinks',
        key: 'ctrl+alt+k',
        mac: 'cmd+alt+k',
        when: "activeCustomEditorId == 'manulDown.editor'",
    });
});

test('scanWorkspaceBacklinks finds relative, encoded, root-relative, reference, and unsaved backlinks while excluding self and escaping symlinks', async t => {
    const rootDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'manuldown-backlinks-'));
    const outsideDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'manuldown-outside-'));
    t.after(async () => {
        await fs.promises.rm(rootDir, { recursive: true, force: true });
        await fs.promises.rm(outsideDir, { recursive: true, force: true });
    });

    await fs.promises.mkdir(path.join(rootDir, 'docs', 'sub'), { recursive: true });
    const targetPath = path.join(rootDir, 'docs', '議事録 note.md');
    const sourceA = path.join(rootDir, 'README.md');
    const sourceB = path.join(rootDir, 'docs', 'sub', 'child.md');
    const sourceUnsaved = path.join(rootDir, 'docs', 'draft.md');
    const sourceUnrelated = path.join(rootDir, 'docs', 'unrelated.md');
    const outsideFile = path.join(outsideDir, 'secret.md');
    const symlinkInside = path.join(rootDir, 'docs', 'escape-link.md');

    await fs.promises.writeFile(targetPath, '# Target\n\nSelf link [self](./%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md).\n', 'utf8');
    await fs.promises.writeFile(sourceA, [
        '# Home',
        'First ref: [Meeting](./docs/%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md#agenda)',
        'Root ref: [Meeting2](/docs/%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md)',
        'Same line: [A](./docs/%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md) and [B](./docs/%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md)',
        'Image ignored: ![img](./docs/%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md)',
        'External ignored: [Web](https://example.com/docs/note.md)',
    ].join('\n'), 'utf8');
    await fs.promises.writeFile(sourceB, 'Up one level: [notes](../議事録%20note.md)\n', 'utf8');
    await fs.promises.writeFile(sourceUnsaved, 'Disk copy has no link.\n', 'utf8');
    await fs.promises.writeFile(sourceUnrelated, 'Links only to [README](../README.md).\n', 'utf8');
    await fs.promises.writeFile(outsideFile, 'Outside [target](./docs/%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md)\n', 'utf8');
    await fs.promises.symlink(outsideFile, symlinkInside);

    const vscodeStub = createVscodeStub();
    const rootUri = vscodeStub.Uri.file(rootDir);
    const targetUri = vscodeStub.Uri.file(targetPath);
    const files = [targetPath, sourceA, sourceB, sourceUnsaved, sourceUnrelated, symlinkInside].map(p => vscodeStub.Uri.file(p));
    const unsavedUri = vscodeStub.Uri.file(sourceUnsaved);

    const stub = createVscodeStub({
        workspaceFolders: [{ uri: rootUri, name: 'project', index: 0 }],
        files,
        textDocuments: [{
            uri: unsavedUri,
            getText: () => 'Unsaved edit linking to [target](./%E8%AD%B0%E4%BA%8B%E9%8C%B2%20note.md).',
        }],
    });

    const { scanWorkspaceBacklinks } = loadBacklinksWithVscode(stub);
    const result = await scanWorkspaceBacklinks(targetUri);

    assert.equal(result.status, 'ok');
    assert.equal(result.totalLinks, 6);
    assert.deepEqual(
        result.items.map(item => ({
            fileName: item.fileName,
            folderPath: item.folderPath,
            relativePath: item.relativePath,
            count: item.count,
            lines: item.matches.map(m => m.line),
            snippets: item.matches.map(m => m.snippet),
        })),
        [
            {
                fileName: 'draft.md',
                folderPath: 'docs',
                relativePath: 'docs/draft.md',
                count: 1,
                lines: [1],
                snippets: ['Unsaved edit linking to target.'],
            },
            {
                fileName: 'child.md',
                folderPath: 'docs/sub',
                relativePath: 'docs/sub/child.md',
                count: 1,
                lines: [1],
                snippets: ['Up one level: notes'],
            },
            {
                fileName: 'README.md',
                folderPath: '',
                relativePath: 'README.md',
                count: 4,
                lines: [2, 3, 4],
                snippets: [
                    'First ref: Meeting',
                    'Root ref: Meeting2',
                    'Same line: A and B',
                ],
            },
        ]
    );
    assert.equal(result.urisById.size, 3);
    assert.equal(result.urisById.get(result.items[2].id)?.fsPath, sourceA);
});

test('formatBacklinkSnippet simplifies Markdown and HTML links while preserving prose and code spans', () => {
    const stub = createVscodeStub();
    const { formatBacklinkSnippet } = loadBacklinksWithVscode(stub);

    assert.equal(
        formatBacklinkSnippet('[manuldown](./manuldown.md)を見てみます'),
        'manuldownを見てみます'
    );
    assert.equal(
        formatBacklinkSnippet('> つまり、[manuldown](./manuldown.md) 最高のツールです'),
        '> つまり、manuldown 最高のツールです'
    );
    assert.equal(
        formatBacklinkSnippet('See [Guide](./docs/file(1).md "My Guide") and [Space](<./my doc.md>).'),
        'See Guide and Space.'
    );
    assert.equal(
        formatBacklinkSnippet('Check [Ref][r1] and [Short][].'),
        'Check Ref and Short.'
    );
    assert.equal(
        formatBacklinkSnippet('[r1]: ../docs/target.md'),
        '[r1]: ../docs/target.md'
    );
    assert.equal(
        formatBacklinkSnippet('[](./manuldown.md) and ![diagram](./diagram.png) ![](img.png)'),
        './manuldown.md and diagram'
    );
    assert.equal(
        formatBacklinkSnippet('See <a href="./manuldown.md" title="a > b"><b>manuldown</b></a> and <a href="./empty.md"></a>.'),
        'See manuldown and ./empty.md.'
    );
    assert.equal(
        formatBacklinkSnippet('Visit <./manuldown.md> or <https://example.com>.'),
        'Visit ./manuldown.md or https://example.com.'
    );
    assert.equal(
        formatBacklinkSnippet('Compare `[manuldown](./manuldown.md)` with [manuldown](./manuldown.md).'),
        'Compare `[manuldown](./manuldown.md)` with manuldown.'
    );
    assert.equal(
        formatBacklinkSnippet('- [ ] [TODO] Read [manuldown](./manuldown.md)'),
        '- [ ] [TODO] Read manuldown'
    );
});

test('scanWorkspaceBacklinks reports no-workspace when no folder is open', async () => {
    const stub = createVscodeStub({ workspaceFolders: [] });
    const { scanWorkspaceBacklinks } = loadBacklinksWithVscode(stub);
    const result = await scanWorkspaceBacklinks(stub.Uri.file('/tmp/standalone.md'));
    assert.equal(result.status, 'no-workspace');
    assert.deepEqual(result.items, []);
    assert.equal(result.totalLinks, 0);
});
