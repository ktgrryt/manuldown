const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
    DEFAULT_IMAGES_DIRECTORY,
    DEFAULT_TRANSCRIPTS_DIRECTORY,
    describeImageScanHints,
    describeTranscriptScanHints,
    resolveAssetDirectoryNative,
    resolveAssetDirectoryUri,
} = require('../out/utils/assetDirectory');

function makeUri(p) {
    const normalized = p.startsWith('/') ? p : `/${p}`;
    return {
        scheme: 'file',
        authority: '',
        path: normalized,
        fsPath: normalized,
        query: '',
        fragment: '',
        with(change) {
            const nextPath = change.path ?? this.path;
            return makeUri(nextPath);
        },
        toString() {
            return `file://${this.path}`;
        },
    };
}

test('asset directory defaults match legacy images/<doc> and transcripts/<doc> paths', () => {
    const wsRoot = makeUri('/workspace');
    const doc = makeUri('/workspace/docs/meeting.md');

    const img = resolveAssetDirectoryUri(doc, undefined, DEFAULT_IMAGES_DIRECTORY, wsRoot);
    assert.equal(img.directory.path, '/workspace/docs/images/meeting');
    assert.equal(img.boundary.path, '/workspace/docs');
    assert.equal(img.cleanupBoundary.path, '/workspace/docs/images');
    assert.equal(img.usesDocumentName, true);

    const tr = resolveAssetDirectoryNative('/workspace/docs/meeting.md', '', DEFAULT_TRANSCRIPTS_DIRECTORY, '/workspace');
    assert.equal(tr.directory, path.resolve('/workspace/docs/transcripts/meeting'));
    assert.equal(tr.boundary, path.resolve('/workspace/docs'));
    assert.equal(tr.usesDocumentName, true);
});

test('asset directory supports custom relative, flat, and workspaceFolder paths while rejecting traversal escapes', () => {
    const wsRoot = makeUri('/workspace');
    const doc = makeUri('/workspace/docs/meeting.md');

    const flatImg = resolveAssetDirectoryUri(doc, 'assets/img', DEFAULT_IMAGES_DIRECTORY, wsRoot);
    assert.equal(flatImg.directory.path, '/workspace/docs/assets/img');
    assert.equal(flatImg.boundary.path, '/workspace/docs');
    assert.equal(flatImg.cleanupBoundary.path, '/workspace/docs/assets');
    assert.equal(flatImg.usesDocumentName, false);

    const wsImg = resolveAssetDirectoryUri(doc, '${workspaceFolder}/media/${documentName}', DEFAULT_IMAGES_DIRECTORY, wsRoot);
    assert.equal(wsImg.directory.path, '/workspace/media/meeting');
    assert.equal(wsImg.boundary.path, '/workspace');
    assert.equal(wsImg.cleanupBoundary.path, '/workspace/media');
    assert.equal(wsImg.usesDocumentName, true);

    const parentRel = resolveAssetDirectoryUri(doc, '../shared/images', DEFAULT_IMAGES_DIRECTORY, wsRoot);
    assert.equal(parentRel.directory.path, '/workspace/shared/images');
    assert.equal(parentRel.boundary.path, '/workspace');

    const sameDir = resolveAssetDirectoryUri(doc, '.', DEFAULT_IMAGES_DIRECTORY, wsRoot);
    assert.equal(sameDir.directory.path, '/workspace/docs');
    assert.equal(sameDir.cleanupBoundary, undefined);

    assert.throws(() => resolveAssetDirectoryUri(doc, '../../outside', DEFAULT_IMAGES_DIRECTORY, wsRoot), /outside the allowed boundary/);
    assert.throws(() => resolveAssetDirectoryUri(doc, '${workspaceFolder}/../outside', DEFAULT_IMAGES_DIRECTORY, wsRoot), /cannot escape/);
    assert.throws(() => resolveAssetDirectoryUri(doc, 'file:///tmp/x', DEFAULT_IMAGES_DIRECTORY, wsRoot), /must be relative/);
    assert.throws(() => resolveAssetDirectoryUri(doc, '//server/share', DEFAULT_IMAGES_DIRECTORY, wsRoot), /UNC/);

    // Without a workspace folder, parent traversal above the document directory is rejected.
    assert.throws(() => resolveAssetDirectoryUri(doc, '../outside', DEFAULT_IMAGES_DIRECTORY, undefined), /outside the allowed boundary/);

    // Reserved VCS / editor config directories are rejected in any segment.
    for (const template of ['.git', '.git/hooks', '.hg', '.svn', '.vscode', '${workspaceFolder}/.git/hooks', 'assets/.vscode/${documentName}']) {
        assert.throws(() => resolveAssetDirectoryUri(doc, template, DEFAULT_IMAGES_DIRECTORY, wsRoot), /reserved/, template);
        assert.throws(() => resolveAssetDirectoryNative('/workspace/docs/meeting.md', template, DEFAULT_TRANSCRIPTS_DIRECTORY, '/workspace'), /reserved/, template);
    }
    // Reserved directory names introduced via ${documentName} substitution are also rejected.
    const dotGitDoc = makeUri('/workspace/docs/.git.md');
    const dotVscodeDoc = makeUri('/workspace/docs/.vscode.md');
    assert.throws(() => resolveAssetDirectoryUri(dotGitDoc, '${documentName}', DEFAULT_IMAGES_DIRECTORY, wsRoot), /reserved/);
    assert.throws(() => resolveAssetDirectoryUri(dotVscodeDoc, 'assets/${documentName}', DEFAULT_IMAGES_DIRECTORY, wsRoot), /reserved/);
    assert.throws(() => resolveAssetDirectoryNative('/workspace/docs/.git.md', '${documentName}', DEFAULT_TRANSCRIPTS_DIRECTORY, '/workspace'), /reserved/);
});

test('transcript scan hints adapt to custom directory templates', () => {
    const customFolder = describeTranscriptScanHints('recordings/${documentName}', '/workspace');
    assert.deepEqual(new Set(customFolder.folderNames), new Set(['transcripts', 'recordings']));
    assert.equal(customFolder.scanAllDirs, false);

    const wsFolder = describeTranscriptScanHints('${workspaceFolder}/notes/audio/${documentName}', '/workspace');
    assert.deepEqual(wsFolder.fixedDirs, [path.resolve('/workspace/notes/audio')]);

    const sameDir = describeTranscriptScanHints('.', '/workspace');
    assert.equal(sameDir.scanAllDirs, true);
});

test('image scan hints adapt to default, custom, workspace-relative, and flat templates', () => {
    const defaultHints = describeImageScanHints(undefined);
    assert.deepEqual(defaultHints, { folderNames: ['images'], fixedRelativeSegments: [], scanAllDirs: false });

    const customFolder = describeImageScanHints('assets/${documentName}');
    assert.deepEqual(customFolder, { folderNames: ['assets'], fixedRelativeSegments: [], scanAllDirs: false });

    const wsFixed = describeImageScanHints('${workspaceFolder}/static/img/${documentName}');
    assert.deepEqual(wsFixed, { folderNames: [], fixedRelativeSegments: [['static', 'img']], scanAllDirs: false });

    const wsRoot = describeImageScanHints('${workspaceFolder}');
    assert.deepEqual(wsRoot, { folderNames: [], fixedRelativeSegments: [], scanAllDirs: true });

    const sameDir = describeImageScanHints('.');
    assert.deepEqual(sameDir, { folderNames: [], fixedRelativeSegments: [], scanAllDirs: true });

    const docFolderOnly = describeImageScanHints('${documentName}');
    assert.deepEqual(docFolderOnly, { folderNames: [], fixedRelativeSegments: [], scanAllDirs: true });
});
