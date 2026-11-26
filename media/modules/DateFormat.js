export const DATE_FORMATS = ['YYYYMMDD', 'DDMMYYYY', 'MMDDYYYY'];
export const DEFAULT_DATE_FORMAT = 'YYYYMMDD';

export function resolveDateFormat(value) {
    return typeof value === 'string' && DATE_FORMATS.includes(value)
        ? value
        : DEFAULT_DATE_FORMAT;
}

function pad2(value) {
    return String(value).padStart(2, '0');
}

export function formatDateTimeForDisplay(timestamp, format = DEFAULT_DATE_FORMAT) {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return '';
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = pad2(date.getMonth() + 1);
    const day = pad2(date.getDate());
    const resolved = resolveDateFormat(format);
    const datePart = resolved === 'DDMMYYYY'
        ? `${day}/${month}/${year}`
        : resolved === 'MMDDYYYY'
            ? `${month}/${day}/${year}`
            : `${year}/${month}/${day}`;
    return `${datePart} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
