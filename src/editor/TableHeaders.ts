import type { Token, Tokens } from 'marked';

export interface TableHeaderConfig {
    headerRow: boolean;
    headerCol: boolean;
}

export const DEFAULT_TABLE_HEADERS: Readonly<TableHeaderConfig> = {
    headerRow: true,
    headerCol: false,
};

const TABLE_HEADER_COMMENT_LINE_PATTERN = /^ {0,3}<!--[\t ]*manuldown:table(?:[\t ]+([^\r\n]*))?-->[ \t]*$/i;

/**
 * Parse a single-line ManulDown table header metadata comment:
 *   <!-- manuldown:table header-row="false" header-col="true" -->
 * Returns null if the line is not a valid table metadata comment.
 */
export function parseTableHeaderCommentLine(line: string): TableHeaderConfig | null {
    if (!line || /[\r\n]/.test(line) || !line.includes('-->')) {
        return null;
    }
    const match = TABLE_HEADER_COMMENT_LINE_PATTERN.exec(line);
    if (!match) {
        return null;
    }
    const rawAttrs = (match[1] ?? '').trim();
    if (!rawAttrs || rawAttrs.includes('-->')) {
        return null;
    }

    const seen = new Set<string>();
    let headerRow = DEFAULT_TABLE_HEADERS.headerRow;
    let headerCol = DEFAULT_TABLE_HEADERS.headerCol;
    let cursor = 0;

    while (cursor < rawAttrs.length) {
        while (cursor < rawAttrs.length && /\s/.test(rawAttrs[cursor])) {
            cursor++;
        }
        if (cursor >= rawAttrs.length) {
            break;
        }
        const slice = rawAttrs.slice(cursor);
        const attrMatch = /^(header-row|header-col)\s*=\s*(?:"(true|false)"|'(true|false)')(?=\s|$)/i.exec(slice);
        if (!attrMatch) {
            return null;
        }
        const key = attrMatch[1].toLowerCase();
        if (seen.has(key)) {
            return null;
        }
        seen.add(key);
        const value = (attrMatch[2] || attrMatch[3]).toLowerCase() === 'true';
        if (key === 'header-row') {
            headerRow = value;
        } else {
            headerCol = value;
        }
        cursor += attrMatch[0].length;
    }

    if (seen.size === 0) {
        return null;
    }

    return { headerRow, headerCol };
}

/**
 * Match a leading `<!-- manuldown:table ... -->\n` line at the start of `source`.
 */
export function matchTableHeaderCommentPrefix(
    source: string
): { raw: string; config: TableHeaderConfig; rest: string } | null {
    const newlineIndex = source.indexOf('\n');
    if (newlineIndex < 0) {
        return null;
    }
    const lineEnd = newlineIndex > 0 && source[newlineIndex - 1] === '\r'
        ? newlineIndex - 1
        : newlineIndex;
    const line = source.slice(0, lineEnd);
    const config = parseTableHeaderCommentLine(line);
    if (!config) {
        return null;
    }
    const raw = source.slice(0, newlineIndex + 1);
    return { raw, config, rest: source.slice(newlineIndex + 1) };
}

/**
 * Format table header config into a single-line HTML comment.
 * Returns an empty string for the standard GFM default (headerRow: true, headerCol: false).
 */
export function formatTableHeaderComment(config: TableHeaderConfig): string {
    const attrs: string[] = [];
    if (!config.headerRow) {
        attrs.push('header-row="false"');
    }
    if (config.headerCol) {
        attrs.push('header-col="true"');
    }
    if (attrs.length === 0) {
        return '';
    }
    return `<!-- manuldown:table ${attrs.join(' ')} -->`;
}

/**
 * Read table header configuration from a DOM `<table>` element.
 */
export function readTableHeaderConfigFromNode(table: any): TableHeaderConfig {
    if (!table || typeof table.getAttribute !== 'function') {
        return { ...DEFAULT_TABLE_HEADERS };
    }
    const rowAttr = table.getAttribute('data-mdw-header-row');
    const colAttr = table.getAttribute('data-mdw-header-col');
    return {
        headerRow: rowAttr === 'false' ? false : true,
        headerCol: colAttr === 'true',
    };
}

/**
 * Render a Marked table token using the configured row/column header semantics.
 */
export function renderConfiguredTableHtml(
    tableToken: Tokens.Table,
    parseInline: (tokens: Token[]) => string,
    config: TableHeaderConfig
): string {
    const tableAttrs: string[] = [];
    if (!config.headerRow) {
        tableAttrs.push('data-mdw-header-row="false"');
    }
    if (config.headerCol) {
        tableAttrs.push('data-mdw-header-col="true"');
    }
    const openTable = tableAttrs.length > 0 ? `<table ${tableAttrs.join(' ')}>` : '<table>';

    const renderCell = (
        cell: Tokens.TableCell,
        align: 'center' | 'left' | 'right' | null | undefined,
        isHeaderRow: boolean,
        isColHeader: boolean
    ): string => {
        const tag = isHeaderRow || isColHeader ? 'th' : 'td';
        const scopeAttr = !isHeaderRow && isColHeader ? ' scope="row"' : '';
        const alignAttr = align ? ` align="${align}"` : '';
        return `<${tag}${scopeAttr}${alignAttr}>${parseInline(cell.tokens)}</${tag}>\n`;
    };

    const renderRow = (cells: Tokens.TableCell[], isHeaderRow: boolean): string => {
        let rowHtml = '<tr>\n';
        for (let colIndex = 0; colIndex < cells.length; colIndex++) {
            const isColHeader = !isHeaderRow && config.headerCol && colIndex === 0;
            rowHtml += renderCell(cells[colIndex], tableToken.align[colIndex], isHeaderRow, isColHeader);
        }
        rowHtml += '</tr>\n';
        return rowHtml;
    };

    if (config.headerRow) {
        const headHtml = `<thead>\n${renderRow(tableToken.header, true)}</thead>\n`;
        let bodyRowsHtml = '';
        for (const row of tableToken.rows) {
            bodyRowsHtml += renderRow(row, false);
        }
        const bodyHtml = bodyRowsHtml ? `<tbody>${bodyRowsHtml}</tbody>` : '';
        return `${openTable}\n${headHtml}${bodyHtml}</table>\n`;
    }

    let bodyRowsHtml = renderRow(tableToken.header, false);
    for (const row of tableToken.rows) {
        bodyRowsHtml += renderRow(row, false);
    }
    return `${openTable}\n<tbody>\n${bodyRowsHtml}</tbody></table>\n`;
}
