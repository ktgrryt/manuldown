import * as fs from 'fs/promises';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { Model } from './Assets';
import { InputSource, Source } from './Processes';

export interface Utterance {
    sessionId: string; startMs: number; endMs: number; final: boolean; text: string; source?: InputSource;
}
export interface Session {
    id: string; document: string; created: number; source: Source; model: Model; elapsedMs: number;
    ownerPid?: number; completed: boolean; entries: Utterance[]; savedFile?: string; error?: string;
}
export const sourceLabels = { mic: 'Mic', system: 'System', both: 'Mixed audio' };

export function timeLabel(ms: number) {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
export function transcriptText(session: Session) {
    return session.entries.map(e => `[${timeLabel(e.startMs)}] ${sourceLabels[e.source ?? session.source]}: ${e.text}`).join('\n\n');
}
export async function saveMarkdown(session: Session, file: string) {
    // Acquire the new name exclusively before writing, including when two windows export.
    const handle = await fs.open(file, 'wx', 0o600);
    try {
        try { await handle.writeFile(transcriptText(session) + '\n'); await handle.sync(); }
        finally { await handle.close(); }
    } catch (error) {
        await fs.rm(file, { force: true });
        throw error;
    }
}
export function applyResult(session: Session, result: Utterance) {
    if (result.sessionId !== session.id) { throw new Error('Mismatched transcript session.'); }
    const source = result.source ?? session.source;
    // Each input has its own partial hypothesis. Their time ranges may overlap.
    let insertAt = session.entries.length;
    for (let index = session.entries.length - 1; index >= 0; index--) {
        const previous = session.entries[index];
        const previousSource = previous.source ?? session.source;
        if (previousSource === source) {
            if (previous.startMs === result.startMs && !previous.final) {
                session.entries.splice(index, 1, ...(result.text ? [result] : []));
                return;
            }
            if (previous.endMs > result.startMs) { throw new Error('Cannot replace committed speech.'); }
            break;
        }
        if (previous.startMs > result.startMs || (previous.startMs === result.startMs && previousSource > source)) {
            insertAt = index;
        }
    }
    if (result.text) { session.entries.splice(insertAt, 0, result); }
}
export class SessionStore {
    constructor(private root: string) {}
    directory(doc: string) { return path.join(this.root, 'sessions', createHash('sha256').update(doc).digest('hex')); }
    private file(doc: string, id: string) {
        if (!/^[a-f0-9-]{36}$/.test(id)) { throw new Error('Invalid session identifier.'); }
        return path.join(this.directory(doc), id + '.json');
    }
    async write(session: Session) {
        const content = JSON.stringify(session);
        const target = this.file(session.document, session.id);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temp = target + '.' + randomUUID() + '.tmp';
        try {
            const handle = await fs.open(temp, 'wx', 0o600);
            try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
            await fs.rename(temp, target);
        } finally { await fs.rm(temp, { force: true }); }
    }
    async history(doc: string): Promise<Session[]> {
        let files: string[];
        try { files = await fs.readdir(this.directory(doc)); } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') { return []; }
            throw e;
        }
        const sessions: Session[] = [];
        for (const file of files.filter(f => /^[a-f0-9-]{36}\.json$/.test(f))) {
            let item: Session;
            try {
                item = JSON.parse(await fs.readFile(path.join(this.directory(doc), file), 'utf8'));
            } catch (error) {
                // A different window can discard a session while this list is open.
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') { continue; }
                throw error;
            }
            if (item.ownerPid && item.ownerPid !== process.pid) {
                try { process.kill(item.ownerPid, 0); continue; } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { continue; }
                }
            }
            if (item.document === doc && file === item.id + '.json' && Array.isArray(item.entries)) { sessions.push(item); }
        }
        return sessions.sort((a, b) => b.created - a.created);
    }
    async discard(session: Session) { await fs.rm(this.file(session.document, session.id), { force: true }); }
}
