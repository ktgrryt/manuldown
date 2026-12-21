// Renders the shared Markdown output in PDF and standalone HTML pages.
window.manulPdfReady = (async () => {
    const root = document.getElementById('pdf-content');
    const config = window.manulPdfConfig;
    const warnings = [];
    const deadline = (promise, label) => Promise.race([promise, new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`${label} timed out. Please try again.`)), 20000);
    })]);
    const MAX_EXPORT_EQUATIONS = 500;
    const MAX_EXPORT_EQUATION_CHARS = 16_384;
    const MAX_EXPORT_MERMAID_DIAGRAMS = 200;
    const MAX_EXPORT_MERMAID_CHARS = 50_000;
    let renderedEquations = 0;
    const formula = (node, tex, displayMode) => {
        const source = String(tex || '');
        if (renderedEquations >= MAX_EXPORT_EQUATIONS || source.length > MAX_EXPORT_EQUATION_CHARS) {
            node.textContent = source;
            warnings.push('Some formulas were kept as plain text because the export formula limit was exceeded.');
            return;
        }
        renderedEquations++;
        try {
            if (!window.katex || typeof window.katex.renderToString !== 'function') {
                throw new Error('KaTeX is unavailable');
            }
            node.innerHTML = window.katex.renderToString(source, {
                displayMode, throwOnError: true, trust: false, strict: 'ignore', maxSize: 100, maxExpand: 1000,
            });
        } catch {
            node.textContent = source;
            warnings.push(`Formula could not be rendered: ${source.slice(0, 80)}`);
        }
    };
    const hasClassCaseInsensitive = (element, target) =>
        Array.from(element.classList).some(cls => cls.toLowerCase() === target);
    for (const node of root.querySelectorAll('[data-mdw-math]')) {
        formula(node, node.textContent, node.getAttribute('data-mdw-math') === 'display');
    }
    for (const code of [...root.querySelectorAll('pre > code')].filter(el => hasClassCaseInsensitive(el, 'language-math'))) {
        const block = document.createElement('div');
        block.className = 'export-math';
        const id = code.parentElement.getAttribute('data-export-block');
        if (id) block.setAttribute('data-export-block', id);
        formula(block, code.textContent, true);
        code.parentElement.replaceWith(block);
    }
    if (window.Prism) {
        window.Prism.manual = true;
    }
    if (window.Prism && typeof window.Prism.highlightElement === 'function') {
        const MAX_PRISM_HIGHLIGHT_CHARS = 100_000;
        const MAX_PRISM_HIGHLIGHT_LINE_CHARS = 4096;
        for (const code of root.querySelectorAll('pre > code')) {
            if (hasClassCaseInsensitive(code, 'language-mermaid')) continue;
            if (code.parentElement?.hasAttribute('data-mdw-opaque-kind')) continue;
            const sourceText = code.textContent || '';
            if (sourceText.length > MAX_PRISM_HIGHLIGHT_CHARS) continue;
            let hasLongLine = false;
            for (const line of sourceText.split('\n')) {
                if (line.length > MAX_PRISM_HIGHLIGHT_LINE_CHARS) {
                    hasLongLine = true;
                    break;
                }
            }
            if (hasLongLine) continue;
            try {
                window.Prism.highlightElement(code);
            } catch (_error) {
                // Keep plain unhighlighted code text when a Prism grammar fails.
            }
        }
    }
    await deadline(document.fonts.ready, 'Font loading');
    if (window.mermaid && typeof window.mermaid.initialize === 'function' && typeof window.mermaid.render === 'function') {
        window.mermaid.initialize({
            startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'default',
            secure: [
                'secure', 'securityLevel', 'startOnLoad', 'maxTextSize',
                'suppressErrorRendering', 'maxEdges', 'themeCSS',
                'fontFamily', 'altFontFamily', 'themeVariables',
                'dompurifyConfig',
            ],
            fontFamily: window.getComputedStyle(document.body).fontFamily,
        });
        let sequence = 0;
        const allocateMermaidId = () => {
            let candidate;
            do {
                candidate = `mdw-export-diagram-${sequence++}-${Math.random().toString(36).slice(2, 8)}`;
            } while (
                document.getElementById(candidate) ||
                document.getElementById(`d${candidate}`) ||
                document.getElementById(`i${candidate}`)
            );
            return candidate;
        };
        let renderedDiagrams = 0;
        for (const code of [...root.querySelectorAll('pre > code')].filter(el => hasClassCaseInsensitive(el, 'language-mermaid'))) {
            const diagramSource = code.textContent || '';
            if (renderedDiagrams >= MAX_EXPORT_MERMAID_DIAGRAMS || diagramSource.length > MAX_EXPORT_MERMAID_CHARS) {
                warnings.push('Some diagrams were kept as plain text because the export diagram limit was exceeded.');
                continue;
            }
            renderedDiagrams++;
            const container = document.createElement('div');
            container.className = 'export-diagram';
            const id = code.parentElement.getAttribute('data-export-block');
            if (id) container.setAttribute('data-export-block', id);
            try {
                const diagramId = allocateMermaidId();
                const { svg } = await deadline(window.mermaid.render(diagramId, diagramSource), 'Diagram rendering');
                // Parse and sanitize in an inert <template> before attaching to the DOM.
                const template = document.createElement('template');
                template.innerHTML = typeof svg === 'string' ? svg : '';
                if (window.ManulDownMermaidSanitizer && typeof window.ManulDownMermaidSanitizer.sanitizeMermaidDomTree === 'function') {
                    const svgEl = template.content.querySelector('svg');
                    const rootId = svgEl?.getAttribute('id') || diagramId;
                    const idMap = new Map();
                    for (const node of template.content.querySelectorAll('[id]')) {
                        const rawId = node.getAttribute('id');
                        if (!rawId) continue;
                        if (rawId === rootId || rawId.startsWith(`${rootId}-`)) {
                            idMap.set(rawId, rawId);
                        } else {
                            idMap.set(rawId, `${rootId}-${rawId}`);
                        }
                    }
                    const replaceIds = text => text.replace(/#([A-Za-z0-9_.:-]+)/g, (match, id) =>
                        idMap.has(id) ? `#${idMap.get(id)}` : match
                    );
                    window.ManulDownMermaidSanitizer.sanitizeMermaidDomTree(template.content, {
                        idMap,
                        transformText: replaceIds,
                        scopeSelector: rootId ? `#${rootId}` : '',
                    });
                } else {
                    template.innerHTML = '';
                }
                container.replaceChildren(template.content);
                code.parentElement.replaceWith(container);
            } catch {
                warnings.push(`Diagram could not be rendered: ${code.textContent.slice(0, 80)}`);
            }
        }
        // Mermaid may append a diagnostic SVG on a syntax error.
        for (const child of [...document.body.children]) {
            if (child !== root && child.tagName !== 'SCRIPT') child.remove();
        }
    }
    await deadline(Promise.all([...root.querySelectorAll('img')].map(image => new Promise(resolve => {
        if (image.complete) return resolve();
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', resolve, { once: true });
    }))), 'Image loading');
    for (const image of root.querySelectorAll('img')) {
        if (!image.naturalWidth) {
            const alt = document.createElement('span');
            alt.className = 'export-missing-image';
            alt.textContent = `[Image unavailable: ${image.alt || 'image'}]`;
            image.replaceWith(alt);
            warnings.push('An image could not be decoded. Its alternative text is shown.');
        }
    }
    await deadline(document.fonts.ready, 'Font loading');
    if (config.format === 'html') return [...new Set(warnings)];
    const blockById = new Map([...root.querySelectorAll('[data-export-block]')].map(node => [node.getAttribute('data-export-block'), node]));
    for (const id of config.breaks) {
        const node = blockById.get(id);
        if (node && node !== root.firstElementChild) node.classList.add('export-break');
    }
    const headingBreakMax = { none: 0, h1: 1, h2: 2, h3: 3 }[config.headingBreaks] || 0;
    if (headingBreakMax > 0) {
        let seenContent = false;
        let lastHeadingLevel = 0;
        for (const child of root.children) {
            if (child.matches('p[data-mdw-blankline]')) continue;
            if (!child.classList.contains('export-block')) {
                seenContent = true;
                lastHeadingLevel = 0;
                continue;
            }
            const heading = child.classList.contains('export-heading') ? child.firstElementChild : null;
            const level = heading && /^H([1-6])$/.test(heading.tagName) ? Number(heading.tagName[1]) : 0;
            if (level > 0) {
                if (seenContent && level <= headingBreakMax && !(lastHeadingLevel > 0 && lastHeadingLevel < level)) {
                    child.classList.add('export-auto-break');
                }
                seenContent = true;
                lastHeadingLevel = level;
            } else {
                seenContent = true;
                lastHeadingLevel = 0;
            }
        }
    }
    const hasForcedBreak = node => !!node?.classList && (node.classList.contains('export-break') || node.classList.contains('export-auto-break'));
    const hasDescendantBreak = node => !!node?.querySelector?.('.export-break, .export-auto-break');
    const isBlankline = node => node?.matches?.('p[data-mdw-blankline]');
    const isHeadingBlock = node => node?.classList?.contains('export-heading');
    const children = [...root.children];
    // Shrink a tall image or diagram directly after a heading chain so the heading
    // does not detach onto the previous page when heading + media exceeds one page.
    for (let i = 0; i < children.length; ) {
        if (!isHeadingBlock(children[i])) { i++; continue; }
        const chainStart = children[i];
        let cursor = i + 1;
        while (cursor < children.length) {
            const current = children[cursor];
            if (hasForcedBreak(current)) break;
            if (isHeadingBlock(current) || isBlankline(current)) { cursor++; continue; }
            break;
        }
        const target = children[cursor];
        if (target && !hasForcedBreak(target) && target.classList?.contains('export-block')) {
            const media = target.querySelector(':scope > .export-diagram > svg') ||
                (target.querySelectorAll('img').length === 1 ? target.querySelector(':scope > p > img') : null);
            if (media) {
                const targetRect = target.getBoundingClientRect();
                const combinedHeight = targetRect.bottom - chainStart.getBoundingClientRect().top;
                if (combinedHeight > config.height - 16) {
                    const mediaRect = media.getBoundingClientRect();
                    const overhead = combinedHeight - mediaRect.height;
                    const available = Math.floor(config.height - overhead - 16);
                    if (available >= config.height * .4 && available < mediaRect.height) {
                        media.style.maxHeight = `${available}px`;
                    }
                }
            }
        }
        i = cursor;
    }
    const markKeep = node => {
        node.classList.add('export-keep');
        if (node.parentElement?.classList.contains('export-block') && !hasDescendantBreak(node.parentElement)) {
            node.parentElement.classList.add('export-keep');
        }
    };
    for (const node of root.querySelectorAll('pre, li, blockquote, .mdw-callout, table, ul, ol, .mdw-footnote-definition, .mdw-toc-block')) {
        if (hasDescendantBreak(node)) continue;
        if (node.getBoundingClientRect().height < config.height * .4) markKeep(node);
    }
    for (const node of root.querySelectorAll('.export-block > .export-math, .export-block > .export-diagram')) {
        if (node.getBoundingClientRect().height < config.height) markKeep(node);
    }
    for (const paragraph of root.querySelectorAll('.export-block > p')) {
        if (!paragraph.querySelector('img')) continue;
        const height = paragraph.getBoundingClientRect().height;
        const text = (paragraph.textContent || '').trim();
        if (height < config.height * .4 || (height < config.height * .85 && text.length <= 200)) {
            markKeep(paragraph);
        }
    }
    // Keep extra blank lines immediately after headings attached to the following content
    // so break-after: avoid-page on the heading cannot strand it above a blank line.
    for (let i = 0; i < children.length; i++) {
        if (!isHeadingBlock(children[i])) continue;
        const blanks = [];
        let cursor = i + 1;
        while (cursor < children.length && isBlankline(children[cursor])) {
            blanks.push(children[cursor]);
            cursor++;
        }
        const nextBlock = children[cursor];
        if (!blanks.length || !nextBlock || hasForcedBreak(nextBlock)) continue;
        const blankHeight = blanks.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0);
        if (blankHeight < config.height * .2) {
            for (const blank of blanks) {
                blank.classList.add('export-keep', 'export-keep-after');
            }
        }
    }
    // Keep short lead-in lines ending with a colon attached to the structured block they introduce.
    const isStructuredTarget = block => {
        if (!block?.classList?.contains('export-block') || block.classList.contains('export-heading')) return false;
        const first = block.firstElementChild;
        if (!first) return false;
        if (first.matches('ul, ol, pre, table, blockquote, .mdw-callout, .export-diagram, .export-math, .mdw-toc-block')) {
            return true;
        }
        return first.tagName === 'P' && !!first.querySelector('img');
    };
    const isUnbreakableBlock = block =>
        block.classList.contains('export-keep') ||
        !!block.querySelector(':scope > .export-diagram, :scope > .export-math, :scope > p > img');
    const bodyLineHeight = parseFloat(window.getComputedStyle(document.body).lineHeight) || 22;
    for (let i = 0; i < children.length; i++) {
        const block = children[i];
        if (!block.classList.contains('export-block') || block.classList.contains('export-heading')) continue;
        const paragraph = block.firstElementChild;
        if (!paragraph || paragraph.tagName !== 'P' || block.children.length !== 1 || paragraph.querySelector('img')) continue;
        const text = (paragraph.textContent || '').trim();
        if (!text || !/[:：]$/.test(text)) continue;
        const blockHeight = block.getBoundingClientRect().height;
        if (blockHeight > bodyLineHeight * 2.6) continue;
        const blanks = [];
        let cursor = i + 1;
        while (cursor < children.length && isBlankline(children[cursor])) {
            blanks.push(children[cursor]);
            cursor++;
        }
        const nextBlock = children[cursor];
        if (!nextBlock || hasForcedBreak(nextBlock) || !isStructuredTarget(nextBlock)) continue;
        const blankHeight = blanks.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0);
        if (blankHeight >= config.height * .2) continue;
        if (isUnbreakableBlock(nextBlock) &&
            blockHeight + blankHeight + nextBlock.getBoundingClientRect().height > config.height - 8) {
            continue;
        }
        block.classList.add('export-keep', 'export-keep-after');
        for (const blank of blanks) {
            blank.classList.add('export-keep', 'export-keep-after');
        }
    }
    if (config.probePrefix) {
        const blocks = [...root.querySelectorAll(':scope > .export-block')];
        for (const [index, block] of blocks.entries()) {
            const probe = document.createElement('a');
            probe.className = 'export-boundary-probe';
            probe.href = config.probePrefix + block.getAttribute('data-export-block');
            probe.setAttribute('aria-hidden', 'true');
            block.prepend(probe);
            if (blocks[index + 1]) {
                const end = document.createElement('a');
                end.className = 'export-boundary-probe export-boundary-end-probe';
                end.href = config.probePrefix + blocks[index + 1].getAttribute('data-export-block') + '/previous-end';
                end.setAttribute('aria-hidden', 'true');
                block.appendChild(end);
            }
        }
        for (const list of root.querySelectorAll(':scope > .export-block > ul, :scope > .export-block > ol')) {
            const items = [...list.children].filter(child => child.tagName === 'LI');
            for (let index = 1; index < items.length; index++) {
                const item = items[index];
                const id = item.getAttribute('data-export-block');
                if (!id) continue;
                const probe = document.createElement('a');
                probe.className = 'export-boundary-probe';
                probe.href = config.probePrefix + id;
                probe.setAttribute('aria-hidden', 'true');
                item.prepend(probe);
                const end = document.createElement('a');
                end.className = 'export-boundary-probe export-boundary-end-probe';
                end.href = config.probePrefix + id + '/previous-end';
                end.setAttribute('aria-hidden', 'true');
                items[index - 1].appendChild(end);
            }
        }
        for (const table of root.querySelectorAll(':scope > .export-block > table')) {
            const tbody = [...table.children].find(child => child.tagName === 'TBODY') || table;
            const rows = [...tbody.children].filter(child => child.tagName === 'TR');
            for (let index = 1; index < rows.length; index++) {
                const row = rows[index];
                const id = row.getAttribute('data-export-block');
                const cell = row.firstElementChild;
                const prevCell = rows[index - 1]?.firstElementChild;
                if (!id || !cell) continue;
                const rowRect = row.getBoundingClientRect();
                const cellRect = cell.getBoundingClientRect();
                const probe = document.createElement('a');
                probe.className = 'export-boundary-probe';
                probe.href = config.probePrefix + id;
                probe.setAttribute('aria-hidden', 'true');
                probe.style.width = `${Math.max(1, Math.floor(rowRect.right - cellRect.left - 1))}px`;
                cell.prepend(probe);
                if (prevCell) {
                    const end = document.createElement('a');
                    end.className = 'export-boundary-probe export-boundary-end-probe';
                    end.href = config.probePrefix + id + '/previous-end';
                    end.setAttribute('aria-hidden', 'true');
                    prevCell.appendChild(end);
                }
            }
        }
    }
    for (const row of root.querySelectorAll('tr')) {
        if (row.getBoundingClientRect().height > config.height - 2) {
            throw new Error('A table row is taller than one page. Use landscape, narrower margins, or shorten that row.');
        }
    }
    for (const node of root.querySelectorAll('.katex-display, .export-diagram, pre, table')) {
        if (node.scrollWidth > config.width + 3) {
            throw new Error('Some content is wider than the page. Try landscape or narrower margins.');
        }
    }
    return [...new Set(warnings)];
})();
