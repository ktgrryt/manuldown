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
        window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default',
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
                const forbiddenTags = new Set([
                    'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
                    'base', 'link', 'meta', 'form', 'input', 'button', 'select', 'textarea',
                    'audio', 'video', 'source', 'track', 'animate', 'animatemotion',
                    'animatetransform', 'set', 'handler', 'listener', 'portal', 'noscript',
                ]);
                const forbiddenAttrs = new Set([
                    'target', 'src', 'srcset', 'poster', 'action', 'formaction',
                    'ping', 'background', 'dynsrc', 'lowsrc', 'data', 'codebase',
                    'cite', 'archive',
                ]);
                const cssPresentationAttrs = new Set([
                    'fill', 'stroke', 'filter', 'clip-path', 'mask',
                    'marker', 'marker-start', 'marker-mid', 'marker-end',
                    'color', 'stop-color', 'flood-color', 'lighting-color',
                    'background-image',
                ]);
                const replaceCssCalls = (text, pattern, replacement) => {
                    let result = '';
                    let lastIndex = 0;
                    pattern.lastIndex = 0;
                    let match;
                    while ((match = pattern.exec(text)) !== null) {
                        result += text.slice(lastIndex, match.index);
                        let depth = 1;
                        let i = pattern.lastIndex;
                        const argStart = i;
                        let quote = '';
                        while (i < text.length && depth > 0) {
                            const ch = text[i];
                            if (quote) {
                                if (ch === '\\' && i + 1 < text.length) { i += 2; continue; }
                                if (ch === quote) quote = '';
                            } else if (ch === '"' || ch === '\'') {
                                quote = ch;
                            } else if (ch === '(') {
                                depth++;
                            } else if (ch === ')') {
                                depth--;
                            }
                            i++;
                        }
                        const innerArg = depth === 0 ? text.slice(argStart, i - 1) : text.slice(argStart, i);
                        result += typeof replacement === 'function' ? replacement(innerArg) : replacement;
                        lastIndex = i;
                        pattern.lastIndex = i;
                    }
                    return lastIndex === 0 ? text : result + text.slice(lastIndex);
                };
                const normalizeCss = text => String(text || '').replace(/\r\n?|\f/g, '\n');
                const decodeCss = text => normalizeCss(text).replace(/\\([0-9a-f]{1,6})[\t\n ]?|\\([^\n])/gi, (_m, hex, lit) => {
                    if (hex) {
                        const cp = Number.parseInt(hex, 16);
                        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
                    }
                    return lit || '';
                });
                const hasDisallowedUrl = text => {
                    const urlPattern = /url\s*\(/gi;
                    let match;
                    while ((match = urlPattern.exec(text)) !== null) {
                        let depth = 1;
                        let i = urlPattern.lastIndex;
                        const argStart = i;
                        let quote = '';
                        while (i < text.length && depth > 0) {
                            const ch = text[i];
                            if (quote) {
                                if (ch === '\\' && i + 1 < text.length) { i += 2; continue; }
                                if (ch === quote) quote = '';
                            } else if (ch === '"' || ch === '\'') {
                                quote = ch;
                            } else if (ch === '(') {
                                depth++;
                            } else if (ch === ')') {
                                depth--;
                            }
                            i++;
                        }
                        if (depth !== 0) return true;
                        const cleaned = text.slice(argStart, i - 1).trim().replace(/^['"]|['"]$/g, '').trim();
                        if (!/^#[A-Za-z0-9_.:-]+$/.test(cleaned)) return true;
                        urlPattern.lastIndex = i;
                    }
                    return false;
                };
                const sanitizeCss = cssText => {
                    let sanitized = normalizeCss(cssText);
                    for (let pass = 0; pass < 8; pass++) {
                        const previous = sanitized;
                        sanitized = sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
                        if (sanitized.includes('\\')) {
                            const decoded = decodeCss(sanitized);
                            if (/@import\b|url\s*\(|(?:(?:-webkit-)?image-set|image|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:/i.test(decoded)) {
                                sanitized = decoded;
                            }
                        }
                        sanitized = sanitized.replace(/@import\b[\s\S]*?(?:;|$)/gi, ' ');
                        sanitized = replaceCssCalls(sanitized, /url\s*\(/gi, rawArg => {
                            const cleaned = String(rawArg || '').trim().replace(/^['"]|['"]$/g, '').trim();
                            return /^#[A-Za-z0-9_.:-]+$/.test(cleaned) ? `url(${cleaned})` : 'none';
                        });
                        sanitized = replaceCssCalls(sanitized, /(?:(?:-webkit-)?image-set|image|expression)\s*\(/gi, 'none');
                        sanitized = sanitized
                            .replace(/(?:-moz-binding|behavior)\s*:[^;{}]+/gi, ' ')
                            .replace(/javascript\s*:/gi, ' ');
                        if (sanitized === previous) break;
                    }
                    const finalDecoded = decodeCss(sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ''));
                    if (/@import\b|(?:(?:-webkit-)?image-set|image|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:/i.test(finalDecoded) || hasDisallowedUrl(finalDecoded)) {
                        return '';
                    }
                    return sanitized;
                };
                // Parse and sanitize in an inert <template> before attaching to the DOM.
                const template = document.createElement('template');
                template.innerHTML = typeof svg === 'string' ? svg : '';
                for (const element of Array.from(template.content.querySelectorAll('*'))) {
                    const tagName = String(element.tagName || '').toLowerCase();
                    if (forbiddenTags.has(tagName)) {
                        element.remove();
                        continue;
                    }
                    for (const attribute of Array.from(element.attributes)) {
                        const lowerName = attribute.name.toLowerCase();
                        if (lowerName.startsWith('on') || forbiddenAttrs.has(lowerName)) {
                            element.removeAttribute(attribute.name);
                        } else if ((lowerName === 'href' || lowerName === 'xlink:href') && !attribute.value.trim().startsWith('#')) {
                            element.removeAttribute(attribute.name);
                        } else if (lowerName === 'style') {
                            const cleaned = sanitizeCss(attribute.value);
                            if (cleaned.trim()) element.setAttribute(attribute.name, cleaned);
                            else element.removeAttribute(attribute.name);
                        } else if (
                            cssPresentationAttrs.has(lowerName) ||
                            String(attribute.value || '').includes('\\') ||
                            /url\s*\(|(?:(?:-webkit-)?image-set|image)\s*\(|javascript\s*:|expression\s*\(/i.test(String(attribute.value || ''))
                        ) {
                            element.setAttribute(attribute.name, sanitizeCss(attribute.value));
                        }
                    }
                    if (tagName === 'style') {
                        element.textContent = sanitizeCss(element.textContent || '');
                    }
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
