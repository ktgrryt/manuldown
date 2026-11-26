export const DATE_FORMATS = ['YYYYMMDD', 'DDMMYYYY', 'MMDDYYYY'] as const;

export type DateFormat = typeof DATE_FORMATS[number];

export const DEFAULT_DATE_FORMAT: DateFormat = 'YYYYMMDD';

export function resolveDateFormat(value: unknown): DateFormat {
    if (typeof value === 'string' && (DATE_FORMATS as readonly string[]).includes(value)) {
        return value as DateFormat;
    }
    return DEFAULT_DATE_FORMAT;
}

function pad2(value: number): string {
    return String(value).padStart(2, '0');
}

export function formatDatePart(date: Date, format: DateFormat = DEFAULT_DATE_FORMAT, separator = ''): string {
    const resolved = resolveDateFormat(format);
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = pad2(date.getMonth() + 1);
    const day = pad2(date.getDate());
    switch (resolved) {
        case 'DDMMYYYY':
            return [day, month, year].join(separator);
        case 'MMDDYYYY':
            return [month, day, year].join(separator);
        case 'YYYYMMDD':
        default:
            return [year, month, day].join(separator);
    }
}

export function formatTimestampForFilename(timestampMs: number, format: DateFormat = DEFAULT_DATE_FORMAT): string {
    const date = new Date(timestampMs);
    const datePart = formatDatePart(date, format, '');
    const timePart = `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
    return `${datePart}-${timePart}`;
}

export function formatDateTimeForDisplay(timestampMs: number, format: DateFormat = DEFAULT_DATE_FORMAT): string {
    const date = new Date(timestampMs);
    if (!Number.isFinite(date.getTime())) {
        return '';
    }
    return `${formatDatePart(date, format, '/')} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
