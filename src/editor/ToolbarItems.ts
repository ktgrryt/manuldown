export type ToolbarItemPlacement = 'toolbar' | 'menu' | 'hidden';

export const toolbarItemPlacements = ['toolbar', 'menu', 'hidden'] as const;

export const toolbarItemDefaults = {
    bold: 'toolbar' as ToolbarItemPlacement,
    italic: 'toolbar' as ToolbarItemPlacement,
    strikethrough: 'toolbar' as ToolbarItemPlacement,
    inlinecode: 'toolbar' as ToolbarItemPlacement,
    h1: 'toolbar' as ToolbarItemPlacement,
    h2: 'toolbar' as ToolbarItemPlacement,
    h3: 'toolbar' as ToolbarItemPlacement,
    h4: 'hidden' as ToolbarItemPlacement,
    h5: 'hidden' as ToolbarItemPlacement,
    h6: 'hidden' as ToolbarItemPlacement,
    ul: 'toolbar' as ToolbarItemPlacement,
    ol: 'toolbar' as ToolbarItemPlacement,
    checkbox: 'toolbar' as ToolbarItemPlacement,
    quote: 'toolbar' as ToolbarItemPlacement,
    codeblock: 'toolbar' as ToolbarItemPlacement,
    table: 'toolbar' as ToolbarItemPlacement,
    link: 'hidden' as ToolbarItemPlacement,
    image: 'hidden' as ToolbarItemPlacement,
    footnote: 'hidden' as ToolbarItemPlacement,
    math: 'hidden' as ToolbarItemPlacement,
    mathblock: 'hidden' as ToolbarItemPlacement,
    transcribe: 'toolbar' as ToolbarItemPlacement,
    backlinks: 'menu' as ToolbarItemPlacement,
    export: 'menu' as ToolbarItemPlacement,
    cleanupImages: 'hidden' as ToolbarItemPlacement,
    settings: 'menu' as ToolbarItemPlacement,
};

export type ToolbarItemKey = keyof typeof toolbarItemDefaults;
export type ToolbarItems = Record<ToolbarItemKey, ToolbarItemPlacement>;

function isToolbarItemPlacement(value: unknown): value is ToolbarItemPlacement {
    return value === 'toolbar' || value === 'menu' || value === 'hidden';
}

export function resolveToolbarItems(value: unknown): ToolbarItems {
    const items: ToolbarItems = { ...toolbarItemDefaults };
    if (!value || typeof value !== 'object' || Array.isArray(value)) { return items; }
    for (const key of Object.keys(items) as ToolbarItemKey[]) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) { continue; }
        const selected = (value as Record<string, unknown>)[key];
        if (isToolbarItemPlacement(selected)) {
            items[key] = selected;
        } else if (typeof selected === 'boolean') {
            items[key] = selected ? 'toolbar' : 'hidden';
        }
    }
    return items;
}

export function hasVisibleToolbarItems(items: ToolbarItems): boolean {
    return Object.values(items).some(placement => placement !== 'hidden');
}
