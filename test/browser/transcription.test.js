const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

test('transcription keeps its own panel width, preserves editing and copies selected speech', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, select, key, connection, sessionId } = await openEditor(t, '# Notes\n\nBefore after');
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
    assert.equal(await evaluate("document.querySelector('#transcript-menu')"), null);
    assert.ok(await evaluate("document.querySelector('#transcript-panel').checkVisibility()"));
    assert.equal(await evaluate("document.querySelector('#toc-content').hidden"), true);
    assert.equal(await evaluate(button('record') + '.checkVisibility()'), false, 'Header play button stays hidden while empty Start recording button is shown');
    assert.ok(await evaluate(button('start') + '.checkVisibility()'));
    assert.ok(await evaluate(button('history') + '.checkVisibility()'));
    assert.ok(await evaluate(`(() => {
        const history = ${button('history')}.getBoundingClientRect();
        const close = ${button('close')}.getBoundingClientRect();
        return close.left >= history.right - 0.5 && close.left - history.right < 8;
    })()`), 'History clock button sits immediately to the left of close');
    await evaluate(button('start') + '.click()');
    const source = "document.querySelector('[data-record-source=both]')";
    assert.ok(await evaluate(source + '.checkVisibility()'));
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
    await evaluate("window.postMessage({type:'transcriptionLevel',level:0.8},'*')");
    await waitFor("document.querySelector('.toolbar > [data-command=transcribe] .md-mic-meter').style.getPropertyValue('--md-mic-level') === '0.8'");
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
    assert.equal(await evaluate(button('history') + '.checkVisibility()'), false);
    assert.equal(await evaluate(button('record') + '.checkVisibility()'), false);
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
    assert.equal(await evaluate("document.querySelector('.toolbar > [data-command=transcribe] .md-mic-meter').style.getPropertyValue('--md-mic-level')"), '0');
    assert.equal(await evaluate(sidebarStatus + '.innerText'), 'Paused');
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(mic + '.title'), 'Hide transcription panel');
    assert.ok(await evaluate(button('discard') + '.checkVisibility()'));
    assert.ok(await evaluate(`(() => {
        const discard = ${button('discard')}.getBoundingClientRect();
        const close = ${button('close')}.getBoundingClientRect();
        return close.left >= discard.right - 0.5 && close.left - discard.right < 8;
    })()`), 'Discard button sits immediately to the left of close while paused');
    await evaluate(button('discard') + '.click()');
    assert.ok(await evaluate("document.querySelector('#transcript-discard').checkVisibility()"));
    assert.equal(await evaluate("document.querySelector('#transcript-popup').dataset.view"), 'discard');
    await key('Escape', 'Escape', 27);
    assert.equal(await evaluate("document.querySelector('#transcript-popup').hidden"), true);
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true', 'Escape closes discard popup before closing the panel');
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
    assert.ok(await evaluate(button('discard') + '.checkVisibility()'));
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'idle', session: { ...session, completed: true }, autoSave: true })}, '*')`);
    await waitFor(button('save') + '.hidden');
    assert.ok(await evaluate(button('discard') + '.checkVisibility()'));
    await evaluate(button('discard') + '.click()');
    assert.ok(await evaluate("document.querySelector('#transcript-discard').checkVisibility()"));
    await evaluate("document.querySelector('[data-discard-action=confirm]').click()");
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'discard');
    assert.equal(await evaluate("hostMessages.at(-1).id"), session.id);
    assert.equal(await evaluate("document.querySelector('#transcript-popup').hidden"), true);
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'idle', session: { ...session, completed: true }, autoSave: false })}, '*')`);
    await waitFor(button('save') + '.checkVisibility()');
    assert.ok(await evaluate(button('record') + '.checkVisibility()'));
    assert.ok(await evaluate(button('history') + '.checkVisibility()'));
    assert.equal(await evaluate(button('stop') + '.checkVisibility()'), false);
    assert.equal(await evaluate(sidebarStatus + '.textContent'), 'Transcription');
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    const sameHeaderRow = `(() => {
        const controls = [document.querySelector('#transcript-title'),
            ${button('record')}, ${button('save')}, ${button('discard')}, ${button('history')}, ${button('close')}];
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

    // Real pointer clicks, slight drags and modifier keys must never leave focus-visible rings on entries.
    const entryCenter = i => evaluate(`(() => {
        const r = document.querySelectorAll('.transcript-entry')[${i}].getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    const p0 = await entryCenter(0);
    const p3 = await entryCenter(3);
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p0 }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...p0 }, sessionId);
    await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, modifiers: 8, ...p3 }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, modifiers: 8, ...p3 }, sessionId);
    await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 }, sessionId);
    assert.deepEqual(await checkedIndices(), [0, 1, 2, 3]);
    assert.equal(await evaluate("document.querySelector('.transcript-entry:has(:focus-visible), #transcript-entries:focus-visible')"), null);

    // Slight pointer drag on a selected entry + pressing Meta (e.g. before Cmd+C) must not trigger focus-visible.
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p3 }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: p3.x + 6, y: p3.y }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: p3.x + 6, y: p3.y }, sessionId);
    await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, modifiers: 4 }, sessionId);
    assert.equal(await evaluate("document.querySelector('.transcript-entry:has(:focus-visible), #transcript-entries:focus-visible')"), null);
    await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91 }, sessionId);

    // Mouse click on Clear / Select all preserves editor focus; keyboard activation moves focus to the replacement button.
    await evaluate("window.getSelection().removeAllRanges()");
    await select("[document.querySelector('#editor p').firstChild, 2]");
    const clearRect = await evaluate(`(() => { const r = ${button('clear')}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...clearRect }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...clearRect }, sessionId);
    assert.equal(await evaluate('document.activeElement.id'), 'editor');
    await evaluate(`${button('selectAll')}.focus(); ${button('selectAll')}.click()`);
    assert.equal(await evaluate('document.activeElement.dataset.transcriptAction'), 'copy');
    await key('Tab', 'Tab', 9);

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
    const popup = "document.querySelector('#transcript-popup')";
    const mic = '.toolbar > [data-command=transcribe]';
    const recordBtn = '[data-transcript-action=record]';
    const historyBtn = '[data-transcript-action=history]';
    const pointOf = selector => evaluate(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await select("[document.querySelector('#editor p').firstChild, 2]");
    const reply = async items => {
        const id = await evaluate("hostMessages.filter(m => m.requestId).at(-1).requestId");
        await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionHistory', requestId: id, items })}, '*')`);
    };
    const micPoint = await pointOf(mic);
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...micPoint }, sessionId);
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...micPoint }, sessionId);
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    assert.equal(await evaluate('document.activeElement.id'), 'editor', 'Mouse click on mic opens panel without stealing editor focus');
    assert.ok(await evaluate(popup + '.hidden'));

    // Start button in empty panel opens source picker popup (header record button stays hidden when empty).
    assert.equal(await evaluate("document.querySelector('[data-transcript-action=record]').checkVisibility()"), false);
    await click('[data-transcript-action=start]');
    await waitFor('!' + popup + '.hidden');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#transcript-popup button')].filter(b => b.checkVisibility()).map(b => b.textContent.trim())"),
        ['Microphone', 'System audio', 'Microphone + system audio']);
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'system');
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(popup + '.hidden'));
    assert.equal(await evaluate('document.activeElement.dataset.transcriptAction'), 'start');
    assert.equal(await evaluate('hostMessages.some(m => m.action === "start")'), false);

    // Clock button in header opens history popup and shows empty state when no recordings exist.
    await click(historyBtn);
    await waitFor('!' + popup + '.hidden');
    await reply([]);
    await waitFor("document.querySelector('#transcript-history').textContent.includes('No recordings yet.')");
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(popup + '.hidden'));

    const entries = ['old', 'new'].map((id, i) => ({ id, preview: 'Meeting ' + i, duration: '1:20',
        source: i === 0 ? 'Mixed audio' : 'Mic + System', model: 'tiny', created: Date.now() }));
    await click(historyBtn);
    await reply(entries);
    await waitFor("document.querySelectorAll('[data-history-action=open]').length === 2");
    assert.equal(await evaluate("document.querySelector('[data-session-id=old] small').textContent"), '1:20');
    assert.doesNotMatch(await evaluate("document.querySelector('[data-session-id=old]').textContent"), /Mixed audio/);
    assert.match(await evaluate("document.querySelector('[data-session-id=old] [data-history-action=open]').title"), /Mixed audio/);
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
    await click(historyBtn);
    await reply(entries.slice(1));
    await waitFor("document.querySelectorAll('[data-history-action=open]').length === 1");
    await click('[data-session-id=new] [data-history-action=discard]');
    await click('[data-history-action=confirm]');
    await reply([]);
    await waitFor("document.querySelector('#transcript-history').textContent.includes('No recordings yet.')");
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(popup + '.hidden'));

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
    await waitFor("document.querySelector('#transcript-panel').checkVisibility()");
    await evaluate("document.querySelector('[data-transcript-action=start]').click()");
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

test('narrow transcription panel collapses header actions into overflow without exceeding two header rows', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, settle, key, connection, sessionId } = await openEditor(t, '# Notes');
    await evaluate("document.querySelector('.toolbar > [data-command=transcribe]').click()");
    await waitFor("document.querySelector('#transcript-panel').checkVisibility()");
    await evaluate("document.querySelector('[data-transcript-action=start]').click()");
    await evaluate("document.querySelector('[data-record-source=both]').click()");
    const panel = "document.querySelector('#toc-container')";
    const overflowToggle = "document.querySelector('.transcript-overflow-toggle')";
    const overflowMenu = "document.querySelector('#transcript-overflow-menu')";
    await waitFor(`${panel}.offsetWidth === 300`);

    const checkLayout = () => evaluate(`(() => {
        const panelRect = document.querySelector('#toc-container').getBoundingClientRect();
        const headerRect = document.querySelector('.transcript-header').getBoundingClientRect();
        const titleRect = document.querySelector('#transcript-title').getBoundingClientRect();
        const actionsRect = document.querySelector('.transcript-actions').getBoundingClientRect();
        const overlaps = (a, b) =>
            a.left < b.right - 0.5 && a.right > b.left + 0.5 &&
            a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
        const visible = selector => [...document.querySelectorAll(selector)].filter(el => el.checkVisibility());

        // Header must never exceed 2 rows (title row + single action row).
        if (headerRect.height > 62) {
            return 'header exceeded 2 rows: height=' + headerRect.height;
        }
        if (titleRect.height > 24) {
            return 'title wrapped onto multiple lines: height=' + titleRect.height;
        }
        if (actionsRect.height > 32) {
            return 'actions wrapped onto multiple lines: height=' + actionsRect.height;
        }
        if (titleRect.left < panelRect.left - 0.5 || titleRect.right > panelRect.right + 0.5) {
            return 'title outside panel';
        }
        if (actionsRect.left < panelRect.left - 0.5 || actionsRect.right > panelRect.right + 0.5) {
            return 'actions outside panel';
        }
        if (overlaps(titleRect, actionsRect)) {
            return 'title overlaps actions';
        }

        const actionButtons = visible('.transcript-actions .transcript-button');
        if (actionButtons.length > 1) {
            const tops = actionButtons.map(b => b.getBoundingClientRect().top);
            if (Math.max(...tops) - Math.min(...tops) >= 1) {
                return 'action buttons split across rows';
            }
        }
        for (let i = 0; i < actionButtons.length; i++) {
            const r = actionButtons[i].getBoundingClientRect();
            if (r.left < panelRect.left - 0.5 || r.right > panelRect.right + 0.5) {
                return 'action button outside panel';
            }
            for (let j = i + 1; j < actionButtons.length; j++) {
                if (overlaps(r, actionButtons[j].getBoundingClientRect())) {
                    return 'action buttons overlap';
                }
            }
        }

        const buttons = visible('#transcript-panel .transcript-button');
        for (const btn of buttons) {
            const btnRect = btn.getBoundingClientRect();
            if (btnRect.left < panelRect.left - 0.5 || btnRect.right > panelRect.right + 0.5) {
                return 'button outside panel: ' + (btn.dataset.transcriptAction || 'overflow');
            }
            const label = btn.querySelector('span:not(.md-icon)');
            if (label) {
                const labelRect = label.getBoundingClientRect();
                if (labelRect.left < btnRect.left - 0.5 || labelRect.right > btnRect.right + 0.5) {
                    return 'label overflows button: ' + btn.dataset.transcriptAction;
                }
            }
        }

        const footerButtons = visible('#transcript-selection .transcript-button');
        for (let i = 0; i < footerButtons.length; i++) {
            for (let j = i + 1; j < footerButtons.length; j++) {
                if (overlaps(footerButtons[i].getBoundingClientRect(), footerButtons[j].getBoundingClientRect())) {
                    return 'footer buttons overlap';
                }
            }
        }

        const entries = document.querySelector('#transcript-entries');
        if (entries.checkVisibility() && entries.scrollWidth > entries.clientWidth + 1) {
            return 'entries horizontal overflow: ' + entries.scrollWidth + ' > ' + entries.clientWidth;
        }
        return null;
    })()`);

    const setWidth = async targetWidth => {
        const viewport = 400 + targetWidth;
        await connection.send('Emulation.setDeviceMetricsOverride',
            { width: viewport, height: 420, deviceScaleFactor: 1, mobile: false }, sessionId);
        await waitFor(`innerWidth === ${viewport} && ${panel}.offsetWidth === ${targetWidth}`);
        await settle();
    };

    const visibleHeaderActions = () => evaluate(`[...document.querySelectorAll('.transcript-actions .transcript-button')]
        .filter(b => b.checkVisibility())
        .map(b => b.dataset.transcriptAction || 'overflow')`);
    const overflowLabels = () => evaluate(`[...document.querySelectorAll('#transcript-overflow-menu button')]
        .filter(b => b.checkVisibility())
        .map(b => b.textContent.trim())`);

    await evaluate("window.postMessage({type:'transcriptionState',phase:'idle'},'*')");
    await waitFor("document.querySelector('[data-transcript-action=start]').checkVisibility()");
    for (const w of [104, 80, 52]) {
        await setWidth(w);
        assert.equal(await checkLayout(), null, `empty state at ${w}px`);
    }

    const entries = Array.from({ length: 20 }, (_, i) => ({
        source: i % 2 ? 'system' : 'mic',
        startMs: i * 8000,
        endMs: (i + 1) * 8000,
        final: i < 19,
        text: i % 2 ? 'こういう使い方して確認します' : 'Checking narrow layout'
    }));
    const session = { id: 'narrow', model: 'base', source: 'both', elapsedMs: 12000, completed: false, entries };

    for (const [phase, pauseLabel] of [['recording', 'Pause'], ['paused', 'Resume']]) {
        const hasDiscard = phase === 'paused';
        await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase, session })},'*')`);
        await waitFor(`document.querySelector('#transcript-panel').dataset.phase === ${JSON.stringify(phase)}`);
        await evaluate("document.querySelector('#transcript-entries').scrollTop = 10");
        await waitFor("!document.querySelector('[data-transcript-action=latest]').hidden");

        // 120px: 2 rows (title on row 1; transport controls left-aligned, trailing action right-aligned).
        await setWidth(120);
        assert.equal(await checkLayout(), null, `${phase} at 120px`);
        if (!hasDiscard) {
            assert.ok(await evaluate(`(() => {
                const panelRect = document.querySelector('#toc-container').getBoundingClientRect();
                const pause = document.querySelector('[data-transcript-action=pause]').getBoundingClientRect();
                const stop = document.querySelector('[data-transcript-action=stop]').getBoundingClientRect();
                const close = document.querySelector('[data-transcript-action=close]').getBoundingClientRect();
                return pause.left - panelRect.left <= 10 &&
                    stop.left - pause.right < 6 &&
                    panelRect.right - close.right <= 10 &&
                    close.left - stop.right > 15;
            })()`), `${phase} left-aligns transport controls and right-aligns close at 120px`);
        }

        // 104px: 2 rows (recording fits all 3 buttons; paused collapses discard & close into '...').
        await setWidth(104);
        await evaluate("if (!document.querySelector('[data-transcript-action=clear]').hidden) document.querySelector('[data-transcript-action=clear]').click()");
        assert.equal(await checkLayout(), null, `${phase} unselected at 104px`);
        assert.deepEqual(await visibleHeaderActions(), hasDiscard ? ['pause', 'stop', 'overflow'] : ['pause', 'stop', 'close']);
        assert.equal(await evaluate(`${overflowToggle}.hidden`), !hasDiscard);

        await evaluate("document.querySelector('[data-transcript-action=selectAll]').click()");
        assert.equal(await checkLayout(), null, `${phase} selected at 104px`);
        assert.ok(await evaluate(`(() => {
            const clear = document.querySelector('[data-transcript-action=clear]').getBoundingClientRect();
            const copy = document.querySelector('[data-transcript-action=copy]').getBoundingClientRect();
            return clear.bottom <= copy.top + 0.5;
        })()`));

        // 80px: still 2 rows; stop (and discard) & close collapse into '...' while pause stays visible.
        await setWidth(80);
        assert.equal(await checkLayout(), null, `${phase} at 80px`);
        assert.deepEqual(await visibleHeaderActions(), ['pause', 'overflow']);
        await evaluate(`${overflowToggle}.click()`);
        assert.ok(await evaluate(`${overflowMenu}.checkVisibility()`));
        assert.deepEqual(await overflowLabels(), hasDiscard
            ? ['Stop recording', 'Discard recording', 'Close transcription']
            : ['Stop recording', 'Close transcription']);
        assert.ok(await evaluate(`(() => {
            const m = ${overflowMenu}.getBoundingClientRect();
            return m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight;
        })()`));
        // Escape closes only the overflow menu, not the transcription panel.
        await key('Escape', 'Escape', 27);
        assert.equal(await evaluate(`${overflowMenu}.hidden`), true);
        assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');

        // 52px: still 2 rows; all actions collapse into '...'.
        await setWidth(52);
        assert.equal(await checkLayout(), null, `${phase} at 52px`);
        assert.deepEqual(await visibleHeaderActions(), ['overflow']);
        await evaluate(`${overflowToggle}.click()`);
        assert.deepEqual(await overflowLabels(), hasDiscard
            ? [pauseLabel, 'Stop recording', 'Discard recording', 'Close transcription']
            : [pauseLabel, 'Stop recording', 'Close transcription']);
        await key('Escape', 'Escape', 27);
    }

    // Invoking an action from the overflow menu dispatches it and closes the menu.
    await evaluate(`${overflowToggle}.click()`);
    await evaluate("document.querySelector('#transcript-overflow-menu [data-transcript-overflow-action=stop]').click()");
    assert.equal(await evaluate(`${overflowMenu}.hidden`), true);
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'stop');

    // Widening back restores single-row layout with pause/stop adjacent to title and discard/close on the right.
    await setWidth(300);
    assert.equal(await checkLayout(), null);
    assert.deepEqual(await visibleHeaderActions(), ['pause', 'stop', 'discard', 'close']);
    assert.ok(await evaluate(`(() => {
        const panelRect = document.querySelector('#toc-container').getBoundingClientRect();
        const t = document.querySelector('#transcript-title').getBoundingClientRect();
        const pause = document.querySelector('[data-transcript-action=pause]').getBoundingClientRect();
        const stop = document.querySelector('[data-transcript-action=stop]').getBoundingClientRect();
        const discard = document.querySelector('[data-transcript-action=discard]').getBoundingClientRect();
        const close = document.querySelector('[data-transcript-action=close]').getBoundingClientRect();
        return Math.abs((t.top + t.height / 2) - (pause.top + pause.height / 2)) < 1 &&
            pause.left - t.right < 12 &&
            stop.left - pause.right < 6 &&
            discard.left - stop.right > 50 &&
            close.left - discard.right < 6 &&
            panelRect.right - close.right <= 10;
    })()`));
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('recording input remains reachable with the narrow or hidden toolbar', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, connection, sessionId, key } = await openEditor(t, 'Notes.');
    await connection.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 420, deviceScaleFactor: 1, mobile: false }, sessionId);
    const overflow = "document.querySelector('.toolbar-overflow-toggle')";
    const mic = "document.querySelector('.toolbar > [data-command=transcribe]')";
    const popup = "document.querySelector('#transcript-popup')";
    await waitFor(mic + '.hidden');
    await evaluate(overflow + '.click()');
    await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').click()");
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    assert.equal(await evaluate("document.querySelector('#toc-container').offsetWidth"), 216);
    await evaluate("document.querySelector('[data-transcript-action=start]').click()");
    await waitFor('!' + popup + '.hidden');
    assert.ok(await evaluate(`(() => {const p=${popup}.getBoundingClientRect(); return p.right<=innerWidth && p.left>=0 && p.bottom<=innerHeight})()`));
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(popup + '.hidden'));
    await evaluate("document.querySelector('[data-transcript-action=close]').click()");
    await waitFor("document.body.dataset.transcriptVisible === 'false'");
    const { toolbarItemDefaults } = require('../../out/editor/ToolbarItems');
    const allHiddenToolbarItems = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'settings', settings: { toolbarItems: allHiddenToolbarItems } })}, '*')`);
    await waitFor("!document.querySelector('.toolbar').checkVisibility()");
    await evaluate("window.postMessage({type:'openTranscription'},'*')");
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    await evaluate("document.querySelector('[data-transcript-action=start]').click()");
    await evaluate("document.querySelector('[data-record-source=system]').click()");
    assert.deepEqual(await evaluate("hostMessages.filter(m=>m.action==='start').map(m=>m.source)"), ['system']);
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    assert.equal(await evaluate("document.querySelector('#toc-container').offsetWidth"), 216);
    await evaluate("window.postMessage({type:'transcriptionState',phase:'preparing'},'*')");
    const sidebarStatus = "document.querySelector('#transcript-status')";
    const sidebarClock = "document.querySelector('#transcript-clock')";
    await waitFor(sidebarStatus + ".textContent === 'Preparing'");
    assert.ok(await evaluate(sidebarStatus + '.checkVisibility()'));
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'settings', settings: { toolbarItems: toolbarItemDefaults } })}, '*')`);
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

    // Disabling transcribe in toolbar.items hides the microphone button and overflow item while idle,
    // but still surfaces the live recording indicator if recording starts via command palette.
    await connection.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false }, sessionId);
    await waitFor('!' + mic + '.hidden');
    await evaluate("window.postMessage({type:'settings',settings:{toolbarItems:{transcribe:'hidden'}}},'*')");
    await waitFor(mic + '.hidden');
    assert.equal(await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').hidden"), true);
    await evaluate("window.postMessage({type:'transcriptionState',phase:'recording',session:{id:'live2',elapsedMs:1000,entries:[]}},'*')");
    await waitFor('!' + mic + '.hidden');
    await evaluate("window.postMessage({type:'transcriptionState',phase:'idle'},'*')");
    await waitFor(mic + '.hidden');
    await evaluate("window.postMessage({type:'settings',settings:{toolbarItems:{transcribe:'menu'}}},'*')");
    await waitFor(mic + '.hidden');
    assert.equal(await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').hidden"), false);
    // Active recording surfaces the microphone indicator even when in menu/hidden in toolbar settings, then returns it when idle.
    await evaluate("window.postMessage({type:'transcriptionState',phase:'recording',session:{id:'hidden-mic',elapsedMs:1000,entries:[]}},'*')");
    await waitFor(mic + '.checkVisibility()');
    await evaluate("window.postMessage({type:'transcriptionState',phase:'idle'},'*')");
    await waitFor(mic + '.hidden');
    assert.equal(await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').hidden"), false);
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('history menu groups current-document and project recordings with document labels', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, key } = await openEditor(t, 'Notes');
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const mic = '.toolbar > [data-command=transcribe]';
    const historyBtn = '[data-transcript-action=history]';
    const reply = async items => {
        const id = await evaluate("hostMessages.filter(m => m.requestId).at(-1).requestId");
        await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionHistory', requestId: id, items })}, '*')`);
    };

    const now = Date.now();
    // Open the panel and mark proj-1 as currently open so History highlights it.
    await click(mic);
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    await evaluate(`window.postMessage(${JSON.stringify({
        type: 'transcriptionState',
        phase: 'idle',
        session: { id: 'proj-1', source: 'both', completed: true, entries: [{ source: 'mic', startMs: 0, endMs: 2000, final: true, text: 'Active' }] },
    })}, '*')`);

    await click(historyBtn);
    await reply([
        { id: 'doc-1', scope: 'document', documentLabel: 'notes.md', preview: 'Current meeting', duration: '0:42', source: 'Mic', model: 'base', created: now },
        { id: 'proj-1', scope: 'project', documentLabel: 'docs/other.md', preview: 'Other meeting', duration: '1:15', source: 'Mic + System', model: 'small', created: now - 86400000 },
    ]);
    await waitFor("document.querySelectorAll('.transcript-history-section').length === 2");
    assert.equal(await evaluate("document.querySelector('#transcript-history-filter').hidden"), true, 'Filter input stays hidden for short lists');
    assert.deepEqual(
        await evaluate("[...document.querySelectorAll('.transcript-history-section')].map(el => el.textContent)"),
        ['This document', 'Project']
    );
    assert.equal(await evaluate("document.querySelector('[data-session-id=doc-1] .transcript-history-doc')"), null);
    assert.equal(await evaluate("document.querySelector('[data-session-id=proj-1] .transcript-history-doc-name').textContent"), 'other.md');
    assert.equal(await evaluate("document.querySelector('[data-session-id=proj-1] .transcript-history-doc-folder').textContent"), 'docs');
    assert.match(await evaluate("document.querySelector('[data-session-id=doc-1] .transcript-history-date').textContent"), /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
    assert.match(await evaluate("document.querySelector('[data-session-id=proj-1] .transcript-history-date').textContent"), /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
    assert.equal(await evaluate("document.querySelector('[data-session-id=doc-1] .transcript-history-meta').textContent"), '0:42');
    assert.equal(await evaluate("document.querySelector('[data-session-id=proj-1] .transcript-history-meta').textContent"), '1:15');
    assert.doesNotMatch(await evaluate("document.querySelector('[data-session-id=doc-1]').textContent"), /\b(Mic|System|base)\b/);
    assert.doesNotMatch(await evaluate("document.querySelector('[data-session-id=proj-1]').textContent"), /\b(Mic|System|small)\b/);
    assert.match(await evaluate("document.querySelector('[data-session-id=proj-1] [data-history-action=open]').title"), /Mic \+ System · Model: small/);
    assert.equal(await evaluate("document.querySelector('[data-session-id=proj-1]').classList.contains('is-current')"), true);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-session-id=proj-1]')).boxShadow"), 'none');
    assert.equal(await evaluate("document.querySelector('[data-session-id=proj-1] [data-history-action=open]').getAttribute('aria-current')"), 'true');
    assert.ok(await evaluate(`(() => {
        const docDate = document.querySelector('[data-session-id=doc-1] .transcript-history-date').getBoundingClientRect();
        const projDate = document.querySelector('[data-session-id=proj-1] .transcript-history-date').getBoundingClientRect();
        const docMeta = document.querySelector('[data-session-id=doc-1] .transcript-history-meta').getBoundingClientRect();
        const projMeta = document.querySelector('[data-session-id=proj-1] .transcript-history-meta').getBoundingClientRect();
        const docPrev = document.querySelector('[data-session-id=doc-1] .transcript-history-preview').getBoundingClientRect();
        const projPrev = document.querySelector('[data-session-id=proj-1] .transcript-history-preview').getBoundingClientRect();
        return Math.abs(docDate.left - projDate.left) < 1 &&
            Math.abs(docMeta.right - projMeta.right) < 1 &&
            Math.abs(docPrev.left - projPrev.left) < 1;
    })()`), 'This document and Project rows align dates, durations, and previews on the same columns');

    // Keyboard navigation starts on the active session, moves directly between rows with ArrowUp/Down,
    // and reaches the row's discard action with ArrowRight.
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'proj-1');
    await key('ArrowUp', 'ArrowUp', 38);
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'doc-1');
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'open');
    await key('ArrowRight', 'ArrowRight', 39);
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'discard');
    await key('ArrowLeft', 'ArrowLeft', 37);
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'open');
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'proj-1');

    // Discard confirmation for a project recording identifies its source document.
    await click('[data-session-id=proj-1] [data-history-action=discard]');
    assert.match(await evaluate("document.querySelector('[data-session-id=proj-1] .transcript-discard-prompt').textContent"), /\(docs\/other\.md\)\?/);
    await click('[data-history-action=cancel]');
    await key('Escape', 'Escape', 27);

    // Long history shows the filter input, caps popup height, scrolls the list, and filters by document or speech.
    const many = Array.from({ length: 12 }, (_, i) => ({
        id: `rec-${i}`,
        scope: i < 6 ? 'document' : 'project',
        documentLabel: i < 6 ? 'notes.md' : `docs/very-long-folder-name/meeting-${i}.md`,
        preview: i === 9 ? 'Quarterly roadmap discussion' : `Recording preview line ${i}`,
        duration: `0:${String(10 + i).padStart(2, '0')}`,
        source: 'Mic + System',
        model: 'base',
        created: now - i * 60000,
    }));
    await click(historyBtn);
    await reply(many);
    await waitFor("document.querySelectorAll('.transcript-history-row').length === 12");
    assert.equal(await evaluate("document.querySelector('#transcript-history-filter').checkVisibility()"), true);
    assert.ok(await evaluate(`(() => {
        const popup = document.querySelector('#transcript-popup');
        const list = document.querySelector('#transcript-history');
        const date = document.querySelector('[data-session-id=rec-6] .transcript-history-date');
        const name = document.querySelector('[data-session-id=rec-6] .transcript-history-doc-name');
        return popup.clientHeight <= 362 &&
            list.scrollHeight > list.clientHeight &&
            date.scrollWidth <= date.clientWidth + 1 &&
            name.scrollWidth <= name.clientWidth + 1;
    })()`), 'Long history scrolls the list beneath the sticky filter while keeping filename and date untruncated');

    await evaluate(`(() => {
        const input = document.querySelector('#transcript-history-search');
        input.focus();
        input.value = 'roadmap';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor("document.querySelectorAll('.transcript-history-row').length === 1");
    assert.equal(await evaluate("document.querySelector('.transcript-history-row').dataset.sessionId"), 'rec-9');
    assert.equal(await evaluate("document.querySelector('#transcript-history-filter-clear').hidden"), false);
    // First Escape clears the active filter query without closing the history popup.
    await key('Escape', 'Escape', 27);
    await waitFor("document.querySelectorAll('.transcript-history-row').length === 12");
    await key('Escape', 'Escape', 27);

    // Switching manulDown.dateFormat updates history date display, tooltips, and filter matching live.
    const fixedTime = new Date(2026, 0, 5, 9, 8, 7).getTime();
    await click(historyBtn);
    await reply([
        { id: 'fmt-1', scope: 'document', documentLabel: 'notes.md', preview: 'Format test', duration: '0:15', source: 'Mic', model: 'base', created: fixedTime },
    ]);
    await waitFor("document.querySelector('[data-session-id=fmt-1] .transcript-history-date')?.textContent === '2026/01/05 09:08'");
    await evaluate("window.postMessage({ type: 'settings', settings: { dateFormat: 'DDMMYYYY' } }, '*')");
    await waitFor("document.querySelector('[data-session-id=fmt-1] .transcript-history-date')?.textContent === '05/01/2026 09:08'");
    assert.match(await evaluate("document.querySelector('[data-session-id=fmt-1] [data-history-action=open]').title"), /05\/01\/2026 09:08/);
    await evaluate("window.postMessage({ type: 'settings', settings: { dateFormat: 'MMDDYYYY' } }, '*')");
    await waitFor("document.querySelector('[data-session-id=fmt-1] .transcript-history-date')?.textContent === '01/05/2026 09:08'");
    await key('Escape', 'Escape', 27);
    await evaluate("window.postMessage({ type: 'settings', settings: { dateFormat: 'YYYYMMDD' } }, '*')");

    // Project recordings remain accessible even when the current document has no recordings of its own.
    await click(historyBtn);
    await reply([
        { id: 'proj-only', scope: 'project', documentLabel: 'docs/standup.md', preview: 'Standup', duration: '0:20', source: 'Mic', model: 'tiny', created: now },
    ]);
    await waitFor("document.querySelectorAll('.transcript-history-section').length === 1");
    assert.equal(await evaluate("document.querySelector('.transcript-history-section').textContent"), 'Project');
    await click('[data-session-id=proj-only] [data-history-action=open]');
    assert.equal(await evaluate("hostMessages.at(-1).id"), 'proj-only');
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'open');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('keyboard workflows support /record, panel toggle shortcut, recording commands, and editor focus return', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, select, key, connection, sessionId } = await openEditor(t, 'Meeting notes');
    const popup = "document.querySelector('#transcript-popup')";
    const pressEnter = async () => {
        await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, sessionId);
        await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
    };

    // Focus command (Cmd+Alt+R / Ctrl+Alt+R) opens the panel when closed (without focusing the title heading),
    // toggles focus between the panel and editor while keeping the panel open (restoring the editor caret),
    // and Escape closes the panel.
    await select("[document.querySelector('#editor p').firstChild, 7]");
    await evaluate("window.postMessage({ type: 'openTranscription' }, '*')");
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    assert.equal(await evaluate('document.activeElement.id'), 'transcript-panel');
    // Even if DOM selection is cleared while interacting with the side panel (or focus blurred to body),
    // returning to the editor restores the original caret position.
    await evaluate("document.activeElement.blur(); window.getSelection().removeAllRanges()");
    await evaluate("window.postMessage({ type: 'openTranscription' }, '*')");
    await waitFor("document.activeElement.id === 'editor'");
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true', 'Panel stays open when returning focus to the editor');
    assert.equal(await evaluate("window.getSelection().rangeCount"), 1, 'Editor caret is restored when returning from the side panel');
    assert.equal(await evaluate("document.getElementById('editor').contains(window.getSelection().anchorNode)"), true);
    assert.equal(await evaluate("window.getSelection().anchorOffset"), 7);
    await evaluate("window.postMessage({ type: 'openTranscription' }, '*')");
    await waitFor("document.activeElement.id === 'transcript-panel'");
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    await key('Escape', 'Escape', 27);
    await waitFor("document.body.dataset.transcriptVisible === 'false'");
    assert.equal(await evaluate('document.activeElement.id'), 'editor');
    assert.equal(await evaluate("window.getSelection().rangeCount"), 1);

    // Insert Command Menu (Ctrl+/ or Alt+/) finds /record, preserves body text, opens panel + source picker,
    // and returns focus to the editor as soon as recording starts.
    await evaluate("window.postMessage({ type: 'openInsertMenu' }, '*')");
    await waitFor("document.querySelector('.insert-command-search')?.checkVisibility()");
    await evaluate(`(() => {
        const search = document.querySelector('.insert-command-search');
        search.value = 'rec';
        search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor("document.querySelector('.insert-command-list .slash-command-name')?.textContent === '/record'");
    await key('Enter', 'Enter', 13);
    await waitFor("document.body.dataset.transcriptVisible === 'true' && !" + popup + ".hidden");
    assert.equal(await evaluate(popup + '.dataset.view'), 'sources');
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'mic');
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'system');
    await pressEnter();
    await waitFor(popup + '.hidden');
    assert.equal(await evaluate("hostMessages.filter(m => m.type === 'transcription').at(-1).action"), 'start');
    assert.equal(await evaluate("hostMessages.filter(m => m.type === 'transcription').at(-1).source"), 'system');
    assert.equal(await evaluate('document.activeElement.id'), 'editor', 'Starting a recording returns focus to the editor');
    assert.equal(await evaluate("document.querySelector('#editor p').textContent"), 'Meeting notes');

    // Typing /record directly in the editor removes the slash text and opens the recording source picker.
    await evaluate("document.querySelector('[data-transcript-action=close]').click()");
    await waitFor("document.body.dataset.transcriptVisible === 'false'");
    await select("[document.querySelector('#editor p').firstChild, 13]");
    await connection.send('Input.insertText', { text: ' /record' }, sessionId);
    await waitFor("document.querySelector('.slash-command-menu .slash-command-name')?.textContent === '/record'");
    await key('Enter', 'Enter', 13);
    await waitFor("document.body.dataset.transcriptVisible === 'true' && !" + popup + ".hidden");
    assert.equal(await evaluate(popup + '.dataset.view'), 'sources');
    assert.equal(await evaluate("document.querySelector('#editor p').textContent.trim()"), 'Meeting notes');
    await key('Escape', 'Escape', 27);
    await waitFor(popup + '.hidden');

    // Recording commands control pause/resume and stop without leaving the editor.
    const lastTranscription = "hostMessages.filter(m => m.type === 'transcription').at(-1)";
    const live = { id: 'kb-live', source: 'system', model: 'base', elapsedMs: 3000, completed: false, entries: [] };
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'recording', session: live })}, '*')`);
    await waitFor("document.querySelector('#transcript-panel').dataset.phase === 'recording'");
    await evaluate("window.postMessage({ type: 'transcriptionCommand', command: 'togglePause' }, '*')");
    assert.equal(await evaluate(`${lastTranscription}.action`), 'pause');
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'paused', session: live })}, '*')`);
    await waitFor("document.querySelector('#transcript-panel').dataset.phase === 'paused'");
    await evaluate("window.postMessage({ type: 'transcriptionCommand', command: 'togglePause' }, '*')");
    assert.equal(await evaluate(`${lastTranscription}.action`), 'resume');
    await evaluate("window.postMessage({ type: 'transcriptionCommand', command: 'stop' }, '*')");
    assert.equal(await evaluate(`${lastTranscription}.action`), 'stop');

    // History command opens the panel and focuses the history popup directly.
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'idle' })}, '*')`);
    await evaluate("window.postMessage({ type: 'transcriptionCommand', command: 'history' }, '*')");
    await waitFor('!' + popup + '.hidden && ' + popup + ".dataset.view === 'history'");
    assert.equal(await evaluate(`${lastTranscription}.action`), 'history');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('panel shortcuts, Ctrl+N/P navigation, and transcript list keyboard copy work without leaving the keyboard', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, key, connection, sessionId } = await openEditor(t, 'Keyboard notes', { platform: 'MacIntel' });
    const popup = "document.querySelector('#transcript-popup')";
    const lastTranscription = "hostMessages.filter(m => m.type === 'transcription').at(-1)";
    const ctrl = (char, code, vk) => key(char, code, vk, 2); // CDP Ctrl modifier = 2
    const cmd = (char, code, vk) => key(char, code, vk, 4); // CDP Meta modifier = 4
    const replyHistory = async items => {
        const id = await evaluate("hostMessages.filter(m => m.requestId).at(-1).requestId");
        await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionHistory', requestId: id, items })}, '*')`);
    };

    // Open panel via toggle command; on an empty panel Ctrl+N/P move between header (Transcription title) and Start recording.
    await evaluate("window.postMessage({ type: 'openTranscription' }, '*')");
    await waitFor("document.body.dataset.transcriptVisible === 'true'");
    assert.equal(await evaluate('document.activeElement.id'), 'transcript-panel');
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'start');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.dataset.sidePanelSwitcher === 'transcription'");
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'close');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelSwitcher"), 'transcription');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.transcriptAction === 'history'");
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'start');
    await evaluate("document.getElementById('transcript-panel').focus()");

    await key('r', 'KeyR', 82);
    await waitFor('!' + popup + '.hidden && ' + popup + ".dataset.view === 'sources'");
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'mic');
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'system');
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'both');
    // Simulate VS Code delivering host cursorMove 'up' alongside Ctrl+P keydown; must move only once.
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await ctrl('p', 'KeyP', 80);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'system');
    await key('Escape', 'Escape', 27);
    await waitFor(popup + '.hidden');

    // Single-key 'h' opens history; Ctrl+N/P navigate between search filter and history rows.
    await evaluate("document.getElementById('transcript-panel').focus()");
    await key('h', 'KeyH', 72);
    await waitFor('!' + popup + '.hidden && ' + popup + ".dataset.view === 'history'");
    const now = Date.now();
    await replyHistory(Array.from({ length: 7 }, (_, i) => ({
        id: `h-${i}`,
        scope: 'document',
        documentLabel: 'notes.md',
        preview: `Line ${i}`,
        duration: '0:10',
        source: 'Mic',
        model: 'base',
        created: now - i * 1000,
    })));
    await waitFor("document.querySelectorAll('.transcript-history-row').length === 7");
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'h-0');
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'h-1');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.closest('[data-session-id]')?.dataset.sessionId === 'h-0'");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.id === 'transcript-history-search'");
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'h-0');
    // Ctrl+F (including VS Code host cursorMove 'right') moves to the row's trash icon,
    // and ArrowDown/Up or Ctrl+N/P stay in the trash column across adjacent history rows.
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.historyAction === 'discard'");
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'h-0');
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'discard');
    assert.equal(await evaluate("document.activeElement.closest('[data-session-id]')?.dataset.sessionId"), 'h-1');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.closest('[data-session-id]')?.dataset.sessionId === 'h-0'");
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'discard');
    await ctrl('b', 'KeyB', 66);
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'open');
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'discard');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.historyAction"), 'open');
    await key('Escape', 'Escape', 27);
    await waitFor(popup + '.hidden');

    // During recording, 'p' and Space (on title) pause/resume, 's' stops, and entries support Ctrl+N/P, Space selection, Cmd+C and Cmd+A.
    const entries = [
        { source: 'mic', startMs: 0, endMs: 4000, final: true, text: 'First point' },
        { source: 'mic', startMs: 4000, endMs: 8000, final: true, text: 'Second point' },
        { source: 'mic', startMs: 8000, endMs: 12000, final: true, text: 'Third point' },
    ];
    const live = { id: 'panel-kb', source: 'mic', model: 'base', elapsedMs: 12000, completed: false, entries };
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'recording', session: live })}, '*')`);
    await waitFor("document.querySelectorAll('.transcript-entry').length === 3");
    // Moving focus from the editor to a populated panel lands directly on the first entry (never on the title heading),
    // and moving back restores the editor caret.
    await evaluate("(() => { const p = document.querySelector('#editor p'); const r = document.createRange(); r.setStart(p.firstChild, 4); r.collapse(true); document.getElementById('editor').focus(); getSelection().removeAllRanges(); getSelection().addRange(r); })()");
    await evaluate("window.postMessage({ type: 'openTranscription' }, '*')");
    await waitFor("document.activeElement === document.querySelectorAll('.transcript-entry input')[0]");
    await evaluate("window.postMessage({ type: 'openTranscription' }, '*')");
    await waitFor("document.activeElement.id === 'editor'");
    assert.equal(await evaluate("window.getSelection().anchorOffset"), 4);

    // Space on the panel container (not on a checkbox) pauses/resumes; 'p' also pauses/resumes.
    await evaluate("document.getElementById('transcript-panel').focus()");

    await key(' ', 'Space', 32);
    assert.equal(await evaluate(`${lastTranscription}.action`), 'pause');
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'paused', session: live })}, '*')`);
    await waitFor("document.querySelector('#transcript-panel').dataset.phase === 'paused'");
    await key('p', 'KeyP', 80);
    assert.equal(await evaluate(`${lastTranscription}.action`), 'resume');
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'recording', session: live })}, '*')`);
    await waitFor("document.querySelector('#transcript-panel').dataset.phase === 'recording'");

    // ArrowDown / Ctrl+N enters the transcript list; Space checks an entry without pausing; Cmd+C copies selected speech.
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement === document.querySelectorAll('.transcript-entry input')[0]"), true);
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement === document.querySelectorAll('.transcript-entry input')[1]"), true);
    const pauseCountBeforeSpace = await evaluate("hostMessages.filter(m => m.type === 'transcription' && m.action === 'pause').length");
    await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' }, sessionId);
    await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, sessionId);
    assert.equal(await evaluate("document.querySelectorAll('.transcript-entry input')[1].checked"), true);
    assert.equal(await evaluate("hostMessages.filter(m => m.type === 'transcription' && m.action === 'pause').length"), pauseCountBeforeSpace);
    await cmd('c', 'KeyC', 67);
    assert.equal(await evaluate("hostMessages.at(-1).type"), 'writeClipboard');
    assert.equal(await evaluate("hostMessages.at(-1).text"), '[0:04] Mic: Second point');

    // Ctrl+P moves back up in the list; Cmd+A selects all entries; 's' stops recording.
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement === document.querySelectorAll('.transcript-entry input')[0]");
    await cmd('a', 'KeyA', 65);
    assert.equal(await evaluate("document.querySelectorAll('.transcript-entry input:checked').length"), 3);
    await cmd('c', 'KeyC', 67);
    assert.equal(await evaluate("hostMessages.at(-1).type"), 'writeClipboard');
    assert.equal(await evaluate("hostMessages.at(-1).text"), '[0:00] Mic: First point\n\n[0:04] Mic: Second point\n\n[0:08] Mic: Third point');
    await key('s', 'KeyS', 83);
    assert.equal(await evaluate(`${lastTranscription}.action`), 'stop');

    // In idle state with speech, Ctrl+P from row 0 moves to the Transcription switcher trigger;
    // Ctrl+F/B and Ctrl+A/E navigate header buttons, and 'd' opens the discard confirmation popup.
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'idle', session: { ...live, completed: true }, autoSave: true })}, '*')`);
    await waitFor("document.querySelector('[data-transcript-action=discard]').checkVisibility()");
    await evaluate("document.querySelectorAll('.transcript-entry input')[0].focus()");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement.dataset.sidePanelSwitcher === 'transcription'");
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'close');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.sidePanelSwitcher"), 'transcription');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.transcriptAction === 'record'");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.transcriptAction === 'discard'");
    await ctrl('b', 'KeyB', 66);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'record');
    await ctrl('n', 'KeyN', 78);
    assert.equal(await evaluate("document.activeElement === document.querySelectorAll('.transcript-entry input')[0]"), true);
    await key('d', 'KeyD', 68);
    await waitFor('!' + popup + '.hidden && ' + popup + ".dataset.view === 'discard'");
    assert.equal(await evaluate("document.activeElement.dataset.discardAction"), 'cancel');
    assert.ok(await evaluate(`(() => {
        const msg = document.querySelector('.transcript-discard-message').getBoundingClientRect();
        const cancel = document.querySelector('[data-discard-action=cancel]').getBoundingClientRect();
        return Math.abs(cancel.left - msg.left) < 1;
    })()`), 'Discard popup buttons align to the left with the prompt');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.discardAction === 'confirm'");
    await ctrl('b', 'KeyB', 66);
    assert.equal(await evaluate("document.activeElement.dataset.discardAction"), 'cancel');
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.discardAction"), 'confirm');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.discardAction"), 'cancel');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.discardAction"), 'cancel', 'Ctrl+A stays on leftmost button without wrapping');
    // Confirming discard keeps focus in the panel (even after the session clears) rather than dropping to body.
    await evaluate("document.querySelector('[data-discard-action=confirm]').click()");
    await waitFor(popup + '.hidden');
    assert.equal(await evaluate("document.getElementById('transcript-panel').contains(document.activeElement)"), true);
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'idle' })}, '*')`);
    await waitFor("document.querySelector('[data-transcript-action=start]').checkVisibility()");
    assert.equal(await evaluate('document.activeElement.id'), 'transcript-panel');

    // Footer buttons (Clear / Copy) support horizontal navigation (including Ctrl+A/E) and Ctrl+P back to the last entry,
    // and switching sessions while focused in the panel lands cleanly on the new session's first entry.
    await evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase: 'idle', session: { ...live, id: 'next-session', completed: true }, autoSave: true })}, '*')`);
    await waitFor("document.activeElement === document.querySelectorAll('.transcript-entry input')[0]");
    await cmd('a', 'KeyA', 65);
    await evaluate("document.querySelector('[data-transcript-action=clear]').focus()");
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'right' }, '*')");
    await waitFor("document.activeElement.dataset.transcriptAction === 'copy'");
    await ctrl('b', 'KeyB', 66);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'clear');
    await ctrl('e', 'KeyE', 69);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'copy');
    await ctrl('a', 'KeyA', 65);
    assert.equal(await evaluate("document.activeElement.dataset.transcriptAction"), 'clear');
    await evaluate("window.postMessage({ type: 'cursorMove', direction: 'up' }, '*')");
    await waitFor("document.activeElement === document.querySelectorAll('.transcript-entry input')[2]");
    assert.deepEqual(await evaluate('editorErrors'), []);
});
