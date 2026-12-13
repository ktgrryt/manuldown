const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const source = fs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
const linkPopoverSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/LinkPopoverController.js'), 'utf8');
const securitySource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/WorkspaceLinkSecurity.js'), 'utf8');
const security = new Function(`${securitySource.replaceAll('export function ', 'function ')}
    return { linkInputLooksLikeNativeAbsolutePath, getWorkspaceLinkSuggestionQuery, linkInputRequiresWorkspaceResolution };`)();

function extract(name, indent = '        ') {
    for (const [src, ind] of [[source, indent], [linkPopoverSource, '    ']]) {
        const start = src.indexOf(`${ind}function ${name}(`);
        if (start >= 0) {
            const end = src.indexOf(`\n${ind}}\n`, start);
            assert.ok(end > start, name);
            return src.slice(start, end + ind.length + 2);
        }
    }
    assert.fail(name);
}

function fixture(url = './notes.md') {
    const window = domino.createWindow('<div id="editor"><a>notes</a></div>');
    const document = window.document;
    const editor = document.getElementById('editor');
    const messages = [];
    const settingsState = { allowFileLinks: false };
    let saved = 0;
    let opened = 0;
    let hidden = 0;
    const start = linkPopoverSource.indexOf('    let linkPopover = null;');
    const end = linkPopoverSource.indexOf('    function createLinkPopover()', start);
    const refreshStart = linkPopoverSource.indexOf('    const refreshLinkOpenState = () => {');
    const refreshEnd = linkPopoverSource.indexOf('    function syncLinkPopoverOpenButtonState', refreshStart);
    const dependencies = {
        window, document, editor, settingsState, ...security,
        vscode: { postMessage: message => messages.push(message) },
        saveLinkUrlIfChanged: () => { saved++; },
        navigateToLink: () => { opened++; return true; },
        hideLinkPopover: () => { hidden++; },
        submitLinkPopoverInput() { assert.fail('a stored path should open without rewriting its href'); },
    };
    const ui = new Function(...Object.keys(dependencies), `
        ${linkPopoverSource.slice(start, end)}
        ${['hasExplicitScheme', 'sanitizeLinkHref'].map(name => extract(name, '    ')).join('\n')}
        ${['createLinkPopover', 'isStoredCurrentLinkHref', 'linkPopoverInputNeedsHostResolution',
            'linkPopoverInputAwaitsWorkspaceSuggestion', 'isOpenableLinkUrl', 'getLinkPopoverOpenMessage',
            'syncLinkPopoverOpenButtonState', 'openLink'].map(name => extract(name)).join('\n')}
        ${linkPopoverSource.slice(refreshStart, refreshEnd)}
        linkPopover = createLinkPopover();
        linkPopover.style.display = 'flex';
        currentLink = editor.querySelector('a');
        return {
            popover: linkPopover, refresh: refreshLinkOpenState, open: openLink,
            setUrl(url, stored = true, inert = false) {
                if (inert) {
                    currentLink.removeAttribute('href');
                    currentLink.setAttribute('data-mdw-preserved-href', url);
                } else {
                    currentLink.setAttribute('href', url);
                    currentLink.removeAttribute('data-mdw-preserved-href');
                }
                linkInputBaselineValue = stored ? url : '../original.md';
                linkPopover.querySelector('input').value = url;
                syncLinkPopoverOpenButtonState(url);
            },
        };
    `)(...Object.values(dependencies));
    ui.setUrl(url);
    return {
        ...ui, messages, settingsState,
        button: ui.popover.querySelector('[data-action="open"]'),
        status: ui.popover.querySelector('.link-popover-open-status'),
        get saved() { return saved; },
        get opened() { return opened; },
        get hidden() { return hidden; },
    };
}

for (const url of ['./notes.md', '/project/notes.md', '../outside/notes.md', '~/code', '#heading', 'https://example.com']) {
    test(`Open is immediately enabled without a host preflight check for ${url}`, () => {
        const f = fixture(url);
        assert.equal(f.button.textContent, 'Open');
        assert.equal(f.button.disabled, false);
        assert.equal(f.button.getAttribute('aria-disabled'), 'false');
        assert.equal(f.status.hidden, true);
        assert.equal(f.messages.length, 0);
        f.open();
        assert.equal(f.opened, 1);
        assert.equal(f.saved, 1);
        assert.equal(f.hidden, 1);
    });
}

test('preserved unsupported destinations remain blocked when the link popup is opened', () => {
    for (const url of ['tel:123', 'javascript:alert(1)', 'vscode://file/a.md', 'command:unsafe']) {
        const f = fixture();
        f.setUrl(url, true, true);
        assert.equal(f.button.disabled, true);
        assert.equal(f.button.getAttribute('aria-disabled'), 'true');
        assert.equal(f.status.hidden, false);
        assert.match(f.status.textContent, /cannot be opened/);
        f.open();
        assert.equal(f.opened, 0);
        assert.equal(f.saved, 0);
        assert.equal(f.hidden, 0);
        assert.equal(f.messages.length, 0);
        assert.equal(f.popover.ownerDocument.querySelector('a').getAttribute('href'), null);
    }
});

test('editing and reverting a preserved link never restores an unsupported URL as a navigable href', () => {
    const window = domino.createWindow('<div id="editor"><a data-mdw-preserved-href="tel:123">phone</a></div>');
    const editor = window.document.getElementById('editor');
    const link = editor.querySelector('a');
    const input = { value: 'tel:123' };
    let changes = 0;
    const ui = new Function('editor', 'currentLink', 'input', 'notifyChange', `
        const linkInputBaselineValue = 'tel:123';
        const linkPopover = { querySelector: () => input };
        const settingsState = { allowFileLinks: false };
        const linkPopoverInputNeedsHostResolution = () => false;
        const syncLinkPopoverOpenButtonState = () => {};
        ${['hasExplicitScheme', 'sanitizeLinkHref'].map(name => extract(name, '    ')).join('\n')}
        ${['restoreLinkHrefToBaseline', 'saveLinkUrlIfChanged', 'isOpenableLinkUrl'].map(name => extract(name)).join('\n')}
        return { restore: restoreLinkHrefToBaseline, save: saveLinkUrlIfChanged };
    `)(editor, link, input, () => changes++);
    assert.equal(ui.save(), false);
    assert.equal(changes, 0);
    input.value = './partial.md';
    assert.equal(ui.save(), true);
    assert.equal(link.getAttribute('data-mdw-preserved-href'), null);
    assert.equal(ui.restore(), true);
    assert.equal(link.getAttribute('href'), null);
    assert.equal(link.getAttribute('data-mdw-preserved-href'), 'tel:123');
    input.value = 'javascript:alert(1)';
    assert.equal(ui.save({ revertInvalid: false }), false);
    assert.equal(link.getAttribute('href'), null);
    input.value = 'https://example.com';
    assert.equal(ui.save(), true);
    assert.equal(link.getAttribute('href'), input.value);
    assert.equal(link.getAttribute('data-mdw-preserved-href'), null);
});

test('file:// links respect allowFileLinks synchronously when settings change', () => {
    const f = fixture('file:///outside/notes.md');
    assert.equal(f.button.disabled, true);
    assert.equal(f.status.hidden, false);
    assert.match(f.status.textContent, /file:\/\/ links is disabled/);
    assert.equal(f.messages.length, 0);
    f.open();
    assert.equal(f.opened, 0);
    f.settingsState.allowFileLinks = true;
    f.refresh();
    assert.equal(f.button.disabled, false);
    assert.equal(f.status.hidden, true);
    assert.equal(f.messages.length, 0);
    f.open();
    assert.equal(f.opened, 1);
});
