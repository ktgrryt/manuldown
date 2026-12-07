const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

const providerSource = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'editor', 'MarkdownEditorProvider.ts'),
    'utf8'
);
const editorSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'editor.js'),
    'utf8'
);
const packageJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')
);

function createMockUri(uriPath, scheme = 'file') {
    return {
        scheme,
        authority: '',
        path: uriPath,
        fsPath: uriPath,
        toString: () => `${scheme}://${uriPath}`,
    };
}

function loadProviderWithConfiguration(configurationValues) {
    const vscodeMock = {
        Uri: {
            file: (fsPath) => createMockUri(fsPath),
            joinPath: (base, ...segments) => createMockUri(
                path.posix.join(base.path, ...segments),
                base.scheme
            ),
        },
        ExtensionMode: { Production: 1, Development: 2, Test: 3 },
        workspace: {
            getConfiguration: () => ({
                get: (key, defaultValue) => Object.prototype.hasOwnProperty.call(configurationValues, key)
                    ? configurationValues[key]
                    : defaultValue,
            }),
        },
    };
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') {
            return vscodeMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        const modulePath = require.resolve('../out/editor/MarkdownEditorProvider');
        delete require.cache[modulePath];
        const { MarkdownEditorProvider } = require(modulePath);
        return new MarkdownEditorProvider({
            extensionUri: createMockUri('/extension'),
            extensionMode: vscodeMock.ExtensionMode.Production,
            extension: { packageJSON: { version: '1.0.0' } },
        });
    } finally {
        Module._load = originalLoad;
    }
}

function renderWebviewHtml(provider) {
    const webview = {
        cspSource: 'https://*.vscode-cdn.net',
        asWebviewUri: (uri) => ({
            toString: () => `https://file+.vscode-resource.vscode-cdn.net${uri.path}`,
        }),
    };
    return provider.getHtmlForWebview(webview, {});
}

function getImageSources(html) {
    const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
    return csp.match(/img-src ([^;]+);/)[1];
}

function getInlineSettings(html) {
    const match = html.match(/window\.__manulDownSettings = (.*?);<\/script>/);
    assert.ok(match, 'The inline settings script must exist');
    return JSON.parse(match[1]);
}

function extractEditorFunction(name) {
    const start = editorSource.indexOf(`    function ${name}(`);
    assert.notEqual(start, -1, `${name} is defined in editor.js`);
    const end = editorSource.indexOf('\n    }\n', start);
    return editorSource.slice(start, end + '\n    }'.length);
}

function loadClassifyImageSource(settingsState, remoteImagesPermittedByCsp) {
    const sources = [
        'classifyImageSourceForEditor',
        'isWebviewResourceUrl',
        'isInternalWebviewCdnUrl',
        'isLikelyAbsoluteFsPath',
        'hasExplicitScheme',
    ].map(extractEditorFunction);
    return new Function(
        'settingsState',
        'remoteImagesPermittedByCsp',
        'window',
        `${sources.join('\n\n')}\nreturn classifyImageSourceForEditor;`
    )(
        settingsState,
        remoteImagesPermittedByCsp,
        { location: { href: 'https://webview.vscode-cdn.net/index.html' } }
    );
}

test('Webview CSP disables script attributes and requires nonces for script elements', () => {
    const cspMatch = providerSource.match(
        /Content-Security-Policy" content="([^"]+)"/
    );
    assert.ok(cspMatch, 'The Webview CSP meta tag must exist');
    const csp = cspMatch[1];

    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'nonce-\$\{nonce\}'/);
    assert.match(csp, /script-src-elem 'nonce-\$\{nonce\}'/);
    assert.match(csp, /script-src-attr 'none'/);
    assert.match(csp, /style-src-attr 'unsafe-inline'/);
});

test('Webview CSP no longer grants the legacy vscode-resource scheme', () => {
    const cspMatch = providerSource.match(
        /Content-Security-Policy" content="([^"]+)"/
    );
    assert.ok(cspMatch);
    assert.doesNotMatch(cspMatch[1], /vscode-resource:/);
});

test('Webview CSP always keeps img-src restricted to local resources and data URLs', () => {
    const blockedHtml = renderWebviewHtml(loadProviderWithConfiguration({}));
    assert.equal(getImageSources(blockedHtml), 'https://*.vscode-cdn.net data:');

    const allowedHtml = renderWebviewHtml(loadProviderWithConfiguration({
        'security.allowRemoteImages': true,
    }));
    assert.equal(getImageSources(allowedHtml), 'https://*.vscode-cdn.net data:');
});

test('non-boolean settings fall back to their defaults', () => {
    const provider = loadProviderWithConfiguration({
        'toc.enabled': '</script><img src=https://evil.example/p.png>',
        'toc.maxLevel': '</script><img src=https://evil.example/p.png>',
        'security.allowRemoteImages': 'true',
        'security.allowRemoteImageImport': 1,
        'security.allowFileLinks': 'yes',
    });
    const html = renderWebviewHtml(provider);

    assert.doesNotMatch(html, /evil\.example/);
    assert.equal(getImageSources(html), 'https://*.vscode-cdn.net data:');
    const settings = getInlineSettings(html);
    assert.equal(settings.tocEnabled, true);
    assert.equal(settings.tocMaxLevel, 3);
    assert.equal(settings.allowRemoteImages, false);
    assert.equal(settings.allowRemoteImageImport, false);
    assert.equal(settings.allowFileLinks, false);
    assert.doesNotMatch(providerSource, /get<boolean>\('security\./);
});

test('toc.maxLevel accepts integers 1 through 6 and falls back to 3 for invalid values', () => {
    for (const valid of [1, 2, 3, 4, 5, 6]) {
        const html = renderWebviewHtml(loadProviderWithConfiguration({
            'toc.maxLevel': valid,
        }));
        assert.equal(getInlineSettings(html).tocMaxLevel, valid);
    }
    for (const invalid of [0, 7, -1, 2.5, Number.NaN, '4', true, null, undefined]) {
        const html = renderWebviewHtml(loadProviderWithConfiguration({
            'toc.maxLevel': invalid,
        }));
        assert.equal(getInlineSettings(html).tocMaxLevel, 3);
    }
});

test('inline settings cannot close their script element', () => {
    const provider = loadProviderWithConfiguration({});
    const originalSettings = provider.getWebviewSettings();
    provider.getWebviewSettings = () => ({
        ...originalSettings,
        probe: '</script><img src=https://evil.example/p.png>',
    });
    const html = renderWebviewHtml(provider);

    assert.doesNotMatch(html, /<\/script><img/);
    assert.equal(
        getInlineSettings(html).probe,
        '</script><img src=https://evil.example/p.png>'
    );
});

test('callout default service settings expose only supported services and fall back to GitHub', () => {
    const setting = packageJson.contributes.configuration.properties['manulDown.callout.defaultService'];
    assert.equal(setting.default, 'github');
    assert.equal(setting.enum.length, setting.enumItemLabels.length);
    for (const service of setting.enum) {
        const provider = loadProviderWithConfiguration({ 'callout.defaultService': service });
        assert.equal(getInlineSettings(renderWebviewHtml(provider)).calloutDefaultService, service);
    }
    for (const value of [undefined, null, false, 1, [], {}, 'unknown', '</script><img src=https://evil.example/p.png>']) {
        const provider = loadProviderWithConfiguration({ 'callout.defaultService': value });
        const html = renderWebviewHtml(provider);
        assert.equal(getInlineSettings(html).calloutDefaultService, 'github');
        assert.doesNotMatch(html, /evil\.example/);
    }
});

test('toolbar placement preferences reach the Webview without carrying unknown setting values', () => {
    const provider = loadProviderWithConfiguration({
        'toolbar.items': {
            bold: 'hidden',
            italic: 'menu',
            h4: 'toolbar',
            link: true,
            export: 'toolbar',
            math: 'true',
            unknown: '</script><img src=https://evil.example/p.png>',
        },
    });
    const html = renderWebviewHtml(provider);
    const settings = getInlineSettings(html);
    assert.equal(settings.toolbarItems.bold, 'hidden');
    assert.equal(settings.toolbarItems.italic, 'menu');
    assert.equal(settings.toolbarItems.h4, 'toolbar');
    assert.equal(settings.toolbarItems.link, 'toolbar');
    assert.equal(settings.toolbarItems.export, 'toolbar');
    assert.equal(settings.toolbarItems.math, 'hidden');
    assert.equal(settings.toolbarItems.image, 'hidden');
    assert.equal(settings.toolbarItems.unknown, undefined);
    assert.doesNotMatch(html, /evil\.example/);
    assert.match(html, /data-toolbar-visible="true"/);
    assert.match(html, /data-command="h4"/);

    const allHidden = Object.fromEntries(
        Object.keys(packageJson.contributes.configuration.properties['manulDown.toolbar.items'].properties)
            .map(key => [key, 'hidden'])
    );
    const hiddenHtml = renderWebviewHtml(loadProviderWithConfiguration({ 'toolbar.items': allHidden }));
    assert.match(hiddenHtml, /data-toolbar-visible="false"/);
});

test('security settings can only be configured in user settings', () => {
    const properties = packageJson.contributes.configuration.properties;
    for (const key of [
        'manulDown.openByDefault',
        'manulDown.security.allowRemoteImages',
        'manulDown.security.allowRemoteImageImport',
        'manulDown.security.allowFileLinks',
        'manulDown.security.showRecordingNotice',
    ]) {
        assert.equal(properties[key].scope, 'application', key);
    }
});

test('remote images are routed through host-side resolution when allowed and blocked otherwise', () => {
    const src = 'https://example.com/p.png';
    assert.equal(
        loadClassifyImageSource({ allowRemoteImages: true }, true)(src).kind,
        'resolve-remote'
    );
    assert.equal(
        loadClassifyImageSource({ allowRemoteImages: true }, true)('HTTPS://example.com/p.png').kind,
        'resolve-remote'
    );
    assert.equal(
        loadClassifyImageSource({ allowRemoteImages: true }, true)('http://example.com/p.png').kind,
        'blocked-remote'
    );
    assert.equal(
        loadClassifyImageSource({ allowRemoteImages: false }, true)(src).kind,
        'blocked-remote'
    );
});

test('package.json declares limited untrusted workspace support and restricts directory settings', () => {
    const untrusted = packageJson.capabilities?.untrustedWorkspaces;
    assert.ok(untrusted, 'capabilities.untrustedWorkspaces must be declared');
    assert.equal(untrusted.supported, 'limited');
    for (const key of [
        'manulDown.images.directory',
        'manulDown.images.moveWithDocument',
        'manulDown.transcription.directory',
        'manulDown.transcription.autoSave',
    ]) {
        assert.ok(untrusted.restrictedConfigurations.includes(key), key);
    }
});

test('Webview CSP loads fonts, such as the KaTeX fonts, only from the extension', () => {
    const csp = providerSource.match(/Content-Security-Policy" content="([^"]+)"/)[1];
    assert.match(csp, /font-src \$\{webview\.cspSource\};/);
});
