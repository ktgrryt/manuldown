const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

test('browser: editable front matter and cursor navigation around raw HTML blocks and inline HTML', { timeout: 30_000 }, async t => {
    const source = [
        '---',
        'title: Original',
        'date: 2026-12-06',
        'tags:',
        '  - note',
        'published: true',
        '---',
        '',
        'Intro',
        '',
        '<div>',
        'Raw block',
        '</div>',
        '',
        'Before <span>inline</span> After',
        '',
        '<div>',
        'Trailing block',
        '</div>',
        '',
    ].join('\n');

    const { evaluate, key, settle, select, connection, sessionId } = await openEditor(t, source);
    const typeText = async text => {
        for (const ch of text) {
            await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch }, sessionId);
            await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }, sessionId);
        }
        await settle();
    };

    await t.test('front matter starts collapsed with subtle key preview, expands on toggle, and blocks cursor/text above it', async () => {
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter')?.getAttribute('data-mdw-front-matter')`), 'yaml');
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter .code-block-language')?.textContent`), 'Front Matter (YAML)');
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter')?.getAttribute('data-front-matter-collapsed')`), 'true');
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter .front-matter-preview')?.textContent`), 'title, date, tags, published');
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('pre.mdw-front-matter .front-matter-format')).display`), 'none');
        // Chevron, Front Matter label, and key preview sit on the same vertical center line
        const alignmentDelta = await evaluate(`(() => {
            const centerY = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
            const chevronY = centerY(document.querySelector('pre.mdw-front-matter .front-matter-chevron'));
            const labelY = centerY(document.querySelector('pre.mdw-front-matter .code-block-language'));
            const previewY = centerY(document.querySelector('pre.mdw-front-matter .front-matter-preview'));
            return Math.max(Math.abs(chevronY - labelY), Math.abs(labelY - previewY));
        })()`);
        assert.ok(alignmentDelta <= 1.5, `expected aligned collapsed header, got vertical delta ${alignmentDelta}px`);
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('pre.mdw-front-matter > code')).display`), 'none');
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('pre.mdw-front-matter .code-block-language')).userSelect`), 'none');
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter .code-block-language').hasAttribute('tabindex')`), false);

        // ArrowUp from Intro focuses the collapsed toggle button; ArrowRight focuses Copy; ArrowDown returns to Intro
        await select(`[Array.from(document.querySelectorAll('#editor > p')).find(p => p.textContent === 'Intro').firstChild, 0]`);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        assert.equal(await evaluate(`document.querySelectorAll('[data-mdw-code-gap]').length`), 0);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await evaluate(`getSelection().anchorNode.textContent`), 'Intro');

        // Expand front matter via toggle click, edit "title: Original" -> "title: Original2"
        await evaluate(`document.querySelector('pre.mdw-front-matter .front-matter-toggle').click()`);
        await settle();
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter')?.getAttribute('data-front-matter-collapsed')`), 'false');
        assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('pre.mdw-front-matter .front-matter-format')).display`), 'none');
        assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('pre.mdw-front-matter > code')).display`), 'none');

        await evaluate(`(() => {
            const code = document.querySelector('pre.mdw-front-matter code');
            const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
            let last = null;
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                if (n.textContent.includes('Original')) last = n;
            }
            const range = document.createRange();
            range.setStart(last, last.textContent.indexOf('Original') + 'Original'.length);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();
        await typeText('2');
        assert.match(await evaluate(`document.querySelector('pre.mdw-front-matter code').textContent`), /title: Original2/);

        // Formatting/insertion toolbar buttons (checklist, list, heading, bold, quote) are disabled on Front Matter
        for (const cmd of ['checkbox', 'ul', 'ol', 'h1', 'bold', 'quote']) {
            assert.equal(await evaluate(`document.querySelector('.toolbar [data-command="${cmd}"]')?.disabled`), true, cmd);
        }
        await evaluate(`document.querySelector('.toolbar [data-command="checkbox"]')?.click()`);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('pre.mdw-front-matter .code-block-toolbar').length`), 1);
        assert.equal(await evaluate(`document.querySelectorAll('pre.mdw-front-matter input[type="checkbox"]').length`), 0);

        // ArrowUp from line 0 moves focus to the toggle button; ArrowRight focuses Copy; ArrowUp stays on toolbar without opening a gap
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`!!document.querySelector('pre.mdw-front-matter .code-block-language.nav-selected')`), false);
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        assert.equal(await evaluate(`document.querySelectorAll('[data-mdw-code-gap]').length`), 0);

        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);

        // ArrowDown from the Copy button lands back inside Front Matter code
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!document.querySelector('pre.mdw-front-matter code')?.contains(getSelection().anchorNode)`), true);

        // ArrowLeft at start of line 0 focuses Copy; ArrowLeft again focuses Toggle; ArrowRight -> Copy -> Front Matter code
        await key('ArrowLeft', 'ArrowLeft', 37);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        await key('ArrowLeft', 'ArrowLeft', 37);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!document.querySelector('pre.mdw-front-matter code')?.contains(getSelection().anchorNode)`), true);

        // Trying to place a caret at (editor, 0) above Front Matter snaps into Front Matter code so text cannot be typed above it
        await evaluate(`(() => {
            const editor = document.getElementById('editor');
            const range = document.createRange();
            range.setStart(editor, 0);
            range.collapse(true);
            editor.focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();
        assert.equal(await evaluate(`!!document.querySelector('pre.mdw-front-matter code')?.contains(getSelection().anchorNode)`), true);
        assert.equal(await evaluate(`document.querySelector('#editor').firstElementChild.matches('pre.mdw-front-matter')`), true);

        // Toggling the setting false -> true collapses when caret is outside front matter; true -> false expands again
        await select(`[Array.from(document.querySelectorAll('#editor > p')).find(p => p.textContent === 'Intro').firstChild, 0]`);
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await settle();
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter')?.getAttribute('data-front-matter-collapsed')`), 'false');
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: true } }, '*')`);
        await settle();
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter')?.getAttribute('data-front-matter-collapsed')`), 'true');
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await settle();
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter')?.getAttribute('data-front-matter-collapsed')`), 'false');
    });

    await t.test('cursor moves smoothly before, onto, and after middle and trailing raw HTML blocks', async () => {
        // Caret on Intro -> ArrowDown selects first raw HTML block -> ArrowDown lands in "Before <span>inline</span> After"
        await select(`[Array.from(document.querySelectorAll('#editor > p')).find(p => p.textContent === 'Intro').firstChild, 0]`);
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('pre.mdw-opaque-source')[0].classList.contains('md-block-whole-selected')`), true);

        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await evaluate(`getSelection().anchorNode.parentElement.closest('p')?.textContent.includes('Before')`), true);

        // ArrowUp from "Before..." back onto raw HTML block -> ArrowUp back into Intro
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('pre.mdw-opaque-source')[0].classList.contains('md-block-whole-selected')`), true);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`getSelection().anchorNode.textContent`), 'Intro');

        // From "Before..." -> ArrowDown selects trailing raw HTML block -> ArrowDown opens temporary gap below it
        await select(`[Array.from(document.querySelectorAll('#editor > p')).find(p => p.textContent.includes('Before')).firstChild, 0]`);
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('pre.mdw-opaque-source')[1].classList.contains('md-block-whole-selected')`), true);

        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await evaluate(`!!document.querySelector('[data-mdw-code-gap="true"]')?.previousElementSibling?.matches('pre.mdw-opaque-source')`), true);

        // Typing in the gap below the trailing raw HTML block commits a new paragraph
        await typeText('New tail');
        assert.equal(await evaluate(`document.querySelector('#editor > p:last-of-type')?.textContent`), 'New tail');
        assert.equal(await evaluate(`document.querySelectorAll('[data-mdw-code-gap]').length`), 0);
    });

    await t.test('cursor moves smoothly across inline raw HTML in both directions', async () => {
        await evaluate(`(() => {
            const code = document.querySelector('code.mdw-opaque-source[data-mdw-opaque-kind="raw-html-inline"]');
            const before = code.previousSibling;
            const range = document.createRange();
            range.setStart(before, before.textContent.length);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();

        // ArrowRight -> selects inline raw HTML -> ArrowRight -> lands at start of "inline"
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.querySelector('code.mdw-opaque-source[data-mdw-opaque-kind="raw-html-inline"]').classList.contains('md-opaque-selected')`), true);

        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`getSelection().isCollapsed && getSelection().anchorNode.textContent === 'inline' && getSelection().anchorOffset === 0`), true);

        // ArrowLeft -> selects inline raw HTML -> ArrowLeft -> back at end of "Before "
        await key('ArrowLeft', 'ArrowLeft', 37);
        await settle();
        assert.equal(await evaluate(`document.querySelector('code.mdw-opaque-source[data-mdw-opaque-kind="raw-html-inline"]').classList.contains('md-opaque-selected')`), true);

        await key('ArrowLeft', 'ArrowLeft', 37);
        await settle();
        assert.equal(await evaluate(`getSelection().isCollapsed && getSelection().anchorNode.textContent === 'Before ' && getSelection().anchorOffset === 7`), true);
        assert.deepEqual(await evaluate(`window.editorErrors`), []);
    });
});

test('code block, Mermaid, and Front Matter toolbar buttons keep keyboard navigation working after Enter', { timeout: 30_000 }, async t => {
    const source = [
        '---',
        'title: Toolbar',
        '---',
        '',
        'Intro',
        '',
        '```javascript',
        'const x = 1;',
        '```',
        '',
        '```mermaid',
        'graph TD',
        'A-->B',
        '```',
        '',
        'Outro',
        '',
    ].join('\n');

    const { evaluate, key, settle, select, connection, sessionId } = await openEditor(t, source, { platform: 'MacIntel' });
    const pressEnter = async () => {
        await connection.send('Input.dispatchKeyEvent', {
            type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
        }, sessionId);
        await connection.send('Input.dispatchKeyEvent', {
            type: 'char', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
        }, sessionId);
        await connection.send('Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
        }, sessionId);
        await settle();
    };

    await t.test('code block copy button supports arrows, Mac Ctrl+P/N/B, host cursorMove, and Escape after Enter', async () => {
        await select(`[document.querySelector('#editor p').firstChild, 0]`);
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-copy-btn')`), true);

        await pressEnter();
        await evaluate(`new Promise(r => setTimeout(r, 80))`);
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-copy-btn')`), true);
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre')[1].querySelector('.code-block-copy-btn').getAttribute('data-copy-state')`), 'success');

        // Ctrl+N moves into the code block
        await key('n', 'KeyN', 78, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!getSelection().anchorNode?.parentElement?.closest('pre code.language-javascript')`), true);

        // Return to copyBtn, press Enter again, and exit via host cursorMove up (simulating VS Code Ctrl+P)
        await evaluate(`document.querySelectorAll('#editor pre')[1].querySelector('.code-block-copy-btn').focus(); getSelection().removeAllRanges();`);
        await pressEnter();
        await evaluate(`window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')`);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && getSelection().anchorNode?.textContent === 'Intro'`), true);

        // Return to copyBtn, press Enter, and exit left via Ctrl+B to language label
        await evaluate(`document.querySelectorAll('#editor pre')[1].querySelector('.code-block-copy-btn').focus(); getSelection().removeAllRanges();`);
        await pressEnter();
        await key('b', 'KeyB', 66, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!document.querySelectorAll('#editor pre')[1].querySelector('.code-block-language.nav-selected')`), true);
    });

    await t.test('Mermaid toolbar buttons (Preview, Copy, Download, Expand) keep keyboard navigation working after Enter', async () => {
        await evaluate(`document.querySelectorAll('#editor pre')[2].querySelector('.code-block-preview-toggle').focus(); getSelection().removeAllRanges();`);
        await pressEnter();
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre')[2].getAttribute('data-mermaid-view')`), 'code');
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-preview-toggle')`), true);

        // Host cursorMove right (Ctrl+F) steps from Preview toggle to Copy button
        await evaluate(`window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')`);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-copy-btn')`), true);

        // Press Enter on Mermaid copy button, then move right with Ctrl+F to Download button
        await pressEnter();
        await key('f', 'KeyF', 70, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-download-btn')`), true);

        // Press Enter on Download button -> menu opens -> Ctrl+N moves to SVG -> ArrowRight closes menu & focuses Expand
        await pressEnter();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-export-btn[data-format="png"]')`), true);
        await key('n', 'KeyN', 78, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-export-btn[data-format="svg"]')`), true);
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-expand-btn')`), true);
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre')[2].querySelector('.code-block-export-menu').hidden`), true);

        // Press Enter on Expand -> Escape closes modal -> Ctrl+N moves into Mermaid code
        await pressEnter();
        assert.equal(await evaluate(`!!document.querySelector('dialog.mermaid-viewer[open]')`), true);
        await key('Escape', 'Escape', 27);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('.code-block-expand-btn')`), true);
        await key('n', 'KeyN', 78, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!getSelection().anchorNode?.parentElement?.closest('pre code.language-mermaid')`), true);
    });

    await t.test('Front Matter copy button is reachable via keyboard and returns into YAML code without moving above front matter', async () => {
        // Expand Front Matter first via settings so YAML code is visible
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await settle();

        // Place caret at start of Front Matter YAML code, press Ctrl+P to move to Toggle, Ctrl+F to Copy button
        await evaluate(`(() => {
            const code = document.querySelector('pre.mdw-front-matter code');
            const range = document.createRange();
            range.setStart(code.firstChild || code, 0);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();
        await key('p', 'KeyP', 80, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        await key('f', 'KeyF', 70, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);

        // Enter copies while keeping focus on Copy button; Ctrl+P stays on Copy button without creating a gap
        await pressEnter();
        await evaluate(`new Promise(r => setTimeout(r, 80))`);
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter .code-block-copy-btn').getAttribute('data-copy-state')`), 'success');

        await key('p', 'KeyP', 80, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        assert.equal(await evaluate(`document.querySelectorAll('[data-mdw-code-gap]').length`), 0);

        // Ctrl+N returns to YAML code without selecting the Front Matter label
        await key('n', 'KeyN', 78, 2);
        await settle();
        assert.equal(await evaluate(`!!document.querySelector('pre.mdw-front-matter .code-block-language.nav-selected')`), false);
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!getSelection().anchorNode?.parentElement?.closest('pre.mdw-front-matter code')`), true);

        // Ctrl+B at start of line 0 returns directly to Copy button; Ctrl+F moves back into YAML code
        await key('b', 'KeyB', 66, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        await key('f', 'KeyF', 70, 2);
        await settle();
        assert.equal(await evaluate(`document.activeElement.id === 'editor' && !!getSelection().anchorNode?.parentElement?.closest('pre.mdw-front-matter code')`), true);
        assert.deepEqual(await evaluate(`window.editorErrors`), []);
    });
});
