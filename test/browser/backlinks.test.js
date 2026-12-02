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

    // Clicking a backlink opens the file via host message using the opaque id.
    await evaluate("document.querySelector('.backlinks-match').click()");
    const openMessage = await evaluate("hostMessages.at(-1)");
    assert.deepEqual(openMessage, { type: 'backlinks', action: 'open', id: 'backlink-0', line: 4 });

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
