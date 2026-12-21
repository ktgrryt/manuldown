import * as path from 'path';
import * as fs from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import { get } from 'https';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { sanitizedNativeEnv } from './Processes';

const run = promisify(execFile);
const RUNTIME_MANIFEST_NAME = 'manifest.sha256.json';
const RUNTIME_MANIFEST_SECRET_PREFIX = 'manulDown.transcription.runtimeManifest.';
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

export interface RuntimeManifestDigestStore {
    get(key: string): PromiseLike<string | undefined>;
    store(key: string, value: string): PromiseLike<void>;
}

function sha256Hex(content: string | Buffer): string {
    return createHash('sha256').update(content).digest('hex');
}

function timingSafeHexEqual(actual: string, expected: string): boolean {
    if (!SHA256_HEX_PATTERN.test(actual) || !SHA256_HEX_PATTERN.test(expected)) {
        return false;
    }
    return timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

export function resolveWindowsSystemRoot(rawEnv: string | undefined = process.env.SystemRoot): string {
    const fallback = 'C:\\Windows';
    if (typeof rawEnv !== 'string') {
        return fallback;
    }
    const trimmed = rawEnv.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
        return fallback;
    }
    // Must be a local drive root path (e.g. C:\Windows), never a UNC share or relative path.
    if (!/^[A-Za-z]:\\/.test(trimmed) || trimmed.startsWith('\\\\')) {
        return fallback;
    }
    const rawSegments = trimmed.slice(3).split(/[\\/]+/).filter(Boolean);
    if (rawSegments.length === 0 || rawSegments.some(segment => segment === '.' || segment === '..')) {
        return fallback;
    }
    const normalized = path.win32.normalize(trimmed).replace(/\\+$/, '');
    return normalized;
}

async function hashFileSha256(filePath: string, signal?: AbortSignal): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filePath, signal ? { signal } : undefined)) {
        hash.update(chunk);
    }
    return hash.digest('hex');
}

async function collectRuntimeEntries(
    rootDir: string,
    realRoot: string,
    currentDir: string,
    files: Record<string, string>,
    symlinks: Record<string, string>,
    signal?: AbortSignal
): Promise<void> {
    const dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of dirEntries) {
        if (currentDir === rootDir && entry.name === RUNTIME_MANIFEST_NAME) {
            continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
        if (!relPath || relPath === '..' || relPath.startsWith('../') || path.posix.isAbsolute(relPath)) {
            throw new Error('Runtime directory contains an invalid path.');
        }
        if (entry.isSymbolicLink()) {
            if (process.platform === 'win32') {
                throw new Error('Runtime directory contains an unsafe symbolic link.');
            }
            const rawTarget = await fs.readlink(fullPath);
            if (!rawTarget || path.isAbsolute(rawTarget) || rawTarget.startsWith('\\\\') || rawTarget.startsWith('//')) {
                throw new Error('Runtime directory contains an unsafe symbolic link.');
            }
            // Allow only internal relative framework symlinks that resolve inside the runtime root.
            const realTarget = await fs.realpath(fullPath);
            const relTarget = path.relative(realRoot, realTarget);
            if (!relTarget || relTarget === '..' || relTarget.startsWith(`..${path.sep}`) || path.isAbsolute(relTarget)) {
                throw new Error('Runtime directory contains an unsafe symbolic link.');
            }
            symlinks[relPath] = relTarget.replace(/\\/g, '/');
            continue;
        }
        if (entry.isDirectory()) {
            const realDir = await fs.realpath(fullPath);
            const relDir = path.relative(realRoot, realDir);
            if (!relDir || relDir === '..' || relDir.startsWith(`..${path.sep}`) || path.isAbsolute(relDir)) {
                throw new Error('Runtime directory contains an escaping subdirectory.');
            }
            await collectRuntimeEntries(rootDir, realRoot, fullPath, files, symlinks, signal);
        } else if (entry.isFile()) {
            const realFile = await fs.realpath(fullPath);
            const relFile = path.relative(realRoot, realFile);
            if (!relFile || relFile === '..' || relFile.startsWith(`..${path.sep}`) || path.isAbsolute(relFile)) {
                throw new Error('Runtime directory contains an escaping file.');
            }
            files[relPath] = await hashFileSha256(fullPath, signal);
        } else {
            throw new Error('Runtime directory contains an unsupported entry.');
        }
    }
}

export async function writeRuntimeManifest(rootDir: string, signal?: AbortSignal): Promise<Record<string, string>> {
    const realRoot = await fs.realpath(rootDir);
    const files: Record<string, string> = Object.create(null);
    const symlinks: Record<string, string> = Object.create(null);
    await collectRuntimeEntries(rootDir, realRoot, rootDir, files, symlinks, signal);
    const payload = JSON.stringify({ version: 1, files, symlinks }, null, 2);
    const manifestPath = path.join(rootDir, RUNTIME_MANIFEST_NAME);
    const handle = await fs.open(manifestPath, 'w', 0o600);
    try {
        await handle.writeFile(payload, 'utf8');
        await handle.sync();
    } finally {
        await handle.close();
    }
    return files;
}

export async function verifyRuntimeManifest(
    rootDir: string,
    requiredRelativePaths: readonly string[],
    signal?: AbortSignal,
    expectedManifestHash?: string
): Promise<boolean> {
    const manifestPath = path.join(rootDir, RUNTIME_MANIFEST_NAME);
    let parsed: { version?: unknown; files?: unknown; symlinks?: unknown };
    let realRoot: string;
    try {
        const rootStat = await fs.lstat(rootDir);
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
            return false;
        }
        realRoot = await fs.realpath(rootDir);
        const stat = await fs.lstat(manifestPath);
        if (stat.isSymbolicLink() || !stat.isFile()) {
            return false;
        }
        const rawManifest = await fs.readFile(manifestPath, 'utf8');
        if (expectedManifestHash !== undefined) {
            if (!timingSafeHexEqual(sha256Hex(rawManifest), expectedManifestHash)) {
                return false;
            }
        }
        parsed = JSON.parse(rawManifest);
    } catch {
        return false;
    }
    if (!parsed || parsed.version !== 1 || !parsed.files || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) {
        return false;
    }
    if (
        parsed.symlinks !== undefined &&
        (!parsed.symlinks || typeof parsed.symlinks !== 'object' || Array.isArray(parsed.symlinks))
    ) {
        return false;
    }
    const manifestFiles = parsed.files as Record<string, unknown>;
    const manifestSymlinks = (parsed.symlinks ?? {}) as Record<string, unknown>;
    const normalizedRequired = requiredRelativePaths.map(item => item.replace(/\\/g, '/'));
    for (const required of normalizedRequired) {
        if (!Object.prototype.hasOwnProperty.call(manifestFiles, required)) {
            return false;
        }
    }
    const entries = Object.entries(manifestFiles);
    if (entries.length === 0) {
        return false;
    }
    const isValidRelative = (relPath: string): boolean => Boolean(
        relPath &&
        !relPath.includes('\\') &&
        !path.posix.isAbsolute(relPath) &&
        !relPath.split('/').some(seg => !seg || seg === '.' || seg === '..')
    );
    for (const [relPath, expectedHash] of entries) {
        if (typeof expectedHash !== 'string' || !SHA256_HEX_PATTERN.test(expectedHash) || !isValidRelative(relPath)) {
            return false;
        }
    }
    const symlinkEntries = Object.entries(manifestSymlinks);
    for (const [relPath, expectedTarget] of symlinkEntries) {
        if (typeof expectedTarget !== 'string' || !isValidRelative(relPath) || !isValidRelative(expectedTarget)) {
            return false;
        }
    }
    // Walk the actual runtime tree so unexpected sideloaded files (e.g. extra DLL/.so/.dylib),
    // intermediate directory symlinks, or retargeted framework symlinks cannot bypass verification.
    const actualFiles: Record<string, string> = Object.create(null);
    const actualSymlinks: Record<string, string> = Object.create(null);
    try {
        await collectRuntimeEntries(rootDir, realRoot, rootDir, actualFiles, actualSymlinks, signal);
    } catch {
        return false;
    }
    const actualFileKeys = Object.keys(actualFiles);
    if (actualFileKeys.length !== entries.length) {
        return false;
    }
    for (const [relPath, expectedHash] of entries) {
        if (!Object.prototype.hasOwnProperty.call(actualFiles, relPath) || actualFiles[relPath] !== expectedHash) {
            return false;
        }
    }
    const actualSymlinkKeys = Object.keys(actualSymlinks);
    if (actualSymlinkKeys.length !== symlinkEntries.length) {
        return false;
    }
    for (const [relPath, expectedTarget] of symlinkEntries) {
        if (!Object.prototype.hasOwnProperty.call(actualSymlinks, relPath) || actualSymlinks[relPath] !== expectedTarget) {
            return false;
        }
    }
    return true;
}
export const models = {
    tiny: { size: 77691713, hash: 'be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21' },
    base: { size: 147951465, hash: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' },
    small: { size: 487601967, hash: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' },
    medium: { size: 1533763059, hash: '6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208' },
};
export type Model = keyof typeof models;
const revision = '5359861c739e955e79d9a303bcbc70fb988958b1';
const release = 'b5454';
const mac = ['whisper-b5454-xcframework.zip', 'e57f8c48933000acabc13bb913fbe82805d483a2deff692cc6738836bd92393b'];
const binaries = new Map<string, string[]>([
    ['darwin-arm64', mac], ['darwin-x64', mac],
    ['win32-x64', ['whisper-bin-x64.zip', '6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb']],
    ['win32-arm64', ['whisper-bin-win-cpu-arm64.zip', '28c37e7b598c3d9bbfef94f3bd67f2ee6f12b7c86f3da5edcf5e4308d615ff6d']],
    ['linux-arm64', ['whisper-bin-ubuntu-arm64.tar.gz', '6b95ebfc60447df48e70ef00a73bdc3f41679ed2d01ef465827206a2ff325149']],
    ['linux-x64', ['whisper-bin-ubuntu-x64.tar.gz', 'a72becf15d7917f990f6313867a52638b82b7f9ef237fb0c980dac56a135781c']],
]);
export function trustedDownload(url: URL) {
    const host = url.hostname;
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
        (['github.com', 'release-assets.githubusercontent.com', 'huggingface.co', 'api.nuget.org'].includes(host) ||
        host.endsWith('.hf.co') || host.endsWith('.huggingface.co'));
}

async function response(url: URL, signal: AbortSignal, redirects = 0): Promise<import('http').IncomingMessage> {
    if (!trustedDownload(url) || redirects > 8) { throw new Error('Untrusted download redirect.'); }
    const stream = await new Promise<import('http').IncomingMessage>((resolve, reject) => {
        const request = get(url, { signal }, resolve);
        request.setTimeout(60000, () => request.destroy(new Error('Download timed out.')));
        request.on('error', reject);
    });
    if (stream.statusCode === 200) { return stream; }
    stream.destroy();
    if ([301,302,303,307,308].includes(stream.statusCode ?? 0) && stream.headers.location) {
        return response(new URL(stream.headers.location, url), signal, redirects + 1);
    }
    throw new Error(`Download failed (HTTP ${stream.statusCode}).`);
}

export async function download(url: string, target: string, hash: string, limit: number, signal: AbortSignal,
    progress: (bytes: number) => void) {
    const temp = target + '.' + randomUUID() + '.part';
    try {
        const digest = createHash('sha256');
        let bytes = 0;
        const verify = new Transform({ transform(chunk, _encoding, callback) {
            bytes += chunk.length;
            if (bytes > limit) { callback(new Error('Download exceeded its size limit.')); return; }
            digest.update(chunk);
            progress(bytes);
            callback(null, chunk);
        } });
        await pipeline(await response(new URL(url), signal), verify, createWriteStream(temp, { flags: 'wx', mode: 0o600 }), { signal });
        if (digest.digest('hex') !== hash) { throw new Error('SHA-256 verification failed. Please retry the download.'); }
        await fs.rename(temp, target);
    } finally { await fs.rm(temp, { force: true }); }
}

export async function exists(file: string) {
    try { await fs.access(file); return true; } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') { return false; }
        throw e;
    }
}

export interface Runtime { executable: string; capture: string; }
export class Assets {
    private readonly sessionManifestHashes = new Map<string, string>();
    constructor(
        readonly root: string,
        private native: string,
        private digestStore?: RuntimeManifestDigestStore
    ) {}
    modelPath(name: Model) { return path.join(this.root, 'models', 'ggml-' + name + '.bin'); }
    async model(name: Model, signal: AbortSignal, report: (message: string) => void) {
        const file = this.modelPath(name);
        const modelsDir = path.dirname(file);
        try {
            const dirStat = await fs.lstat(modelsDir);
            if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
                throw new Error(`Invalid ${name} model. Delete the cached model in the ManulDown transcription settings and download it again.`);
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
            }
        }
        let stat: import('fs').Stats | null = null;
        try {
            stat = await fs.lstat(file);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error;
            }
        }
        if (stat) {
            if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== models[name].size) {
                throw new Error(`Invalid ${name} model. Delete the cached model in the ManulDown transcription settings and download it again.`);
            }
            const hash = createHash('sha256');
            for await (const bytes of createReadStream(file, { signal })) { hash.update(bytes); }
            if (hash.digest('hex') !== models[name].hash) { throw new Error(`Invalid ${name} model. Delete the cached model in the ManulDown transcription settings and download it again.`); }
            return file;
        }
        await fs.mkdir(modelsDir, { recursive: true, mode: 0o700 });
        await download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/${revision}/ggml-${name}.bin`, file,
            models[name].hash, models[name].size, signal, bytes => report(`${name} · ${Math.floor(bytes * 100 / models[name].size)}%`));
        return file;
    }
    async runtime(signal: AbortSignal, report: (message: string) => void): Promise<Runtime> {
        const platform = process.platform;
        const key = platform + '-' + process.arch;
        const asset = binaries.get(key);
        if (!asset) { throw new Error('Unsupported recording platform: ' + key); }
        // Native helpers built before stereo output / expanded macOS buffer / the macOS recognizer using Metal / input hardening cannot be reused.
        const captureVersion = platform === 'darwin' ? 5 : platform === 'win32' ? 3 : 1;
        const runtimeId = `${release}-${captureVersion}-${key}`;
        const dir = path.join(this.root, 'runtime', runtimeId);
        const digestKey = `${RUNTIME_MANIFEST_SECRET_PREFIX}${runtimeId}`;
        const readExpectedManifestHash = async (): Promise<{ available: boolean; hash?: string }> => {
            if (!this.digestStore) {
                return { available: false };
            }
            try {
                const stored = await this.digestStore.get(digestKey);
                if (typeof stored === 'string' && stored.length > 0) {
                    return { available: true, hash: stored };
                }
                const sessionHash = this.sessionManifestHashes.get(digestKey);
                return { available: true, hash: sessionHash };
            } catch {
                // Fail closed across restarts when the keyring cannot be read,
                // while still allowing a runtime freshly built and verified
                // within this process session to be reused without infinite rebuilds.
                const sessionHash = this.sessionManifestHashes.get(digestKey);
                return { available: true, hash: sessionHash };
            }
        };
        const verifyCachedRuntime = async (targetDir: string): Promise<boolean> => {
            const expected = await readExpectedManifestHash();
            if (expected.available && !expected.hash) {
                return false;
            }
            return verifyRuntimeManifest(
                targetDir,
                requiredManifestFiles,
                signal,
                expected.available ? expected.hash : undefined
            );
        };
        const info = (root: string) => ({
            executable: path.join(root, platform === 'darwin' ? 'recognize' : platform === 'win32' ? 'Release/whisper-cli.exe' : `whisper-bin-ubuntu-${process.arch}/whisper-cli`),
            capture: platform === 'linux' ? '/usr/bin/ffmpeg' : path.join(root, platform === 'win32' ? 'capture.exe' : 'capture'),
        });
        const requiredManifestFiles = [
            path.relative(dir, info(dir).executable).replace(/\\/g, '/'),
            ...(platform === 'linux' ? [] : [path.relative(dir, info(dir).capture).replace(/\\/g, '/')]),
        ];
        if (platform === 'linux' && !await exists(info(dir).capture)) {
            throw new Error('Install FFmpeg with PulseAudio support (/usr/bin/ffmpeg) before recording.');
        }
        if (await exists(info(dir).executable) && await exists(info(dir).capture)) {
            if (await verifyCachedRuntime(dir)) {
                return info(dir);
            }
            // Cached runtime is missing a valid SHA-256 manifest or was altered; rebuild cleanly.
            await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
        await fs.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
        const stage = await fs.mkdtemp(dir + '.install-');
        const archive = path.join(stage, 'download');
        const winRoot = resolveWindowsSystemRoot(process.env.SystemRoot);
        const tar = platform === 'win32' ? path.join(winRoot, 'System32', 'tar.exe') : '/usr/bin/tar';
        const options = { cwd: stage, signal, timeout: 240000, windowsHide: true, env: sanitizedNativeEnv() };
        try {
            if (platform === 'darwin') {
                const { stdout } = await run('/usr/bin/sw_vers', ['-productVersion'], options);
                const [major, minor] = stdout.trim().split('.').map(Number);
                if (major < 13 || (major === 13 && minor < 3)) { throw new Error('Local transcription requires macOS 13.3 or later.'); }
                try { await run('/usr/bin/xcrun', ['--find', 'swiftc'], options); } catch (error) {
                    if (signal.aborted) { throw error; }
                    throw new Error('Install the Xcode Command Line Tools with xcode-select --install, then retry.');
                }
            }
            await download(`https://github.com/ggml-org/whisper.cpp/releases/download/${release}/${asset[0]}`,
                archive, asset[1], 80 * 1024 * 1024, signal, bytes => report(`whisper.cpp · ${Math.floor(bytes / 1048576)} MiB`));
            report('Preparing the local audio tools…');
            if (platform === 'darwin') {
                const framework = 'build-apple/whisper.xcframework/macos-arm64_x86_64';
                await run('/usr/bin/unzip', ['-qo', archive, framework + '/whisper.framework/*'], options);
                await fs.rename(path.join(stage, framework, 'whisper.framework'), path.join(stage, 'whisper.framework'));
                await run('/usr/bin/xcrun', ['clang++', '-O2', '-std=c++17', '-F', stage, '-Wl,-rpath,@executable_path', path.join(this.native, 'recognize.cpp'), '-framework', 'whisper', '-o', 'recognize'], options);
                await run('/usr/bin/xcrun', ['swiftc', '-O', '-parse-as-library', path.join(this.native, 'capture.swift'), '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', path.join(this.native, 'capture.plist'), '-o', 'capture'], options);
            } else {
                const { stdout } = await run(tar, ['-tf', archive], options);
                const needed = platform === 'win32' ?
                    /^Release\/(whisper-cli\.exe|(?:ggml[\w-]*|whisper|libomp[\w.-]*)\.dll)$/ :
                    /^whisper-bin-ubuntu-(?:arm64|x64)\/(?:whisper-cli|LICENSE|lib(?:ggml[\w-]*|whisper)\.so[.\d]*)$/;
                const files = stdout.split(/\r?\n/).filter(entry => needed.test(entry));
                if (!files.length) { throw new Error('Unexpected whisper.cpp archive layout.'); }
                await run(tar, ['-xf', archive, ...files], options);
                if (platform === 'win32') {
                    await download('https://api.nuget.org/v3-flatcontainer/naudio/1.10.0/naudio.1.10.0.nupkg', archive,
                        'e4a80eed41dad794695f9c114432de4667d20bdfa80825aa94d159708cf29217', 2000000, signal, () => {});
                    await run(tar, ['-xf', archive, 'lib/net35/NAudio.dll'], options);
                    await fs.rename(path.join(stage, 'lib/net35/NAudio.dll'), path.join(stage, 'NAudio.dll'));
                    const csc = path.join(winRoot, 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
                    await run(csc, ['/nologo', '/optimize+', '/out:capture.exe', '/reference:NAudio.dll', path.join(this.native, 'Capture.cs')], options);
                }
            }
            if (platform !== 'darwin') {
                const cli = info(stage).executable;
                const env = sanitizedNativeEnv();
                if (platform === 'linux') { env.LD_LIBRARY_PATH = path.dirname(cli); }
                try { await run(cli, ['--version'], { ...options, env, cwd: path.dirname(cli) }); }
                catch (error) {
                    if (signal.aborted) { throw error; }
                    const hint = platform === 'win32' ? 'Install the matching Microsoft Visual C++ runtime.' : 'Check glibc, libstdc++ and OpenMP compatibility.';
                    throw new Error('The official whisper.cpp binary could not start. ' + hint);
                }
            }
            await fs.access(info(stage).executable);
            await fs.access(info(stage).capture);
            await fs.rm(archive);
            await writeRuntimeManifest(stage, signal);
            const stageManifestHash = sha256Hex(await fs.readFile(path.join(stage, RUNTIME_MANIFEST_NAME), 'utf8'));
            const storeManifestHash = async (): Promise<void> => {
                if (!this.digestStore) {
                    return;
                }
                try {
                    await this.digestStore.store(digestKey, stageManifestHash);
                    this.sessionManifestHashes.delete(digestKey);
                } catch {
                    // Keyring may be unavailable in headless environments. Anchor the
                    // digest in process memory for this session so the verified runtime
                    // is not deleted and rebuilt on every recording.
                    this.sessionManifestHashes.set(digestKey, stageManifestHash);
                    console.warn('[transcription] Could not persist runtime manifest hash in SecretStorage; caching digest for the current session only.');
                }
            };
            try {
                await fs.rename(stage, dir);
                await storeManifestHash();
            } catch (error) {
                if (await exists(info(dir).executable) && await exists(info(dir).capture) &&
                    await verifyCachedRuntime(dir)) {
                    return info(dir);
                }
                // Replace an incomplete or unverified previous runtime directory.
                await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
                try {
                    await fs.rename(stage, dir);
                    await storeManifestHash();
                } catch {
                    if (!(await exists(info(dir).executable) && await exists(info(dir).capture) &&
                        await verifyCachedRuntime(dir))) {
                        throw error;
                    }
                }
            }
            return info(dir);
        } finally { await fs.rm(stage, { recursive: true, force: true }); }
    }
}
