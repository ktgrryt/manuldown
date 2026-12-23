// Starts the installed VS Code with this extension, a temporary profile, and a
// temporary folder, and drives the ManulDown editor in its webview.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { editorActions } = require('./editor-actions');

const repository = path.resolve(__dirname, '../..');

function findVsCode() {
    const configured = process.env.MANULDOWN_VSCODE;
    const candidates = configured ? [configured] : {
        darwin: ['/Applications/Visual Studio Code.app/Contents/MacOS/Code', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron'],
        win32: [path.join(process.env.LOCALAPPDATA || '', 'Programs/Microsoft VS Code/Code.exe')],
        linux: ['/usr/share/code/code', '/opt/visual-studio-code/code'],
    }[process.platform] || [];
    const found = candidates.find(candidate => fs.existsSync(candidate));
    if (!found) throw new Error('VS Code was not found. Set MANULDOWN_VSCODE to the path of its executable.');
    return found;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function poll(description, read, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    for (;;) {
        const value = await read();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
        await delay(50);
    }
}

async function connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('VS Code refused the debugging connection')); });
    const pending = new Map();
    const listeners = new Set();
    let lastId = 0;
    socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (!message.id) { for (const listener of listeners) listener(message); return; }
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
    };
    return {
        send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
            pending.set(++lastId, { resolve, reject });
            socket.send(JSON.stringify({ id: lastId, method, params, ...(sessionId ? { sessionId } : {}) }));
        }),
        listen: listener => listeners.add(listener),
        close: () => socket.close(),
    };
}

// Opens notes.md with the given Markdown and returns the actions of editorActions() and more.
async function openInVsCode(t, markdown) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'manuldown-vscode-')));
    const file = path.join(root, 'workspace', 'notes.md');
    const settings = path.join(root, 'profile', 'User', 'settings.json');
    for (const target of [file, settings]) fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(file, markdown);
    fs.writeFileSync(settings, JSON.stringify({
        'workbench.editorAssociations': { '*.md': 'manulDown.editor' },
        'workbench.startupEditor': 'none',
        'window.restoreWindows': 'none',
        'extensions.ignoreRecommendations': true,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
    }));
    // A test started from VS Code's own terminal inherits variables that would
    // make the new process run as plain Node or join the open window.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VSCODE_|ELECTRON_)/.test(name)));
    const app = spawn(findVsCode(), [
        path.dirname(file), file,
        `--extensionDevelopmentPath=${repository}`,
        // What "code --transient" sets. Without all of them, the test writes to the
        // developer's own VS Code, such as its list of recently opened folders.
        ...Object.entries({
            'user-data-dir': 'profile', 'extensions-dir': 'extensions', 'shared-data-dir': 'shared',
            'agent-plugins-dir': 'agent-plugins', 'agents-user-data-dir': 'agents-data', 'agents-extensions-dir': 'agents-extensions',
        }).map(([option, directory]) => `--${option}=${path.join(root, directory)}`),
        '--remote-debugging-port=0', '--new-window', '--disable-workspace-trust', '--skip-welcome',
        '--skip-release-notes', '--disable-updates', '--disable-crash-reporter',
        ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
    ], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [app.stdout, app.stderr]) stream.on('data', data => { output += data; });
    const exited = new Promise(resolve => app.once('exit', resolve));
    let connection;
    t.after(async () => {
        await Promise.race([connection?.send('Browser.close').catch(() => {}), delay(2000)]);
        await Promise.race([exited, delay(5000)]);
        if (app.exitCode === null) { app.kill('SIGKILL'); await exited; }
        connection?.close();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    const url = await poll('VS Code did not start', () => {
        assert.equal(app.exitCode, null, `VS Code exited: ${output}`);
        return /DevTools listening on (ws:\S+)/.exec(output)?.[1];
    });
    connection = await connect(url);
    // Attaching to the window also attaches to the webview frames inside it.
    const frames = new Set();
    const contexts = new Map();
    const attachFrames = sessionId => connection.send('Target.setAutoAttach',
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
    connection.listen(({ method, params, sessionId }) => {
        if (method === 'Target.detachedFromTarget') frames.delete(params.sessionId);
        // The editor is the "active-frame" inside the webview's own frame, which has the same origin.
        if (method === 'Runtime.executionContextCreated' && params.context.auxData.isDefault) {
            contexts.set(`${sessionId} ${params.context.auxData.frameId}`, params.context.id);
        }
        if (method !== 'Target.attachedToTarget' || params.targetInfo.type !== 'iframe') return;
        frames.add(params.sessionId);
        void attachFrames(params.sessionId);
        void connection.send('Runtime.enable', {}, params.sessionId).catch(() => {});
    });
    const targetId = await poll('the VS Code window did not open', async () => (await connection.send('Target.getTargets'))
        .targetInfos.find(({ type, url: address }) => type === 'page' && address.includes('workbench'))?.targetId);
    const { sessionId: page } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
    await connection.send('Emulation.setFocusEmulationEnabled', { enabled: true }, page);
    await attachFrames(page);
    const evaluateIn = async (sessionId, expression) => {
        const { frameTree } = await connection.send('Page.getFrameTree', {}, sessionId);
        const editor = frameTree.childFrames?.find(({ frame }) => frame.name === 'active-frame');
        const contextId = contexts.get(`${sessionId} ${editor?.frame.id}`);
        if (!contextId) throw new Error('The webview has no editor');
        const { result, exceptionDetails } = await connection.send('Runtime.evaluate',
            { expression, contextId, returnByValue: true, awaitPromise: true }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
    };
    const findEditor = () => poll('the ManulDown editor did not open', async () => {
        for (const sessionId of frames) {
            const ready = await evaluateIn(sessionId, "document.body.dataset.editorState === 'ready'").catch(() => false);
            if (ready) return sessionId;
        }
        return null;
    });
    let webview = await findEditor();
    const evaluate = expression => evaluateIn(webview, expression);
    const settle = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const select = async expression => {
        await evaluate(`(() => {
            const [node, offset] = ${expression};
            document.getElementById('editor').focus();
            getSelection().collapse(node, offset);
        })()`);
        await settle();
    };
    const waitFor = expression => poll(expression, () => evaluate(expression), 10_000);
    const actions = editorActions({ evaluate, waitFor, settle, select, connection, sessionId: page });
    const primary = process.platform === 'darwin' ? 'Meta' : 'Control';
    const read = () => fs.readFileSync(file, 'utf8');
    // Saves with the keyboard and returns the file once it has the expected text.
    const saveFile = async expected => {
        await actions.press(`${primary}+s`);
        await poll('', () => read() === expected, 10_000).catch(() => {});
        return read();
    };
    // Closes the editor's tab and opens it again.
    const reopen = async () => {
        await actions.press(`${primary}+w`).catch(() => {});
        await poll('the editor did not close', () => frames.size === 0, 10_000);
        await connection.send('Input.dispatchKeyEvent', {
            type: 'rawKeyDown', key: 'T', code: 'KeyT', windowsVirtualKeyCode: 84, modifiers: (primary === 'Meta' ? 4 : 2) | 8,
        }, page);
        webview = await findEditor();
    };
    return { ...actions, evaluate, settle, waitFor, file, primary, saveFile, reopen };
}

module.exports = { openInVsCode };
