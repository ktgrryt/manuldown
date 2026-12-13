/**
 * Neutralize characters that VS Code renders as clickable links
 * (`[label](command:...)`, `[label](https://...)`, `[label](file:...)`)
 * or codicons (`$(icon)`) inside non-modal notification messages, and strip
 * control and BiDi override characters.
 */
export function sanitizeNotificationText(value: unknown, maxLength = 300): string {
    const text = String(value ?? '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\[/g, '\uFF3B')
        .replace(/\]/g, '\uFF3D')
        .replace(/\$\(/g, '$ (')
        .trim();
    if (maxLength > 0 && text.length > maxLength) {
        return `${text.slice(0, maxLength - 1)}\u2026`;
    }
    return text;
}
