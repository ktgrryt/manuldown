const assert = require('node:assert/strict');
const test = require('node:test');
const { crc32, createZipArchive } = require('../out/export/ZipArchive');
const { unzipSync, strFromU8 } = require('./helpers/zip');

test('crc32 matches standard IEEE 802.3 test vectors', () => {
    assert.equal(crc32(Buffer.alloc(0)), 0x00000000);
    assert.equal(crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);
    assert.equal(crc32(Buffer.from('手順書', 'utf8')), 0x1a7e3470);
});

test('createZipArchive writes valid stored, deflated, empty, and UTF-8 entries', async () => {
    const repeatedText = 'ManulDown ZIP compression test line.\n'.repeat(100);
    const binaryBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const archive = await createZipArchive([
        {
            name: '手順.md',
            data: Buffer.from(repeatedText, 'utf8'),
            level: 6,
            mtime: new Date(2026, 11, 6, 11, 30, 42),
        },
        {
            name: 'images/図 1.png',
            data: binaryBytes,
            level: 0,
            mtime: new Date(1970, 0, 1, 0, 0, 0),
        },
        {
            name: 'empty.txt',
            data: new Uint8Array(0),
            level: 6,
        },
    ]);

    const parts = unzipSync(archive);
    assert.deepEqual(Object.keys(parts), ['手順.md', 'images/図 1.png', 'empty.txt']);
    assert.equal(strFromU8(parts['手順.md']), repeatedText);
    assert.deepEqual(parts['images/図 1.png'], binaryBytes);
    assert.equal(parts['empty.txt'].byteLength, 0);

    // Local header for the first entry should use DEFLATE (method 8) and UTF-8 flag (0x0800).
    assert.equal(archive.readUInt32LE(0), 0x04034b50);
    assert.equal(archive.readUInt16LE(6), 0x0800);
    assert.equal(archive.readUInt16LE(8), 8);
    assert.ok(archive.readUInt32LE(18) < archive.readUInt32LE(22), 'deflated entry is smaller than raw text');

    // Second local header (stored PNG) should use STORE (method 0) and clamped DOS date 1980-01-01.
    const firstNameLen = archive.readUInt16LE(26);
    const firstCompressedSize = archive.readUInt32LE(18);
    const secondOffset = 30 + firstNameLen + firstCompressedSize;
    assert.equal(archive.readUInt32LE(secondOffset), 0x04034b50);
    assert.equal(archive.readUInt16LE(secondOffset + 6), 0x0800);
    assert.equal(archive.readUInt16LE(secondOffset + 8), 0);
    assert.equal(archive.readUInt16LE(secondOffset + 10), 0);
    assert.equal(archive.readUInt16LE(secondOffset + 12), 0x0021);
});

test('createZipArchive produces a valid empty archive and rejects invalid entry names', async () => {
    const emptyArchive = await createZipArchive([]);
    assert.equal(emptyArchive.length, 22);
    assert.deepEqual(unzipSync(emptyArchive), {});

    await assert.rejects(
        createZipArchive([{ name: '', data: new Uint8Array(0) }]),
        /Invalid ZIP entry name length/
    );
});
