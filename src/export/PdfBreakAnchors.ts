import { createHash } from 'crypto';
import { ExportBlock } from './PdfExportSession';

// Stored privately by document URI. No Markdown comments, PDF coordinates, or
// editor decorations are needed to retain export-only layout preferences.
export type PdfBreakAnchor = {
    fingerprint: string; kind: string; excerpt: string;
    before?: string; after?: string; heading?: string;
    occurrence: number; count: number;
};

export const PDF_BREAK_STORE_KEY = 'manulDown.pdf.breaksStore';
export const MAX_PDF_BREAK_DOCUMENTS = 100;
const LEGACY_PDF_BREAK_KEY_PREFIX = 'manulDown.pdf.breaks.';

export type PdfBreakStoreEntry = {
    id: string;
    anchors: PdfBreakAnchor[];
    updatedAt: number;
};

export type PdfBreakStore = {
    version: 2;
    entries: PdfBreakStoreEntry[];
};

export type PdfBreakMemento = {
    keys?: () => readonly string[];
    get<T>(key: string): T | undefined;
    update(key: string, value: unknown): PromiseLike<void>;
};

export const pdfBreakDocumentId = (uri: string): string =>
    createHash('sha256').update(uri).digest('hex');

export const pdfBreakStorageKey = (uri: string): string =>
    `${LEGACY_PDF_BREAK_KEY_PREFIX}${pdfBreakDocumentId(uri)}`;

const isDocumentId = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const isLegacyBreakKey = (key: string): boolean =>
    key.startsWith(LEGACY_PDF_BREAK_KEY_PREFIX) && isDocumentId(key.slice(LEGACY_PDF_BREAK_KEY_PREFIX.length));

export function createBreakAnchors(blocks: readonly ExportBlock[], breaks: ReadonlySet<string>): PdfBreakAnchor[] {
    return blocks.flatMap((block, index) => {
        if (!index || !block.source || !breaks.has(block.id)) { return []; }
        const same = blocks.filter(other => other.source?.fingerprint === block.source!.fingerprint);
        return [{ fingerprint: block.source.fingerprint, kind: block.kind, excerpt: block.source.excerpt,
            before: blocks[index - 1]?.source?.fingerprint, after: blocks[index + 1]?.source?.fingerprint,
            heading: blocks.slice(0, index).reverse().find(other => other.heading)?.source?.fingerprint,
            occurrence: same.indexOf(block), count: same.length }];
    });
}

function validAnchor(value: any): value is PdfBreakAnchor {
    return value && typeof value.fingerprint === 'string' && /^[a-f0-9]{32}$/.test(value.fingerprint) &&
        typeof value.kind === 'string' && typeof value.excerpt === 'string' && value.excerpt.length <= 2048 &&
        Number.isInteger(value.occurrence) && value.occurrence >= 0 && Number.isInteger(value.count) && value.count > 0 &&
        ['before', 'after', 'heading'].every(key => value[key] === undefined ||
            typeof value[key] === 'string' && /^[a-f0-9]{32}$/.test(value[key]));
}

function similarity(left: string, right: string): number {
    const pairs = (text: string) => {
        const normalized = text.replace(/\s+/g, ' ').trim();
        return new Set(Array.from({ length: Math.max(0, normalized.length - 1) }, (_, i) => normalized.slice(i, i + 2)));
    };
    const a = pairs(left), b = pairs(right);
    return a.size + b.size ? 2 * [...a].filter(pair => b.has(pair)).length / (a.size + b.size) : 0;
}

/** Prefer exact source identity and neighbors; never substitute a deleted block by its old ordinal. */
export function restoreBreakAnchors(blocks: readonly ExportBlock[], stored: unknown): { breaks: string[]; dropped: number } {
    const values = stored && typeof stored === 'object' && 'version' in stored && stored.version === 1 &&
        'anchors' in stored && Array.isArray(stored.anchors) ? stored.anchors : [];
    const anchors = values.filter(validAnchor) as PdfBreakAnchor[];
    const breaks = new Set<string>();
    let dropped = 0;
    for (const anchor of anchors) {
        const exact = blocks.map((block, index) => ({ block, index }))
            .filter(({ block }) => block.source?.fingerprint === anchor.fingerprint && block.kind === anchor.kind);
        let target: ExportBlock | undefined;
        if (exact.length === 1) { target = exact[0].block; }
        else if (exact.length > 1) {
            const scored = exact.map(({ block, index }, occurrence) => ({ block,
                score: (anchor.before && blocks[index - 1]?.source?.fingerprint === anchor.before ? 4 : 0) +
                    (anchor.after && blocks[index + 1]?.source?.fingerprint === anchor.after ? 4 : 0) +
                    (anchor.heading && blocks.slice(0, index).reverse().find(other => other.heading)?.source?.fingerprint === anchor.heading ? 2 : 0) +
                    (exact.length === anchor.count && occurrence === anchor.occurrence ? 1 : 0),
            })).sort((a, b) => b.score - a.score);
            if (scored[0].score > scored[1].score) { target = scored[0].block; }
        } else {
            const previous = blocks.map((block, i) => block.source?.fingerprint === anchor.before ? i : -1).filter(i => i >= 0);
            const following = blocks.map((block, i) => block.source?.fingerprint === anchor.after ? i : -1).filter(i => i >= 0);
            // An edited block between two unchanged neighbors is unambiguous.
            // A removed block leaves no candidate between those neighbors.
            if (previous.length === 1 && following.length === 1 && following[0] === previous[0] + 2) {
                const candidate = blocks[previous[0] + 1];
                if (candidate.source && candidate.kind === anchor.kind) { target = candidate; }
            } else if (previous.length === 1 || following.length === 1) {
                const candidates = blocks.filter((block, index) => index > 0 && block.source && block.kind === anchor.kind &&
                    (previous.length !== 1 || index === previous[0] + 1) &&
                    (following.length !== 1 || index === following[0] - 1));
                if (candidates.length === 1 && similarity(anchor.excerpt, candidates[0].source!.excerpt) >= .72) { target = candidates[0]; }
            }
        }
        if (target && target !== blocks[0]) { breaks.add(target.id); } else { dropped++; }
    }
    return { breaks: [...breaks], dropped };
}

function extractLegacyAnchors(stored: unknown): PdfBreakAnchor[] {
    if (!stored || typeof stored !== 'object' || !('version' in stored) || stored.version !== 1 ||
        !('anchors' in stored) || !Array.isArray(stored.anchors)) {
        return [];
    }
    return stored.anchors.filter(validAnchor);
}

function normalizeStoreEntries(stored: unknown): PdfBreakStoreEntry[] {
    if (!stored || typeof stored !== 'object' || !('version' in stored) || stored.version !== 2 ||
        !('entries' in stored) || !Array.isArray(stored.entries)) {
        return [];
    }
    const seen = new Set<string>();
    const entries: PdfBreakStoreEntry[] = [];
    for (const item of stored.entries) {
        if (!item || typeof item !== 'object') { continue; }
        const candidate = item as Partial<PdfBreakStoreEntry>;
        if (!isDocumentId(candidate.id) || seen.has(candidate.id) || !Array.isArray(candidate.anchors)) { continue; }
        const anchors = candidate.anchors.filter(validAnchor);
        if (!anchors.length) { continue; }
        seen.add(candidate.id);
        const updatedAt = typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt) ? candidate.updatedAt : 0;
        entries.push({ id: candidate.id, anchors, updatedAt });
    }
    return entries;
}

function collectLegacyBreakKeys(state: PdfBreakMemento, uri?: string): string[] {
    const keys = typeof state.keys === 'function' ? state.keys().filter(isLegacyBreakKey) : [];
    if (uri !== undefined) {
        const directKey = pdfBreakStorageKey(uri);
        if (!keys.includes(directKey) && state.get(directKey) !== undefined) {
            keys.push(directKey);
        }
    }
    return keys;
}

export function hasLegacyBreakKeys(state: PdfBreakMemento, uri?: string): boolean {
    return collectLegacyBreakKeys(state, uri).length > 0;
}

export function readStoredBreakAnchors(state: PdfBreakMemento, uri: string): { version: 1; anchors: PdfBreakAnchor[] } | undefined {
    const id = pdfBreakDocumentId(uri);
    const entries = normalizeStoreEntries(state.get(PDF_BREAK_STORE_KEY));
    const entry = entries.find(item => item.id === id);
    if (entry) {
        return { version: 1, anchors: entry.anchors };
    }
    const legacyAnchors = extractLegacyAnchors(state.get(pdfBreakStorageKey(uri)));
    return legacyAnchors.length ? { version: 1, anchors: legacyAnchors } : undefined;
}

export async function saveStoredBreakAnchors(
    state: PdfBreakMemento,
    uri: string,
    anchors: readonly PdfBreakAnchor[],
    options?: { maxDocuments?: number; now?: number }
): Promise<void> {
    const limit = Math.max(1, Math.floor(options?.maxDocuments ?? MAX_PDF_BREAK_DOCUMENTS));
    const now = options?.now ?? Date.now();
    const id = pdfBreakDocumentId(uri);
    const rawStore = state.get(PDF_BREAK_STORE_KEY);
    const existing = normalizeStoreEntries(rawStore);
    const hadTarget = existing.some(item => item.id === id);
    const legacyKeys = collectLegacyBreakKeys(state, uri);
    const validAnchors = anchors.filter(validAnchor);

    if (!validAnchors.length && !hadTarget && !legacyKeys.length) {
        if (rawStore !== undefined && (!existing.length || existing.length > limit)) {
            await state.update(PDF_BREAK_STORE_KEY, existing.length ? { version: 2, entries: existing.slice(0, limit) } satisfies PdfBreakStore : undefined);
        }
        return;
    }

    const entries: PdfBreakStoreEntry[] = [];
    const seen = new Set<string>([id]);
    if (validAnchors.length) {
        entries.push({ id, anchors: validAnchors, updatedAt: now });
    }
    for (const item of existing) {
        if (entries.length >= limit) { break; }
        if (seen.has(item.id)) { continue; }
        seen.add(item.id);
        entries.push(item);
    }
    for (const key of legacyKeys) {
        if (entries.length >= limit) { break; }
        const legacyId = key.slice(LEGACY_PDF_BREAK_KEY_PREFIX.length);
        if (seen.has(legacyId)) { continue; }
        const legacyAnchors = extractLegacyAnchors(state.get(key));
        if (!legacyAnchors.length) { continue; }
        seen.add(legacyId);
        entries.push({ id: legacyId, anchors: legacyAnchors, updatedAt: 0 });
    }

    if (entries.length) {
        await state.update(PDF_BREAK_STORE_KEY, { version: 2, entries } satisfies PdfBreakStore);
    } else if (rawStore !== undefined) {
        await state.update(PDF_BREAK_STORE_KEY, undefined);
    }

    for (const key of legacyKeys) {
        await state.update(key, undefined);
    }
}

export async function migrateLegacyBreakStorage(
    state: PdfBreakMemento,
    uri?: string,
    options?: { maxDocuments?: number; now?: number }
): Promise<void> {
    const legacyKeys = collectLegacyBreakKeys(state, uri);
    if (!legacyKeys.length) { return; }
    const limit = Math.max(1, Math.floor(options?.maxDocuments ?? MAX_PDF_BREAK_DOCUMENTS));
    const now = options?.now ?? Date.now();
    const rawStore = state.get(PDF_BREAK_STORE_KEY);
    const existing = normalizeStoreEntries(rawStore);
    const preferredId = uri !== undefined ? pdfBreakDocumentId(uri) : undefined;
    const entries: PdfBreakStoreEntry[] = [];
    const seen = new Set<string>();

    if (preferredId) {
        const preferredExisting = existing.find(item => item.id === preferredId);
        if (preferredExisting) {
            seen.add(preferredId);
            entries.push(preferredExisting);
        } else {
            const preferredAnchors = extractLegacyAnchors(state.get(pdfBreakStorageKey(uri!)));
            if (preferredAnchors.length) {
                seen.add(preferredId);
                entries.push({ id: preferredId, anchors: preferredAnchors, updatedAt: now });
            }
        }
    }

    for (const item of existing) {
        if (entries.length >= limit) { break; }
        if (seen.has(item.id)) { continue; }
        seen.add(item.id);
        entries.push(item);
    }

    for (const key of legacyKeys) {
        if (entries.length >= limit) { break; }
        const legacyId = key.slice(LEGACY_PDF_BREAK_KEY_PREFIX.length);
        if (seen.has(legacyId)) { continue; }
        const legacyAnchors = extractLegacyAnchors(state.get(key));
        if (!legacyAnchors.length) { continue; }
        seen.add(legacyId);
        entries.push({ id: legacyId, anchors: legacyAnchors, updatedAt: 0 });
    }

    if (entries.length) {
        await state.update(PDF_BREAK_STORE_KEY, { version: 2, entries } satisfies PdfBreakStore);
    } else if (rawStore !== undefined) {
        await state.update(PDF_BREAK_STORE_KEY, undefined);
    }

    for (const key of legacyKeys) {
        await state.update(key, undefined);
    }
}
