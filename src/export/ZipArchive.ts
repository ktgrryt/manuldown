import * as util from 'node:util';
import * as zlib from 'node:zlib';

const deflateRawAsync = util.promisify(zlib.deflateRaw);

const localFileHeaderSignature = 0x04034b50;
const centralDirectoryHeaderSignature = 0x02014b50;
const endOfCentralDirectorySignature = 0x06054b50;

const zipVersionNeeded = 20;
const zipVersionMadeBy = 20;
const utf8FilenameFlag = 0x0800;
const compressionMethodStore = 0;
const compressionMethodDeflate = 8;

const maxZip32Entries = 0xffff;
const maxZip32Size = 0xffffffff;

const crc32Table = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let value = i;
        for (let bit = 0; bit < 8; bit++) {
            value = (value & 1) !== 0 ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
        }
        table[i] = value >>> 0;
    }
    return table;
})();

export interface ZipEntry {
    name: string;
    data: Uint8Array;
    level?: number;
    mtime?: Date;
}

interface PreparedZipEntry {
    nameBytes: Buffer;
    compressedData: Uint8Array;
    uncompressedSize: number;
    compressionMethod: number;
    crc: number;
    dosTime: number;
    dosDate: number;
    localHeaderOffset: number;
}

export function crc32(data: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
        crc = crc32Table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
    const year = date.getFullYear();
    if (!Number.isFinite(year) || year < 1980) {
        return { dosTime: 0, dosDate: 0x0021 };
    }
    const clampedYear = Math.min(year, 2107);
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const seconds = date.getSeconds();

    const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >>> 1) & 0x1f);
    const dosDate = (((clampedYear - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
    return { dosTime, dosDate };
}

export async function createZipArchive(entries: readonly ZipEntry[]): Promise<Buffer> {
    if (entries.length > maxZip32Entries) {
        throw new RangeError(`ZIP archive exceeds maximum entry count (${maxZip32Entries}).`);
    }

    const defaultTime = new Date();
    const prepared: PreparedZipEntry[] = [];
    const seenEntryNames = new Set<string>();
    let currentOffset = 0;

    for (const entry of entries) {
        const nameBytes = Buffer.from(entry.name, 'utf8');
        if (nameBytes.length === 0 || nameBytes.length > 0xffff) {
            throw new RangeError(`Invalid ZIP entry name length: ${nameBytes.length}`);
        }
        if (
            entry.name.includes('\u0000') ||
            entry.name.includes('\\') ||
            entry.name.startsWith('/') ||
            /^[a-z]:/i.test(entry.name) ||
            entry.name.split('/').some(segment =>
                !segment ||
                segment === '.' ||
                segment === '..' ||
                /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(segment.split('.')[0])
            )
        ) {
            throw new RangeError(`Unsafe ZIP entry name: "${entry.name}"`);
        }
        const normalizedKey = entry.name.toLowerCase();
        if (seenEntryNames.has(normalizedKey)) {
            throw new RangeError(`Duplicate ZIP entry name: "${entry.name}"`);
        }
        seenEntryNames.add(normalizedKey);

        const uncompressedSize = entry.data.byteLength;
        if (uncompressedSize > maxZip32Size) {
            throw new RangeError(`ZIP entry "${entry.name}" exceeds ZIP32 size limit.`);
        }

        const requestedLevel = entry.level ?? 6;
        const shouldCompress = requestedLevel > 0 && uncompressedSize > 0;
        const compressionMethod = shouldCompress ? compressionMethodDeflate : compressionMethodStore;
        const compressedData: Uint8Array = shouldCompress
            ? await deflateRawAsync(entry.data, { level: requestedLevel })
            : entry.data;

        if (compressedData.byteLength > maxZip32Size) {
            throw new RangeError(`Compressed ZIP entry "${entry.name}" exceeds ZIP32 size limit.`);
        }
        if (currentOffset > maxZip32Size) {
            throw new RangeError('ZIP archive exceeds ZIP32 offset limit.');
        }

        const { dosTime, dosDate } = encodeDosDateTime(entry.mtime ?? defaultTime);
        prepared.push({
            nameBytes,
            compressedData,
            uncompressedSize,
            compressionMethod,
            crc: crc32(entry.data),
            dosTime,
            dosDate,
            localHeaderOffset: currentOffset,
        });

        currentOffset += 30 + nameBytes.length + compressedData.byteLength;
    }

    const centralDirectoryOffset = currentOffset;
    if (centralDirectoryOffset > maxZip32Size) {
        throw new RangeError('ZIP archive exceeds ZIP32 offset limit.');
    }

    let centralDirectorySize = 0;
    for (const item of prepared) {
        centralDirectorySize += 46 + item.nameBytes.length;
    }
    if (centralDirectorySize > maxZip32Size) {
        throw new RangeError('ZIP central directory exceeds ZIP32 size limit.');
    }

    const output = Buffer.allocUnsafe(centralDirectoryOffset + centralDirectorySize + 22);
    let offset = 0;

    for (const item of prepared) {
        output.writeUInt32LE(localFileHeaderSignature, offset);
        output.writeUInt16LE(zipVersionNeeded, offset + 4);
        output.writeUInt16LE(utf8FilenameFlag, offset + 6);
        output.writeUInt16LE(item.compressionMethod, offset + 8);
        output.writeUInt16LE(item.dosTime, offset + 10);
        output.writeUInt16LE(item.dosDate, offset + 12);
        output.writeUInt32LE(item.crc, offset + 14);
        output.writeUInt32LE(item.compressedData.byteLength, offset + 18);
        output.writeUInt32LE(item.uncompressedSize, offset + 22);
        output.writeUInt16LE(item.nameBytes.length, offset + 26);
        output.writeUInt16LE(0, offset + 28);
        offset += 30;

        item.nameBytes.copy(output, offset);
        offset += item.nameBytes.length;

        output.set(item.compressedData, offset);
        offset += item.compressedData.byteLength;
    }

    for (const item of prepared) {
        output.writeUInt32LE(centralDirectoryHeaderSignature, offset);
        output.writeUInt16LE(zipVersionMadeBy, offset + 4);
        output.writeUInt16LE(zipVersionNeeded, offset + 6);
        output.writeUInt16LE(utf8FilenameFlag, offset + 8);
        output.writeUInt16LE(item.compressionMethod, offset + 10);
        output.writeUInt16LE(item.dosTime, offset + 12);
        output.writeUInt16LE(item.dosDate, offset + 14);
        output.writeUInt32LE(item.crc, offset + 16);
        output.writeUInt32LE(item.compressedData.byteLength, offset + 20);
        output.writeUInt32LE(item.uncompressedSize, offset + 24);
        output.writeUInt16LE(item.nameBytes.length, offset + 28);
        output.writeUInt16LE(0, offset + 30);
        output.writeUInt16LE(0, offset + 32);
        output.writeUInt16LE(0, offset + 34);
        output.writeUInt16LE(0, offset + 36);
        output.writeUInt32LE(0, offset + 38);
        output.writeUInt32LE(item.localHeaderOffset, offset + 42);
        offset += 46;

        item.nameBytes.copy(output, offset);
        offset += item.nameBytes.length;
    }

    output.writeUInt32LE(endOfCentralDirectorySignature, offset);
    output.writeUInt16LE(0, offset + 4);
    output.writeUInt16LE(0, offset + 6);
    output.writeUInt16LE(prepared.length, offset + 8);
    output.writeUInt16LE(prepared.length, offset + 10);
    output.writeUInt32LE(centralDirectorySize, offset + 12);
    output.writeUInt32LE(centralDirectoryOffset, offset + 16);
    output.writeUInt16LE(0, offset + 20);

    return output;
}
