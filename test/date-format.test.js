const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
    DATE_FORMATS,
    DEFAULT_DATE_FORMAT,
    formatDatePart,
    formatDateTimeForDisplay,
    formatTimestampForFilename,
    resolveDateFormat,
} = require('../out/utils/dateFormat');

const webviewDateFormatSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'modules', 'DateFormat.js'),
    'utf8'
);
const webviewDateFormatModulePromise = import(
    `data:text/javascript;base64,${Buffer.from(webviewDateFormatSource).toString('base64')}`
);

test('resolveDateFormat accepts supported formats and falls back to YYYYMMDD', () => {
    assert.equal(DEFAULT_DATE_FORMAT, 'YYYYMMDD');
    assert.deepEqual([...DATE_FORMATS], ['YYYYMMDD', 'DDMMYYYY', 'MMDDYYYY']);
    for (const format of DATE_FORMATS) {
        assert.equal(resolveDateFormat(format), format);
    }
    for (const invalid of [undefined, null, '', 'yyyymmdd', 'YYYY-MM-DD', 'DD-MM-YYYY', 123, {}]) {
        assert.equal(resolveDateFormat(invalid), 'YYYYMMDD');
    }
});

test('date formatting helpers support YYYYMMDD, DDMMYYYY, and MMDDYYYY for display and filenames', async () => {
    const webviewModule = await webviewDateFormatModulePromise;
    const sample = new Date(2026, 0, 5, 9, 8, 7); // 2026-01-05 09:08:07 local time
    const ts = sample.getTime();

    assert.equal(formatDatePart(sample, 'YYYYMMDD'), '20260105');
    assert.equal(formatDatePart(sample, 'DDMMYYYY'), '05012026');
    assert.equal(formatDatePart(sample, 'MMDDYYYY'), '01052026');

    assert.equal(formatTimestampForFilename(ts, 'YYYYMMDD'), '20260105-090807');
    assert.equal(formatTimestampForFilename(ts, 'DDMMYYYY'), '05012026-090807');
    assert.equal(formatTimestampForFilename(ts, 'MMDDYYYY'), '01052026-090807');
    assert.equal(formatTimestampForFilename(ts), '20260105-090807');

    assert.equal(formatDateTimeForDisplay(ts, 'YYYYMMDD'), '2026/01/05 09:08');
    assert.equal(formatDateTimeForDisplay(ts, 'DDMMYYYY'), '05/01/2026 09:08');
    assert.equal(formatDateTimeForDisplay(ts, 'MMDDYYYY'), '01/05/2026 09:08');
    assert.equal(formatDateTimeForDisplay(Number.NaN, 'DDMMYYYY'), '');

    // Host and webview formatters stay in sync.
    assert.deepEqual(webviewModule.DATE_FORMATS, [...DATE_FORMATS]);
    for (const format of DATE_FORMATS) {
        assert.equal(webviewModule.resolveDateFormat(format), format);
        assert.equal(
            webviewModule.formatDateTimeForDisplay(ts, format),
            formatDateTimeForDisplay(ts, format)
        );
    }
    assert.equal(webviewModule.resolveDateFormat('invalid'), 'YYYYMMDD');
    assert.equal(webviewModule.formatDateTimeForDisplay(Number.NaN, 'MMDDYYYY'), '');
});

test('package.json contributes manulDown.dateFormat with matching enum and default', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const prop = manifest.contributes.configuration.properties['manulDown.dateFormat'];
    assert.ok(prop);
    assert.equal(prop.default, DEFAULT_DATE_FORMAT);
    assert.deepEqual(prop.enum, [...DATE_FORMATS]);
});
