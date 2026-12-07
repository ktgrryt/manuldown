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

        // ArrowUp from Intro focuses the collapsed toggle button with a visible highlight; ArrowRight focuses Copy; ArrowDown returns to Intro
        await select(`[Array.from(document.querySelectorAll('#editor > p')).find(p => p.textContent === 'Intro').firstChild, 0]`);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        assert.notEqual(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), 'none');
        assert.notEqual(await evaluate(`getComputedStyle(document.activeElement).backgroundColor`), 'rgba(0, 0, 0, 0)');
        assert.equal(await evaluate(`document.querySelectorAll('[data-mdw-code-gap]').length`), 0);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .code-block-copy-btn')`), true);
        assert.notEqual(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), 'none');
        assert.notEqual(await evaluate(`getComputedStyle(document.activeElement).backgroundColor`), 'rgba(0, 0, 0, 0)');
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

        // Ctrl+K on an empty line inside Front Matter removes that line and moves caret up one line (to end of previous line)
        await evaluate(`(() => {
            const code = document.querySelector('pre.mdw-front-matter code');
            code.textContent = 'title: Toolbar\\n\\nauthor: Ryoto\\n';
            const range = document.createRange();
            range.setStart(code.firstChild, 'title: Toolbar\\n'.length);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();
        await key('k', 'KeyK', 75, 2);
        await settle();
        assert.equal(await evaluate(`document.querySelector('pre.mdw-front-matter code').textContent`), 'title: Toolbar\nauthor: Ryoto\n');
        assert.equal(await evaluate(`(() => {
            const code = document.querySelector('pre.mdw-front-matter code');
            const sel = getSelection();
            const r = document.createRange();
            r.selectNodeContents(code);
            r.setEnd(sel.anchorNode, sel.anchorOffset);
            return r.toString();
        })()`), 'title: Toolbar');

        assert.deepEqual(await evaluate(`window.editorErrors`), []);
    });
});

test('manual typing (---/+++ + Enter) and pasting front matter create front matter only at document start', { timeout: 30_000 }, async (t) => {
    const pressEnter = async (connection, sessionId, settle) => {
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

    const dispatchPlainPaste = async (evaluate, settle, text) => {
        await evaluate(`(() => {
            const editor = document.getElementById('editor');
            const dt = new DataTransfer();
            dt.setData('text/plain', ${JSON.stringify(text)});
            const event = new ClipboardEvent('paste', {
                clipboardData: dt,
                bubbles: true,
                cancelable: true,
            });
            editor.dispatchEvent(event);
        })()`);
        await settle();
    };

    await t.test('typing --- on line 1 stays text until Enter converts it into expanded YAML front matter, while --- on line 2 becomes hr', async (st) => {
        const { evaluate, settle, connection, sessionId } = await openEditor(st, '', { platform: 'MacIntel' });
        await evaluate(`(() => {
            const editor = document.getElementById('editor');
            editor.focus();
            const p = editor.querySelector('p') || editor;
            const range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();

        for (const ch of '---') {
            await connection.send('Input.insertText', { text: ch }, sessionId);
        }
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('#editor hr').length`), 0);
        assert.equal(await evaluate(`document.getElementById('editor').textContent.trim()`), '---');

        await pressEnter(connection, sessionId, settle);
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter[data-mdw-front-matter="yaml"]').length`), 1);
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter').getAttribute('data-front-matter-collapsed')`), 'false');
        assert.equal(await evaluate(`!!getSelection().anchorNode?.parentElement?.closest('pre.mdw-front-matter code')`), true);

        await connection.send('Input.insertText', { text: 'title: Typed' }, sessionId);
        await settle();
        assert.match(await evaluate(`document.querySelector('#editor pre.mdw-front-matter code').textContent`), /^title: Typed/);
        assert.deepEqual(await evaluate(`window.editorErrors`), []);

        // Verify --- on line 2 still becomes <hr>
        const second = await openEditor(st, 'Intro\n\n', { platform: 'MacIntel' });
        await second.evaluate(`(() => {
            const editor = document.getElementById('editor');
            const p = document.createElement('p');
            p.appendChild(document.createElement('br'));
            editor.appendChild(p);
            editor.focus();
            const range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await second.settle();
        for (const ch of '---') {
            await second.connection.send('Input.insertText', { text: ch }, second.sessionId);
        }
        await second.settle();
        assert.equal(await second.evaluate(`document.querySelectorAll('#editor hr').length`), 1);
        assert.equal(await second.evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.deepEqual(await second.evaluate(`window.editorErrors`), []);
    });

    await t.test('typing +++ and Enter on line 1 creates expanded TOML front matter', async (st) => {
        const { evaluate, settle, connection, sessionId } = await openEditor(st, '', { platform: 'MacIntel' });
        await evaluate(`(() => {
            const editor = document.getElementById('editor');
            editor.focus();
            const p = editor.querySelector('p') || editor;
            const range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();

        await connection.send('Input.insertText', { text: '+++' }, sessionId);
        await settle();
        await pressEnter(connection, sessionId, settle);
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter[data-mdw-front-matter="toml"]').length`), 1);
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter').getAttribute('data-front-matter-collapsed')`), 'false');
        assert.equal(await evaluate(`!!getSelection().anchorNode?.parentElement?.closest('pre.mdw-front-matter code')`), true);
        assert.deepEqual(await evaluate(`window.editorErrors`), []);
    });

    await t.test('pasting front matter with Markdown body at document start creates front matter and body, while mid-document paste does not', async (st) => {
        const { evaluate, settle } = await openEditor(st, '', { platform: 'MacIntel' });
        await evaluate(`(() => {
            const editor = document.getElementById('editor');
            editor.focus();
            const p = editor.querySelector('p') || editor;
            const range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();

        await dispatchPlainPaste(
            evaluate,
            settle,
            '---\ntitle: Pasted\ntags:\n  - a\n---\n\n# Heading\n\nBody paragraph\n'
        );

        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter[data-mdw-front-matter="yaml"]').length`), 1);
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter').getAttribute('data-front-matter-collapsed')`), 'false');
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter code').textContent`), 'title: Pasted\ntags:\n  - a\n');
        assert.equal(await evaluate(`document.querySelector('#editor h1')?.textContent`), 'Heading');
        assert.equal(await evaluate(`document.querySelector('#editor p')?.textContent`), 'Body paragraph');
        assert.deepEqual(await evaluate(`window.editorErrors`), []);

        // Pasting front matter on line 2 after existing body must NOT create a front matter block
        const mid = await openEditor(st, 'Intro\n', { platform: 'MacIntel' });
        await mid.evaluate(`(() => {
            const editor = document.getElementById('editor');
            const p = document.createElement('p');
            p.appendChild(document.createElement('br'));
            editor.appendChild(p);
            editor.focus();
            const range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await mid.settle();

        await dispatchPlainPaste(mid.evaluate, mid.settle, '---\ntitle: Mid\n---\n');
        assert.equal(await mid.evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.deepEqual(await mid.evaluate(`window.editorErrors`), []);
    });
});

test('front matter can be deleted via empty Backspace/Delete, range selection, collapsed header Backspace, and Cmd+A', { timeout: 30_000 }, async (t) => {
    const source = [
        '---',
        'title: Removable',
        'date: 2026-12-07',
        '---',
        '',
        'Hello world',
        '',
    ].join('\n');

    await t.test('Backspace and Delete inside an empty front matter block remove it and move caret to body', async (st) => {
        const { evaluate, key, settle } = await openEditor(st, '---\n---\n\nKeep body\n', { platform: 'MacIntel' });
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await settle();
        await evaluate(`(() => {
            const code = document.querySelector('#editor pre.mdw-front-matter code');
            const range = document.createRange();
            range.setStart(code.firstChild || code, 0);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();

        await key('Backspace', 'Backspace', 8);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await evaluate(`document.querySelector('#editor p')?.textContent`), 'Keep body');
        assert.equal(await evaluate(`getSelection().anchorNode?.textContent`), 'Keep body');
        assert.deepEqual(await evaluate(`window.editorErrors`), []);

        // Also verify Delete key on an empty front matter block
        const second = await openEditor(st, '---\n---\n\nKeep body\n', { platform: 'MacIntel' });
        await second.evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await second.settle();
        await second.evaluate(`(() => {
            const code = document.querySelector('#editor pre.mdw-front-matter code');
            const range = document.createRange();
            range.setStart(code.firstChild || code, 0);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await second.settle();

        await second.key('Delete', 'Delete', 46);
        await second.settle();
        assert.equal(await second.evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await second.evaluate(`document.querySelector('#editor p')?.textContent`), 'Keep body');
        assert.deepEqual(await second.evaluate(`window.editorErrors`), []);
    });

    await t.test('range-selecting all text in front matter or spanning front matter into body deletes cleanly on Backspace', async (st) => {
        const { evaluate, key, settle } = await openEditor(st, source, { platform: 'MacIntel' });
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await settle();

        // Select all content inside front matter code
        await evaluate(`(() => {
            const code = document.querySelector('#editor pre.mdw-front-matter code');
            const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
            const texts = [];
            for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n);
            const first = texts[0];
            const last = texts[texts.length - 1];
            const endOffset = last.textContent.endsWith('\\n') ? last.textContent.length - 1 : last.textContent.length;
            const range = document.createRange();
            range.setStart(first, 0);
            range.setEnd(last, endOffset);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();

        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter').classList.contains('md-block-whole-selected')`), true);
        await key('Backspace', 'Backspace', 8);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await evaluate(`document.querySelector('#editor p')?.textContent`), 'Hello world');
        assert.deepEqual(await evaluate(`window.editorErrors`), []);

        // Select from front matter start partway into following body ("Hello ")
        const cross = await openEditor(st, source, { platform: 'MacIntel' });
        await cross.evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await cross.settle();
        await cross.evaluate(`(() => {
            const code = document.querySelector('#editor pre.mdw-front-matter code');
            const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
            const first = walker.nextNode();
            const bodyText = document.querySelector('#editor p').firstChild;
            const range = document.createRange();
            range.setStart(first, 0);
            range.setEnd(bodyText, 6);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await cross.settle();

        await cross.key('Backspace', 'Backspace', 8);
        await cross.settle();
        assert.equal(await cross.evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await cross.evaluate(`document.querySelector('#editor p')?.textContent`), 'world');
        assert.deepEqual(await cross.evaluate(`window.editorErrors`), []);
    });

    await t.test('Backspace on focused collapsed front matter header removes it, and Cmd+A + Backspace clears the whole editor', async (st) => {
        const { evaluate, key, settle, select } = await openEditor(st, source, { platform: 'MacIntel' });
        await select(`[document.querySelector('#editor p').firstChild, 0]`);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);

        await key('Backspace', 'Backspace', 8);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await evaluate(`document.querySelector('#editor p')?.textContent`), 'Hello world');
        assert.equal(await evaluate(`document.activeElement.id`), 'editor');
        assert.deepEqual(await evaluate(`window.editorErrors`), []);

        // Cmd+A while focused on collapsed front matter header selects everything and Backspace clears it
        const all = await openEditor(st, source, { platform: 'MacIntel' });
        await all.select(`[document.querySelector('#editor p').firstChild, 0]`);
        await all.key('ArrowUp', 'ArrowUp', 38);
        await all.settle();
        assert.equal(await all.evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);

        await all.key('a', 'KeyA', 65, 4);
        await all.settle();
        assert.equal(await all.evaluate(`document.querySelector('#editor pre.mdw-front-matter').classList.contains('md-block-whole-selected')`), true);
        await all.key('Backspace', 'Backspace', 8);
        await all.settle();
        assert.equal(await all.evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await all.evaluate(`document.getElementById('editor').textContent.trim()`), '');
        assert.deepEqual(await all.evaluate(`window.editorErrors`), []);
    });

    await t.test('Backspace below front matter, Backspace at offset 0 of non-empty front matter, Cut across front matter, and Search in collapsed front matter behave safely', async (st) => {
        // 1. Backspace at offset 0 of body below collapsed front matter does not suck body into hidden YAML
        const { evaluate, key, settle, select } = await openEditor(st, source, { platform: 'MacIntel' });
        await select(`[document.querySelector('#editor p').firstChild, 0]`);
        await key('Backspace', 'Backspace', 8);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 1);
        assert.equal(await evaluate(`document.querySelector('#editor p')?.textContent`), 'Hello world');
        assert.equal(await evaluate(`document.activeElement.matches('pre.mdw-front-matter .front-matter-toggle')`), true);

        // 2. Backspace at offset 0 of body below expanded front matter moves caret to end of YAML without merging body
        await evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await settle();
        await select(`[document.querySelector('#editor p').firstChild, 0]`);
        await key('Backspace', 'Backspace', 8);
        await settle();
        assert.equal(await evaluate(`document.querySelector('#editor p')?.textContent`), 'Hello world');
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter code').textContent`), 'title: Removable\ndate: 2026-12-07\n');
        assert.equal(await evaluate(`!!getSelection().anchorNode?.parentElement?.closest('pre.mdw-front-matter code')`), true);

        // 3. Backspace at offset 0 of non-empty front matter keeps YAML intact instead of unwrapping to <p>
        await evaluate(`(() => {
            const code = document.querySelector('#editor pre.mdw-front-matter code');
            const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
            const first = walker.nextNode();
            const range = document.createRange();
            range.setStart(first, 0);
            range.collapse(true);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await settle();
        await key('Backspace', 'Backspace', 8);
        await settle();
        assert.equal(await evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 1);
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter code').textContent`), 'title: Removable\ndate: 2026-12-07\n');

        // 4. Search matching inside collapsed front matter automatically expands it
        await select(`[document.querySelector('#editor p').firstChild, 0]`);
        await evaluate(`document.querySelector('#editor pre.mdw-front-matter .front-matter-toggle').click()`);
        await settle();
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter').getAttribute('data-front-matter-collapsed')`), 'true');
        await key('f', 'KeyF', 70, 4);
        await settle();
        await evaluate(`(() => {
            const input = document.querySelector('.search-bar-input');
            input.value = 'Removable';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await evaluate(`new Promise(r => setTimeout(r, 180))`);
        await settle();
        assert.equal(await evaluate(`document.querySelector('#editor pre.mdw-front-matter').getAttribute('data-front-matter-collapsed')`), 'false');
        assert.equal(await evaluate(`document.querySelector('.search-bar-match-count')?.textContent`), '1/1');
        assert.deepEqual(await evaluate(`window.editorErrors`), []);

        // 5. Cut across front matter into body removes front matter and selected body cleanly
        const cutDoc = await openEditor(st, source, { platform: 'MacIntel' });
        await cutDoc.evaluate(`window.postMessage({ type: 'settings', settings: { frontMatterCollapsedByDefault: false } }, '*')`);
        await cutDoc.settle();
        await cutDoc.evaluate(`(() => {
            const code = document.querySelector('#editor pre.mdw-front-matter code');
            const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
            const first = walker.nextNode();
            const bodyText = document.querySelector('#editor p').firstChild;
            const range = document.createRange();
            range.setStart(first, 0);
            range.setEnd(bodyText, 6);
            document.getElementById('editor').focus();
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            const dt = new DataTransfer();
            document.getElementById('editor').dispatchEvent(new ClipboardEvent('cut', {
                clipboardData: dt,
                bubbles: true,
                cancelable: true,
            }));
        })()`);
        await cutDoc.settle();
        assert.equal(await cutDoc.evaluate(`document.querySelectorAll('#editor pre.mdw-front-matter').length`), 0);
        assert.equal(await cutDoc.evaluate(`document.querySelector('#editor p')?.textContent`), 'world');
        assert.deepEqual(await cutDoc.evaluate(`window.editorErrors`), []);
    });
});
