const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

test('transcription keeps its own panel width, preserves editing and copies selected speech', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, select } = await openEditor(t, '# Notes\n\nBefore after');
    const width = "document.querySelector('#toc-container').offsetWidth";
    const mic = "document.querySelector('.toolbar > [data-command=transcribe]')";
    const clock = "document.querySelector('#transcript-title [role=timer]')";
    const sidebarStatus = "document.querySelector('#transcript-title [role=status]')";
    const button = action => `document.querySelector('[data-transcript-action="${action}"]')`;
    await waitFor("document.body.dataset.tocVisible === 'true'");
    const original = await evaluate(width);
    assert.equal(original, 150);
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    await select("[document.querySelector('#editor p').firstChild, 6]");
    await evaluate(mic + '.click()');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#transcript-menu button')].filter(b => b.checkVisibility()).map(b => b.textContent.trim())"),
        ['Record', 'History']);
    assert.equal(await evaluate("document.querySelectorAll('#transcript-menu .md-icon').length"), 0);
    assert.notEqual(await evaluate("getComputedStyle(document.querySelector('[data-transcript-view=sources]'), '::after').maskImage"), 'none');
    assert.notEqual(await evaluate("getComputedStyle(document.querySelector('[data-transcript-view=history]'), '::after').maskImage"), 'none');
    assert.equal(await evaluate("document.activeElement.dataset.transcriptView"), 'sources');
    assert.equal(await evaluate("document.querySelector('#toc-content').hidden"), false);
    assert.equal(await evaluate(button('history')), null);
    await evaluate("document.querySelector('[data-transcript-view=sources]').click()");
    const source = "document.querySelector('[data-record-source=both]')";
    assert.ok(await evaluate(source + '.checkVisibility()'));
    assert.ok(await evaluate("document.querySelector('#transcript-menu').checkVisibility()"));
    assert.doesNotMatch(await evaluate("document.querySelector('#transcript-popup').textContent"), /Start recording from|download/i);
    assert.equal(await evaluate("document.activeElement.dataset.recordSource"), 'mic');
    assert.equal(await evaluate("hostMessages.some(m => m.action === 'start')"), false);
    await evaluate(source + '.click()');
    assert.ok(await evaluate("document.querySelector('#transcript-panel').checkVisibility()"));
    assert.equal(await evaluate("document.querySelector('#toc-content').hidden"), true);
    assert.equal(await evaluate(sidebarStatus + '.textContent'), 'Transcription');
    assert.deepEqual(await evaluate("hostMessages.filter(m => m.action === 'start').map(m => m.source)"), ['both']);
    assert.equal(await evaluate(button('insert')), null);
    assert.equal(await evaluate(button('selectAll') + '.checkVisibility()'), false);
    const session = { id: 'example', model: 'base', source: 'both', elapsedMs: 8000, completed: false,
        entries: [{ source: 'mic', startMs: 0, endMs: 4000, final: true, text: '<keep> ' },
            { source: 'system', startMs: 4000, endMs: 8000, final: false, text: 'draft' }] };
    const state = (phase, session) => evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase, session })},'*')`);
    const expectPanelStatus = async text => {
        await waitFor(sidebarStatus + '.textContent === ' + JSON.stringify(text));
        assert.ok(await evaluate(sidebarStatus + '.checkVisibility()'));
        assert.equal(await evaluate(mic + '.textContent.trim()'), '');
    };
    for (const [phase, text, stopTitle] of [
        ['preparing', 'Preparing', 'Cancel setup'],
        ['starting', 'Opening input', 'Stop recording'],
    ]) {
        await state(phase, session);
        await expectPanelStatus(text);
        assert.equal(await evaluate(clock + '.checkVisibility()'), false);
        assert.equal(await evaluate(button('stop') + '.title'), stopTitle);
        assert.ok(await evaluate(button('stop') + ".closest('#transcript-panel') && " + button('stop') + '.checkVisibility()'));
    }
    await state('recording', session);
    await waitFor("document.querySelectorAll('.transcript-entry').length === 2");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.transcript-source')].filter(label => label.checkVisibility()).map(label => label.textContent)"),
        ['Mic', 'System']);
    assert.equal(await evaluate(width), 300);
    await expectPanelStatus('REC');
    assert.notEqual(await evaluate("getComputedStyle(document.querySelector('#transcript-title'), '::before').content"), 'none');
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(clock + '.innerText'), '0:08');
    await evaluate("document.querySelector('#toc-resizer').dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true}))");
    assert.equal(await evaluate(width), 312);
    assert.equal(await evaluate("hostMessages.some(m => m.type === 'tocPanelWidthChanged')"), false);
    assert.equal(await evaluate("document.querySelector('#editor p').textContent"), 'Before after');
    assert.equal(await evaluate(button('selectAll') + '.checkVisibility()'), true);
    assert.equal(await evaluate(button('selectAll') + '.textContent'), 'Select all');
    assert.equal(await evaluate(button('copy') + '.checkVisibility()'), false);
    assert.equal(await evaluate(button('clear') + '.checkVisibility()'), false);
    assert.equal(await evaluate(button('history')), null);
    assert.equal(await evaluate(mic + '.title'), 'Hide transcription panel');
    const pauseRequests = "hostMessages.filter(m => m.type === 'transcription' && m.action === 'pause').length";
    await evaluate(mic + '.click()');
    assert.equal(await evaluate(width), original);
    assert.equal(await evaluate(pauseRequests), 0);
    assert.equal(await evaluate(mic + '.title'), 'Show transcription panel');
    await evaluate(mic + '.click()');
    assert.equal(await evaluate(width), 312);
    assert.equal(await evaluate(pauseRequests), 0);
    await evaluate(button('pause') + '.click()');
    assert.equal(await evaluate('hostMessages.at(-1).action'), 'pause');
    await state('pausing', session);
    await expectPanelStatus('Pausing');
    assert.ok(await evaluate(button('pause') + '.disabled'));
    await state('paused', session);
    await waitFor(button('pause') + ".title === 'Resume'");
    assert.equal(await evaluate(sidebarStatus + '.innerText'), 'Paused');
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(mic + '.title'), 'Hide transcription panel');
    await evaluate(button('pause') + '.click()');
    assert.equal(await evaluate('hostMessages.at(-1).action'), 'resume');
    assert.ok(await evaluate("document.querySelector('#transcript-popup').hidden"));
    const row = "document.querySelector('.transcript-entry')";
    const background = `getComputedStyle(${row}).backgroundColor`;
    const unselected = await evaluate(background);
    await evaluate(row + ".querySelector('.transcript-text').click()");
    assert.equal(await evaluate(button('selectAll') + '.checkVisibility()'), false);
    assert.equal(await evaluate(button('copy') + '.textContent.trim()'), 'Copy (1)');
    assert.equal(await evaluate(button('clear') + '.checkVisibility()'), true);
    assert.ok(await evaluate(`(() => {
        const clear = ${button('clear')}.getBoundingClientRect();
        const copy = ${button('copy')}.getBoundingClientRect();
        return Math.abs(copy.width - clear.width) < 1 && clear.right <= copy.left;
    })()`));
    assert.notEqual(await evaluate(background), unselected);
    await evaluate(button('copy') + '.click()');
    const firstCopy = await evaluate('hostMessages.at(-1)');
    assert.equal(firstCopy.type, 'writeClipboard');
    assert.equal(firstCopy.text, '[0:00] Mic: <keep> ');
    assert.ok(firstCopy.requestId);
    assert.equal(await evaluate(button('copy') + '.dataset.copyState'), 'busy');
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'clipboardWriteResult', requestId: firstCopy.requestId, success: true })}, '*')`);
    await waitFor(button('copy') + ".dataset.copyState === 'success'");
    assert.equal(await evaluate(button('copy') + '.textContent.trim()'), 'Copied!');
    assert.ok(await evaluate(`!!document.querySelector('[data-transcript-action="copy"] .md-icon--checkmark')`));
    session.entries[1].text = 'updated draft';
    await state('recording', session);
    await waitFor("document.querySelector('.transcript-entry.partial .transcript-text').textContent === 'updated draft'");
    assert.ok(await evaluate("document.querySelector('.transcript-entry input').checked"));
    await evaluate(button('close') + '.click()');
    assert.equal(await evaluate(width), original);
    assert.equal(await evaluate(button('pause') + '.checkVisibility()'), false);
    await evaluate("window.postMessage({type:'transcriptionTime',elapsedMs:45000},'*')");
    await waitFor(clock + ".textContent === '0:45'");
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    assert.equal(await evaluate(mic + '.dataset.recordingPhase'), 'recording');
    assert.equal(await evaluate("hostMessages.filter(m=>m.type==='transcription' && m.action==='stop').length"), 0);
    await evaluate(mic + '.click()');
    assert.equal(await evaluate(pauseRequests), 1);
    assert.equal(await evaluate(width), 312);
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(clock + '.innerText'), '0:45');
    assert.equal(await evaluate("document.querySelector('#editor p').textContent"), 'Before after');
    await state('stopping', session);
    await expectPanelStatus('Finishing');
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    await state('idle', { ...session, completed: true });
    await waitFor(button('save') + '.checkVisibility()');
    assert.equal(await evaluate(button('history')), null);
    assert.equal(await evaluate(button('stop') + '.checkVisibility()'), false);
    assert.equal(await evaluate(sidebarStatus + '.textContent'), 'Transcription');
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    const sameHeaderRow = `(() => {
        const controls = [document.querySelector('#transcript-title'),
            ${button('save')}, ${button('close')}];
        const centers = controls.map(element => {
            const rect = element.getBoundingClientRect();
            return rect.height ? rect.top + rect.height / 2 : Infinity;
        });
        return Math.max(...centers) - Math.min(...centers) < 1;
    })()`;
    assert.ok(await evaluate(sameHeaderRow));
    await state('idle', session);
    await expectPanelStatus('Transcription');
    assert.equal(await evaluate(mic + '.dataset.recordingPhase'), undefined);
    await state('idle', { ...session, error: 'Audio input disconnected.' });
    await expectPanelStatus('Interrupted');
    assert.equal(await evaluate(mic + '.dataset.recordingPhase'), undefined);
    assert.equal(await evaluate("document.querySelector('#transcript-error').innerText"), 'Audio input disconnected.');
    await state('preparing', session);
    await waitFor(button('stop') + ".title === 'Cancel setup'");
    assert.equal(await evaluate(button('copy') + '.checkVisibility()'), false);
    await state('idle', { ...session, completed: true });
    await waitFor(button('copy') + '.checkVisibility()');
    await evaluate(button('clear') + '.click()');
    assert.equal(await evaluate(button('selectAll') + '.checkVisibility()'), true);
    assert.equal(await evaluate(button('clear') + '.checkVisibility()'), false);
    assert.equal(await evaluate(button('copy') + '.checkVisibility()'), false);
    assert.equal(await evaluate("document.querySelectorAll('.transcript-entry input:checked').length"), 0);
    await evaluate(button('selectAll') + '.click()');
    assert.equal(await evaluate(button('copy') + '.textContent.trim()'), 'Copy (2)');
    assert.equal(await evaluate(button('clear') + '.checkVisibility()'), true);
    await evaluate(button('copy') + '.click()');
    const allCopy = await evaluate('hostMessages.at(-1)');
    assert.equal(allCopy.type, 'writeClipboard');
    assert.equal(allCopy.text, '[0:00] Mic: <keep> \n\n[0:04] System: updated draft');
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'clipboardWriteResult', requestId: allCopy.requestId, success: false })}, '*')`);
    await waitFor(button('copy') + ".dataset.copyState === 'error'");
    assert.equal(await evaluate(button('copy') + '.textContent.trim()'), 'Failed');

    const fourEntries = [0, 1, 2, 3].map(i => ({ source: 'mic', startMs: i * 4000, endMs: (i + 1) * 4000, final: true, text: `Line ${i}` }));
    await state('idle', { id: 'multi', model: 'base', source: 'mic', elapsedMs: 16000, completed: true, entries: fourEntries });
    await waitFor("document.querySelectorAll('.transcript-entry').length === 4");
    const clickEntry = (i, mods = {}) => evaluate(`document.querySelectorAll('.transcript-entry')[${i}].querySelector('.transcript-text').dispatchEvent(new MouseEvent('click', ${JSON.stringify({ bubbles: true, cancelable: true, detail: 1, ...mods })}))`);
    const checkedIndices = () => evaluate("[...document.querySelectorAll('.transcript-entry input')].flatMap((input, i) => input.checked ? [i] : [])");
    await clickEntry(0);
    assert.deepEqual(await checkedIndices(), [0]);
    await clickEntry(2);
    assert.deepEqual(await checkedIndices(), [2], 'Plain click clears other selections');
    await clickEntry(0, { shiftKey: true });
    assert.deepEqual(await checkedIndices(), [0, 1, 2], 'Shift+click selects range from anchor');
    assert.equal(await evaluate("document.querySelector('.transcript-entry:has(:focus-visible)')"), null);
    await clickEntry(1, { shiftKey: true });
    assert.deepEqual(await checkedIndices(), [1, 2], 'Subsequent Shift+click updates range from the same anchor');
    await clickEntry(3, { metaKey: true });
    assert.deepEqual(await checkedIndices(), [1, 2, 3], 'Cmd+click adds to selection without clearing');
    await clickEntry(2, { ctrlKey: true });
    assert.deepEqual(await checkedIndices(), [1, 3], 'Ctrl+click toggles an item without clearing others');
    await clickEntry(3);
    assert.deepEqual(await checkedIndices(), [3], 'Plain click reduces multi-selection to the clicked item');
    await clickEntry(3);
    assert.deepEqual(await checkedIndices(), [], 'Clicking the sole selected item again clears selection');
    assert.equal(await evaluate(button('selectAll') + '.checkVisibility()'), true);

    assert.equal(await evaluate("document.querySelector('#editor p').textContent"), 'Before after');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('the microphone reopens a collapsed panel and leaves earlier speech in view during updates', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, settle } = await openEditor(t, 'No headings.');
    await evaluate("window.postMessage({type:'transcriptionState',phase:'recording'},'*')");
    await waitFor("document.querySelector('#transcript-panel').dataset.phase === 'recording'");
    await evaluate("window.postMessage({type:'openTranscription'},'*')");
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    assert.equal(await evaluate("hostMessages.some(m => m.action === 'pause')"), false);
    const width = "document.querySelector('#toc-container').clientWidth";
    const handle = "document.querySelector('#toc-resizer')";
    const original = await evaluate(width);
    const toggle = () => evaluate(`${handle}.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0}))`);
    await toggle();
    await waitFor(width + ' === 0');
    await evaluate("document.querySelector('.toolbar [data-command=transcribe]').click()");
    await waitFor(width + ' === ' + original);
    assert.equal(await evaluate("hostMessages.some(m => m.type === 'transcription' && ['start', 'controls'].includes(m.action))"), false);
    const list = "document.querySelector('#transcript-entries')";
    const entry = i => ({ startMs: i*4000, endMs: (i+1)*4000, final: true, text: 'Speech ' + i });
    const entries = Array.from({ length: 50 }, (_, i) => entry(i));
    const update = () => evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'recording',
        session: { id: 'test', model: 'base', entries } })},'*')`);
    await update();
    await waitFor(list + '.scrollTop > 0');
    await evaluate(list + '.scrollTop = 18');
    const latest = "document.querySelector('[data-transcript-action=latest]')";
    await waitFor('!' + latest + '.hidden');
    entries.push(entry(50));
    await update(); await settle();
    assert.equal(await evaluate(list + '.scrollTop'), 18);
    await evaluate(latest + '.click()');
    await waitFor(latest + '.hidden');
    assert.ok(await evaluate(list + '.scrollTop > 18'));
    assert.equal(await evaluate("document.querySelector('#editor').textContent"), 'No headings.');
});

test('the anchored history can open or discard a specific recording', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, key, connection, sessionId, select } = await openEditor(t, 'Notes');
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const menu = "document.querySelector('#transcript-menu')";
    const popup = "document.querySelector('#transcript-popup')";
    const mic = '.toolbar > [data-command=transcribe]';
    const pointOf = selector => evaluate(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await select("[document.querySelector('#editor p').firstChild, 2]");
    const reply = async items => {
        const id = await evaluate("hostMessages.filter(m => m.requestId).at(-1).requestId");
        await evaluate(`window.postMessage(${JSON.stringify({type:'transcriptionHistory',requestId:id,items})},'*')`);
        if (items.length) await waitFor(`!document.querySelector('[data-transcript-view=history]').disabled`);
    };
    const micPoint = await pointOf(mic);
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...micPoint }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...micPoint }, sessionId);
    assert.ok(await evaluate('!' + menu + '.hidden'));
    assert.equal(await evaluate('document.activeElement.id'), 'editor', 'Mouse click preserves editor focus');
    await reply([]);
    assert.equal(await evaluate("document.querySelector('[data-transcript-view=history]').disabled"), true);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await pointOf('[data-transcript-view=history]')) }, sessionId);
    assert.equal(await evaluate(popup + '.hidden'), true, 'Hovering disabled History does not open the flyout');
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await pointOf('[data-transcript-view=sources]')) }, sessionId);
    await waitFor('!' + popup + '.hidden');
    assert.equal(await evaluate('document.activeElement.id'), 'editor', 'Hover preserves editor focus');
    const { parentRect, subRect } = await evaluate(`({
        parentRect: ${menu}.getBoundingClientRect().toJSON(),
        subRect: ${popup}.getBoundingClientRect().toJSON()
    })`);
    const overlap = Math.min(Math.abs(parentRect.right - subRect.left), Math.abs(subRect.right - parentRect.left));
    assert.ok(overlap >= 5 && overlap <= 7, 'The flyout overlaps the edge of the menu like Export');
    await click('[data-transcript-view=sources]');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#transcript-popup button')].filter(b => b.checkVisibility()).map(b => b.textContent.trim())"),
        ['Microphone', 'System audio', 'Microphone + system audio']);
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'system');
    await key('ArrowLeft', 'ArrowLeft', 37);
    assert.ok(await evaluate(popup + '.hidden && !' + menu + '.hidden'));
    assert.equal(await evaluate('document.activeElement.dataset.transcriptView'), 'sources');
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate('document.activeElement.dataset.transcriptView'), 'sources', 'ArrowDown skips disabled History');
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(menu + '.hidden && ' + popup + '.hidden'));
    assert.notEqual(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    assert.equal(await evaluate('hostMessages.some(m => m.action === "start")'), false);
    const entries = ['old','new'].map((id, i) => ({ id, preview: 'Meeting ' + i, duration: '1:20',
        source: i === 0 ? 'Mixed audio' : 'Mic + System', model: 'tiny', created: Date.now() }));
    await click(mic);
    await reply(entries);
    await click('[data-transcript-view=history]');
    await waitFor("document.querySelectorAll('[data-history-action=open]').length === 2");
    assert.match(await evaluate("document.querySelector('[data-session-id=old] small').textContent"), /Mixed audio/);
    assert.equal(await evaluate("document.querySelector('[data-session-id=old] [data-history-action=discard]').textContent"), '');
    assert.ok(await evaluate("document.querySelector('[data-session-id=old] [data-history-action=discard] .md-icon--trash-can').checkVisibility()"));
    await click('[data-session-id=old] [data-history-action=discard]');
    assert.ok(await evaluate(`(() => {
        const row = document.querySelector('[data-session-id=old]').getBoundingClientRect();
        const cancel = document.querySelector('[data-history-action=cancel]').getBoundingClientRect();
        const confirm = document.querySelector('[data-history-action=confirm]').getBoundingClientRect();
        return Math.abs(row.right - confirm.right) < 1 && cancel.left > row.left + 20;
    })()`));
    await click('[data-history-action=cancel]');
    assert.equal(await evaluate("hostMessages.some(m=>m.action==='discard')"), false);
    await click('[data-session-id=old] [data-history-action=discard]');
    await click('[data-history-action=confirm]');
    assert.equal(await evaluate("hostMessages.at(-1).id"), 'old');
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'discard');
    await reply(entries.slice(1));
    await waitFor("document.querySelectorAll('[data-history-action=open]').length === 1");
    await click('[data-session-id=new] [data-history-action=open]');
    assert.equal(await evaluate("hostMessages.at(-1).id"), 'new');
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'open');
    assert.ok(await evaluate(popup + '.hidden'));
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    await click(mic);
    await reply(entries.slice(1));
    await click('[data-transcript-view=history]');
    await waitFor("document.querySelectorAll('[data-history-action=open]').length === 1");
    await click('[data-session-id=new] [data-history-action=discard]');
    await click('[data-history-action=confirm]');
    await reply([]);
    await waitFor(popup + '.hidden');
    assert.equal(await evaluate("document.querySelector('[data-transcript-view=history]').disabled"), true);
    assert.equal(await evaluate('document.activeElement.dataset.transcriptView'), 'sources');
    await key('Escape', 'Escape', 27);

    const micEntry = { source: 'mic', startMs: 0, endMs: 4000, text: 'Local', final: false };
    const systemEntry = { ...micEntry, source: 'system', text: 'Remote', final: true };
    const showEntries = async (entries, source = 'both') => evaluate(`window.postMessage(${JSON.stringify({
        type: 'transcriptionState', phase: 'idle', session: { id: source, source, entries, completed: true }
    })}, '*')`);
    await showEntries([systemEntry]);
    await waitFor("document.querySelectorAll('.transcript-entry').length === 1");
    await click('.transcript-entry');
    await showEntries([micEntry, systemEntry]);
    await waitFor("document.querySelectorAll('.transcript-entry').length === 2");
    assert.equal(await evaluate("document.querySelector('.transcript-entry:has(:checked)').dataset.source"), 'system');
    await click('[data-transcript-action=copy]');
    assert.equal(await evaluate('hostMessages.at(-1).type'), 'writeClipboard');
    assert.equal(await evaluate('hostMessages.at(-1).text'), '[0:00] System: Remote');
    await evaluate("document.querySelector('.transcript-entry:has(:checked) input').focus()");
    await showEntries([systemEntry]);
    await waitFor("document.querySelectorAll('.transcript-entry').length === 1");
    assert.ok(await evaluate("document.activeElement.matches('.transcript-entry[data-source=system] input:checked')"));
    for (const [entry, label] of [[micEntry, 'Mic'], [systemEntry, 'System']]) {
        const text = 'Single input ' + label;
        await showEntries([{ ...entry, text, final: true }], entry.source);
        await waitFor("document.querySelector('.transcript-text')?.textContent === " + JSON.stringify(text));
        assert.equal(await evaluate("document.querySelector('.transcript-source') === null"), true);
        await click('.transcript-entry');
        await click('[data-transcript-action=copy]');
        assert.equal(await evaluate('hostMessages.at(-1).type'), 'writeClipboard');
        assert.equal(await evaluate('hostMessages.at(-1).text'), `[0:00] ${label}: ${text}`);
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('the transcription panel shrinks before the editor and recovers its chosen width', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, connection, sessionId } = await openEditor(t, '# Notes');
    await evaluate("document.querySelector('.toolbar > [data-command=transcribe]').click()");
    await waitFor("document.querySelector('#transcript-menu').checkVisibility()");
    await evaluate("document.querySelector('[data-transcript-view=sources]').click()");
    await evaluate("document.querySelector('[data-record-source=mic]').click()");
    const panel = "document.querySelector('#toc-container')";
    const panelWidth = `${panel}.offsetWidth`;
    await waitFor(panelWidth + ' === 300');
    await evaluate("document.querySelector('#toc-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}))");
    assert.equal(await evaluate(panelWidth), 312);
    const editorOffset = "parseFloat(getComputedStyle(document.getElementById('editor')).paddingRight) - 20";
    for (const [viewport, width] of [[750, 312], [680, 280], [550, 150], [430, 30],
        [400, 0], [360, 0], [550, 150], [750, 312]]) {
        await connection.send('Emulation.setDeviceMetricsOverride',
            { width: viewport, height: 600, deviceScaleFactor: 1, mobile: false }, sessionId);
        await waitFor(`innerWidth === ${viewport} && (${editorOffset}) === ${width}`);
        if (width) assert.equal(await evaluate(panelWidth), width);
        else assert.equal(await evaluate(panel + '.clientWidth'), 0);
    }
    await evaluate("document.querySelector('[data-transcript-action=close]').click()");
    await waitFor(panelWidth + ' === 150');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('recording input remains reachable with the narrow or hidden toolbar', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, connection, sessionId, key } = await openEditor(t, 'Notes.');
    await connection.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 420, deviceScaleFactor: 1, mobile: false }, sessionId);
    const overflow = "document.querySelector('.toolbar-overflow-toggle')";
    const mic = "document.querySelector('.toolbar > [data-command=transcribe]')";
    const menu = "document.querySelector('#transcript-menu')";
    const popup = "document.querySelector('#transcript-popup')";
    await waitFor(mic + '.hidden');
    await evaluate(overflow + '.click()');
    await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').click()");
    await waitFor(menu + '.checkVisibility()');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#transcript-menu button')].filter(b => b.checkVisibility()).map(b => b.textContent.trim())"),
        ['Record', 'History']);
    assert.ok(await evaluate(`(() => {const m=${menu}.getBoundingClientRect(), t=${overflow}.getBoundingClientRect(); return m.top>=t.bottom && m.right<=innerWidth && m.left>=0})()`));
    await evaluate("document.querySelector('[data-transcript-view=sources]').click()");
    assert.ok(await evaluate(`(() => {const p=${popup}.getBoundingClientRect(), t=${overflow}.getBoundingClientRect(); return p.top>=t.bottom && p.right<=innerWidth && p.left>=0})()`));
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(popup + '.hidden && !' + menu + '.hidden'));
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(overflow + " === document.activeElement"));
    await evaluate("window.postMessage({type:'settings',settings:{toolbarVisible:false}},'*')");
    await waitFor("!document.querySelector('.toolbar').checkVisibility()");
    await evaluate("window.postMessage({type:'openTranscription'},'*')");
    await waitFor(menu + '.checkVisibility()');
    await evaluate("document.querySelector('[data-transcript-view=sources]').click()");
    await evaluate("document.querySelector('[data-record-source=system]').click()");
    assert.deepEqual(await evaluate("hostMessages.filter(m=>m.action==='start').map(m=>m.source)"), ['system']);
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    assert.equal(await evaluate("document.querySelector('#toc-container').offsetWidth"), 216);
    await evaluate("window.postMessage({type:'transcriptionState',phase:'preparing'},'*')");
    const sidebarStatus = "document.querySelector('#transcript-status')";
    const sidebarClock = "document.querySelector('#transcript-clock')";
    await waitFor(sidebarStatus + ".textContent === 'Preparing'");
    assert.ok(await evaluate(sidebarStatus + '.checkVisibility()'));
    await evaluate("window.postMessage({type:'settings',settings:{toolbarVisible:true}},'*')");
    await waitFor(mic + '.checkVisibility()');
    assert.equal(await evaluate(mic + '.textContent.trim()'), '');
    assert.ok(await evaluate(sidebarStatus + '.checkVisibility()'));
    await evaluate("window.postMessage({type:'transcriptionState',phase:'recording',session:{id:'live',elapsedMs:45000,entries:[]}},'*')");
    await waitFor(mic + ".dataset.recordingPhase === 'recording'");
    await waitFor(mic + '.checkVisibility()');
    assert.equal(await evaluate(mic + '.textContent.trim()'), '');
    assert.equal(await evaluate(sidebarStatus + '.innerText'), 'REC');
    assert.equal(await evaluate(sidebarClock + '.innerText'), '0:45');
    assert.ok(await evaluate(overflow + '.getBoundingClientRect().right <= innerWidth'));
    assert.equal(await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').hidden"), true);
    await evaluate("window.postMessage({type:'transcriptionState',phase:'idle'},'*')");
    await waitFor(mic + '.hidden');
    assert.deepEqual(await evaluate('editorErrors'), []);
});
