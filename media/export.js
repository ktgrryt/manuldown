// Renders the shared Markdown output in PDF and standalone HTML pages.
window.manulPdfReady = (async () => {
    const root = document.getElementById('pdf-content');
    const config = window.manulPdfConfig;
    const warnings = [];
    const deadline = (promise, label) => Promise.race([promise, new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`${label} timed out. Please try again.`)), 20000);
    })]);
    const formula = (node, tex, displayMode) => {
        try {
            if (!window.katex || typeof window.katex.renderToString !== 'function') {
                throw new Error('KaTeX is unavailable');
            }
            node.innerHTML = window.katex.renderToString(tex, {
                displayMode, throwOnError: true, trust: false, strict: 'ignore', maxSize: 100, maxExpand: 1000,
            });
        } catch {
            node.textContent = tex;
            warnings.push(`Formula could not be rendered: ${tex.slice(0, 80)}`);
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
        window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'default',
            fontFamily: window.getComputedStyle(document.body).fontFamily });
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
        for (const code of [...root.querySelectorAll('pre > code')].filter(el => hasClassCaseInsensitive(el, 'language-mermaid'))) {
            const container = document.createElement('div');
            container.className = 'export-diagram';
            const id = code.parentElement.getAttribute('data-export-block');
            if (id) container.setAttribute('data-export-block', id);
            try {
                const { svg } = await deadline(window.mermaid.render(allocateMermaidId(), code.textContent), 'Diagram rendering');
                // Parse and sanitize in an inert <template> before attaching to the DOM.
                const template = document.createElement('template');
                template.innerHTML = typeof svg === 'string' ? svg : '';
                if (window.ManulDownMermaidSanitizer && typeof window.ManulDownMermaidSanitizer.sanitizeMermaidDomTree === 'function') {
                    window.ManulDownMermaidSanitizer.sanitizeMermaidDomTree(template.content);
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
    for (const node of root.querySelectorAll('pre, li, blockquote, .mdw-callout')) {
        if (node.getBoundingClientRect().height < config.height * .4) node.classList.add('export-keep');
    }
    for (const id of config.breaks) {
        const node = [...root.children].find(child => child.getAttribute('data-export-block') === id);
        if (node && node !== root.firstElementChild) node.classList.add('export-break');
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
