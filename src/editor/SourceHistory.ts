import { createHash } from 'crypto';

const MAX_VERSIONS = 100;
const MAX_CHARACTERS = 8_000_000;

/**
 * The last versions of a file, by what they display. Undo gives the display of an earlier
 * version, and that is written the way it was. The current file does not say how: the text
 * is no longer in it.
 */
export class SourceHistory {
    private readonly versions = new Map<string, string>();
    private characters = 0;
    private written: string | undefined;

    private static key(display: string): string {
        return createHash('sha256').update(display).digest('base64');
    }

    /** `source` is in the file now. */
    public open(source: string): void {
        // Something else wrote the file. Its display can be that of a version that was
        // spelled in another way, so none of them is of use now.
        if (this.written !== undefined && source !== this.written && !Array.from(this.versions.values()).includes(source)) {
            this.versions.clear();
            this.characters = 0;
        }
        this.written = source;
    }

    public add(display: string, source: string): void {
        const key = SourceHistory.key(display);
        this.remove(key);
        this.versions.set(key, source);
        this.characters += source.length;
        for (const oldest of this.versions.keys()) {
            if (this.versions.size <= MAX_VERSIONS && this.characters <= MAX_CHARACTERS) {
                break;
            }
            this.remove(oldest);
        }
    }

    public find(display: string): string | undefined {
        return this.versions.get(SourceHistory.key(display));
    }

    /** `source` is what the file will have. */
    public write(source: string): void {
        this.written = source;
    }

    private remove(key: string): void {
        this.characters -= this.versions.get(key)?.length ?? 0;
        this.versions.delete(key);
    }
}
