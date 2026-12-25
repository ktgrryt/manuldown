const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

test('backlinks opens from overflow menu, renders linked files, and switches with transcription in the same side panel', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, key } = await openEditor(t, '# Notes\n\nBody text');
    const width = "document.querySelector('#toc-container').offsetWidth";
    const overflowToggle = "document.querySelector('.toolbar-overflow-toggle')";
    const backlinksToolbarBtn = "document.querySelector('.toolbar > [data-command=backlinks]')";
    const backlinksOverflowBtn = "document.querySelector('#toolbar-overflow-menu [data-command=backlinks]')";
    const backlinksPanel = "document.querySelector('#backlinks-panel')";
    const transcriptPanel = "document.querySelector('#transcript-panel')";
    const switcherMenu = "document.querySelector('#side-panel-switcher-menu')";

    await waitFor("document.body.dataset.tocVisible === 'true'");
    const outlineWidth = await evaluate(width);
    assert.equal(outlineWidth, 150);

    // Backlinks is placed in the ... overflow menu by default, uses the text-link icon on the bar,
    // and is disabled like Bold-in-heading when there are no backlinks.
    assert.equal(await evaluate(backlinksToolbarBtn + '.hidden'), true);
    assert.ok(await evaluate(`!!${backlinksToolbarBtn}.querySelector('.md-icon--text-link')`));
    assert.equal(await evaluate(backlinksToolbarBtn + '.disabled'), true);
    assert.equal(await evaluate(backlinksToolbarBtn + ".classList.contains('is-disabled')"), true);
    await evaluate(overflowToggle + '.click()');
    assert.equal(await evaluate(backlinksOverflowBtn + '.hidden'), false);
    assert.equal(await evaluate(backlinksOverflowBtn + '.textContent.trim()'), 'Backlinks');
    assert.equal(await evaluate(backlinksOverflowBtn + '.disabled'), true);
    await evaluate(backlinksOverflowBtn + '.click()');
    assert.equal(await evaluate(backlinksPanel + '.hidden'), true, 'Disabled Backlinks item does not open the panel');

    // Host reports existing backlinks; the button becomes enabled.
    const sampleItems = [
        {
            id: 'backlink-0',
            fileName: 'index.md',
            folderPath: 'docs',
            relativePath: 'docs/index.md',
            count: 2,
            matches: [
                { line: 4, snippet: 'See [Notes](./notes.md) for details.' },
                { line: 12, snippet: 'Another [ref](./notes.md#intro).' },
            ],
        },
        {
            id: 'backlink-1',
            fileName: 'README.md',
            folderPath: '',
            relativePath: 'README.md',
            count: 1,
            matches: [
                { line: 2, snippet: 'Start with [Notes](./notes.md).' },
            ],
        },
    ];
    await evaluate(`window.postMessage(${JSON.stringify({
        type: 'backlinksState',
        status: 'ok',
        items: sampleItems,
        totalLinks: 3,
    })}, '*')`);
    assert.equal(await evaluate(backlinksToolbarBtn + '.disabled'), false);
    assert.equal(await evaluate(backlinksOverflowBtn + '.disabled'), false);

    // Clicking Backlinks opens the side panel at the shared tool panel width and requests backlinks.
    await evaluate(backlinksOverflowBtn + '.click()');
    assert.ok(await evaluate(backlinksPanel + '.checkVisibility()'));
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'true');
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'false');
    assert.equal(await evaluate("document.querySelector('#toc-content').hidden"), true);
    assert.equal(await evaluate(width), 300);

    // Full title fits without ellipsis truncation at default width.
    assert.ok(await evaluate(`(() => {
        const heading = document.querySelector('#backlinks-heading');
        return heading.scrollWidth <= heading.clientWidth;
    })()`), 'Backlinks title must not truncate at default panel width');

    const loadMessage = await evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'load').at(-1)");
    assert.ok(loadMessage);
    assert.ok(Number.isFinite(loadMessage.requestId));

    // Resize the side panel to verify width is preserved when switching views.
    await evaluate("document.querySelector('#toc-resizer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
    assert.equal(await evaluate(width), 312);

    // Populate backlinks results from the host.
    await evaluate(`window.postMessage(${JSON.stringify({
        type: 'backlinksState',
        requestId: loadMessage.requestId,
        status: 'ok',
        items: sampleItems,
        totalLinks: 3,
    })}, '*')`);

    await waitFor("document.querySelectorAll('.backlinks-item').length === 2");
    assert.equal(await evaluate("document.querySelector('#backlinks-count').textContent"), '2');
    assert.deepEqual(
        await evaluate("[...document.querySelectorAll('.backlinks-file-name')].map(el => el.textContent)"),
        ['index.md', 'README.md']
    );
    assert.equal(await evaluate("document.querySelector('.backlinks-file-folder').textContent"), 'docs');
    assert.equal(await evaluate("document.querySelector('.backlinks-file-badge').textContent"), '2');

    // Clicking anywhere on a backlink card (including a snippet row) opens the file via host message using the opaque id.
    assert.equal(await evaluate("document.querySelectorAll('#backlinks-list button.backlinks-open-btn').length"), 2);
    await evaluate("document.querySelector('.backlinks-match').click()");
    const openMessage = await evaluate("hostMessages.at(-1)");
    assert.deepEqual(openMessage, { type: 'backlinks', action: 'open', id: 'backlink-0' });

    // Clicking the Backlinks title opens the switcher menu and switches to Transcription in the same panel.
    await evaluate("document.querySelector('[data-side-panel-switcher=\"backlinks\"]').click()");
    assert.ok(await evaluate(switcherMenu + '.checkVisibility()'));
    assert.equal(
        await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"backlinks\"]').getAttribute('aria-checked')"),
        'true'
    );
    await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"transcription\"]').click()");

    assert.equal(await evaluate(switcherMenu + '.hidden'), true);
    assert.ok(await evaluate(transcriptPanel + '.checkVisibility()'));
    assert.equal(await evaluate(backlinksPanel + '.hidden'), true);
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'false');
    assert.equal(await evaluate(width), 312, 'Switching to Transcription keeps the current side panel width');
    assert.ok(await evaluate(`(() => {
        const status = document.querySelector('#transcript-status');
        return status.scrollWidth <= status.clientWidth;
    })()`), 'Transcription title must not truncate at default panel width');

    // Clicking the Transcription title opens the switcher menu and returns to Backlinks in the same panel.
    await evaluate("document.querySelector('[data-side-panel-switcher=\"transcription\"]').click()");
    assert.ok(await evaluate(switcherMenu + '.checkVisibility()'));
    assert.equal(
        await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"transcription\"]').getAttribute('aria-checked')"),
        'true'
    );
    await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"backlinks\"]').click()");

    assert.equal(await evaluate(switcherMenu + '.hidden'), true);
    assert.ok(await evaluate(backlinksPanel + '.checkVisibility()'));
    assert.equal(await evaluate(transcriptPanel + '.hidden'), true);
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'true');
    assert.equal(await evaluate(width), 312, 'Switching back to Backlinks keeps the current side panel width');

    // Escape closes the switcher menu first without closing the side panel.
    await evaluate("document.querySelector('[data-side-panel-switcher=\"backlinks\"]').click()");
    assert.ok(await evaluate(switcherMenu + '.checkVisibility()'));
    await key('Escape', 'Escape', 27);
    assert.equal(await evaluate(switcherMenu + '.hidden'), true);
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'true');

    // Closing the Backlinks panel restores the outline panel and width.
    await evaluate("document.querySelector('[data-backlinks-action=\"close\"]').click()");
    assert.equal(await evaluate(backlinksPanel + '.hidden'), true);
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'false');
    assert.equal(await evaluate("document.querySelector('#toc-content').hidden"), false);
    assert.equal(await evaluate(width), outlineWidth);
    assert.equal(await evaluate("hostMessages.filter(m => m.type === 'backlinks').at(-1)?.action"), 'close');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('backlinks filter activates for 6+ files and preserves recording state when switching from transcription', { timeout: 30000 }, async t => {
    const { evaluate, waitFor } = await openEditor(t, '# Notes');
    const switcherMenu = "document.querySelector('#side-panel-switcher-menu')";

    // Open Transcription and simulate active recording.
    await evaluate("document.querySelector('.toolbar > [data-command=transcribe]').click()");
    await waitFor("document.querySelector('#transcript-panel').checkVisibility()");
    const session = {
        id: 'rec-1',
        model: 'base',
        source: 'mic',
        elapsedMs: 5000,
        completed: false,
        entries: [{ source: 'mic', startMs: 0, endMs: 4000, final: true, text: 'Hello' }],
    };
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'recording', session })}, '*')`);
    await waitFor("document.querySelector('#transcript-status').textContent === 'REC'");

    // Switch from REC title to Backlinks; recording stays active in background.
    await evaluate("document.querySelector('[data-side-panel-switcher=\"transcription\"]').click()");
    assert.equal(
        await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"transcription\"]').dataset.recordingPhase"),
        'recording'
    );
    await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"backlinks\"]').click()");
    await waitFor("document.querySelector('#backlinks-panel').checkVisibility()");
    assert.equal(await evaluate("document.querySelector('.toolbar > [data-command=transcribe]').dataset.recordingPhase"), 'recording');

    // Send 6 backlinks so filter input appears.
    const loadMessage = await evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'load').at(-1)");
    const items = Array.from({ length: 6 }, (_, i) => ({
        id: `backlink-${i}`,
        fileName: i === 3 ? 'target-match.md' : `doc-${i}.md`,
        folderPath: 'notes',
        relativePath: `notes/${i === 3 ? 'target-match.md' : `doc-${i}.md`}`,
        count: 1,
        matches: [{ line: i + 1, snippet: `Link ${i}` }],
    }));
    await evaluate(`window.postMessage(${JSON.stringify({
        type: 'backlinksState',
        requestId: loadMessage.requestId,
        status: 'ok',
        items,
        totalLinks: 6,
    })}, '*')`);
    await waitFor("document.querySelectorAll('.backlinks-item').length === 6");
    assert.ok(await evaluate("document.querySelector('#backlinks-filter').checkVisibility()"));

    // Filter down to 1 item.
    await evaluate(`(() => {
        const input = document.querySelector('#backlinks-search');
        input.value = 'target-match';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.equal(await evaluate("document.querySelectorAll('.backlinks-item').length"), 1);
    assert.equal(await evaluate("document.querySelector('.backlinks-file-name').textContent"), 'target-match.md');

    // Switch back to Transcription and confirm recording is still shown.
    await evaluate("document.querySelector('[data-side-panel-switcher=\"backlinks\"]').click()");
    assert.ok(await evaluate(switcherMenu + '.checkVisibility()'));
    await evaluate("document.querySelector('#side-panel-switcher-menu [data-side-panel-view=\"transcription\"]').click()");
    await waitFor("document.querySelector('#transcript-panel').checkVisibility()");
    assert.equal(await evaluate("document.querySelector('#transcript-status').textContent"), 'REC');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('keyboard workflows support openBacklinks toggle, /backlinks, panel navigation, switcher, filter, and error retry', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, select, key, connection, sessionId } = await openEditor(t, 'Backlink notes', { platform: 'MacIntel' });
    const ctrl = (char, code, vk) => key(char, code, vk, 2); // CDP Ctrl modifier = 2
    const pressEnter = async () => {
        await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, sessionId);
        await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
    };
    const sendBacklinks = async (payload) => {
        const req = await evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'load').at(-1)");
        await evaluate(`window.postMessage(${JSON.stringify({
            type: 'backlinksState',
            requestId: req?.requestId,
            ...payload,
        })}, '*')`);
    };

    const sampleItems = [
        {
            id: 'backlink-0',
            fileName: 'index.md',
            folderPath: 'docs',
            relativePath: 'docs/index.md',
            count: 2,
            matches: [
                { line: 4, snippet: 'See [Notes](./notes.md).' },
                { line: 12, snippet: 'Another [ref](./notes.md).' },
            ],
        },
        {
            id: 'backlink-1',
            fileName: 'README.md',
            folderPath: '',
            relativePath: 'README.md',
            count: 1,
            matches: [
                { line: 2, snippet: 'Start with [Notes](./notes.md).' },
            ],
        },
    ];

    // Focus command (Cmd+Alt+K / Ctrl+Alt+K) opens the panel when closed, focuses the first backlink once loaded,
    // toggles focus between panel and editor while preserving editor caret, and Escape closes back to editor.
    await select("[document.querySelector('#editor p').firstChild, 8]");
    await evaluate("window.postMessage({ type: 'openBacklinks' }, '*')");
    await waitFor("document.body.dataset.backlinksVisible === 'true'");
    assert.equal(await evaluate('document.activeElement.id'), 'backlinks-panel');

    await sendBacklinks({ status: 'ok', items: sampleItems, totalLinks: 3 });
    await waitFor("document.activeElement?.matches?.('button.backlinks-card[data-backlink-id=\"backlink-0\"]')");

    // Returning focus to the editor keeps the panel open and restores the saved caret even after selection is cleared.
    await evaluate("document.activeElement.blur(); window.getSelection().removeAllRanges()");
    await evaluate("window.postMessage({ type: 'openBacklinks' }, '*')");
    await waitFor("document.activeElement.id === 'editor'");
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'true');
    assert.equal(await evaluate("window.getSelection().rangeCount"), 1);
    assert.equal(await evaluate("window.getSelection().anchorOffset"), 8);

    // Calling openBacklinks again moves focus back into the Backlinks panel.
    await evaluate("window.postMessage({ type: 'openBacklinks' }, '*')");
    await waitFor("document.activeElement?.matches?.('button.backlinks-card[data-backlink-id=\"backlink-0\"]')");

    // Arrow / Ctrl+N / Ctrl+P / Home / End navigate unified file cards (no separate focus stop per match or filename),
    // and simultaneous host cursorMove + keydown moves once.
    assert.equal(await evaluate("document.querySelectorAll('#backlinks-list button').length"), 2);
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.backlinkId"), 'backlink-1');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await ctrl('p', 'KeyP', 80);
    assert.equal(await evaluate("document.activeElement.dataset.backlinkId"), 'backlink-0', 'Host cursorMove + Ctrl+P must move only once');

    // Refresh via 'r' keeps focus on the same backlink card once results return.
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.backlinkId"), 'backlink-1');
    const loadCountBeforeRefresh = await evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'load').length");
    await key('r', 'KeyR', 82);
    await waitFor(`hostMessages.filter(m => m.type === 'backlinks' && m.action === 'load').length === ${loadCountBeforeRefresh + 1}`);
    await sendBacklinks({ status: 'ok', items: sampleItems, totalLinks: 3 });
    await waitFor("document.activeElement?.dataset?.backlinkId === 'backlink-1'");

    // Enter activates the focused backlink card.
    await pressEnter();
    assert.deepEqual(
        await evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'open').at(-1)"),
        { type: 'backlinks', action: 'open', id: 'backlink-1' }
    );

    // Home / End jump to first and last cards.
    await key('Home', 'Home', 36);
    assert.equal(await evaluate("document.activeElement.dataset.backlinkId"), 'backlink-0');
    await key('End', 'End', 35);
    assert.equal(await evaluate("document.activeElement.dataset.backlinkId"), 'backlink-1');
    await key('Home', 'Home', 36);
    assert.equal(await evaluate("document.activeElement.dataset.backlinkId"), 'backlink-0');

    // Up from first card moves directly to the Backlinks switcher title trigger;
    // Ctrl+E jumps to the rightmost header button (Close), Ctrl+A jumps back to Backlinks,
    // and Left/Right (Ctrl+B/F) step across Backlinks <-> Refresh <-> Close.
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.dataset.sidePanelSwitcher === 'backlinks'");
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.backlinksAction"), 'close');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelSwitcher"), 'backlinks');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.backlinksAction === 'refresh'");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.backlinksAction === 'close'");
    await ctrl('b', 'KeyB', 66);
    assert.equal(await evaluate("document.activeElement.dataset.backlinksAction"), 'refresh');
    await ctrl('b', 'KeyB', 66);
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelSwitcher"), 'backlinks');

    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("!document.querySelector('#side-panel-switcher-menu').hidden");
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelView"), 'backlinks');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.dataset.sidePanelView === 'transcription'");
    await pressEnter();
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    assert.equal(await evaluate("document.activeElement.id"), 'transcript-panel');

    // From Transcription body, Up moves directly to the Transcription switcher trigger;
    // Ctrl+E / Ctrl+A jump between rightmost and leftmost header buttons, and ArrowDown opens the switcher menu.
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'start');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.dataset.sidePanelSwitcher === 'transcription'");
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'close');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelSwitcher"), 'transcription');
    await key('ArrowDown', 'ArrowDown', 40);
    await waitFor("!document.querySelector('#side-panel-switcher-menu').hidden");
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelView"), 'backlinks');
    await pressEnter();
    await waitFor("document.body.dataset.backlinksVisible === 'true'");

    // Send 6 items to test '/' filter focus, Enter to open top match, Escape to clear filter, and second Escape to close.
    const manyItems = Array.from({ length: 6 }, (_, i) => ({
        id: `many-${i}`,
        fileName: i === 4 ? 'quarterly-plan.md' : `doc-${i}.md`,
        folderPath: 'notes',
        relativePath: `notes/${i === 4 ? 'quarterly-plan.md' : `doc-${i}.md`}`,
        count: 1,
        matches: [{ line: i + 10, snippet: `Match ${i}` }],
    }));
    await sendBacklinks({ status: 'ok', items: manyItems, totalLinks: 6 });
    await waitFor("document.activeElement?.dataset?.backlinkId === 'many-0'");
    await key('/', 'Slash', 191);
    assert.equal(await evaluate("document.activeElement.id"), 'backlinks-search');
    await evaluate(`(() => {
        const input = document.querySelector('#backlinks-search');
        input.value = 'quarterly';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor("document.querySelectorAll('.backlinks-item').length === 1");
    await pressEnter();
    assert.deepEqual(
        await evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'open').at(-1)"),
        { type: 'backlinks', action: 'open', id: 'many-4' }
    );
    await key('Escape', 'Escape', 27);
    await waitFor("document.querySelectorAll('.backlinks-item').length === 6");
    assert.equal(await evaluate("document.body.dataset.backlinksVisible"), 'true', 'First Escape clears filter without closing panel');
    await key('Escape', 'Escape', 27);
    await waitFor("document.body.dataset.backlinksVisible === 'false'");
    assert.equal(await evaluate("document.activeElement.id"), 'editor');
    assert.equal(await evaluate("window.getSelection().anchorOffset"), 8);

    // Insert Command Menu (Ctrl+/ or Alt+/) finds /backlinks, preserves body text, and focuses the panel.
    await evaluate("window.postMessage({ type: 'openInsertMenu' }, '*')");
    await waitFor("document.querySelector('.insert-command-search')?.checkVisibility()");
    await evaluate(`(() => {
        const search = document.querySelector('.insert-command-search');
        search.value = 'back';
        search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor("document.querySelector('.insert-command-list .slash-command-name')?.textContent === '/backlinks'");
    await key('Enter', 'Enter', 13);
    await waitFor("document.body.dataset.backlinksVisible === 'true'");
    assert.equal(await evaluate("document.querySelector('#editor p').textContent"), 'Backlink notes');

    // Error state focuses Try again, allows Up to Backlinks header (and Right -> Down back to Retry), and moves focus to list on recovery.
    await sendBacklinks({ status: 'error', items: [], totalLinks: 0, message: 'Scan failed.' });
    await waitFor("document.activeElement?.dataset?.backlinksAction === 'retry'");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.dataset.sidePanelSwitcher === 'backlinks'");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.backlinksAction === 'refresh'");
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.backlinksAction"), 'retry');
    await pressEnter();
    await sendBacklinks({ status: 'ok', items: sampleItems, totalLinks: 3 });
    await waitFor("document.activeElement?.matches?.('button.backlinks-card[data-backlink-id=\"backlink-0\"]')");

    // Snippets with mixed CJK and long ASCII tokens fill both lines instead of moving the token to the 2nd line and cutting the rest off.
    await sendBacklinks({
        status: 'ok',
        items: [{
            id: 'long-wrap',
            fileName: 'test2.md',
            folderPath: '',
            relativePath: 'test2.md',
            count: 1,
            matches: [{
                line: 12,
                snippet: '> つまり、manuldown 最implementation_details_reference_documentの解説',
            }],
        }],
        totalLinks: 1,
    });
    await waitFor("document.querySelector('.backlinks-match-snippet')?.textContent.includes('implementation_details')");
    const lines = await evaluate(`(() => {
        const el = document.querySelector('.backlinks-match-snippet');
        const text = el.firstChild;
        const range = document.createRange();
        const lines = [];
        let curTop = null;
        let cur = '';
        for (let i = 0; i < el.textContent.length; i++) {
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            const top = Math.round(range.getBoundingClientRect().top);
            if (curTop === null) { curTop = top; cur = el.textContent[i]; }
            else if (Math.abs(top - curTop) > 2) { lines.push(cur); curTop = top; cur = el.textContent[i]; }
            else { cur += el.textContent[i]; }
        }
        if (cur) lines.push(cur);
        return lines;
    })()`);
    assert.match(lines[0], /最i/, `Expected the long token to start on the 1st line (got ${JSON.stringify(lines)})`);
    assert.ok(lines[1]?.length >= 15, `Expected 2nd line of snippet to fill width instead of truncating early (got ${JSON.stringify(lines)})`);

    // Typing /backlinks directly in the editor removes the slash text and opens/focuses the backlinks panel.
    await key('Escape', 'Escape', 27);
    await waitFor("document.body.dataset.backlinksVisible === 'false'");
    await select("[document.querySelector('#editor p').firstChild, 14]");
    await connection.send('Input.insertText', { text: ' /backlinks' }, sessionId);
    await waitFor("document.querySelector('.slash-command-menu .slash-command-name')?.textContent === '/backlinks'");
    await key('Enter', 'Enter', 13);
    await waitFor("document.body.dataset.backlinksVisible === 'true'");
    assert.equal(await evaluate("document.querySelector('#editor p').textContent.trim()"), 'Backlink notes');
    assert.equal(await evaluate("document.getElementById('backlinks-panel').contains(document.activeElement)"), true);

    assert.deepEqual(await evaluate('editorErrors'), []);
});
