// @ts-nocheck
/**
 * ペースト・ドラッグ＆ドロップ・Markdownパース挿入コントローラ
 */
import {
    createFrontMatterBlock,
    findLeadingFrontMatterBlock,
    parseLeadingFrontMatterText,
} from './FrontMatterHelper.js';

export function createPasteController(deps) {
    const {
        MAX_IMPORTED_IMAGE_BYTES,
        applyImageRenderSizeFromAlt,
        applyImageRenderSizes,
        applyImageSourcePolicy,
        beginImageInsertionRequest,
        calloutManager,
        cleanupEmptyStrikeAtSelection,
        cleanupEmptyStrikes,
        codeBlockManager,
        createCheckboxElement,
        createCollapsedRangeAtElementBoundary,
        createLineBreakNode,
        createSanitizedContainerFromHtml,
        cursorManager,
        discardPendingImageInsertion,
        domUtils,
        editor,
        ensureCheckboxLeadingSpace,
        footnoteManager,
        getCaretRangeFromPoint,
        getCheckboxInListItemDirectContent,
        getDirectTextContent,
        getFirstDirectTextNode,
        getFirstDirectTextNodeAfterCheckbox,
        hasDirectTextContent,
        inlineTocManager,
        isBlockElement,
        isImportableImageUri,
        isPastedFenceClosing,
        isRangeCoveringEntireEditor,
        markPastedDataImage,
        mathManager,
        normalizeCheckboxListItems,
        normalizeLineBreakMode,
        notifyChange,
        parsePastedFenceOpening,
        placeCaretAtCodeBlockStart,
        placeCollapsedCaret,
        placeCollapsedCaretAfter,
        rangeContainsRenderableContent,
        sanitizeLinkHref,
        setCaretAfterNode,
        stateManager,
        stripPastedFenceIndent,
        tableManager,
        unwrapStrikeAtSelection,
        updateListItemClasses,
        vscode,
    } = deps;
    const absoluteUrlPattern = /^https?:\/\/[^\s<>"'`]+$/i;
    const detectedLinkPattern = /https?:\/\/[^\s<>"'`]+|(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+[A-Z]{2,}/gi;
    const emailAddressPattern = /^[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+[A-Z]{2,}$/i;
    const linkLikeTextPattern = /https?:\/\/[^\s<>"'`]+|(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+[A-Z]{2,}/i;

    const resolveDirectLinkTarget = (text) => {
        const normalized = String(text || '').trim();
        if (!normalized) return null;
        if (absoluteUrlPattern.test(normalized)) {
            return {
                type: 'url',
                text: normalized,
                href: normalized
            };
        }
        if (emailAddressPattern.test(normalized)) {
            return {
                type: 'email',
                text: normalized,
                href: `mailto:${normalized}`
            };
        }
        return null;
    };

    const hasLinkLikeText = (text) => {
        return linkLikeTextPattern.test(String(text || ''));
    };

    const trimTrailingLinkPunctuation = (value) => {
        let candidate = value;
        let trailing = '';

        while (candidate.length > 0 && /[.,!?;:。．、，！？]$/.test(candidate)) {
            trailing = candidate.slice(-1) + trailing;
            candidate = candidate.slice(0, -1);
        }

        // If closing parentheses are unbalanced, keep them as trailing text.
        while (candidate.endsWith(')')) {
            const opens = (candidate.match(/\(/g) || []).length;
            const closes = (candidate.match(/\)/g) || []).length;
            if (closes <= opens) break;
            trailing = ')' + trailing;
            candidate = candidate.slice(0, -1);
        }

        return { candidate, trailing };
    };

    const findCodeSpanRangesInText = (source) => {
        const ranges = [];
        const lines = source.split('\n');
        let lineStart = 0;
        let activeFence = null;
        let fenceStart = -1;
        for (let idx = 0; idx < lines.length; idx++) {
            const line = lines[idx];
            const lineEnd = lineStart + line.length + (idx < lines.length - 1 ? 1 : 0);
            if (activeFence) {
                if (isPastedFenceClosing(line, activeFence)) {
                    ranges.push({ start: fenceStart, end: lineEnd });
                    activeFence = null;
                    fenceStart = -1;
                }
            } else {
                const opened = parsePastedFenceOpening(line, { allowAnyIndent: true });
                if (opened) {
                    activeFence = opened;
                    fenceStart = lineStart;
                } else {
                    // Scan inline backtick spans on non-fenced lines.
                    let pos = 0;
                    while (pos < line.length) {
                        if (line[pos] !== '`') {
                            pos++;
                            continue;
                        }
                        let runEnd = pos;
                        while (runEnd < line.length && line[runEnd] === '`') runEnd++;
                        const runLen = runEnd - pos;
                        let search = runEnd;
                        let closeStart = -1;
                        while (search < line.length) {
                            const next = line.indexOf('`', search);
                            if (next === -1) break;
                            let nextEnd = next;
                            while (nextEnd < line.length && line[nextEnd] === '`') nextEnd++;
                            if (nextEnd - next === runLen) {
                                closeStart = next;
                                break;
                            }
                            search = nextEnd;
                        }
                        if (closeStart > runEnd) {
                            ranges.push({ start: lineStart + pos, end: lineStart + closeStart + runLen });
                            pos = closeStart + runLen;
                        } else {
                            pos = runEnd;
                        }
                    }
                }
            }
            lineStart = lineEnd;
        }
        if (activeFence && fenceStart >= 0) {
            ranges.push({ start: fenceStart, end: source.length });
        }
        return ranges;
    };

    const splitTextByDetectedLinks = (rawText) => {
        const source = String(rawText || '').replace(/\r\n?/g, '\n');
        const codeRanges = findCodeSpanRangesInText(source);
        const isInsideCodeRange = (start, end) =>
            codeRanges.some((r) => start >= r.start && end <= r.end);
        const tokens = [];
        let lastIndex = 0;
        let match;
        detectedLinkPattern.lastIndex = 0;

        while ((match = detectedLinkPattern.exec(source)) !== null) {
            const index = match.index;
            const matchedText = match[0] || '';

            if (isInsideCodeRange(index, index + matchedText.length)) {
                continue;
            }

            if (index > lastIndex) {
                tokens.push({ type: 'text', value: source.slice(lastIndex, index) });
            }

            const { candidate, trailing } = trimTrailingLinkPunctuation(matchedText);
            const resolvedLink = resolveDirectLinkTarget(candidate);
            if (resolvedLink) {
                tokens.push({
                    type: resolvedLink.type,
                    value: resolvedLink.text,
                    href: resolvedLink.href
                });
            } else if (matchedText) {
                tokens.push({ type: 'text', value: matchedText });
            }
            if (trailing) {
                tokens.push({ type: 'text', value: trailing });
            }

            lastIndex = index + matchedText.length;
        }

        if (lastIndex < source.length) {
            tokens.push({ type: 'text', value: source.slice(lastIndex) });
        }

        return tokens;
    };

    const findUrlLikeRanges = (text) => {
        const source = String(text || '').replace(/\r\n?/g, '\n');
        const ranges = [];
        detectedLinkPattern.lastIndex = 0;
        let match;
        while ((match = detectedLinkPattern.exec(source)) !== null) {
            const value = match[0] || '';
            if (!value) continue;
            ranges.push({
                start: match.index,
                end: match.index + value.length
            });
        }
        return ranges;
    };

    const isImageFile = (file) => {
        if (!file) return false;
        if (file.type && file.type.indexOf('image/') === 0) {
            return true;
        }
        const filename = (file.name || '').toLowerCase();
        return /\.(png|jpe?g|gif|bmp|webp|svg|avif|ico|heic|heif|tiff?)$/.test(filename);
    };

    const hasFileDragPayload = (dataTransfer) => {
        if (!dataTransfer) return false;

        if (dataTransfer.files && dataTransfer.files.length > 0) {
            return true;
        }

        if (dataTransfer.items && dataTransfer.items.length > 0) {
            for (let i = 0; i < dataTransfer.items.length; i++) {
                if (dataTransfer.items[i].kind === 'file') {
                    return true;
                }
            }
        }

        if (dataTransfer.types && dataTransfer.types.length > 0) {
            for (let i = 0; i < dataTransfer.types.length; i++) {
                if (String(dataTransfer.types[i]).toLowerCase() === 'files') {
                    return true;
                }
            }
        }

        return false;
    };

    const shouldInterceptExternalDrop = (dataTransfer) => {
        if (!dataTransfer) return false;
        if (hasFileDragPayload(dataTransfer)) return true;

        const types = dataTransfer.types;
        if (!types || types.length === 0) {
            return true;
        }

        for (let i = 0; i < types.length; i++) {
            const t = String(types[i]).toLowerCase();
            if (
                t === 'files' ||
                t === 'public.file-url' ||
                t === 'public.url' ||
                t === 'application/x-moz-file' ||
                t === 'text/uri-list' ||
                t === 'downloadurl' ||
                t === 'text/x-moz-url'
            ) {
                return true;
            }
        }

        return false;
    };

    const extractImageFileFromDataTransfer = (dataTransfer) => {
        if (!dataTransfer) return null;

        if (dataTransfer.files && dataTransfer.files.length > 0) {
            for (let i = 0; i < dataTransfer.files.length; i++) {
                const file = dataTransfer.files[i];
                if (isImageFile(file)) {
                    return file;
                }
            }
        }

        if (dataTransfer.items && dataTransfer.items.length > 0) {
            for (let i = 0; i < dataTransfer.items.length; i++) {
                const item = dataTransfer.items[i];
                if (item.kind !== 'file') continue;
                if (item.type && item.type.indexOf('image/') !== 0) continue;
                const file = item.getAsFile();
                if (isImageFile(file)) {
                    return file;
                }
            }
        }

        return null;
    };

    const isImagePathLike = (value) => {
        if (!value) return false;
        const normalized = String(value).split('#')[0].split('?')[0].toLowerCase();
        return /\.(png|jpe?g|gif|bmp|webp|svg|avif|ico|heic|heif|tiff?)$/.test(normalized);
    };

    const extractImageUriFromDataTransfer = (dataTransfer) => {
        if (!dataTransfer || typeof dataTransfer.getData !== 'function') return null;

        const parseUriList = (uriListValue) => {
            if (!uriListValue) return null;
            const lines = String(uriListValue).split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i].trim();
                if (!line || line.startsWith('#')) continue;
                if (isImagePathLike(line)) {
                    return line;
                }
            }
            return null;
        };

        const parseDownloadUrl = (downloadUrlValue) => {
            if (!downloadUrlValue) return null;
            const value = String(downloadUrlValue).trim();
            if (!value) return null;

            const firstColon = value.indexOf(':');
            const secondColon = firstColon >= 0 ? value.indexOf(':', firstColon + 1) : -1;
            if (firstColon < 0 || secondColon < 0) {
                return null;
            }

            const mimeType = value.slice(0, firstColon).trim().toLowerCase();
            const url = value.slice(secondColon + 1).trim();
            if (!mimeType.startsWith('image/') || !url) {
                return null;
            }
            return url;
        };

        const parseMozillaUrl = (mozUrlValue) => {
            if (!mozUrlValue) return null;
            const lines = String(mozUrlValue).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            if (lines.length === 0) return null;
            return lines[0];
        };

        const extractImageUriFromHtml = (htmlValue) => {
            if (!htmlValue) return null;

            const imgMatch = String(htmlValue).match(/<img\b[^>]*\bsrc=(["'])([^"']+)\1/i);
            if (!imgMatch || !imgMatch[2]) {
                return null;
            }

            const src = imgMatch[2].trim();
            if (!src || src.startsWith('blob:')) {
                return null;
            }

            if (/^data:image\//i.test(src) || /^https?:\/\//i.test(src) || /^file:\/\//i.test(src)) {
                return src;
            }

            return isImagePathLike(src) ? src : null;
        };

        const uriList = dataTransfer.getData('text/uri-list');
        const fromUriList = parseUriList(uriList);
        if (fromUriList) return fromUriList;

        const downloadUrl = parseDownloadUrl(dataTransfer.getData('DownloadURL'));
        if (downloadUrl) return downloadUrl;

        const publicFileUrl = parseUriList(dataTransfer.getData('public.file-url'));
        if (publicFileUrl) return publicFileUrl;

        const publicUrl = parseUriList(dataTransfer.getData('public.url'));
        if (publicUrl) return publicUrl;

        const mozUrl = parseMozillaUrl(dataTransfer.getData('text/x-moz-url'));
        if (mozUrl && (/^data:image\//i.test(mozUrl) || /^https?:\/\//i.test(mozUrl) || /^file:\/\//i.test(mozUrl) || isImagePathLike(mozUrl))) {
            return mozUrl;
        }

        const plainText = (dataTransfer.getData('text/plain') || '').trim();
        if (/^data:image\//i.test(plainText) || isImagePathLike(plainText)) {
            return plainText;
        }

        const html = extractImageUriFromHtml(dataTransfer.getData('text/html'));
        if (html) return html;

        return null;
    };

    const moveCaretToClientPoint = (x, y) => {
        const selection = window.getSelection();
        if (!selection) return false;

        const pointRange = getCaretRangeFromPoint(x, y);
        if (pointRange && editor.contains(pointRange.startContainer)) {
            selection.removeAllRanges();
            selection.addRange(pointRange);
            return true;
        }

        return false;
    };

    const ensureSelectionAtEditorEnd = () => {
        const selection = window.getSelection();
        if (!selection) return false;

        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    };

    const saveImageFileToWorkspace = (file, targetRange = null, altText = undefined) => {
        if (!file) return;
        if (Number.isFinite(file.size) && file.size > MAX_IMPORTED_IMAGE_BYTES) {
            vscode.postMessage({ type: 'imageImportTooLarge' });
            return;
        }

        const requestId = beginImageInsertionRequest(targetRange);
        const reader = new FileReader();
        reader.onload = (event) => {
            const dataUrl = event && event.target ? event.target.result : null;
            if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
                discardPendingImageInsertion(requestId);
                return;
            }

            let mimeType = file.type || '';
            if (!mimeType) {
                const match = dataUrl.match(/^data:([^;]+);/);
                if (match) {
                    mimeType = match[1];
                }
            }

            vscode.postMessage({
                type: 'saveImage',
                requestId,
                ...(typeof altText === 'string' ? { altText } : {}),
                dataUrl: dataUrl,
                mimeType: mimeType || 'image/png'
            });
        };
        reader.onerror = () => discardPendingImageInsertion(requestId);
        reader.onabort = () => discardPendingImageInsertion(requestId);

        reader.readAsDataURL(file);
    };

    const getSelectionRangeForPaste = () => {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) {
            return null;
        }
        return { selection, range: selection.getRangeAt(0) };
    };

    const isRangeInsideCodeBlock = (range) => {
        if (!range) return false;
        const container = range.commonAncestorContainer;
        const preElement = domUtils.getParentElement(container, 'PRE');
        if (!preElement) return false;
        if (preElement.classList?.contains?.('mdw-opaque-source')) return false;
        return Boolean(domUtils.getParentElement(container, 'CODE') || preElement.querySelector?.('code'));
    };

    // Both ends of the range are inside the same inline (non-PRE) code.
    const isRangeInsideInlineCode = (range) => {
        if (!range) return false;
        const startCode = domUtils.getParentElement(range.startContainer, 'CODE');
        if (!startCode || domUtils.getParentElement(startCode, 'PRE')) return false;
        return domUtils.getParentElement(range.endContainer, 'CODE') === startCode;
    };

    const findMarkdownClosingBracket = (source, startIndex) => {
        let nestedDepth = 0;
        for (let i = startIndex; i < source.length; i++) {
            const current = source[i];
            if (current === '\\') {
                i++;
                continue;
            }
            if (current === '[') {
                nestedDepth++;
                continue;
            }
            if (current !== ']') {
                continue;
            }
            if (nestedDepth === 0) {
                return i;
            }
            nestedDepth--;
        }
        return -1;
    };

    const findMarkdownClosingParen = (source, startIndex) => {
        let nestedDepth = 0;
        let inAngleDestination = source[startIndex] === '<';
        for (let i = startIndex; i < source.length; i++) {
            const current = source[i];
            if (current === '\\') {
                i++;
                continue;
            }
            if (inAngleDestination) {
                if (current === '>') {
                    inAngleDestination = false;
                }
                continue;
            }
            if (current === '(') {
                nestedDepth++;
                continue;
            }
            if (current !== ')') {
                continue;
            }
            if (nestedDepth === 0) {
                return i;
            }
            nestedDepth--;
        }
        return -1;
    };

    const createImageElementFromMarkdown = (rawAlt, rawTarget, options = {}) => {
        const alt = (rawAlt || '')
            .replace(/\\\]/g, ']')
            .replace(/\\\[/g, '[')
            .replace(/\\\\/g, '\\');
        const target = (rawTarget || '').trim();
        if (!target) return null;

        const targetMatch = target.match(/^(<[^>]+>|[^\s]+)(?:\s+["'][^"']*["'])?$/);
        if (!targetMatch) return null;

        let src = targetMatch[1];
        if (src.startsWith('<') && src.endsWith('>')) {
            src = src.slice(1, -1);
        }
        src = src
            .replace(/\\\)/g, ')')
            .replace(/\\\(/g, '(');
        if (!src) return null;

        const image = document.createElement('img');
        image.alt = alt;
        image.setAttribute('data-md-path', src);
        if (options.applySourcePolicy !== false) {
            applyImageSourcePolicy(image, src, { markdownPath: src });
            markPastedDataImage(image);
        }
        applyImageRenderSizeFromAlt(image);
        return image;
    };

    const PORTABLE_CLIPBOARD_DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpe?g|gif|webp|bmp|ico|x-icon|avif);base64,[a-z0-9+/=\s]+$/i;
    const isPortableClipboardDataImage = (image) => {
        if (!image || image.tagName !== 'IMG') return false;
        if (image.hasAttribute('data-md-path') || image.hasAttribute('srcset')) return false;
        const src = (image.getAttribute('src') || '').trim();
        return PORTABLE_CLIPBOARD_DATA_IMAGE_PATTERN.test(src);
    };
    const hasOnlyPortableClipboardDataImages = (rawHtml) => {
        const template = document.createElement('template');
        template.innerHTML = rawHtml;
        return Array.from(template.content.querySelectorAll('img')).every(isPortableClipboardDataImage);
    };

    const restoreInternalClipboardImagePaths = (
        container,
        trustedImages,
        requireTrustedPaths
    ) => {
        if (!container) return false;
        const images = Array.from(container.querySelectorAll('img'));
        if (images.length === 0) return true;
        if (!requireTrustedPaths) {
            return true;
        }
        if (!Array.isArray(trustedImages)) {
            return images.every(isPortableClipboardDataImage);
        }
        if (trustedImages.length !== images.length) {
            return false;
        }
        for (let index = 0; index < images.length; index++) {
            const image = images[index];
            const descriptor = trustedImages[index];
            if (
                !descriptor.markdownPath ||
                (image.getAttribute('alt') || '') !== descriptor.alt
            ) {
                return false;
            }
        }
        images.forEach((image, index) => {
            const descriptor = trustedImages[index];
            image.setAttribute('data-md-path', descriptor.markdownPath);
            applyImageSourcePolicy(
                image,
                descriptor.markdownPath,
                { markdownPath: descriptor.markdownPath }
            );
        });
        return true;
    };

    const createLinkElementFromMarkdown = (rawText, rawTarget) => {
        const text = (rawText || '')
            .replace(/\\\]/g, ']')
            .replace(/\\\[/g, '[');
        if (!text) return null;

        const target = (rawTarget || '').trim();
        if (!target) return null;

        const targetMatch = target.match(/^(<[^>]+>|[^\s]+)(?:\s+["'][^"']*["'])?$/);
        if (!targetMatch) return null;

        let href = targetMatch[1];
        if (href.startsWith('<') && href.endsWith('>')) {
            href = href.slice(1, -1);
        }
        href = href
            .replace(/\\\)/g, ')')
            .replace(/\\\(/g, '(');
        if (!href) return null;
        const safeHref = sanitizeLinkHref(href);
        if (!safeHref) return null;

        const link = document.createElement('a');
        link.href = safeHref;
        link.textContent = text;
        return link;
    };

    const appendInlineMarkdownText = (parentNode, text, options = {}) => {
        const source = typeof text === 'string' ? text : '';
        const allowImages = options.allowImages !== false;
        const depth = typeof options.depth === 'number' ? options.depth : 0;
        const onDeferredImage = typeof options.onDeferredImage === 'function'
            ? options.onDeferredImage
            : null;
        if (source === '') {
            parentNode.appendChild(document.createTextNode(''));
            return false;
        }

        let cursor = 0;
        let textStart = 0;
        let converted = false;
        const urlLikeRanges = findUrlLikeRanges(source);
        const isInsideUrlLikeText = (index) => {
            for (let i = 0; i < urlLikeRanges.length; i++) {
                const range = urlLikeRanges[i];
                if (index >= range.start && index < range.end) {
                    return true;
                }
            }
            return false;
        };
        const flushText = (endIndex) => {
            if (endIndex > textStart) {
                parentNode.appendChild(document.createTextNode(source.slice(textStart, endIndex)));
            }
        };
        const hasClosing = (value) => typeof value === 'number' && value > -1;
        // Emphasis follows CommonMark's delimiter rules (simplified) so that
        // text such as my_variable_name or "5 * 3 * 2" stays literal:
        // a delimiter opens only before non-space text and closes only after
        // it, and "_" never opens or closes inside a word.
        const isWhitespaceAt = (index) => index < 0 || index >= source.length || /\s/.test(source[index]);
        const isPunctuationAt = (index) =>
            index >= 0 && index < source.length && /[\p{P}\p{S}]/u.test(source[index]);
        const isWordCharAt = (index) =>
            index >= 0 && index < source.length && /[\p{L}\p{N}]/u.test(source[index]);
        const canOpenAt = (index, length, intrawordForbidden) => {
            const before = index - 1;
            const after = index + length;
            if (isWhitespaceAt(after)) return false;
            if (isPunctuationAt(after) && !isWhitespaceAt(before) && !isPunctuationAt(before)) return false;
            return !intrawordForbidden || !isWordCharAt(before);
        };
        const canCloseAt = (index, length, intrawordForbidden) => {
            const before = index - 1;
            const after = index + length;
            if (isWhitespaceAt(before)) return false;
            if (isPunctuationAt(before) && !isWhitespaceAt(after) && !isPunctuationAt(after)) return false;
            return !intrawordForbidden || !isWordCharAt(after);
        };
        const findClosingDelimiter = (delimiter, from, intrawordForbidden) => {
            const single = delimiter.length === 1;
            for (let index = source.indexOf(delimiter, from); index !== -1; index = source.indexOf(delimiter, index + 1)) {
                if (source[index - 1] === '\\') continue;
                if (single && (source[index - 1] === delimiter || source[index + 1] === delimiter)) continue;
                if (canCloseAt(index, delimiter.length, intrawordForbidden)) return index;
            }
            return -1;
        };

        while (cursor < source.length) {
            let matched = false;

            // A backslash escape keeps the next Markdown character literal.
            // (A backslash before other characters, e.g. in C:\Users or
            // \\server, is kept as it is.)
            if (source[cursor] === '\\' && /[*_~`[\]!()]/.test(source[cursor + 1] || '')) {
                flushText(cursor);
                textStart = cursor + 1;
                cursor += 2;
                continue;
            }

            if (source[cursor] === '!' && source[cursor + 1] === '[') {
                const altEnd = findMarkdownClosingBracket(source, cursor + 2);
                if (hasClosing(altEnd) && source[altEnd + 1] === '(') {
                    const closeParen = findMarkdownClosingParen(source, altEnd + 2);
                    if (hasClosing(closeParen)) {
                        const rawAlt = source.slice(cursor + 2, altEnd);
                        const rawTarget = source.slice(altEnd + 2, closeParen);
                        const image = createImageElementFromMarkdown(
                            rawAlt,
                            rawTarget,
                            { applySourcePolicy: allowImages }
                        );
                        if (image) {
                            if (allowImages) {
                                flushText(cursor);
                                parentNode.appendChild(image);
                                converted = true;
                                textStart = closeParen + 1;
                            } else if (onDeferredImage) {
                                // Rich clipboard HTML is not allowed to resolve
                                // image paths. Let the plain-text paste path parse
                                // this Markdown only after the rich payload is
                                // rejected below.
                                onDeferredImage();
                            }
                            cursor = closeParen + 1;
                            matched = true;
                        }
                    }
                }
            }

            if (!matched && source[cursor] === '[') {
                const textEnd = findMarkdownClosingBracket(source, cursor + 1);
                if (hasClosing(textEnd) && source[textEnd + 1] === '(') {
                    const closeParen = findMarkdownClosingParen(source, textEnd + 2);
                    if (hasClosing(closeParen)) {
                        const rawText = source.slice(cursor + 1, textEnd);
                        const rawTarget = source.slice(textEnd + 2, closeParen);
                        const link = createLinkElementFromMarkdown(rawText, rawTarget);
                        if (link) {
                            flushText(cursor);
                            parentNode.appendChild(link);
                            converted = true;
                            cursor = closeParen + 1;
                            textStart = cursor;
                            matched = true;
                        }
                    }
                }
            }

            if (!matched && source[cursor] === '`') {
                let runEnd = cursor;
                while (runEnd < source.length && source[runEnd] === '`') runEnd++;
                const delimLen = runEnd - cursor;
                let search = runEnd;
                let closeStart = -1;
                while (search < source.length) {
                    const next = source.indexOf('`', search);
                    if (next === -1) break;
                    let nextEnd = next;
                    while (nextEnd < source.length && source[nextEnd] === '`') nextEnd++;
                    if (nextEnd - next === delimLen) {
                        closeStart = next;
                        break;
                    }
                    search = nextEnd;
                }
                if (closeStart > runEnd) {
                    let codeContent = source.slice(runEnd, closeStart);
                    if (codeContent.length >= 2 && codeContent.startsWith(' ') && codeContent.endsWith(' ') && codeContent.trim() !== '') {
                        codeContent = codeContent.slice(1, -1);
                    }
                    flushText(cursor);
                    const code = document.createElement('code');
                    code.textContent = codeContent;
                    parentNode.appendChild(code);
                    converted = true;
                    cursor = closeStart + delimLen;
                    textStart = cursor;
                    matched = true;
                } else {
                    cursor = runEnd;
                    matched = true;
                }
            }

            if (!matched && source.startsWith('**', cursor) && !isInsideUrlLikeText(cursor) && canOpenAt(cursor, 2, false)) {
                const end = findClosingDelimiter('**', cursor + 2, false);
                if (hasClosing(end) && end > cursor + 2) {
                    const content = source.slice(cursor + 2, end);
                    if (content.trim() !== '') {
                        flushText(cursor);
                        const strong = document.createElement('strong');
                        if (depth < 8) {
                            appendInlineMarkdownText(strong, content, { ...options, depth: depth + 1 });
                        } else {
                            strong.textContent = content;
                        }
                        parentNode.appendChild(strong);
                        converted = true;
                        cursor = end + 2;
                        textStart = cursor;
                        matched = true;
                    }
                }
            }

            if (!matched && source.startsWith('~~', cursor) && !isInsideUrlLikeText(cursor) && canOpenAt(cursor, 2, false)) {
                const end = findClosingDelimiter('~~', cursor + 2, false);
                if (hasClosing(end) && end > cursor + 2) {
                    const content = source.slice(cursor + 2, end);
                    if (content.trim() !== '') {
                        flushText(cursor);
                        const strike = document.createElement('del');
                        if (depth < 8) {
                            appendInlineMarkdownText(strike, content, { ...options, depth: depth + 1 });
                        } else {
                            strike.textContent = content;
                        }
                        parentNode.appendChild(strike);
                        converted = true;
                        cursor = end + 2;
                        textStart = cursor;
                        matched = true;
                    }
                }
            }

            if (!matched && source[cursor] === '*' && source[cursor + 1] !== '*' && !isInsideUrlLikeText(cursor) && canOpenAt(cursor, 1, false)) {
                const end = findClosingDelimiter('*', cursor + 1, false);
                if (hasClosing(end) && end > cursor + 1) {
                    const content = source.slice(cursor + 1, end);
                    if (content.trim() !== '') {
                        flushText(cursor);
                        const em = document.createElement('em');
                        if (depth < 8) {
                            appendInlineMarkdownText(em, content, { ...options, depth: depth + 1 });
                        } else {
                            em.textContent = content;
                        }
                        parentNode.appendChild(em);
                        converted = true;
                        cursor = end + 1;
                        textStart = cursor;
                        matched = true;
                    }
                }
            }

            if (!matched && source[cursor] === '_' && source[cursor + 1] !== '_' && !isInsideUrlLikeText(cursor) && canOpenAt(cursor, 1, true)) {
                const end = findClosingDelimiter('_', cursor + 1, true);
                if (hasClosing(end) && end > cursor + 1) {
                    const content = source.slice(cursor + 1, end);
                    if (content.trim() !== '') {
                        flushText(cursor);
                        const em = document.createElement('em');
                        if (depth < 8) {
                            appendInlineMarkdownText(em, content, { ...options, depth: depth + 1 });
                        } else {
                            em.textContent = content;
                        }
                        parentNode.appendChild(em);
                        converted = true;
                        cursor = end + 1;
                        textStart = cursor;
                        matched = true;
                    }
                }
            }

            if (!matched) {
                cursor++;
            }
        }

        flushText(source.length);
        if (parentNode.childNodes.length === 0) {
            parentNode.appendChild(document.createTextNode(source));
        }
        return converted;
    };

    const hasVisibleLinkText = (text) => {
        return String(text || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '';
    };

    const normalizeLinkText = (text) => {
        return String(text || '')
            .replace(/[\u200B\u2060\uFEFF]/g, '')
            .replace(/\u00A0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    };

    const getLinkTextForPasteSelection = (selection, fallbackText) => {
        const selectedText = selection ? (selection.toString() || '') : '';
        if (hasVisibleLinkText(selectedText)) {
            return selectedText;
        }
        return fallbackText || '';
    };

    const createDirectPasteLink = (linkTarget, text) => {
        if (!linkTarget || !linkTarget.href) return null;
        const link = document.createElement('a');
        link.href = linkTarget.href;
        link.textContent = hasVisibleLinkText(text) ? text : (linkTarget.text || linkTarget.href);
        return link;
    };

    const getExistingLinkForPaste = (range) => {
        if (!range) return null;
        const startLink = domUtils.getParentElement(range.startContainer, 'A');
        const endLink = domUtils.getParentElement(range.endContainer, 'A');
        if (startLink && startLink === endLink && editor.contains(startLink)) {
            return startLink;
        }

        // selectNode(anchor) puts both boundaries in the anchor's parent.
        if (range.startContainer === range.endContainer &&
            range.endOffset === range.startOffset + 1) {
            const node = range.startContainer.childNodes[range.startOffset];
            if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'A' && editor.contains(node)) {
                return node;
            }
        }
        return null;
    };

    const getSingleListItemSelectedAtListBoundary = (range) => {
        if (!range || range.collapsed || range.startContainer !== range.endContainer) {
            return null;
        }
        const container = range.startContainer;
        if (!container ||
            container.nodeType !== Node.ELEMENT_NODE ||
            (container.tagName !== 'UL' && container.tagName !== 'OL')) {
            return null;
        }

        const selectedNodes = Array.from(container.childNodes || [])
            .slice(range.startOffset, range.endOffset);
        const selectedListItems = selectedNodes.filter(
            node => node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI'
        );
        const hasOtherContent = selectedNodes.some((node) => {
            if (!node || selectedListItems.includes(node)) return false;
            if (node.nodeType === Node.TEXT_NODE) {
                return (node.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '';
            }
            return node.nodeType === Node.ELEMENT_NODE;
        });

        return !hasOtherContent && selectedListItems.length === 1 ? selectedListItems[0] : null;
    };

    const getCollapsedListBoundaryInsertionTarget = (range) => {
        if (!range || !range.collapsed) return null;
        const container = range.startContainer;
        if (!container ||
            container.nodeType !== Node.ELEMENT_NODE ||
            (container.tagName !== 'UL' && container.tagName !== 'OL')) {
            return null;
        }

        const nodes = Array.from(container.childNodes || []);
        const nextNode = nodes[range.startOffset] || null;
        if (nextNode && nextNode.nodeType === Node.ELEMENT_NODE && nextNode.tagName === 'LI') {
            return { listItem: nextNode, position: 'start' };
        }

        const previousNode = nodes[range.startOffset - 1] || null;
        if (previousNode && previousNode.nodeType === Node.ELEMENT_NODE && previousNode.tagName === 'LI') {
            return { listItem: previousNode, position: 'end' };
        }

        return null;
    };

    const getFirstDirectNestedList = (listItem) => {
        if (!listItem) return null;
        return Array.from(listItem.childNodes || []).find(
            child => child && child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')
        ) || null;
    };

    const removeIgnorableDirectListItemPlaceholders = (listItem) => {
        if (!listItem || hasDirectTextContent(listItem)) return;
        const checkbox = getCheckboxInListItemDirectContent(listItem);
        Array.from(listItem.childNodes || []).forEach((child) => {
            if (child === checkbox) return;
            if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')) return;
            if (child.nodeType === Node.TEXT_NODE &&
                (child.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '') {
                child.remove();
                return;
            }
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR') {
                child.remove();
            }
        });
    };

    const clearListItemDirectContentForPaste = (listItem) => {
        if (!listItem) return;
        const checkbox = getCheckboxInListItemDirectContent(listItem);
        Array.from(listItem.childNodes || []).forEach((child) => {
            if (child === checkbox) return;
            if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')) return;
            child.remove();
        });
        listItem.removeAttribute('data-preserve-empty');
        listItem.removeAttribute('data-mdw-indent-wrapper');
        listItem.classList.remove('nested-list-only');
    };

    const replaceListItemDirectContentWithInlineFragment = (listItem, fragment, selection) => {
        if (!listItem || !fragment || !fragment.childNodes || fragment.childNodes.length === 0) return false;
        const lastInsertedNode = fragment.lastChild;
        clearListItemDirectContentForPaste(listItem);
        listItem.insertBefore(fragment, getFirstDirectNestedList(listItem));
        setCaretAfterNode(selection, lastInsertedNode);
        return true;
    };

    const replaceListItemDirectContentWithLink = (listItem, link, selection) => {
        if (!listItem || !link) return false;
        const fragment = document.createDocumentFragment();
        fragment.appendChild(link);
        return replaceListItemDirectContentWithInlineFragment(listItem, fragment, selection);
    };

    const replaceListBoundarySelectionWithInlineFragment = (range, selection, fragment) => {
        const listItem = getSingleListItemSelectedAtListBoundary(range);
        if (!listItem) return false;
        return replaceListItemDirectContentWithInlineFragment(listItem, fragment, selection);
    };

    const insertInlineFragmentAtCollapsedListBoundary = (range, selection, fragment) => {
        const target = getCollapsedListBoundaryInsertionTarget(range);
        if (!target || !target.listItem || !fragment || !fragment.childNodes || fragment.childNodes.length === 0) {
            return false;
        }

        const { listItem, position } = target;
        const lastInsertedNode = fragment.lastChild;
        removeIgnorableDirectListItemPlaceholders(listItem);
        listItem.removeAttribute('data-preserve-empty');
        listItem.removeAttribute('data-mdw-indent-wrapper');
        listItem.classList.remove('nested-list-only');

        const firstNestedList = getFirstDirectNestedList(listItem);
        if (position === 'start') {
            const checkbox = getCheckboxInListItemDirectContent(listItem);
            const reference = checkbox ? checkbox.nextSibling : (listItem.firstChild || firstNestedList);
            listItem.insertBefore(fragment, reference || firstNestedList || null);
        } else {
            listItem.insertBefore(fragment, firstNestedList || null);
        }
        setCaretAfterNode(selection, lastInsertedNode);
        return true;
    };

    const insertLinkAtCollapsedListBoundary = (range, selection, link) => {
        if (!link) return false;
        const fragment = document.createDocumentFragment();
        fragment.appendChild(link);
        return insertInlineFragmentAtCollapsedListBoundary(range, selection, fragment);
    };

    const replaceListBoundarySelectionWithDirectLink = (range, selection, linkTarget) => {
        const listItem = getSingleListItemSelectedAtListBoundary(range);
        if (!listItem) return false;

        const fallbackText = normalizeLinkText(getDirectTextContent(listItem)) || linkTarget.text || linkTarget.href;
        const linkText = getLinkTextForPasteSelection(selection, fallbackText);
        const link = createDirectPasteLink(linkTarget, normalizeLinkText(linkText) || fallbackText);
        return replaceListItemDirectContentWithLink(listItem, link, selection);
    };

    const insertPlainTextPreservingLineBreaks = (text, options = {}) => {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        const lineBreakMode = normalizeLineBreakMode(options.lineBreakMode);

        cleanupEmptyStrikeAtSelection();
        cleanupEmptyStrikes();
        unwrapStrikeAtSelection();

        const replacingEntireEditor = !range.collapsed &&
            typeof isRangeCoveringEntireEditor === 'function' &&
            isRangeCoveringEntireEditor(range);
        if (replacingEntireEditor) {
            Array.from(editor.childNodes || []).forEach((child) => {
                if (!(child.nodeType === Node.ELEMENT_NODE && child.classList?.contains('md-table-insert-line'))) {
                    child.remove();
                }
            });
            const paragraph = document.createElement('p');
            editor.insertBefore(paragraph, editor.firstChild);
            range.setStart(paragraph, 0);
            range.collapse(true);
        } else if (!range.collapsed) {
            range.deleteContents();
        }

        // If caret was placed directly on <pre> (outside its <code> child),
        // redirect insertion into <code> so code block structure stays intact.
        if (range.startContainer && range.startContainer.nodeType === Node.ELEMENT_NODE &&
            range.startContainer.tagName === 'PRE') {
            const targetCode = range.startContainer.querySelector('code');
            if (targetCode) {
                const codeIndex = Array.from(range.startContainer.childNodes || []).indexOf(targetCode);
                const atEnd = codeIndex >= 0 && range.startOffset > codeIndex;
                range.setStart(targetCode, atEnd ? (targetCode.childNodes || []).length : 0);
                range.collapse(true);
            }
        }

        const normalized = String(text || '').replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        const fragment = document.createDocumentFragment();

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.length > 0) {
                fragment.appendChild(document.createTextNode(line));
            }
            if (i < lines.length - 1) {
                fragment.appendChild(createLineBreakNode(lineBreakMode));
            }
        }

        const caretMarker = document.createTextNode('');
        fragment.appendChild(caretMarker);
        range.insertNode(fragment);
        setCaretAfterNode(selection, caretMarker);
        caretMarker.remove();
        return true;
    };

    // Footnote numbers and formulas have no editable text position.
    const atomicInlineSelector = 'sup[data-mdw-footnote-ref], span[data-mdw-math], [data-mdw-toc="true"]';
    const setCaretToEndOfInsertedNode = (selection, node) => {
        if (!selection || !node) return;
        if (node.nodeType === Node.ELEMENT_NODE && node.matches(atomicInlineSelector)) {
            setCaretAfterNode(selection, node);
            return;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            placeCollapsedCaret(selection, node, (node.textContent || '').length);
            return;
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
            setCaretAfterNode(selection, node);
            return;
        }

        if (node.matches('[data-mdw-callout="true"]') || node.querySelector('[data-mdw-callout="true"]')) {
            const boundary = createCollapsedRangeAtElementBoundary(node, 'end');
            if (boundary) {
                selection.removeAllRanges();
                selection.addRange(boundary);
                return;
            }
        }

        const lastTextNode = domUtils.getLastTextNode(node);
        if (lastTextNode) {
            const reference = lastTextNode.parentElement?.closest(atomicInlineSelector);
            if (reference) {
                setCaretAfterNode(selection, reference);
                return;
            }
            placeCollapsedCaret(selection, lastTextNode, (lastTextNode.textContent || '').length);
            return;
        }

        const range = document.createRange();
        range.selectNodeContents(node);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
    };

    const tryInsertInternalHtmlFromClipboard = (
        rawHtml,
        trustedImages = null,
        requireTrustedImagePaths = false,
        trustedInternalContent = false,
        nativeImageFiles = []
    ) => {
        if (typeof rawHtml !== 'string' || rawHtml.trim() === '') {
            return false;
        }
        if (
            requireTrustedImagePaths &&
            !Array.isArray(trustedImages) &&
            /<img\b/i.test(rawHtml) &&
            !hasOnlyPortableClipboardDataImages(rawHtml)
        ) {
            // Reject forged internal image HTML before sanitization can apply
            // a source policy or initiate any image request. Portable copies
            // from another ManulDown document embed raster data URLs only.
            return false;
        }

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        const preparedCallouts = calloutManager.prepareClipboardImport(rawHtml, trustedInternalContent);
        const calloutContentIds = new Set(preparedCallouts.blocks.map(block => block.id));
        const isPreparedCalloutText = node => {
            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                if (calloutContentIds.has(parent.id)) return true;
            }
            return false;
        };
        const preparedFootnotes = footnoteManager.prepareClipboardImport(preparedCallouts.html);
        const preparedMath = mathManager.prepareClipboardImport(preparedFootnotes.html);
        // Only exact copies made by this editor retain live TOC objects.
        // External HTML still passes through the normal metadata policy.
        const tocTemplate = document.createElement('template');
        tocTemplate.innerHTML = preparedMath.html;
        const tocPlaceholders = [];
        if (trustedInternalContent) {
            tocTemplate.content.querySelectorAll('[data-mdw-toc="true"]').forEach(block => {
                const placeholder = document.createElement('span');
                let id = `mdw-toc-copy-${Date.now()}-${tocPlaceholders.length}`;
                while (tocTemplate.content.querySelector(`[id="${id}"]`)) id += '-x';
                placeholder.id = id;
                const maxLevel = block.getAttribute('data-mdw-toc-max-level');
                block.replaceWith(placeholder);
                tocPlaceholders.push({ id, maxLevel });
            });
        }
        let frontMatterSpec = null;
        if (trustedInternalContent) {
            const firstTemplateChild = Array.from(tocTemplate.content.childNodes || []).find((child) => !(
                child.nodeType === Node.TEXT_NODE && (child.textContent || '').trim() === ''
            ));
            if (
                firstTemplateChild &&
                firstTemplateChild.nodeType === Node.ELEMENT_NODE &&
                firstTemplateChild.tagName === 'PRE' &&
                firstTemplateChild.hasAttribute('data-mdw-front-matter')
            ) {
                const format = String(firstTemplateChild.getAttribute('data-mdw-front-matter') || '').trim().toLowerCase();
                if (format === 'yaml' || format === 'toml') {
                    const close = format === 'yaml' && firstTemplateChild.getAttribute('data-mdw-front-matter-close') === '...'
                        ? '...'
                        : '';
                    let id = `mdw-front-matter-copy-${Date.now()}`;
                    while (tocTemplate.content.querySelector(`[id="${id}"]`)) id += '-x';
                    firstTemplateChild.id = id;
                    frontMatterSpec = { id, format, close };
                }
            }
        }
        const nativeImageSlots = [];
        const container = createSanitizedContainerFromHtml(tocTemplate.innerHTML, {
            allowLocalImageResolution: false,
            onRemovedLocalImage: nativeImageFiles.length ? (image) => {
                const placeholder = document.createComment('clipboard-image');
                nativeImageSlots.push({ placeholder, alt: image.getAttribute('alt') || 'image' });
                return placeholder;
            } : undefined
        });
        const nativeImageInsertions = [];
        if (nativeImageSlots.length) {
            if (nativeImageSlots.length === nativeImageFiles.length) {
                nativeImageSlots.forEach((slot, index) =>
                    nativeImageInsertions.push({ ...slot, file: nativeImageFiles[index] }));
            } else {
                // Some applications offer one composite PNG for several
                // local references. Retain each available PNG once rather
                // than guessing which reference it belongs to.
                nativeImageSlots.forEach(slot => slot.placeholder.remove());
                nativeImageFiles.forEach(file => {
                    const paragraph = document.createElement('p');
                    const placeholder = document.createComment('clipboard-image');
                    paragraph.appendChild(placeholder);
                    container.appendChild(paragraph);
                    nativeImageInsertions.push({ placeholder, file, alt: 'image' });
                });
            }
        }
        container.querySelectorAll('[data-exclude-from-markdown="true"]').forEach((node) => node.remove());
        if (!restoreInternalClipboardImagePaths(
            container,
            trustedImages,
            requireTrustedImagePaths
        )) {
            return false;
        }

        const convertInlineMarkdownTextNodesInContainer = (rootNode) => {
            if (!rootNode) return false;
            let containsDeferredImage = false;

            const walker = document.createTreeWalker(
                rootNode,
                NodeFilter.SHOW_TEXT,
                {
                    acceptNode: (node) => {
                        if (isPreparedCalloutText(node)) return NodeFilter.FILTER_SKIP;
                        const text = node && node.textContent ? node.textContent : '';
                        if (text.indexOf('](') === -1 && text.indexOf('![') === -1 && text.indexOf('`') === -1) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        const parent = node.parentElement;
                        if (!parent) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        if (parent.closest && parent.closest('a, code, pre')) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        return NodeFilter.FILTER_ACCEPT;
                    }
                }
            );

            const textNodes = [];
            let currentNode = walker.nextNode();
            while (currentNode) {
                textNodes.push(currentNode);
                currentNode = walker.nextNode();
            }

            textNodes.forEach((textNode) => {
                if (!textNode || !textNode.parentNode) return;
                const fragment = document.createDocumentFragment();
                const converted = appendInlineMarkdownText(
                    fragment,
                    textNode.textContent || '',
                    {
                        allowImages: false,
                        onDeferredImage: () => {
                            containsDeferredImage = true;
                        }
                    }
                );
                if (!converted) return;
                textNode.parentNode.replaceChild(fragment, textNode);
            });
            return containsDeferredImage;
        };

        const autoLinkUrlTextNodesInContainer = (rootNode) => {
            if (!rootNode) return;

            // Track fenced Markdown code blocks embedded as plain text lines
            // (e.g. Word/Teams <p class="MsoNormal">```<br>https://...<br>```</p>)
            // so URLs inside them are never turned into clickable links.
            const fencedTextNodes = new Set();
            let activeFence = null;
            const allNodesWalker = document.createTreeWalker(
                rootNode,
                NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT
            );
            let scanNode = allNodesWalker.nextNode();
            let currentLineText = '';
            let currentLineNodes = [];
            const flushFenceLine = () => {
                if (activeFence) {
                    currentLineNodes.forEach((n) => fencedTextNodes.add(n));
                    if (isPastedFenceClosing(currentLineText, activeFence)) {
                        activeFence = null;
                    }
                } else {
                    const opened = parsePastedFenceOpening(currentLineText, { allowAnyIndent: true });
                    if (opened) {
                        activeFence = opened;
                        currentLineNodes.forEach((n) => fencedTextNodes.add(n));
                    }
                }
                currentLineText = '';
                currentLineNodes = [];
            };
            while (scanNode) {
                if (scanNode.nodeType === Node.ELEMENT_NODE) {
                    const tag = scanNode.tagName;
                    if (tag === 'BR' || tag === 'P' || tag === 'DIV' || tag === 'LI' || tag === 'PRE') {
                        flushFenceLine();
                    }
                } else if (scanNode.nodeType === Node.TEXT_NODE) {
                    const raw = String(scanNode.textContent || '').replace(/\r\n?/g, '\n');
                    if (raw.includes('\n')) {
                        const parts = raw.split('\n');
                        parts.forEach((part, partIdx) => {
                            currentLineText += part;
                            currentLineNodes.push(scanNode);
                            if (partIdx < parts.length - 1) {
                                flushFenceLine();
                            }
                        });
                    } else {
                        currentLineText += raw;
                        currentLineNodes.push(scanNode);
                    }
                }
                scanNode = allNodesWalker.nextNode();
            }
            flushFenceLine();

            const walker = document.createTreeWalker(
                rootNode,
                NodeFilter.SHOW_TEXT,
                {
                    acceptNode: (node) => {
                        if (isPreparedCalloutText(node)) return NodeFilter.FILTER_SKIP;
                        if (fencedTextNodes.has(node)) return NodeFilter.FILTER_SKIP;
                        const text = node && node.textContent ? node.textContent : '';
                        if (!hasLinkLikeText(text)) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        const parent = node.parentElement;
                        if (!parent) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        if (parent.closest && parent.closest('a, code, pre')) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        return NodeFilter.FILTER_ACCEPT;
                    }
                }
            );

            const textNodes = [];
            let currentNode = walker.nextNode();
            while (currentNode) {
                textNodes.push(currentNode);
                currentNode = walker.nextNode();
            }

            textNodes.forEach((textNode) => {
                if (!textNode || !textNode.parentNode) return;
                const tokens = splitTextByDetectedLinks(textNode.textContent || '');
                if (!tokens.some((token) => token.type === 'url' || token.type === 'email')) return;

                const fragment = document.createDocumentFragment();
                tokens.forEach((token) => {
                    if (!token || !token.value) return;
                    if (token.type === 'url' || token.type === 'email') {
                        const link = document.createElement('a');
                        link.href = token.href || token.value;
                        link.textContent = token.value;
                        fragment.appendChild(link);
                    } else {
                        fragment.appendChild(document.createTextNode(token.value));
                    }
                });

                textNode.parentNode.replaceChild(fragment, textNode);
            });
        };

        // An exact local copy already describes rendered content. Its text
        // may deliberately spell Markdown or a URL without being formatted.
        const containsDeferredMarkdownImage = !trustedInternalContent &&
            convertInlineMarkdownTextNodesInContainer(container);
        if (containsDeferredMarkdownImage) {
            // Fall back to the clipboard's plain-text representation. This
            // prevents both forged internal MIME and external rich HTML from
            // resolving a local Markdown image path during rich conversion.
            return false;
        }
        // Inline Markdown conversion can create new <img> elements after the
        // initial clipboard-image check. Revalidate the final image set so an
        // untrusted internal MIME payload cannot smuggle a local path through
        // text such as `![alt](../secret.png)`.
        if (!restoreInternalClipboardImagePaths(
            container,
            trustedImages,
            requireTrustedImagePaths
        )) {
            return false;
        }
        if (!trustedInternalContent) {
            autoLinkUrlTextNodesInContainer(container);
        }
        const replacingEntireEditor = !range.collapsed &&
            typeof isRangeCoveringEntireEditor === 'function' &&
            isRangeCoveringEntireEditor(range);
        const importedFootnotes = footnoteManager.restoreClipboardImport(
            container,
            preparedFootnotes,
            trustedInternalContent,
            { replacingEditor: replacingEntireEditor }
        );
        mathManager.restoreClipboardImport(container, preparedMath);
        calloutManager.restoreClipboardImport(container, preparedCallouts);
        importedFootnotes.forEach(note => calloutManager.restoreClipboardImport(note, preparedCallouts));
        domUtils.normalizeBlockNesting(container, range.startContainer);
        importedFootnotes.forEach(note => domUtils.normalizeBlockNesting(note));
        for (const { id, maxLevel } of tocPlaceholders) {
            container.querySelector(`[id="${id}"]`)?.replaceWith(inlineTocManager.createBlock({ maxLevel }));
        }
        if (frontMatterSpec) {
            const candidate = container.querySelector(`pre[id="${frontMatterSpec.id}"]`);
            if (candidate) {
                candidate.removeAttribute('id');
                const firstContainerChild = Array.from(container.childNodes || []).find((child) => !(
                    child.nodeType === Node.TEXT_NODE && (child.textContent || '').trim() === ''
                ));
                const atDocumentStart = replacingEntireEditor || (() => {
                    try {
                        const beforeRange = document.createRange();
                        beforeRange.setStart(editor, 0);
                        beforeRange.setEnd(range.startContainer, range.startOffset);
                        return typeof rangeContainsRenderableContent === 'function'
                            ? !rangeContainsRenderableContent(beforeRange, { ignoreCalloutTitle: true })
                            : (beforeRange.toString() || '').trim() === '';
                    } catch (_e) {
                        return false;
                    }
                })();
                if (atDocumentStart && firstContainerChild === candidate) {
                    candidate.classList.add('mdw-front-matter');
                    candidate.setAttribute('data-mdw-front-matter', frontMatterSpec.format);
                    if (frontMatterSpec.close === '...') {
                        candidate.setAttribute('data-mdw-front-matter-close', '...');
                    }
                }
            }
        }
        Array.from(container.querySelectorAll('div')).forEach((div) => {
            if (div.attributes.length > 0) return;
            const meaningful = Array.from(div.childNodes || []).filter((child) => !(
                child.nodeType === Node.TEXT_NODE && (child.textContent || '').trim() === ''
            ));
            if (meaningful.length === 1 && meaningful[0].nodeType === Node.ELEMENT_NODE && meaningful[0].tagName === 'TABLE') {
                div.replaceWith(meaningful[0]);
            }
        });
        container.querySelectorAll('img').forEach(markPastedDataImage);
        importedFootnotes.forEach(note => note.querySelectorAll('img').forEach(markPastedDataImage));
        if (!container.textContent && !container.querySelector('img,br,table,hr,ul,ol,input,pre,[data-mdw-toc="true"]') &&
            !nativeImageInsertions.length && !importedFootnotes.length) return false;
        const nodes = Array.from(container.childNodes || []);
        if (nodes.length === 0) {
            if (importedFootnotes.length) {
                stateManager.saveState();
                importedFootnotes.forEach(note => editor.appendChild(note));
                tableManager.wrapTables();
                applyImageRenderSizes();
                footnoteManager.placeCaret(importedFootnotes[0].querySelector('.mdw-footnote-content'), true);
                notifyChange();
                return true;
            }
            return false;
        }

        const fragment = document.createDocumentFragment();
        let lastInsertedNode = null;
        nodes.forEach((node) => {
            fragment.appendChild(node);
            lastInsertedNode = node;
        });

        const importNativeImages = () => {
            nativeImageInsertions.forEach(({ placeholder, file, alt }) => {
                if (!editor.contains(placeholder)) return;
                const imageRange = document.createRange();
                imageRange.setStartBefore(placeholder);
                imageRange.setEndAfter(placeholder);
                saveImageFileToWorkspace(file, imageRange, alt);
            });
        };

        stateManager.saveState();
        const hasTopLevelBlock = nodes.some((node) => node.nodeType === Node.ELEMENT_NODE && isBlockElement(node));
        if (!hasTopLevelBlock &&
            (
                replaceListBoundarySelectionWithInlineFragment(range, selection, fragment) ||
                insertInlineFragmentAtCollapsedListBoundary(range, selection, fragment)
            )) {
            importedFootnotes.forEach(note => editor.appendChild(note));
            importNativeImages();
            normalizeCheckboxListItems();
            domUtils.ensureInlineCodeSpaces();
            domUtils.cleanupGhostStyles();
            tableManager.wrapTables();
            applyImageRenderSizes();
            updateListItemClasses();
            notifyChange();
            return true;
        }
        if (hasTopLevelBlock) {
            const insertedQuotes = nodes.filter(node => node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BLOCKQUOTE');
            if (replacingEntireEditor) {
                Array.from(editor.childNodes || []).forEach((child) => {
                    if (!(child.nodeType === Node.ELEMENT_NODE && child.classList?.contains('md-table-insert-line'))) {
                        child.remove();
                    }
                });
                range.setStart(editor, 0);
                range.collapse(true);
            }
            tableManager._insertNodeAsBlock(range, fragment);
            if (lastInsertedNode && lastInsertedNode.isConnected) {
                setCaretToEndOfInsertedNode(selection, lastInsertedNode);
            }
            insertedQuotes.forEach(quote => {
                if (quote.isConnected) domUtils.mergeAdjacentBlockquotes?.(quote, selection);
            });
        } else {
            if (!range.collapsed) {
                range.deleteContents();
            }
            const caretMarker = document.createTextNode('');
            fragment.appendChild(caretMarker);
            range.insertNode(fragment);
            setCaretAfterNode(selection, caretMarker);
            caretMarker.remove();
        }

        importedFootnotes.forEach(note => editor.appendChild(note));
        importNativeImages();
        normalizeCheckboxListItems();
        domUtils.ensureInlineCodeSpaces();
        domUtils.cleanupGhostStyles();
        tableManager.wrapTables();
        applyImageRenderSizes();
        updateListItemClasses();
        notifyChange();
        return true;
    };

    const extractSingleImageFromClipboardHtml = (
        rawHtml,
        trustedImages = null,
        requireTrustedImagePaths = false
    ) => {
        if (typeof rawHtml !== 'string' || rawHtml.trim() === '') {
            return null;
        }
        if (
            requireTrustedImagePaths &&
            !Array.isArray(trustedImages) &&
            /<img\b/i.test(rawHtml) &&
            !hasOnlyPortableClipboardDataImages(rawHtml)
        ) {
            // Keep forged internal image HTML away from the sanitizer here
            // as well: sanitizing an allowed remote src can start a request.
            return null;
        }

        const container = createSanitizedContainerFromHtml(rawHtml, {
            allowLocalImageResolution: false,
            deferImageResolution: true
        });
        container.querySelectorAll('[data-exclude-from-markdown="true"]').forEach((node) => node.remove());
        if (!restoreInternalClipboardImagePaths(
            container,
            trustedImages,
            requireTrustedImagePaths
        )) {
            return null;
        }

        const disallowed = container.querySelector([
            'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
            'pre', 'code',
            'blockquote',
            'ul', 'ol', 'li',
            'hr',
            'input[type="checkbox"]'
        ].join(', '));
        if (disallowed) {
            return null;
        }

        const meaningfulText = (container.textContent || '')
            .replace(/[\u200B\u2060\u00A0]/g, '')
            .trim();
        if (meaningfulText !== '') {
            return null;
        }

        const images = Array.from(container.querySelectorAll('img')).filter((image) => {
            const displaySrc = (image.getAttribute('src') || image.currentSrc || '').trim();
            const originalSrc = (image.getAttribute('data-md-path') || displaySrc).trim();
            return displaySrc !== '' && !displaySrc.startsWith('blob:') && isImportableImageUri(originalSrc);
        });
        if (images.length !== 1) {
            return null;
        }

        const image = images[0];
        const src = (image.getAttribute('data-md-path') || image.getAttribute('src') || image.currentSrc || '').trim();
        if (!src) {
            return null;
        }

        return {
            src,
            altText: image.getAttribute('alt') || 'image'
        };
    };

    const tryInsertInlineMarkdownFromPastedText = (rawText, options = {}) => {
        if (typeof rawText !== 'string' || rawText.indexOf('\n') !== -1) {
            return false;
        }

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        const inlineOptions = { allowImages: options.allowImages !== false };
        const fragment = document.createDocumentFragment();
        const converted = appendInlineMarkdownText(fragment, rawText, inlineOptions);
        if (!converted) {
            return false;
        }

        stateManager.saveState();
        if (
            replaceListBoundarySelectionWithInlineFragment(range, selection, fragment) ||
            insertInlineFragmentAtCollapsedListBoundary(range, selection, fragment)
        ) {
            notifyChange();
            return true;
        }
        const replacingEntireEditor = !range.collapsed &&
            typeof isRangeCoveringEntireEditor === 'function' &&
            isRangeCoveringEntireEditor(range);
        if (replacingEntireEditor) {
            Array.from(editor.childNodes || []).forEach((child) => {
                if (!(child.nodeType === Node.ELEMENT_NODE && child.classList?.contains('md-table-insert-line'))) {
                    child.remove();
                }
            });
            const paragraph = document.createElement('p');
            editor.insertBefore(paragraph, editor.firstChild);
            range.setStart(paragraph, 0);
            range.collapse(true);
        } else if (!range.collapsed) {
            range.deleteContents();
        }

        const caretMarker = document.createTextNode('');
        fragment.appendChild(caretMarker);
        range.insertNode(fragment);
        setCaretAfterNode(selection, caretMarker);
        caretMarker.remove();
        notifyChange();
        return true;
    };

    const appendTextTokenWithLineBreaks = (parent, text) => {
        const normalized = String(text || '').replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.length > 0) {
                parent.appendChild(document.createTextNode(line));
            }
            if (i < lines.length - 1) {
                parent.appendChild(document.createElement('br'));
            }
        }
    };

    const tryInsertAutoLinkedTextFromPastedText = (rawText) => {
        if (typeof rawText !== 'string' || !hasLinkLikeText(rawText)) {
            return false;
        }

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        const tokens = splitTextByDetectedLinks(rawText);
        if (!tokens.some((token) => token.type === 'url' || token.type === 'email')) {
            return false;
        }

        const fragment = document.createDocumentFragment();
        tokens.forEach((token) => {
            if (!token || !token.value) return;
            if (token.type === 'url' || token.type === 'email') {
                const link = document.createElement('a');
                link.href = token.href || token.value;
                link.textContent = token.value;
                fragment.appendChild(link);
                return;
            }
            appendTextTokenWithLineBreaks(fragment, token.value);
        });

        stateManager.saveState();
        if (
            replaceListBoundarySelectionWithInlineFragment(range, selection, fragment) ||
            insertInlineFragmentAtCollapsedListBoundary(range, selection, fragment)
        ) {
            normalizeCheckboxListItems();
            domUtils.ensureInlineCodeSpaces();
            domUtils.cleanupGhostStyles();
            tableManager.wrapTables();
            applyImageRenderSizes();
            updateListItemClasses();
            notifyChange();
            return true;
        }
        const replacingEntireEditor = !range.collapsed &&
            typeof isRangeCoveringEntireEditor === 'function' &&
            isRangeCoveringEntireEditor(range);
        if (replacingEntireEditor) {
            Array.from(editor.childNodes || []).forEach((child) => {
                if (!(child.nodeType === Node.ELEMENT_NODE && child.classList?.contains('md-table-insert-line'))) {
                    child.remove();
                }
            });
            const paragraph = document.createElement('p');
            editor.insertBefore(paragraph, editor.firstChild);
            range.setStart(paragraph, 0);
            range.collapse(true);
        } else if (!range.collapsed) {
            range.deleteContents();
        }

        const caretMarker = document.createTextNode('');
        fragment.appendChild(caretMarker);
        range.insertNode(fragment);
        setCaretAfterNode(selection, caretMarker);
        caretMarker.remove();

        normalizeCheckboxListItems();
        domUtils.ensureInlineCodeSpaces();
        domUtils.cleanupGhostStyles();
        tableManager.wrapTables();
        applyImageRenderSizes();
        updateListItemClasses();
        notifyChange();
        return true;
    };

    const tryInsertHorizontalRuleFromPastedText = (rawText) => {
        if (typeof rawText !== 'string') return false;
        const normalized = rawText.replace(/\r\n?/g, '\n').trim();
        if (normalized.indexOf('\n') !== -1) return false;
        if (!/^([-*_])(?:\s*\1){2,}$/.test(normalized)) return false;

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        stateManager.saveState();
        const fragment = document.createDocumentFragment();
        const hr = document.createElement('hr');
        const paragraph = document.createElement('p');
        paragraph.appendChild(document.createElement('br'));
        fragment.appendChild(hr);
        fragment.appendChild(paragraph);
        tableManager._insertNodeAsBlock(range, fragment);

        placeCollapsedCaret(selection, paragraph, 0);
        notifyChange();
        return true;
    };

    const tryInsertFencedCodeBlockFromPastedText = (rawText) => {
        if (typeof rawText !== 'string') return false;
        const normalized = rawText.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
        const lines = normalized.split('\n');
        const fence = parsePastedFenceOpening(lines[0], { allowAnyIndent: true });
        if (!fence) return false;
        const closing = lines.findIndex((line, index) => index > 0 && isPastedFenceClosing(line, fence));
        if (closing !== lines.length - 1) return false;

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        const language = fence.language;
        const bodyLines = lines.slice(1, closing).map((line) => stripPastedFenceIndent(line, fence.indent));
        const codeContent = bodyLines.join('\n') || '\n';
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        if (language) {
            code.className = `language-${language.toLowerCase()}`;
        }
        code.textContent = codeContent;
        pre.appendChild(code);
        codeBlockManager.addCodeBlockControls(pre, language);

        stateManager.saveState();
        tableManager._insertNodeAsBlock(range, pre);

        const textNode = code.firstChild;
        if (textNode && textNode.nodeType === Node.TEXT_NODE) {
            placeCollapsedCaret(selection, textNode, textNode.textContent.length);
        } else {
            setCaretAfterNode(selection, pre);
        }
        notifyChange();
        return true;
    };

    const splitMarkdownTableRow = (line) => {
        const raw = (line || '').trim();
        if (!raw.includes('|')) return null;
        let working = raw;
        if (working.startsWith('|')) {
            working = working.slice(1);
        }
        if (working.endsWith('|') && !working.endsWith('\\|')) {
            working = working.slice(0, -1);
        }
        // "\|" is a pipe inside a cell, not a cell boundary.
        const cells = working.split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
        if (cells.length < 2) return null;
        return cells;
    };

    const setTableCellFromMarkdown = (cell, rawValue) => {
        if (!cell) return;
        const value = (rawValue || '').replace(/\r\n?/g, '\n');
        const lineBreakPattern = /<br\s*\/?>/gi;
        const hasExplicitBreak = lineBreakPattern.test(value);
        lineBreakPattern.lastIndex = 0;

        if (!hasExplicitBreak) {
            cell.textContent = value;
            if (value.trim() === '') {
                cell.appendChild(document.createElement('br'));
            }
            return;
        }

        const parts = value.split(lineBreakPattern);
        cell.textContent = '';

        parts.forEach((part, index) => {
            if (part !== '') {
                cell.appendChild(document.createTextNode(part));
            }
            if (index < parts.length - 1) {
                cell.appendChild(document.createElement('br'));
            }
        });

        const hasMeaningfulText = (cell.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() !== '';
        const hasBreak = !!cell.querySelector('br');
        if (!hasMeaningfulText && !hasBreak) {
            cell.appendChild(document.createElement('br'));
        }
    };

    const isMarkdownTableSeparatorCell = (value) => /^:?-{3,}:?$/.test((value || '').trim());
    const isRangeInTableCell = (range) => {
        if (!range) return false;
        return !!(
            domUtils.getParentElement(range.startContainer, 'TD') ||
            domUtils.getParentElement(range.startContainer, 'TH') ||
            domUtils.getParentElement(range.endContainer, 'TD') ||
            domUtils.getParentElement(range.endContainer, 'TH')
        );
    };

    const tryInsertMarkdownTableFromPastedText = (rawText) => {
        if (typeof rawText !== 'string') return false;
        const normalized = rawText.replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        while (lines.length > 0 && lines[0].trim() === '') lines.shift();
        while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
        let headerConfig = { headerRow: true, headerCol: false };
        const parsedHeaderComment = lines.length >= 3
            ? tableManager.parseHeaderCommentLine?.(lines[0])
            : null;
        if (parsedHeaderComment) {
            headerConfig = parsedHeaderComment;
            lines.shift();
        }
        if (lines.length < 2) return false;

        const headerCells = splitMarkdownTableRow(lines[0]);
        const separatorCells = splitMarkdownTableRow(lines[1]);
        if (!headerCells || !separatorCells || separatorCells.length !== headerCells.length) {
            return false;
        }
        if (!separatorCells.every(isMarkdownTableSeparatorCell)) {
            return false;
        }

        const bodyRows = [];
        for (let i = 2; i < lines.length; i++) {
            const line = lines[i];
            if (line.trim() === '') continue;
            const cells = splitMarkdownTableRow(line);
            if (!cells) {
                return false;
            }
            if (cells.length < headerCells.length) {
                while (cells.length < headerCells.length) cells.push('');
            } else if (cells.length > headerCells.length) {
                cells.length = headerCells.length;
            }
            bodyRows.push(cells);
        }

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        stateManager.saveState();
        const wrapper = tableManager._createTableWrapper(
            Math.max(1, bodyRows.length + 1),
            headerCells.length,
            headerConfig
        );
        const table = wrapper.querySelector('table');
        const firstRowCells = Array.from(table.rows[0]?.cells || []);
        firstRowCells.forEach((cell, index) => {
            const value = headerCells[index] || '';
            setTableCellFromMarkdown(cell, value);
        });

        bodyRows.forEach((row, rowIndex) => {
            const tr = table.rows[rowIndex + 1];
            if (!tr) return;
            const cells = Array.from(tr.cells || []);
            cells.forEach((cell, colIndex) => {
                const value = row[colIndex] || '';
                setTableCellFromMarkdown(cell, value);
            });
        });

        tableManager._insertNodeAsBlock(range, wrapper);
        tableManager.wrapTables();
        const firstCell = wrapper.querySelector('td, th');
        if (firstCell) {
            tableManager._setCursorToCellStart(firstCell);
        } else {
            setCaretAfterNode(selection, wrapper);
        }
        notifyChange();
        return true;
    };

    const tryInsertMarkdownBlockquoteFromPastedText = (rawText, options = {}) => {
        if (typeof rawText !== 'string') return false;
        const inlineOptions = { allowImages: options.allowImages !== false };
        const appendInline = (parentNode, text) => appendInlineMarkdownText(parentNode, text, inlineOptions);
        const normalized = rawText.replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        if (lines.length === 0) return false;

        const quoteLines = [];
        let hasNonEmpty = false;
        for (const line of lines) {
            if (line.trim() === '') {
                quoteLines.push(null);
                continue;
            }
            const match = line.match(/^\s*>\s?(.*)$/);
            if (!match) {
                return false;
            }
            hasNonEmpty = true;
            quoteLines.push(match[1]);
        }
        if (!hasNonEmpty) return false;

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (!domUtils.canInsertQuote(range)) return false;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        const callouts = calloutManager.createPastedQuoteCallouts(lines, appendInline);
        if (callouts) {
            const last = callouts.lastChild;
            stateManager.saveState();
            tableManager._insertNodeAsBlock(range, callouts);
            setCaretToEndOfInsertedNode(selection, last);
            notifyChange();
            return true;
        }

        const blockquote = document.createElement('blockquote');
        let paragraph = null;

        const flushEmptyParagraphIfNeeded = () => {
            if (paragraph && paragraph.childNodes.length === 0) {
                paragraph.appendChild(document.createElement('br'));
            }
        };

        for (let qIndex = 0; qIndex < quoteLines.length; qIndex++) {
            const line = quoteLines[qIndex];
            if (line === null) {
                flushEmptyParagraphIfNeeded();
                paragraph = null;
                continue;
            }
            const quoteFence = parsePastedFenceOpening(line, { allowAnyIndent: true });
            if (quoteFence) {
                let closeIdx = -1;
                for (let k = qIndex + 1; k < quoteLines.length; k++) {
                    if (quoteLines[k] !== null && isPastedFenceClosing(quoteLines[k], quoteFence)) {
                        closeIdx = k;
                        break;
                    }
                }
                if (closeIdx !== -1) {
                    flushEmptyParagraphIfNeeded();
                    paragraph = null;
                    const pre = document.createElement('pre');
                    const code = document.createElement('code');
                    if (quoteFence.language) {
                        code.className = `language-${quoteFence.language.toLowerCase()}`;
                    }
                    const body = quoteLines
                        .slice(qIndex + 1, closeIdx)
                        .map((entry) => entry === null ? '' : stripPastedFenceIndent(entry, quoteFence.indent))
                        .join('\n');
                    code.textContent = body === '' ? '\n' : body;
                    pre.appendChild(code);
                    codeBlockManager.addCodeBlockControls(pre, quoteFence.language);
                    blockquote.appendChild(pre);
                    qIndex = closeIdx;
                    continue;
                }
            }
            if (!paragraph) {
                paragraph = document.createElement('p');
                blockquote.appendChild(paragraph);
            } else if (paragraph.childNodes.length > 0) {
                paragraph.appendChild(document.createElement('br'));
            }
            appendInline(paragraph, line);
        }
        flushEmptyParagraphIfNeeded();

        if (blockquote.childNodes.length === 0) {
            const fallback = document.createElement('p');
            fallback.appendChild(document.createElement('br'));
            blockquote.appendChild(fallback);
        }

        stateManager.saveState();
        tableManager._insertNodeAsBlock(range, blockquote);
        const lastTextNode = domUtils.getLastTextNode(blockquote);
        if (lastTextNode) {
            placeCollapsedCaret(selection, lastTextNode, lastTextNode.textContent.length);
        } else {
            setCaretAfterNode(selection, blockquote);
        }
        domUtils.mergeAdjacentBlockquotes?.(blockquote, selection);
        notifyChange();
        return true;
    };

    const tryInsertMarkdownHeadingsFromPastedText = (rawText, options = {}) => {
        if (typeof rawText !== 'string') return false;
        const inlineOptions = { allowImages: options.allowImages !== false };
        const normalized = rawText.replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        if (lines.length === 0) return false;

        const tokens = [];
        let hasHeading = false;
        for (const line of lines) {
            if (line.trim() === '') {
                tokens.push({ type: 'blank' });
                continue;
            }
            const match = line.match(/^\s*(#{1,6})\s+(.+?)\s*$/);
            if (!match) {
                return false;
            }
            hasHeading = true;
            tokens.push({
                type: 'heading',
                level: match[1].length,
                text: match[2]
            });
        }
        if (!hasHeading) return false;

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }

        stateManager.saveState();
        const fragment = document.createDocumentFragment();
        let lastInsertedNode = null;
        tokens.forEach((token) => {
            let node;
            if (token.type === 'blank') {
                node = document.createElement('p');
                node.appendChild(document.createElement('br'));
            } else {
                node = document.createElement(`h${token.level}`);
                appendInlineMarkdownText(node, token.text, inlineOptions);
            }
            fragment.appendChild(node);
            lastInsertedNode = node;
        });

        tableManager._insertNodeAsBlock(range, fragment);

        if (lastInsertedNode && lastInsertedNode.isConnected) {
            if (/^H[1-6]$/.test(lastInsertedNode.tagName)) {
                const textNode = lastInsertedNode.firstChild;
                if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                    placeCollapsedCaret(selection, textNode, textNode.textContent.length);
                } else {
                    const newRange = document.createRange();
                    newRange.selectNodeContents(lastInsertedNode);
                    newRange.collapse(false);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }
            } else {
                placeCollapsedCaret(selection, lastInsertedNode, 0);
            }
        }

        notifyChange();
        return true;
    };

    const clipboardVariationSelectorPattern = /[\uFE00-\uFE0F]/;
    const clipboardInvisiblePattern = /[\u200B\u200C\u200D\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
    const unorderedPastedListMarkers = new Set([
        '*', '+', '-',
        '•', '◦', '▪', '‣', '∙', '·',
        '●', '○', '◉', '◌', '◍',
        '◾', '◽', '▫',
        '▸', '▹', '►', '▻',
        '➤', '➢',
        '–', '—', '⁃', '−', '‒', '﹘', '﹣'
    ]);
    const normalizeClipboardLineForParsing = (line) => {
        return String(line || '')
            .replace(clipboardInvisiblePattern, '');
    };
    const isClipboardWhitespaceChar = (char) => {
        return !!(char && char.trim() === '');
    };
    const isPastedBlankLine = (line) => {
        return String(line || '').replace(/[^\S\uFEFF]/g, '') === '';
    };
    const getListIndentLength = (indentValue) => {
        let length = 0;
        const indent = String(indentValue || '').replace(clipboardInvisiblePattern, '');
        for (const char of indent) {
            if (char === '\t') {
                length += 4;
            } else if (isClipboardWhitespaceChar(char)) {
                length += 1;
            } else {
                break;
            }
        }
        return length;
    };
    const parsePastedListLine = (line) => {
        const normalizedLine = normalizeClipboardLineForParsing(line);
        if (!normalizedLine) return null;
        // Invisible clipboard characters may surround a list marker. Ignore
        // them when recognizing syntax, but retain the original item text.
        const originalContentAt = (normalizedOffset) => {
            const original = String(line || '');
            let rawOffset = 0;
            let parsedOffset = 0;
            while (rawOffset < original.length && parsedOffset < normalizedOffset) {
                if (normalizeClipboardLineForParsing(original[rawOffset]) !== '') parsedOffset++;
                rawOffset++;
            }
            return original.slice(rawOffset).replace(/[^\S\uFEFF]+$/g, '');
        };

        let cursor = 0;
        while (cursor < normalizedLine.length && isClipboardWhitespaceChar(normalizedLine[cursor])) {
            cursor++;
        }

        const indent = normalizedLine.slice(0, cursor);
        const rest = normalizedLine.slice(cursor);
        if (!rest) return null;

        const orderedMatch = rest.match(/^(\d+)([.)])/);
        if (orderedMatch) {
            let markerEnd = orderedMatch[0].length;
            if (markerEnd >= rest.length || !isClipboardWhitespaceChar(rest[markerEnd])) {
                return null;
            }
            while (markerEnd < rest.length && isClipboardWhitespaceChar(rest[markerEnd])) {
                markerEnd++;
            }
            return {
                indent,
                indentLength: getListIndentLength(indent),
                listType: 'ol',
                startNumber: Math.max(1, parseInt(orderedMatch[1], 10) || 1),
                content: originalContentAt(cursor + markerEnd)
            };
        }

        if (!unorderedPastedListMarkers.has(rest[0])) {
            return null;
        }

        const markerChar = rest[0];
        let markerEnd = 1;
        while (markerEnd < rest.length && clipboardVariationSelectorPattern.test(rest[markerEnd])) {
            markerEnd++;
        }
        let contentStart = markerEnd;
        if (markerEnd < rest.length && isClipboardWhitespaceChar(rest[markerEnd])) {
            while (contentStart < rest.length && isClipboardWhitespaceChar(rest[contentStart])) {
                contentStart++;
            }
        } else if (markerChar === '-' || markerChar === '*' || markerChar === '+') {
            // Keep Markdown-like ASCII markers strict to avoid false positives
            // with ordinary text that starts with punctuation.
            return null;
        }

        return {
            indent,
            indentLength: getListIndentLength(indent),
            listType: 'ul',
            startNumber: 1,
            content: originalContentAt(cursor + contentStart)
        };
    };
    const pastedTextLooksLikeList = (rawText) => {
        if (typeof rawText !== 'string' || rawText === '') return false;
        const normalized = rawText.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n');
        const lines = normalized.split('\n');
        let parsedLineCount = 0;
        for (const line of lines) {
            if (isPastedBlankLine(line)) continue;
            if (!parsePastedListLine(line)) {
                return false;
            }
            parsedLineCount++;
        }
        return parsedLineCount > 0;
    };
    const internalHtmlIsListlessPlainText = (rawHtml) => {
        if (typeof rawHtml !== 'string' || rawHtml.trim() === '') return false;
        const container = createSanitizedContainerFromHtml(rawHtml, {
            allowLocalImageResolution: false,
            deferImageResolution: true
        });
        container.querySelectorAll('[data-exclude-from-markdown="true"]').forEach((node) => node.remove());
        const semanticSelector = [
            'ul', 'ol', 'li',
            'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
            'pre', 'code',
            'blockquote',
            'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
            'img', 'hr',
            'input', 'a', 'strong', 'b', 'em', 'i', 'del', 's', 'strike'
        ].join(', ');
        return !container.querySelector(semanticSelector);
    };

    const tryInsertMarkdownListFromPastedText = (rawText, options = {}) => {
        if (typeof rawText !== 'string') return false;
        const inlineOptions = { allowImages: options.allowImages !== false };

        const normalized = rawText.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n');
        const lines = normalized.split('\n');
        // Let the mixed parser handle documents that include blank lines
        // so visual line breaks between list blocks are preserved.
        if (lines.some((line) => isPastedBlankLine(line))) {
            return false;
        }
        const parsedItems = [];
        let rootListType = null;
        let rootStartNumber = 1;

        for (const line of lines) {
            if (isPastedBlankLine(line)) {
                continue;
            }
            const parsed = parsePastedListLine(line);
            if (!parsed) {
                return false;
            }

            const listType = parsed.listType;
            if (!rootListType) {
                rootListType = listType;
                if (listType === 'ol') {
                    rootStartNumber = parsed.startNumber;
                }
            } else if (rootListType !== listType) {
                return false;
            }

            const indentLength = parsed.indentLength;
            const rawContent = parsed.content;
            const taskMatch = listType === 'ul'
                ? rawContent.match(/^\[( |x|X)\](?:\s+(.*))?$/)
                : null;
            const isTaskItem = !!taskMatch;
            parsedItems.push({
                indentLength,
                isTaskItem,
                checked: isTaskItem && (taskMatch[1] || '').toLowerCase() === 'x',
                text: isTaskItem ? (taskMatch[2] || '').trim() : rawContent.trim()
            });
        }

        if (parsedItems.length === 0 || !rootListType) return false;

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }
        if (isRangeInTableCell(range)) {
            return false;
        }

        stateManager.saveState();
        const replacingEntireEditor = !range.collapsed &&
            typeof isRangeCoveringEntireEditor === 'function' &&
            isRangeCoveringEntireEditor(range);
        if (replacingEntireEditor) {
            Array.from(editor.childNodes || []).forEach((child) => {
                if (!(child.nodeType === Node.ELEMENT_NODE && child.classList?.contains('md-table-insert-line'))) {
                    child.remove();
                }
            });
            const paragraph = document.createElement('p');
            editor.insertBefore(paragraph, editor.firstChild);
            range.setStart(paragraph, 0);
            range.collapse(true);
        } else if (!range.collapsed) {
            range.deleteContents();
        }

        const rootList = document.createElement(rootListType);
        if (rootListType === 'ol' && rootStartNumber > 1) {
            rootList.setAttribute('start', String(rootStartNumber));
        }
        const listStack = [rootList];
        const lastLiStack = [null];
        let currentLevel = 0;
        let lastInsertedLi = null;

        for (const item of parsedItems) {
            let nextLevel = Math.max(0, Math.floor(item.indentLength / 2));
            if (nextLevel > currentLevel + 1) {
                nextLevel = currentLevel + 1;
            }

            while (nextLevel < currentLevel) {
                listStack.pop();
                lastLiStack.pop();
                currentLevel--;
            }

            while (nextLevel > currentLevel) {
                const parentLi = lastLiStack[currentLevel];
                if (!parentLi) {
                    nextLevel = currentLevel;
                    break;
                }
                const nestedList = document.createElement(rootListType);
                parentLi.appendChild(nestedList);
                listStack.push(nestedList);
                lastLiStack.push(null);
                currentLevel++;
            }

            const targetList = listStack[currentLevel] || rootList;
            const li = document.createElement('li');
            if (rootListType === 'ul' && item.isTaskItem) {
                const checkbox = createCheckboxElement();
                if (item.checked) {
                    checkbox.checked = true;
                    checkbox.setAttribute('checked', '');
                }
                li.appendChild(checkbox);
                if (item.text === '') {
                    li.appendChild(document.createTextNode(''));
                } else {
                    appendInlineMarkdownText(li, item.text, inlineOptions);
                }
            } else if (item.text) {
                appendInlineMarkdownText(li, item.text, inlineOptions);
            } else {
                li.appendChild(document.createTextNode(''));
            }
            targetList.appendChild(li);
            lastLiStack[currentLevel] = li;
            lastInsertedLi = li;
        }

        if (tableManager && typeof tableManager._insertNodeAsBlock === 'function') {
            tableManager._insertNodeAsBlock(range, rootList);
        } else {
            range.insertNode(rootList);
        }
        const lastTextNode = lastInsertedLi
            ? (getFirstDirectTextNodeAfterCheckbox(lastInsertedLi) || getFirstDirectTextNode(lastInsertedLi))
            : null;
        if (lastInsertedLi && lastTextNode) {
            ensureCheckboxLeadingSpace(lastInsertedLi);
            const caretTarget =
                getFirstDirectTextNodeAfterCheckbox(lastInsertedLi) ||
                getFirstDirectTextNode(lastInsertedLi) ||
                lastTextNode;
            const newRange = document.createRange();
            const targetLength = (caretTarget.textContent || '').length;
            newRange.setStart(caretTarget, targetLength);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
        } else {
            placeCollapsedCaretAfter(selection, rootList);
        }

        normalizeCheckboxListItems(rootList);
        updateListItemClasses();
        notifyChange();
        return true;
    };

    const tryInsertMixedMarkdownFromPastedText = (rawText, options = {}) => {
        if (typeof rawText !== 'string' || rawText.indexOf('\n') === -1) {
            return false;
        }
        const inlineOptions = { allowImages: options.allowImages !== false };
        const appendInline = (parentNode, text) => appendInlineMarkdownText(parentNode, text, inlineOptions);

        const normalized = rawText.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n');
        const lines = normalized.split('\n');
        if (lines.length === 0) return false;
        const hasExplicitBlankLine = lines.some((line) => isPastedBlankLine(line));

        const findMixedFenceAt = (index) => {
            const candidate = parsePastedFenceOpening(lines[index], { allowAnyIndent: true });
            if (!candidate) return null;
            if (!candidate.indent || candidate.indent.length <= 3) {
                return candidate;
            }
            // For deeply indented fences (e.g. 4+ spaces or tab copied from
            // inside a list), require an explicit matching closing fence.
            for (let k = index + 1; k < lines.length; k++) {
                if (isPastedFenceClosing(lines[k], candidate)) {
                    return candidate;
                }
            }
            return null;
        };
        const isFenceStart = (indexOrLine) =>
            typeof indexOrLine === 'number'
                ? !!findMixedFenceAt(indexOrLine)
                : !!parsePastedFenceOpening(indexOrLine);
        const parseHeadingLine = (line) => {
            const match = (line || '').match(/^\s*(#{1,6})\s+(.+?)\s*$/);
            if (!match) return null;
            return { level: match[1].length, text: match[2] };
        };
        const parseHrLine = (line) => /^([-*_])(?:\s*\1){2,}\s*$/.test((line || '').trim());
        const parseQuoteLine = (line) => {
            const match = (line || '').match(/^\s*>\s?(.*)$/);
            if (!match) return null;
            return match[1];
        };
        const isTableStartAt = (index) => {
            if (index < 0 || index + 1 >= lines.length) return false;
            const header = splitMarkdownTableRow(lines[index]);
            const separator = splitMarkdownTableRow(lines[index + 1]);
            if (!header || !separator || separator.length !== header.length) return false;
            return separator.every(isMarkdownTableSeparatorCell);
        };
        const startsKnownBlockAt = (index) => {
            if (index < 0 || index >= lines.length) return false;
            const line = lines[index];
            if (isPastedBlankLine(line)) return false;
            if (isFenceStart(index)) return true;
            if (isTableStartAt(index)) return true;
            if (parseHeadingLine(line)) return true;
            if (parseHrLine(line)) return true;
            if (parseQuoteLine(line) !== null) return true;
            if (parsePastedListLine(line)) return true;
            return false;
        };

        const blocks = [];
        let hasMarkdownSyntax = false;
        let i = 0;

        while (i < lines.length) {
            const line = lines[i];
            if (isPastedBlankLine(line)) {
                const blankStart = i;
                while (i < lines.length && isPastedBlankLine(lines[i])) {
                    i++;
                }
                const blankCount = i - blankStart;
                const hasContentBefore = blocks.length > 0;
                const hasContentAfter = i < lines.length;
                const blankParagraphCount = (hasContentBefore && hasContentAfter)
                    ? Math.max(0, blankCount - 1)
                    : blankCount;

                for (let blankIndex = 0; blankIndex < blankParagraphCount; blankIndex++) {
                    const blankLine = document.createElement('p');
                    blankLine.appendChild(document.createElement('br'));
                    blocks.push(blankLine);
                }
                continue;
            }

            const fence = findMixedFenceAt(i);
            if (fence) {
                let closeIndex = -1;
                for (let j = i + 1; j < lines.length; j++) {
                    if (isPastedFenceClosing(lines[j], fence)) {
                        closeIndex = j;
                        break;
                    }
                }
                const unclosed = closeIndex === -1;
                if (unclosed) closeIndex = lines.length;
                const language = fence.language;
                const body = lines
                    .slice(i + 1, closeIndex)
                    .map((entry) => stripPastedFenceIndent(entry, fence.indent))
                    .join('\n');
                const codeContent = unclosed ? body.replace(/\n$/, '') : body;
                const pre = document.createElement('pre');
                const code = document.createElement('code');
                if (language) {
                    code.className = `language-${language.toLowerCase()}`;
                }
                code.textContent = codeContent === '' ? '\n' : codeContent;
                pre.appendChild(code);
                codeBlockManager.addCodeBlockControls(pre, language);
                blocks.push(pre);
                hasMarkdownSyntax = true;
                i = closeIndex + 1;
                continue;
            }

            const tableHeaderComment = i + 2 < lines.length
                ? tableManager.parseHeaderCommentLine?.(lines[i])
                : null;
            if ((tableHeaderComment && isTableStartAt(i + 1)) || isTableStartAt(i)) {
                const tableStartIndex = tableHeaderComment && isTableStartAt(i + 1) ? i + 1 : i;
                const headerConfig = tableStartIndex === i + 1
                    ? tableHeaderComment
                    : { headerRow: true, headerCol: false };
                const headerCells = splitMarkdownTableRow(lines[tableStartIndex]);
                const colCount = headerCells.length;
                const bodyRows = [];
                let j = tableStartIndex + 2;
                while (j < lines.length) {
                    const tableLine = lines[j];
                    if (isPastedBlankLine(tableLine)) break;
                    const cells = splitMarkdownTableRow(tableLine);
                    if (!cells) break;
                    if (cells.length < colCount) {
                        while (cells.length < colCount) cells.push('');
                    } else if (cells.length > colCount) {
                        cells.length = colCount;
                    }
                    bodyRows.push(cells);
                    j++;
                }

                const wrapper = tableManager._createTableWrapper(
                    Math.max(1, bodyRows.length + 1),
                    colCount,
                    headerConfig
                );
                const table = wrapper.querySelector('table');
                const firstRowCells = Array.from(table.rows[0]?.cells || []);
                firstRowCells.forEach((cell, index) => {
                    const value = headerCells[index] || '';
                    setTableCellFromMarkdown(cell, value);
                });
                bodyRows.forEach((row, rowIndex) => {
                    const tr = table.rows[rowIndex + 1];
                    if (!tr) return;
                    const cells = Array.from(tr.cells || []);
                    cells.forEach((cell, colIndex) => {
                        const value = row[colIndex] || '';
                        setTableCellFromMarkdown(cell, value);
                    });
                });

                blocks.push(wrapper);
                hasMarkdownSyntax = true;
                i = j;
                continue;
            }

            const heading = parseHeadingLine(line);
            if (heading) {
                const headingNode = document.createElement(`h${heading.level}`);
                appendInline(headingNode, heading.text);
                blocks.push(headingNode);
                hasMarkdownSyntax = true;
                i++;
                continue;
            }

            if (parseHrLine(line)) {
                const hrNode = document.createElement('hr');
                blocks.push(hrNode);
                hasMarkdownSyntax = true;
                i++;
                continue;
            }

            const quote = parseQuoteLine(line);
            if (quote !== null) {
                const quoteLines = [];
                let j = i;
                while (j < lines.length) {
                    const qLine = parseQuoteLine(lines[j]);
                    if (qLine === null) break;
                    quoteLines.push(qLine);
                    j++;
                }
                const callouts = calloutManager.createPastedQuoteCallouts(lines.slice(i, j), appendInline);
                if (callouts) {
                    blocks.push(...Array.from(callouts.childNodes));
                    hasMarkdownSyntax = true;
                    i = j;
                    continue;
                }
                const blockquote = document.createElement('blockquote');
                let paragraph = null;
                const flushParagraph = () => {
                    if (paragraph && paragraph.childNodes.length === 0) {
                        paragraph.appendChild(document.createElement('br'));
                    }
                };
                for (let qIdx = 0; qIdx < quoteLines.length; qIdx++) {
                    const qLine = quoteLines[qIdx];
                    if (qLine.trim() === '') {
                        flushParagraph();
                        paragraph = null;
                        continue;
                    }
                    const quoteFence = parsePastedFenceOpening(qLine, { allowAnyIndent: true });
                    if (quoteFence) {
                        let closeIdx = -1;
                        for (let k = qIdx + 1; k < quoteLines.length; k++) {
                            if (isPastedFenceClosing(quoteLines[k], quoteFence)) {
                                closeIdx = k;
                                break;
                            }
                        }
                        if (closeIdx !== -1) {
                            flushParagraph();
                            paragraph = null;
                            const pre = document.createElement('pre');
                            const code = document.createElement('code');
                            if (quoteFence.language) {
                                code.className = `language-${quoteFence.language.toLowerCase()}`;
                            }
                            const body = quoteLines
                                .slice(qIdx + 1, closeIdx)
                                .map((entry) => stripPastedFenceIndent(entry, quoteFence.indent))
                                .join('\n');
                            code.textContent = body === '' ? '\n' : body;
                            pre.appendChild(code);
                            codeBlockManager.addCodeBlockControls(pre, quoteFence.language);
                            blockquote.appendChild(pre);
                            hasMarkdownSyntax = true;
                            qIdx = closeIdx;
                            continue;
                        }
                    }
                    if (!paragraph) {
                        paragraph = document.createElement('p');
                        blockquote.appendChild(paragraph);
                    } else if (paragraph.childNodes.length > 0) {
                        paragraph.appendChild(document.createElement('br'));
                    }
                    const inlineConverted = appendInline(paragraph, qLine);
                    if (inlineConverted) {
                        hasMarkdownSyntax = true;
                    }
                }
                flushParagraph();
                if (blockquote.childNodes.length === 0) {
                    const p = document.createElement('p');
                    p.appendChild(document.createElement('br'));
                    blockquote.appendChild(p);
                }
                blocks.push(blockquote);
                hasMarkdownSyntax = true;
                i = j;
                continue;
            }

            const listLine = parsePastedListLine(line);
            if (listLine) {
                const rootListType = listLine.listType;
                const rootStartNumber = listLine.startNumber;
                const listItems = [];
                let j = i;
                while (j < lines.length) {
                    const current = lines[j];
                    if (isPastedBlankLine(current)) break;
                    const parsed = parsePastedListLine(current);
                    if (!parsed || parsed.listType !== rootListType) break;
                    const taskMatch = rootListType === 'ul'
                        ? parsed.content.match(/^\[( |x|X)\](?:\s+(.*))?$/)
                        : null;
                    listItems.push({
                        indentLength: parsed.indentLength,
                        isTaskItem: !!taskMatch,
                        checked: !!(taskMatch && (taskMatch[1] || '').toLowerCase() === 'x'),
                        text: taskMatch ? (taskMatch[2] || '').trim() : parsed.content.trim()
                    });
                    j++;
                }

                const rootList = document.createElement(rootListType);
                if (rootListType === 'ol' && rootStartNumber > 1) {
                    rootList.setAttribute('start', String(rootStartNumber));
                }
                const listStack = [rootList];
                const lastLiStack = [null];
                let currentLevel = 0;
                listItems.forEach((item) => {
                    let nextLevel = Math.max(0, Math.floor(item.indentLength / 2));
                    if (nextLevel > currentLevel + 1) {
                        nextLevel = currentLevel + 1;
                    }
                    while (nextLevel < currentLevel) {
                        listStack.pop();
                        lastLiStack.pop();
                        currentLevel--;
                    }
                    while (nextLevel > currentLevel) {
                        const parentLi = lastLiStack[currentLevel];
                        if (!parentLi) {
                            nextLevel = currentLevel;
                            break;
                        }
                        const nestedList = document.createElement(rootListType);
                        parentLi.appendChild(nestedList);
                        listStack.push(nestedList);
                        lastLiStack.push(null);
                        currentLevel++;
                    }

                    const targetList = listStack[currentLevel] || rootList;
                    const li = document.createElement('li');
                    if (rootListType === 'ul' && item.isTaskItem) {
                        const checkbox = createCheckboxElement();
                        if (item.checked) {
                            checkbox.checked = true;
                            checkbox.setAttribute('checked', '');
                        }
                        li.appendChild(checkbox);
                        if (item.text === '') {
                            li.appendChild(document.createTextNode(''));
                        } else {
                            const inlineConverted = appendInline(li, item.text);
                            if (inlineConverted) {
                                hasMarkdownSyntax = true;
                            }
                        }
                    } else if (item.text) {
                        const inlineConverted = appendInline(li, item.text);
                        if (inlineConverted) {
                            hasMarkdownSyntax = true;
                        }
                    } else {
                        li.appendChild(document.createTextNode(''));
                    }
                    targetList.appendChild(li);
                    lastLiStack[currentLevel] = li;
                });

                blocks.push(rootList);
                hasMarkdownSyntax = true;
                i = j;
                continue;
            }

            const paragraph = document.createElement('p');
            let j = i;
            while (j < lines.length) {
                const paragraphLine = lines[j];
                if (isPastedBlankLine(paragraphLine)) break;
                if (j !== i && startsKnownBlockAt(j)) break;
                if (paragraph.childNodes.length > 0) {
                    paragraph.appendChild(document.createElement('br'));
                }
                const inlineConverted = appendInline(paragraph, paragraphLine);
                if (inlineConverted) {
                    hasMarkdownSyntax = true;
                }
                j++;
            }
            if (paragraph.childNodes.length === 0) {
                paragraph.appendChild(document.createElement('br'));
            }
            blocks.push(paragraph);
            i = j;
        }

        // Preserve paragraph breaks for plain text with explicit blank lines
        // (e.g. editor-internal copy/paste of "a\\n\\nb"), even when it contains
        // no Markdown markers.
        if ((!hasMarkdownSyntax && !hasExplicitBlankLine) || blocks.length === 0) {
            return false;
        }

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) {
            return false;
        }
        if (isRangeInTableCell(range)) {
            const hasListSyntax = lines.some((line) => !!parsePastedListLine(line));
            if (hasListSyntax) {
                return false;
            }
        }

        stateManager.saveState();
        const fragment = document.createDocumentFragment();
        let lastInsertedNode = null;
        blocks.forEach((node) => {
            fragment.appendChild(node);
            lastInsertedNode = node;
        });
        domUtils.normalizeBlockNesting(fragment, range.startContainer);
        lastInsertedNode = fragment.lastChild;
        tableManager._insertNodeAsBlock(range, fragment);

        normalizeCheckboxListItems();
        tableManager.wrapTables();
        updateListItemClasses();

        if (lastInsertedNode && lastInsertedNode.isConnected) {
            if (lastInsertedNode.classList && lastInsertedNode.classList.contains('md-table-wrapper')) {
                const firstCell = lastInsertedNode.querySelector('td, th');
                if (firstCell) {
                    tableManager._setCursorToCellStart(firstCell);
                } else {
                    setCaretAfterNode(selection, lastInsertedNode);
                }
            } else if (lastInsertedNode.matches?.('[data-mdw-callout="true"]')) {
                setCaretToEndOfInsertedNode(selection, lastInsertedNode);
            } else {
                const lastTextNode = domUtils.getLastTextNode(lastInsertedNode);
                if (lastTextNode) {
                    placeCollapsedCaret(selection, lastTextNode, lastTextNode.textContent.length);
                } else if (lastInsertedNode.nodeType === Node.ELEMENT_NODE) {
                    const newRange = document.createRange();
                    newRange.selectNodeContents(lastInsertedNode);
                    newRange.collapse(false);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                } else {
                    setCaretAfterNode(selection, lastInsertedNode);
                }
            }
        }
        blocks.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BLOCKQUOTE' && node.isConnected) {
                domUtils.mergeAdjacentBlockquotes?.(node, selection);
            }
        });

        notifyChange();
        return true;
    };

    const tryInsertFrontMatterFromPastedText = (rawText, options = {}) => {
        if (typeof rawText !== 'string' ||
            typeof parseLeadingFrontMatterText !== 'function' ||
            typeof createFrontMatterBlock !== 'function') {
            return false;
        }
        const parsed = parseLeadingFrontMatterText(rawText);
        if (!parsed) return false;

        const ctx = getSelectionRangeForPaste();
        if (!ctx) return false;
        const { selection, range } = ctx;
        if (isRangeInsideCodeBlock(range)) return false;

        const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        if (startEl?.closest?.('td, th, li, blockquote, [data-mdw-callout], [data-mdw-footnote-definition], [data-mdw-toc]')) {
            return false;
        }

        const replacingEntireEditor = !range.collapsed && isRangeCoveringEntireEditor(range);
        const existingFrontMatter = typeof findLeadingFrontMatterBlock === 'function'
            ? findLeadingFrontMatterBlock(editor)
            : null;
        if (existingFrontMatter && !replacingEntireEditor) {
            return false;
        }

        const atDocumentStart = replacingEntireEditor || (() => {
            try {
                const beforeRange = document.createRange();
                beforeRange.setStart(editor, 0);
                beforeRange.setEnd(range.startContainer, range.startOffset);
                return typeof rangeContainsRenderableContent === 'function'
                    ? !rangeContainsRenderableContent(beforeRange, { ignoreCalloutTitle: true })
                    : (beforeRange.toString() || '').trim() === '';
            } catch (_e) {
                return false;
            }
        })();
        if (!atDocumentStart) return false;

        stateManager.saveState();

        if (replacingEntireEditor) {
            editor.innerHTML = '';
        } else if (!range.collapsed) {
            range.deleteContents();
            range.collapse(true);
        }

        const pre = createFrontMatterBlock(document, parsed.format);
        if (parsed.format === 'yaml' && parsed.close === '...') {
            pre.setAttribute('data-mdw-front-matter-close', '...');
        }
        const code = pre.querySelector('code');
        code.textContent = parsed.body === '' ? '\n' : parsed.body;
        pre.setAttribute('data-front-matter-collapsed', 'false');
        codeBlockManager.addCodeBlockControls(pre, parsed.format);

        if (replacingEntireEditor || editor.childNodes.length === 0) {
            editor.appendChild(pre);
        } else {
            // Remove empty origin paragraph at start so no stray blank line remains.
            let originBlock = range.startContainer;
            while (originBlock && originBlock.parentNode !== editor) {
                originBlock = originBlock.parentNode;
            }
            const originIsEmptyParagraph = originBlock &&
                originBlock.nodeType === Node.ELEMENT_NODE &&
                (originBlock.tagName === 'P' || (originBlock.tagName === 'DIV' && originBlock.attributes.length === 0)) &&
                (originBlock.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '' &&
                !originBlock.querySelector('img, hr, table, pre, ul, ol, input, blockquote, [data-mdw-math], [data-mdw-footnote-ref], [data-mdw-opaque-source], [data-mdw-toc]');
            if (originIsEmptyParagraph) {
                originBlock.replaceWith(pre);
            } else {
                editor.insertBefore(pre, editor.firstChild);
            }
        }

        if (codeBlockManager && typeof codeBlockManager.highlightSingleCodeBlock === 'function') {
            codeBlockManager.highlightSingleCodeBlock(code);
        }

        const remainingBody = parsed.remaining.replace(/^(?:[ \t]*\n)+/, '');
        if (remainingBody.trim() !== '') {
            const bodyAnchor = document.createElement('p');
            bodyAnchor.appendChild(document.createElement('br'));
            editor.insertBefore(bodyAnchor, pre.nextSibling);
            placeCollapsedCaret(selection, bodyAnchor, 0);

            // Keep front matter + body paste as one Undo step.
            const originalSaveState = stateManager.saveState;
            stateManager.saveState = () => {};
            try {
                const handledBody = insertTextWithPasteBehavior(remainingBody, {
                    ...options,
                    allowPlainTextFallback: true
                });
                if (!handledBody && bodyAnchor.parentNode) {
                    bodyAnchor.remove();
                }
            } finally {
                stateManager.saveState = originalSaveState;
            }
            return true;
        }

        const endOffset = parsed.body === ''
            ? 0
            : Math.max(0, parsed.body.replace(/\n$/, '').length);
        if (!cursorManager.setCodeBlockCursorOffset(code, selection, endOffset)) {
            placeCaretAtCodeBlockStart(code, selection);
        }
        editor.scrollTop = 0;
        notifyChange();
        return true;
    };

    const insertTextWithPasteBehavior = (rawText, options = {}) => {
        const allowPlainTextFallback = options.allowPlainTextFallback !== false;
        const lineBreakMode = normalizeLineBreakMode(options.lineBreakMode);
        const selection = window.getSelection();
        if (!selection) return false;

        if (rawText && typeof tryInsertFrontMatterFromPastedText === 'function' && tryInsertFrontMatterFromPastedText(rawText, options)) {
            return true;
        }

        if (rawText && tryInsertHorizontalRuleFromPastedText(rawText)) {
            return true;
        }

        if (rawText && tryInsertFencedCodeBlockFromPastedText(rawText)) {
            return true;
        }

        if (rawText && tryInsertMarkdownTableFromPastedText(rawText)) {
            return true;
        }

        if (rawText && tryInsertMarkdownBlockquoteFromPastedText(rawText, options)) {
            return true;
        }

        if (rawText && tryInsertMarkdownHeadingsFromPastedText(rawText, options)) {
            return true;
        }

        if (rawText && tryInsertMarkdownListFromPastedText(rawText, options)) {
            return true;
        }

        if (rawText && tryInsertMixedMarkdownFromPastedText(rawText, options)) {
            return true;
        }

        if (rawText && tryInsertInlineMarkdownFromPastedText(rawText, options)) {
            return true;
        }

        if (rawText && tryInsertAutoLinkedTextFromPastedText(rawText)) {
            return true;
        }

        if (!allowPlainTextFallback || typeof rawText !== 'string' || rawText === '') {
            return false;
        }

        stateManager.saveState();
        const inserted = insertPlainTextPreservingLineBreaks(rawText, { lineBreakMode });
        if (!inserted) {
            return false;
        }

        normalizeCheckboxListItems();
        domUtils.ensureInlineCodeSpaces();
        domUtils.cleanupGhostStyles();
        tableManager.wrapTables();
        applyImageRenderSizes();
        notifyChange();
        return true;
    };

    return {
        resolveDirectLinkTarget,
        shouldInterceptExternalDrop,
        extractImageFileFromDataTransfer,
        extractImageUriFromDataTransfer,
        moveCaretToClientPoint,
        ensureSelectionAtEditorEnd,
        saveImageFileToWorkspace,
        isRangeInsideCodeBlock,
        isRangeInsideInlineCode,
        hasOnlyPortableClipboardDataImages,
        getLinkTextForPasteSelection,
        createDirectPasteLink,
        getExistingLinkForPaste,
        insertLinkAtCollapsedListBoundary,
        replaceListBoundarySelectionWithDirectLink,
        tryInsertInternalHtmlFromClipboard,
        extractSingleImageFromClipboardHtml,
        pastedTextLooksLikeList,
        internalHtmlIsListlessPlainText,
        insertTextWithPasteBehavior,
    };
}
