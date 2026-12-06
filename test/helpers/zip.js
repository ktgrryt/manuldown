const zlib = require('node:zlib');

const localFileHeaderSignature = 0x04034b50;
const centralDirectoryHeaderSignature = 0x02014b50;
const endOfCentralDirectorySignature = 0x06054b50;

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

function crc32(data) {
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
        crc = crc32Table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(buffer) {
    const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
    for (let offset = buffer.length - 22; offset >= minOffset; offset--) {
        if (buffer.readUInt32LE(offset) !== endOfCentralDirectorySignature) {
            continue;
        }
        const commentLength = buffer.readUInt16LE(offset + 20);
        if (offset + 22 + commentLength === buffer.length) {
            return offset;
        }
    }
    throw new Error('Invalid ZIP archive: End of Central Directory record not found.');
}

function unzipSync(input) {
    const buffer = Buffer.isBuffer(input)
        ? input
        : Buffer.from(input.buffer, input.byteOffset, input.byteLength);

    if (buffer.length < 22) {
        throw new Error('Invalid ZIP archive: data too short.');
    }

    const eocdOffset = findEndOfCentralDirectory(buffer);
    const entryCount = buffer.readUInt16LE(eocdOffset + 10);
    const centralDirectorySize = buffer.readUInt32LE(eocdOffset + 12);
    const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);

    if (centralDirectoryOffset + centralDirectorySize > eocdOffset) {
        throw new Error('Invalid ZIP archive: central directory out of bounds.');
    }

    const result = {};
    let offset = centralDirectoryOffset;

    for (let i = 0; i < entryCount; i++) {
        if (offset + 46 > centralDirectoryOffset + centralDirectorySize) {
            throw new Error('Invalid ZIP archive: truncated central directory header.');
        }
        if (buffer.readUInt32LE(offset) !== centralDirectoryHeaderSignature) {
            throw new Error('Invalid ZIP archive: bad central directory header signature.');
        }

        const compressionMethod = buffer.readUInt16LE(offset + 10);
        const expectedCrc = buffer.readUInt32LE(offset + 16);
        const compressedSize = buffer.readUInt32LE(offset + 20);
        const uncompressedSize = buffer.readUInt32LE(offset + 24);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const commentLength = buffer.readUInt16LE(offset + 32);
        const localHeaderOffset = buffer.readUInt32LE(offset + 42);

        const nameStart = offset + 46;
        const name = buffer.toString('utf8', nameStart, nameStart + nameLength);
        offset = nameStart + nameLength + extraLength + commentLength;

        if (localHeaderOffset + 30 > centralDirectoryOffset) {
            throw new Error(`Invalid ZIP archive: local header out of bounds for "${name}".`);
        }
        if (buffer.readUInt32LE(localHeaderOffset) !== localFileHeaderSignature) {
            throw new Error(`Invalid ZIP archive: bad local file header signature for "${name}".`);
        }

        const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
        const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > centralDirectoryOffset) {
            throw new Error(`Invalid ZIP archive: entry data out of bounds for "${name}".`);
        }

        const compressed = buffer.subarray(dataStart, dataEnd);
        let data;
        if (compressionMethod === 0) {
            data = new Uint8Array(compressed);
        } else if (compressionMethod === 8) {
            const inflated = zlib.inflateRawSync(compressed);
            data = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
        } else {
            throw new Error(`Unsupported ZIP compression method ${compressionMethod} for "${name}".`);
        }

        if (data.byteLength !== uncompressedSize) {
            throw new Error(`ZIP size mismatch for "${name}": expected ${uncompressedSize}, got ${data.byteLength}.`);
        }
        const actualCrc = crc32(data);
        if (actualCrc !== expectedCrc) {
            throw new Error(`ZIP CRC-32 mismatch for "${name}": expected ${expectedCrc}, got ${actualCrc}.`);
        }

        Object.defineProperty(result, name, {
            value: data,
            enumerable: true,
            configurable: true,
            writable: true,
        });
    }

    return result;
}

function strFromU8(bytes) {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
}

module.exports = {
    crc32,
    strFromU8,
    unzipSync,
};
