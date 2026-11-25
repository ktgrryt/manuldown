const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

test('transcription keeps its own panel width, preserves editing and inserts one undoable change', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, select, settle, key } = await openEditor(t, '# Notes\n\nBefore after');
    const width = "document.querySelector('#toc-container').offsetWidth";
    const mic = "document.querySelector('.toolbar > [data-command=transcribe]')";
    const clock = mic + ".querySelector('[role=timer]')";
    const label = mic + ".querySelector('[role=status]')";
    const sidebarStatus = "document.querySelector('#transcript-status')";
    const button = action => `document.querySelector('[data-transcript-action="${action}"]')`;
    await waitFor("document.body.dataset.tocVisible === 'true'");
    const original = await evaluate(width);
    assert.equal(original, 150);
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    await select("[document.querySelector('#editor p').firstChild, 6]");
    await evaluate(mic + '.click()');
    const source = "document.querySelector('[data-record-source=both]')";
    assert.ok(await evaluate(source + '.checkVisibility()'));
    assert.ok(await evaluate("document.querySelector('#transcript-panel').checkVisibility()"));
    assert.equal(await evaluate("document.querySelector('#toc-content').hidden"), true);
    assert.equal(await evaluate("document.activeElement.dataset.recordSource"), 'mic');
    assert.equal(await evaluate("document.querySelector('#transcript-title').textContent"), 'Transcription');
    assert.doesNotMatch(await evaluate("document.querySelector('#transcript-popup').textContent"), /download/i);
    assert.equal(await evaluate("hostMessages.some(m => m.action === 'start')"), false);
    await evaluate(source + '.click()');
    assert.deepEqual(await evaluate("hostMessages.filter(m => m.action === 'start').map(m => m.source)"), ['both']);
    assert.equal(await evaluate(button('insert') + '.checkVisibility()'), false);
    const session = { id: 'example', model: 'base', source: 'both', elapsedMs: 8000, completed: false,
        entries: [{ source: 'mic', startMs: 0, endMs: 4000, final: true, text: '<keep> ' },
            { source: 'system', startMs: 4000, endMs: 8000, final: false, text: 'draft' }] };
    const state = (phase, session) => evaluate(`window.postMessage(${JSON.stringify({ type: 'transcriptionState', phase, session })},'*')`);
    const expectToolbarStatus = async text => {
        await waitFor(label + '.textContent === ' + JSON.stringify(text));
        assert.ok(await evaluate(label + '.checkVisibility()'));
        assert.equal(await evaluate(sidebarStatus + '.checkVisibility()'), false);
    };
    for (const [phase, text, stopTitle] of [
        ['preparing', 'Preparing', 'Cancel setup'],
        ['starting', 'Opening input', 'Stop recording'],
    ]) {
        await state(phase, session);
        await expectToolbarStatus(text);
        assert.equal(await evaluate(clock + '.checkVisibility()'), false);
        assert.equal(await evaluate(button('stop') + '.title'), stopTitle);
        assert.ok(await evaluate(button('stop') + ".closest('#transcript-panel') && " + button('stop') + '.checkVisibility()'));
    }
    await state('recording', session);
    await waitFor("document.querySelectorAll('.transcript-entry').length === 2");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.transcript-source')].filter(label => label.checkVisibility()).map(label => label.textContent)"),
        ['Mic', 'System']);
    assert.equal(await evaluate(width), 300);
    await expectToolbarStatus('Recording');
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(clock + '.innerText'), '0:08');
    await evaluate("document.querySelector('#toc-resizer').dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', bubbles: true}))");
    assert.equal(await evaluate(width), 312);
    assert.equal(await evaluate("hostMessages.some(m => m.type === 'tocPanelWidthChanged')"), false);
    assert.equal(await evaluate("document.querySelector('#editor p').textContent"), 'Before after');
    assert.equal(await evaluate(button('insert') + '.textContent'), 'Insert all');
    assert.equal(await evaluate(button('copy') + '.checkVisibility()'), false);
    assert.equal(await evaluate(button('history') + '.checkVisibility()'), false);
    assert.equal(await evaluate(mic + '.title'), 'Pause recording');
    await evaluate(label + '.click()');
    assert.equal(await evaluate('hostMessages.at(-1).action'), 'pause');
    await state('pausing', session);
    await expectToolbarStatus('Pausing');
    assert.ok(await evaluate(button('pause') + '.disabled'));
    const pauseRequests = "hostMessages.filter(m => m.type === 'transcription' && m.action === 'pause').length";
    await evaluate(mic + '.click()');
    assert.equal(await evaluate(pauseRequests), 1);
    await state('paused', session);
    await waitFor(button('pause') + ".title === 'Resume'");
    assert.equal(await evaluate(label + '.innerText'), 'Paused');
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(mic + '.title'), 'Resume recording');
    await evaluate(mic + '.focus()');
    await key(' ', 'Space', 32);
    assert.equal(await evaluate('hostMessages.at(-1).action'), 'resume');
    assert.ok(await evaluate("document.querySelector('#transcript-popup').hidden"));
    const row = "document.querySelector('.transcript-entry')";
    const background = `getComputedStyle(${row}).backgroundColor`;
    const unselected = await evaluate(background);
    await evaluate(row + ".querySelector('.transcript-text').click()");
    assert.equal(await evaluate(button('insert') + '.textContent'), 'Insert selected (1)');
    assert.notEqual(await evaluate(background), unselected);
    await evaluate(button('copy') + '.click()');
    assert.deepEqual(await evaluate('hostMessages.at(-1)'), { type: 'writeClipboard', text: '[0:00] Mic: <keep> ' });
    session.entries[1].text = 'updated draft';
    await state('recording', session);
    await waitFor("document.querySelector('.transcript-entry.partial .transcript-text').textContent === 'updated draft'");
    assert.ok(await evaluate("document.querySelector('.transcript-entry input').checked"));
    await evaluate(button('close') + '.click()');
    assert.equal(await evaluate(width), original);
    assert.equal(await evaluate(button('pause') + '.checkVisibility()'), false);
    await evaluate("window.postMessage({type:'transcriptionTime',elapsedMs:45000},'*')");
    await waitFor(clock + ".innerText === '0:45'");
    assert.ok(await evaluate(clock + '.checkVisibility()'));
    assert.equal(await evaluate(label + '.innerText'), 'Recording');
    assert.equal(await evaluate("hostMessages.filter(m=>m.type==='transcription' && m.action==='stop').length"), 0);
    await evaluate(mic + '.click()');
    assert.equal(await evaluate(pauseRequests), 2);
    assert.equal(await evaluate(width), 312);
    await evaluate(button('insert') + '.click()');
    await settle();
    assert.match(await evaluate("document.querySelector('#editor p').textContent"), /Before\[0:00\] Mic: <keep>  after/);
    await evaluate("window.postMessage({type:'historyCommand',direction:'undo'},'*')");
    await waitFor("document.querySelector('#editor p').textContent === 'Before after'");
    await evaluate("window.postMessage({type:'historyCommand',direction:'redo'},'*')");
    await waitFor("document.querySelector('#editor p').textContent.includes('[0:00] Mic: <keep>')");
    await state('stopping', session);
    await expectToolbarStatus('Finishing');
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    await state('idle', { ...session, completed: true });
    await waitFor(button('history') + '.checkVisibility()');
    assert.equal(await evaluate(button('stop') + '.checkVisibility()'), false);
    assert.equal(await evaluate(sidebarStatus + '.checkVisibility()'), false);
    assert.equal(await evaluate(clock + '.checkVisibility()'), false);
    assert.equal(await evaluate(label + '.checkVisibility()'), false);
    const sameHeaderRow = `(() => {
        const controls = [document.querySelector('#transcript-title'),
            ${button('save')}, ${button('history')}, ${button('close')}];
        const centers = controls.map(element => {
            const rect = element.getBoundingClientRect();
            return rect.height ? rect.top + rect.height / 2 : Infinity;
        });
        return Math.max(...centers) - Math.min(...centers) < 1;
    })()`;
    assert.ok(await evaluate(sameHeaderRow));
    await state('idle', session);
    await expectToolbarStatus('Recovered draft');
    await state('idle', { ...session, error: 'Audio input disconnected.' });
    await expectToolbarStatus('Interrupted');
    assert.equal(await evaluate("document.querySelector('#transcript-error').innerText"), 'Audio input disconnected.');
    await state('preparing', session);
    await waitFor(button('stop') + ".title === 'Cancel setup'");
    assert.equal(await evaluate(button('insert') + '.checkVisibility()'), false);
    await state('idle', { ...session, completed: true });
    await waitFor(button('copy') + '.checkVisibility()');
    await evaluate(row + ".querySelector('input').focus()");
    await key(' ', 'Space', 32);
    assert.equal(await evaluate(button('insert') + '.textContent'), 'Insert all');
    await evaluate(button('insert') + '.click()');
    await waitFor("document.querySelector('#editor').innerText.includes('[0:04] System: updated draft')");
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
    const { evaluate, waitFor, key } = await openEditor(t, 'Notes');
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const popup = "document.querySelector('#transcript-popup')";
    const mic = '.toolbar > [data-command=transcribe]';
    await click(mic);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#transcript-popup button')].filter(b => b.checkVisibility()).map(b => b.textContent.trim())"),
        ['Microphone', 'System audio', 'Microphone + system audio']);
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await evaluate('document.activeElement.dataset.recordSource'), 'system');
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(popup + '.hidden'));
    assert.ok(await evaluate("document.querySelector('#transcript-panel').checkVisibility()"));
    assert.equal(await evaluate('hostMessages.some(m => m.action === "start")'), false);
    await click('[data-transcript-action=history]');
    const entries = ['old','new'].map((id, i) => ({ id, preview: 'Meeting ' + i, duration: '1:20',
        source: i === 0 ? 'Mixed audio' : 'Mic + System', model: 'tiny', created: Date.now() }));
    const reply = async items => {
        const id = await evaluate("hostMessages.filter(m => m.requestId).at(-1).requestId");
        await evaluate(`window.postMessage(${JSON.stringify({type:'transcriptionHistory',requestId:id,items})},'*')`);
        await waitFor(`document.querySelectorAll('[data-history-action=open]').length === ${items.length}`);
    };
    await reply(entries);
    assert.match(await evaluate("document.querySelector('[data-session-id=old] small').textContent"), /Mixed audio/);
    await click('[data-session-id=old] [data-history-action=discard]');
    await click('[data-history-action=cancel]');
    assert.equal(await evaluate("hostMessages.some(m=>m.action==='discard')"), false);
    await click('[data-session-id=old] [data-history-action=discard]');
    await click('[data-history-action=confirm]');
    assert.equal(await evaluate("hostMessages.at(-1).id"), 'old');
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'discard');
    await reply(entries.slice(1));
    await click('[data-session-id=new] [data-history-action=open]');
    assert.equal(await evaluate("hostMessages.at(-1).id"), 'new');
    assert.equal(await evaluate("hostMessages.at(-1).action"), 'open');
    assert.ok(await evaluate(popup + '.hidden'));
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');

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
    assert.deepEqual(await evaluate('hostMessages.at(-1)'), { type: 'writeClipboard', text: '[0:00] System: Remote' });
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
        assert.deepEqual(await evaluate('hostMessages.at(-1)'), { type: 'writeClipboard', text: `[0:00] ${label}: ${text}` });
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('the transcription panel shrinks before the editor and recovers its chosen width', { timeout: 30000 }, async t => {
    const { evaluate, waitFor, connection, sessionId, key } = await openEditor(t, '# Notes');
    await evaluate("document.querySelector('.toolbar > [data-command=transcribe]').click()");
    await waitFor("document.querySelector('#transcript-popup').checkVisibility()");
    await key('Escape', 'Escape', 27);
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
    const popup = "document.querySelector('#transcript-popup')";
    await waitFor(mic + '.hidden');
    await evaluate(overflow + '.click()');
    await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').click()");
    await waitFor(popup + '.checkVisibility()');
    assert.equal(await evaluate("document.querySelector('#toc-container').offsetWidth"), 216);
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    assert.ok(await evaluate(`(() => {const p=${popup}.getBoundingClientRect(), t=${overflow}.getBoundingClientRect(); return p.top>=t.bottom && p.right<=innerWidth && p.left>=0})()`));
    await key('Escape', 'Escape', 27);
    assert.ok(await evaluate(overflow + " === document.activeElement"));
    await evaluate("window.postMessage({type:'settings',settings:{toolbarVisible:false}},'*')");
    await waitFor("!document.querySelector('.toolbar').checkVisibility()");
    await evaluate("window.postMessage({type:'openTranscription'},'*')");
    await waitFor(popup + '.checkVisibility()');
    await evaluate("document.querySelector('[data-record-source=system]').click()");
    assert.deepEqual(await evaluate("hostMessages.filter(m=>m.action==='start').map(m=>m.source)"), ['system']);
    assert.equal(await evaluate("document.body.dataset.transcriptVisible"), 'true');
    await evaluate("window.postMessage({type:'transcriptionState',phase:'preparing'},'*')");
    const sidebarStatus = "document.querySelector('#transcript-status')";
    await waitFor(sidebarStatus + ".textContent === 'Preparing'");
    assert.ok(await evaluate(sidebarStatus + '.checkVisibility()'));
    await evaluate("window.postMessage({type:'settings',settings:{toolbarVisible:true}},'*')");
    await waitFor(mic + '.checkVisibility()');
    assert.equal(await evaluate(mic + ".querySelector('[role=status]').innerText"), 'Preparing');
    assert.equal(await evaluate(sidebarStatus + '.checkVisibility()'), false);
    await evaluate("window.postMessage({type:'transcriptionState',phase:'recording',session:{id:'live',elapsedMs:45000,entries:[]}},'*')");
    await waitFor(mic + ".dataset.recordingPhase === 'recording'");
    await waitFor(mic + '.checkVisibility()');
    assert.equal(await evaluate(mic + ".querySelector('[role=status]').innerText"), 'Recording');
    assert.equal(await evaluate(mic + ".querySelector('[role=timer]').innerText"), '0:45');
    assert.ok(await evaluate(overflow + '.getBoundingClientRect().right <= innerWidth'));
    assert.equal(await evaluate("document.querySelector('#toolbar-overflow-menu [data-command=transcribe]').hidden"), true);
    await evaluate("window.postMessage({type:'transcriptionState',phase:'idle'},'*')");
    await waitFor(mic + '.hidden');
    assert.deepEqual(await evaluate('editorErrors'), []);
});
