const assert = require('node:assert/strict');
const fs = require('node:fs');
const { builtinModules } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const repositoryRoot = path.join(__dirname, '..');

function readRepositoryFile(...segments) {
    return fs.readFileSync(path.join(repositoryRoot, ...segments), 'utf8');
}

const providerSource = readRepositoryFile('src', 'editor', 'MarkdownEditorProvider.ts');
const codeBlockManagerSource = readRepositoryFile('media', 'modules', 'CodeBlockManager.js');
const codeBlockManagerModulePromise = import(
    require('node:url').pathToFileURL(path.join(repositoryRoot, 'media', 'modules', 'CodeBlockManager.js')).href
);

test('the bundled extension host needs nothing from node_modules', () => {
    const bundle = readRepositoryFile('out', 'extension.js');
    const requiredModules = new Set(
        [...bundle.matchAll(/\brequire\("([^"]+)"\)/g)].map((match) => match[1])
    );

    assert.ok(requiredModules.has('vscode'));
    for (const name of requiredModules) {
        assert.ok(
            name === 'vscode' || builtinModules.includes(name.replace(/^node:/, '')),
            `${name} must be bundled into out/extension.js (run npm run compile)`
        );
    }
    for (const packageName of ['@mixmark-io/domino', 'marked', 'turndown']) {
        assert.ok(bundle.includes(`\n${packageName} `), `${packageName} license notice is kept`);
    }
});

test('the VSIX ships the bundles instead of node_modules', () => {
    const ignorePatterns = readRepositoryFile('.vscodeignore')
        .split(/\r?\n/)
        .map((line) => line.trim());
    for (const pattern of ['node_modules/**', 'out/**', '!out/extension.js']) {
        assert.ok(ignorePatterns.includes(pattern), pattern);
    }

    assert.doesNotMatch(providerSource, /'node_modules'/);
    for (const asset of ['prism.bundle.js', 'prism-tomorrow.css', 'mermaid.bundle.js', 'editor-selection.bundle.js', 'callout-manager.bundle.js']) {
        assert.ok(fs.existsSync(path.join(repositoryRoot, 'media', 'vendor', asset)), asset);
    }
    assert.match(readRepositoryFile('media', 'vendor', 'prism.bundle.js'), /^\/\*! Prism /);
});

test('PDF preview ships browser assets and keeps its executable path in user settings', () => {
    const manifest = JSON.parse(readRepositoryFile('package.json'));
    const ignorePatterns = readRepositoryFile('.vscodeignore')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
    const pdfPreviewHtmlSource = readRepositoryFile('src', 'export', 'PdfPreviewHtml.ts');
    assert.equal(manifest.contributes.configuration.properties['manulDown.pdf.browserPath'].scope, 'application');
    for (const pkg of ['katex', 'mermaid', 'pdfjs-dist', 'prismjs']) {
        assert.ok(manifest.dependencies[pkg], `${pkg} ships in the extension bundle and belongs in dependencies`);
        assert.ok(!manifest.devDependencies[pkg], `${pkg} must not be listed only under devDependencies`);
    }
    for (const asset of ['pdf.mjs', 'pdf.worker.mjs', 'pdf.renderer.mjs', 'LICENSE']) {
        assert.ok(fs.existsSync(path.join(repositoryRoot, 'media/vendor/pdfjs', asset)), asset);
    }
    assert.ok(fs.existsSync(path.join(repositoryRoot, 'media', 'vendor', 'pdf-preview.bundle.js')), 'pdf-preview.bundle.js');
    assert.match(pdfPreviewHtmlSource, /asset\('vendor\/pdf-preview\.bundle\.js'\)/);
    assert.ok(ignorePatterns.includes('media/pdf-preview.js'), 'unbundled media/pdf-preview.js is ignored');
    const previewBundle = readRepositoryFile('media', 'vendor', 'pdf-preview.bundle.js');
    assert.doesNotMatch(previewBundle, /from\s*["']\.\/modules\//, 'pdf-preview.bundle.js must not import excluded media/modules/* at runtime');
    for (const match of pdfPreviewHtmlSource.matchAll(/asset\('([^']+)'\)/g)) {
        const relative = `media/${match[1].replace(/\/$/, '')}`;
        assert.ok(fs.existsSync(path.join(repositoryRoot, relative)), `PDF preview asset exists: ${relative}`);
        assert.ok(!ignorePatterns.includes(relative), `PDF preview asset must not be excluded by .vscodeignore: ${relative}`);
        assert.ok(!relative.startsWith('media/modules/'), `PDF preview asset must not live under ignored media/modules/: ${relative}`);
    }
    assert.match(providerSource, /data-command="export" data-overflow-only/);
});

test('the Webview page does not load Mermaid up front', () => {
    assert.doesNotMatch(providerSource, /<script[^>]*src="\$\{mermaidUri\}"/);
    assert.match(providerSource, /data-mermaid-script-src="\$\{mermaidUri\}"/);
});

test('KaTeX ships as WOFF2 fonts and loads only for documents with formulas', () => {
    assert.doesNotMatch(providerSource, /<script[^>]*src="\$\{katexScriptUri\}"/);
    assert.doesNotMatch(providerSource, /<link[^>]*href="\$\{katexStyleUri\}"/);
    assert.match(providerSource, /data-katex-script-src="\$\{katexScriptUri\}"/);
    assert.match(providerSource, /data-katex-style-href="\$\{katexStyleUri\}"/);
    const katexDirectory = path.join(repositoryRoot, 'media', 'vendor', 'katex');
    assert.match(readRepositoryFile('media', 'vendor', 'katex', 'katex.min.js'), /^\/\*! KaTeX /);
    const stylesheet = readRepositoryFile('media', 'vendor', 'katex', 'katex.min.css');
    const fonts = [...stylesheet.matchAll(/url\((fonts\/[^)]+)\)/g)].map((match) => match[1]);
    assert.ok(fonts.length > 0);
    for (const font of fonts) {
        assert.match(font, /\.woff2$/);
        assert.ok(fs.existsSync(path.join(katexDirectory, font)), font);
    }
});

function withFakeDocument(callback) {
    const appendedScripts = [];
    global.window = {};
    global.document = {
        body: { dataset: { mermaidScriptSrc: 'https://example.vscode-cdn.net/media/vendor/mermaid.bundle.js' } },
        head: { appendChild: (script) => appendedScripts.push(script) },
        querySelector: (selector) => selector === 'body > script[nonce]' ? { nonce: 'page-nonce' } : null,
        createElement: (tagName) => {
            const listeners = {};
            return {
                tagName,
                listeners,
                addEventListener: (type, listener) => {
                    listeners[type] = listener;
                },
            };
        },
    };
    return Promise.resolve()
        .then(() => callback(appendedScripts))
        .finally(() => {
            delete global.window;
            delete global.document;
        });
}

async function createManager() {
    const { CodeBlockManager } = await codeBlockManagerModulePromise;
    const manager = Object.create(CodeBlockManager.prototype);
    manager.mermaidLoadState = 'idle';
    manager.rerenderCount = 0;
    manager._rerenderMermaidBlocks = () => {
        manager.rerenderCount++;
    };
    return manager;
}

test('Mermaid is requested once with the page nonce and rerenders on load', async () => {
    const manager = await createManager();
    await withFakeDocument((appendedScripts) => {
        assert.equal(manager._requestMermaidLibrary(), true);
        assert.equal(manager._requestMermaidLibrary(), true);
        assert.equal(appendedScripts.length, 1);
        assert.equal(appendedScripts[0].nonce, 'page-nonce');
        assert.equal(appendedScripts[0].src, 'https://example.vscode-cdn.net/media/vendor/mermaid.bundle.js');

        window.mermaid = {};
        appendedScripts[0].listeners.load();
        assert.equal(manager.mermaidLoadState, 'loaded');
        assert.equal(manager.rerenderCount, 1);
    });
});

test('a Mermaid load failure is reported instead of retried', async () => {
    const manager = await createManager();
    await withFakeDocument((appendedScripts) => {
        assert.equal(manager._requestMermaidLibrary(), true);
        appendedScripts[0].listeners.error();
        assert.equal(manager.mermaidLoadState, 'failed');
        assert.equal(manager.rerenderCount, 1);

        assert.equal(manager._requestMermaidLibrary(), false);
        assert.equal(appendedScripts.length, 1);
    });
});
