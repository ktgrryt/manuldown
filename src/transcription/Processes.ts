import { spawn, execFile, ChildProcessWithoutNullStreams } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import { Runtime } from './Assets';
import { wave } from './Audio';

export type InputSource = 'mic' | 'system';
export type Source = InputSource | 'both';

const STRIPPED_NATIVE_ENV_KEYS = new Set([
    'gconv_path',
    'developer_dir',
    'toolchains',
    'sdkroot',
    'compiler_path',
    'cpath',
    'c_include_path',
    'cplus_include_path',
    'library_path',
    'cor_enable_profiling',
]);

const STRIPPED_NATIVE_ENV_PREFIXES = [
    'dyld_',
    'ld_',
    'complus_',
    'cor_profiler',
    'dotnet_',
];

export function sanitizedNativeEnv(
    extra?: Record<string, string>,
    baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        const lower = key.toLowerCase();
        if (
            STRIPPED_NATIVE_ENV_KEYS.has(lower) ||
            STRIPPED_NATIVE_ENV_PREFIXES.some(prefix => lower.startsWith(prefix))
        ) {
            continue;
        }
        if (value !== undefined) {
            env[key] = value;
        }
    }
    if (extra) {
        for (const [key, value] of Object.entries(extra)) {
            env[key] = value;
        }
    }
    return env;
}

function launch(file: string, args: string[]) {
    const cwd = path.dirname(file);
    const env = sanitizedNativeEnv();
    if (process.platform === 'linux' && path.basename(file) === 'whisper-cli') {
        env.LD_LIBRARY_PATH = cwd;
    }
    return spawn(file, args, { cwd, windowsHide: true, stdio: 'pipe', env });
}

export async function captureCommand(runtime: Runtime, source: Source) {
    if (process.platform !== 'linux') { return { file: runtime.capture, args: [source] }; }
    const args = ['-hide_banner', '-loglevel', 'error', '-nostats'];
    if (source !== 'system') { args.push('-thread_queue_size', '256', '-f', 'pulse', '-i', 'default'); }
    if (source !== 'mic') {
        const { stdout } = await promisify(execFile)('/usr/bin/pactl', ['get-default-sink'], {
            timeout: 5000,
            env: sanitizedNativeEnv(),
        });
        const sink = stdout.trim();
        if (!sink) { throw new Error('No default PulseAudio output.'); }
        args.push('-thread_queue_size', '256', '-f', 'pulse', '-i', sink + '.monitor');
    }
    if (source === 'both') {
        const mono = 'aformat=sample_rates=16000:channel_layouts=mono';
        args.push('-filter_complex',
            `[0:a]${mono}[mic];[1:a]${mono}[system];[mic][system]join=channel_layout=stereo:map=0.0-FL|1.0-FR`);
    }
    args.push('-ac', source === 'both' ? '2' : '1', '-ar', '16000', '-f', 's16le', 'pipe:1');
    return { file: runtime.capture, args };
}

export class Capture {
    private child: ChildProcessWithoutNullStreams;
    private closed: Promise<void>;
    private stopping = false;
    private clearWatch: () => void;
    constructor(command: { file: string; args: string[] }, data: (bytes: Buffer) => void, failure: (message: string) => void) {
        const child = this.child = launch(command.file, command.args);
        let detail = '';
        let timeout: NodeJS.Timeout | undefined;
        this.clearWatch = () => {
            if (timeout) {
                clearTimeout(timeout);
                timeout = undefined;
            }
        };
        const watch = (ms: number) => {
            this.clearWatch();
            timeout = setTimeout(() => { detail = 'No audio received. Check device permissions and connections.'; child.kill('SIGKILL'); }, ms);
        };
        watch(90000); // allow the OS permission sheet to be answered
        child.stdout.on('data', bytes => { data(bytes); if (!this.stopping) { watch(15000); } });
        child.stderr.on('data', bytes => { detail = (detail + bytes.toString()).slice(-1500); });
        child.stdin.on('error', () => {}); // close reports startup and device errors
        this.closed = new Promise(resolve => {
            let settled = false;
            const finish = (message?: string) => {
                if (settled) { return; }
                settled = true;
                this.clearWatch();
                resolve();
                if (!this.stopping) {
                    failure((message ?? detail).trim() || 'Audio capture stopped unexpectedly. Check your device and recording permissions.');
                }
            };
            child.on('error', error => {
                detail = error.message;
                finish(error.message);
            });
            child.once('close', () => finish());
        });
    }
    async stop() {
        this.stopping = true;
        this.clearWatch();
        this.child.stdin.end('q\n');
        const timer = setTimeout(() => this.child.kill('SIGKILL'), 3000);
        try { await this.closed; } finally { clearTimeout(timer); }
    }
    dispose() { this.stopping = true; this.clearWatch(); this.child.kill('SIGKILL'); }
}

export class Recognizer {
    private child?: ChildProcessWithoutNullStreams;
    private pending?: (error: Error) => void;
    constructor(private runtime: Runtime, private model: string) {}
    async decode(pcm: Buffer): Promise<string> {
        const mac = process.platform === 'darwin';
        let child = this.child;
        if (!child) {
            const args = mac ? [this.model] : ['-m', this.model, '-l', 'auto', '-nt', '-np', '-sns', '-t', '4', '-bs', '1', '-bo', '1', '-'];
            child = this.child = launch(this.runtime.executable, args);
            let diagnostic = '';
            child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(-1000); });
            child.stdin.on('error', error => this.pending?.(error));
            child.on('error', error => this.pending?.(error));
            child.once('close', code => {
                this.child = undefined;
                if (mac || code !== 0) { this.pending?.(new Error(diagnostic.trim() || 'whisper.cpp exited.')); }
            });
        }
        const worker = child;
        return new Promise((resolve, reject) => {
            let output = Buffer.alloc(0);
            const cleanup = () => {
                clearTimeout(timer);
                worker.stdout.off('data', receive);
                worker.off('close', closed);
                this.pending = undefined;
            };
            const fail = (error: Error) => { cleanup(); reject(error); };
            const finish = (text: string) => { cleanup(); resolve(text.trim()); };
            const failAndResetWorker = (error: Error) => {
                if (this.child === worker) {
                    this.child = undefined;
                }
                fail(error);
                worker.kill('SIGKILL');
            };
            const receive = (chunk: Buffer) => {
                output = Buffer.concat([output, chunk]);
                if (output.length > 65536) { failAndResetWorker(new Error('Unexpected whisper.cpp output.')); return; }
                if (mac && output.length >= 4) {
                    const expected = 4 + output.readUInt32LE(0);
                    if (output.length > expected) { failAndResetWorker(new Error('Unexpected whisper.cpp output.')); return; }
                    if (output.length === expected) { finish(output.subarray(4).toString('utf8')); }
                }
            };
            const closed = (code: number | null) => { if (!mac && code === 0) { finish(output.toString('utf8')); } };
            const timer = setTimeout(() => { fail(new Error('Local recognition timed out. Try the tiny model.')); worker.kill('SIGKILL'); }, 90000);
            this.pending = fail;
            worker.stdout.on('data', receive);
            worker.once('close', closed);
            if (mac) {
                const length = Buffer.alloc(4);
                length.writeUInt32LE(pcm.length / 2);
                worker.stdin.write(Buffer.concat([length, pcm]));
            } else { worker.stdin.end(wave(pcm)); }
        });
    }
    dispose() {
        const child = this.child;
        if (!child) { return; }
        child.stdin.end();
        child.kill();
        if (child.exitCode === null && child.signalCode === null) {
            const killTimer = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
            }, 1500);
            killTimer.unref?.();
            child.once('close', () => clearTimeout(killTimer));
        }
    }
}
