import { TextDecoder } from 'util';

const extensions = new Map<string, string>([
    ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'],
    ['image/bmp', 'bmp'], ['image/webp', 'webp'], ['image/svg+xml', 'svg'],
    ['image/avif', 'avif'], ['image/x-icon', 'ico'], ['image/heic', 'heic'],
    ['image/heif', 'heif'], ['image/tiff', 'tiff'],
]);

export function normalizeImageMimeType(value: string): string | null {
    let mime = String(value || '').split(';')[0].trim().toLowerCase();
    if (mime === 'image/jpg') { mime = 'image/jpeg'; }
    if (mime === 'image/vnd.microsoft.icon') { mime = 'image/x-icon'; }
    return extensions.has(mime) ? mime : null;
}

export function imageExtension(mime: string): string {
    // Never derive filesystem extensions from an untrusted MIME subtype.
    const extension = extensions.get(mime);
    if (!extension) { throw new Error('Unsupported image format.'); }
    return extension;
}

/** Check the format bytes as well as the caller's MIME declaration. */
export function imageMatchesMimeType(bytes: Uint8Array, mime: string): boolean {
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (start: number, end: number) => data.toString('ascii', start, end);
    switch (mime) {
        case 'image/png':
            return data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
                text(12, 16) === 'IHDR' && data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0;
        case 'image/jpeg':
            return data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
        case 'image/gif':
            return data.length >= 13 && ['GIF87a', 'GIF89a'].includes(text(0, 6));
        case 'image/bmp': {
            if (data.length < 26 || text(0, 2) !== 'BM') {
                return false;
            }
            const pixelOffset = data.readUInt32LE(10);
            const dibHeaderSize = data.readUInt32LE(14);
            const validDibSizes = new Set([12, 40, 52, 56, 64, 108, 124]);
            return validDibSizes.has(dibHeaderSize) &&
                pixelOffset >= 14 + dibHeaderSize &&
                pixelOffset <= data.length;
        }
        case 'image/webp':
            return data.length >= 16 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP' &&
                ['VP8 ', 'VP8L', 'VP8X'].includes(text(12, 16));
        case 'image/x-icon':
            return data.length >= 22 && data.readUInt32LE(0) === 0x00010000 && data.readUInt16LE(4) > 0;
        case 'image/tiff':
            return data.length >= 8 && ['49492a00', '4d4d002a', '49492b00', '4d4d002b'].includes(data.subarray(0, 4).toString('hex'));
        case 'image/avif':
        case 'image/heic':
        case 'image/heif': {
            if (data.length < 16 || text(4, 8) !== 'ftyp') { return false; }
            const end = data.readUInt32BE(0);
            if (end < 16 || end > data.length || end % 4 !== 0) { return false; }
            const brands = [text(8, 12)];
            for (let offset = 16; offset < end; offset += 4) { brands.push(text(offset, offset + 4)); }
            const avif = brands.some(brand => ['avif', 'avis'].includes(brand));
            if (mime === 'image/avif') { return avif; }
            return !avif && brands.some(brand => ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand));
        }
        case 'image/svg+xml': {
            let source: string;
            try { source = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { return false; }
            // No DTD/entities: image import must not accept XML entity payloads.
            if (/<!DOCTYPE|<!ENTITY|\u0000/i.test(source)) { return false; }
            source = source.replace(/^\uFEFF/, '').trim()
                .replace(/^<\?xml\s[^?]*\?>\s*/i, '')
                .replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
            return /^<svg(?:\s[^<>]*?)?(?:\/>|>[\s\S]*<\/svg\s*>)\s*$/.test(source);
        }
        default:
            return false;
    }
}

export function decodeImageDataUrl(
    dataUrl: string,
    fallbackMimeType: string,
    maxBytes: number
): { bytes: Buffer; mimeType: string } | { error: 'invalid' | 'unsupported' | 'too-large' } {
    if (typeof dataUrl !== 'string') {
        return { error: 'invalid' };
    }
    const commaIndex = dataUrl.indexOf(',');
    if (commaIndex <= 5 || commaIndex > 1024) {
        return { error: 'invalid' };
    }

    const header = dataUrl.slice(0, commaIndex);
    const dataPart = dataUrl.slice(commaIndex + 1);
    const headerMatch = header.match(/^data:([^;]+)/i);
    const headerMimeType = headerMatch ? headerMatch[1] : '';
    const mimeType = normalizeImageMimeType(headerMimeType || fallbackMimeType);
    if (!mimeType) {
        return { error: 'unsupported' };
    }
    const isBase64 = /;base64(?:;|$)/i.test(header);

    let buffer: Buffer;
    if (isBase64) {
        const maxEncodedLength = Math.ceil(maxBytes / 3) * 4 + 4;
        if (dataPart.length > maxEncodedLength) {
            return { error: 'too-large' };
        }
        const normalizedBase64 = dataPart.replace(/\s/g, '');
        const paddingLength = normalizedBase64.endsWith('==')
            ? 2
            : (normalizedBase64.endsWith('=') ? 1 : 0);
        const estimatedBytes = Math.floor(normalizedBase64.length * 3 / 4) - paddingLength;
        if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes <= 0) {
            return { error: 'invalid' };
        }
        if (estimatedBytes > maxBytes) {
            return { error: 'too-large' };
        }
        buffer = Buffer.from(normalizedBase64, 'base64');
    } else {
        if (dataPart.length > maxBytes * 3) {
            return { error: 'too-large' };
        }
        const decoded = Buffer.allocUnsafe(Math.min(dataPart.length * 3, maxBytes));
        let written = 0;
        for (let index = 0; index < dataPart.length;) {
            if (dataPart[index] === '%') {
                const encoded = dataPart.slice(index + 1, index + 3);
                if (!/^[0-9a-f]{2}$/i.test(encoded)) {
                    return { error: 'invalid' };
                }
                if (written >= decoded.length) {
                    return { error: 'too-large' };
                }
                decoded[written++] = Number.parseInt(encoded, 16);
                index += 3;
            } else {
                const end = dataPart.indexOf('%', index);
                const literal = dataPart.slice(index, end < 0 ? dataPart.length : end);
                const length = Buffer.byteLength(literal, 'utf8');
                if (written + length > maxBytes) {
                    return { error: 'too-large' };
                }
                decoded.write(literal, written, length, 'utf8');
                written += length;
                index += literal.length;
            }
        }
        buffer = decoded.subarray(0, written);
    }

    if (buffer.byteLength <= 0) {
        return { error: 'invalid' };
    }
    if (buffer.byteLength > maxBytes) {
        return { error: 'too-large' };
    }
    return { bytes: buffer, mimeType };
}
