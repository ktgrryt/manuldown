const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
    toolbarItemDefaults,
    toolbarItemPlacements,
    resolveToolbarItems,
    hasVisibleToolbarItems,
} = require('../out/editor/ToolbarItems');
const manifest = require('../package.json');

test('the toolbar setting exposes placement options for every button and removes toolbar.visible', () => {
    const properties = manifest.contributes.configuration.properties;
    assert.equal(properties['manulDown.toolbar.visible'], undefined);

    const setting = properties['manulDown.toolbar.items'];
    assert.equal(setting.type, 'object');
    assert.equal(setting.additionalProperties, false);
    assert.deepEqual(setting.default, toolbarItemDefaults);
    assert.deepEqual(Object.keys(setting.properties), Object.keys(toolbarItemDefaults));
    for (const [key, property] of Object.entries(setting.properties)) {
        assert.equal(property.type, 'string', key);
        assert.deepEqual(property.enum, [...toolbarItemPlacements], key);
        assert.equal(property.enumDescriptions.length, toolbarItemPlacements.length, key);
        assert.equal(property.default, toolbarItemDefaults[key], key);
        assert.ok(property.description, key);
    }
    for (const key of ['link', 'image', 'footnote', 'math', 'mathblock', 'h4', 'h5', 'h6']) {
        assert.equal(setting.default[key], 'hidden', key);
    }
    assert.equal(setting.default.transcribe, 'toolbar', 'transcribe');
    for (const key of ['backlinks', 'export', 'cleanupImages', 'settings']) {
        assert.equal(setting.default[key], 'menu', key);
    }
});

test('toolbar preferences resolve placement values, support legacy booleans, and ignore invalid values', () => {
    const items = resolveToolbarItems({
        bold: 'hidden',
        italic: 'menu',
        h4: 'toolbar',
        image: true,
        transcribe: false,
        backlinks: 'toolbar',
        export: 'toolbar',
        cleanupImages: 'hidden',
        settings: 'hidden',
        h1: 'false',
        math: 1,
        extra: '</script><img src=https://evil.example/p.png>',
    });
    assert.equal(items.bold, 'hidden');
    assert.equal(items.italic, 'menu');
    assert.equal(items.h4, 'toolbar');
    assert.equal(items.image, 'toolbar');
    assert.equal(items.transcribe, 'hidden');
    assert.equal(items.backlinks, 'toolbar');
    assert.equal(items.export, 'toolbar');
    assert.equal(items.cleanupImages, 'hidden');
    assert.equal(items.settings, 'hidden');
    assert.equal(items.h1, 'toolbar');
    assert.equal(items.math, 'hidden');
    assert.equal(items.extra, undefined);
    assert.equal(items.h2, 'toolbar');
    assert.equal(toolbarItemDefaults.bold, 'toolbar', 'Resolving preferences does not mutate defaults');
    for (const value of [undefined, null, false, 'h4', ['h4']]) {
        assert.deepEqual(resolveToolbarItems(value), toolbarItemDefaults);
    }
});

test('hasVisibleToolbarItems returns false only when every item is hidden', () => {
    assert.equal(hasVisibleToolbarItems(toolbarItemDefaults), true);
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    assert.equal(hasVisibleToolbarItems(allHidden), false);
    assert.equal(hasVisibleToolbarItems({ ...allHidden, settings: 'menu' }), true);
    assert.equal(hasVisibleToolbarItems({ ...allHidden, transcribe: 'toolbar' }), true);
});

test('toolbar markup separates side-panel buttons from export/cleanup and uses icons for Export and Settings', () => {
    const providerSource = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'editor', 'MarkdownEditorProvider.ts'),
        'utf8'
    );
    const iconsCss = fs.readFileSync(
        path.join(__dirname, '..', 'media', 'vendor', 'carbon-icons', 'icons.css'),
        'utf8'
    );

    assert.match(
        providerSource,
        /data-command="inlinecode"[\s\S]*?<\/button>\s*<button[^>]*data-command="math"[^>]*aria-label="Insert Inline Math"[\s\S]*?md-icon--function-math/
    );
    assert.match(
        providerSource,
        /data-command="codeblock"[\s\S]*?<\/button>\s*<button[^>]*data-command="mathblock"[^>]*aria-label="Insert Math Block"[^>]*>\s*Math\s*<\/button>\s*<button[^>]*data-command="table"/
    );
    assert.match(
        providerSource,
        /\$\{transcription\.button\}\s*\$\{backlinks\.button\}\s*<div class="toolbar-separator"><\/div>\s*<button[^>]*data-command="export" data-overflow-only[^>]*aria-label="Export"/
    );
    assert.match(
        providerSource,
        /data-command="link"[^>]*aria-label="Insert Link"[\s\S]*?md-icon--link/
    );
    assert.match(
        providerSource,
        /data-command="image"[^>]*aria-label="Insert Image"[\s\S]*?md-icon--image/
    );
    assert.match(
        providerSource,
        /data-command="export"[\s\S]*?md-icon--export[\s\S]*?md-icon--chevron--down/
    );
    assert.match(
        providerSource,
        /data-command="cleanupImages" data-overflow-only[^>]*aria-label="Unused Images…"[\s\S]*?md-icon--clean/
    );
    assert.match(
        providerSource,
        /data-command="settings" data-overflow-only[^>]*aria-label="Settings"[\s\S]*?md-icon--settings/
    );
    for (const icon of ['function-math', 'link', 'image', 'clean', 'export', 'settings', 'chevron--down']) {
        assert.match(iconsCss, new RegExp(`\\.md-icon--${icon}\\b`), `icons.css includes ${icon}`);
    }
});
