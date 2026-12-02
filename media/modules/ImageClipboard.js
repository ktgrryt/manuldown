// Single-image copies write only PNG so paste targets never prefer alt text or
// HTML over the image. Mixed selections and multiple images belong in one HTML
// fragment because Chromium cannot write multiple clipboard items.
const MAX_IMAGE_PIXELS = 32 * 1024 * 1024;
const MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_SIGNATURE_MAX_DIM = 32;
const IMAGE_SIGNATURE_CHANNEL_TOLERANCE = 4;

export function computeImageSignature(source, width, height, document) {
    if (!source || !document || !width || !height) return null;
    const sampleWidth = Math.min(IMAGE_SIGNATURE_MAX_DIM, width);
    const sampleHeight = Math.min(IMAGE_SIGNATURE_MAX_DIM, height);
    const sampleCanvas = document.createElement('canvas');
    try {
        sampleCanvas.width = sampleWidth;
        sampleCanvas.height = sampleHeight;
        const context = sampleCanvas.getContext('2d');
        if (!context || typeof context.drawImage !== 'function' || typeof context.getImageData !== 'function') {
            return null;
        }
        context.drawImage(source, 0, 0, width, height, 0, 0, sampleWidth, sampleHeight);
        const imageData = context.getImageData(0, 0, sampleWidth, sampleHeight);
        if (!imageData || !imageData.data || imageData.data.length !== sampleWidth * sampleHeight * 4) {
            return null;
        }
        return {
            width,
            height,
            sampleWidth,
            sampleHeight,
            rgba: new Uint8ClampedArray(imageData.data)
        };
    } catch (_error) {
        return null;
    } finally {
        sampleCanvas.width = sampleCanvas.height = 0;
    }
}

export function imagesMatchSignature(left, right) {
    if (!left || !right) return false;
    if (
        !Number.isInteger(left.width) || left.width <= 0 ||
        !Number.isInteger(left.height) || left.height <= 0 ||
        !Number.isInteger(left.sampleWidth) || left.sampleWidth <= 0 ||
        !Number.isInteger(left.sampleHeight) || left.sampleHeight <= 0
    ) {
        return false;
    }
    if (
        left.width !== right.width ||
        left.height !== right.height ||
        left.sampleWidth !== right.sampleWidth ||
        left.sampleHeight !== right.sampleHeight
    ) {
        return false;
    }
    const expectedLength = left.sampleWidth * left.sampleHeight * 4;
    if (!left.rgba || !right.rgba || left.rgba.length !== expectedLength || right.rgba.length !== expectedLength) {
        return false;
    }
    for (let i = 0; i < expectedLength; i += 4) {
        const a1 = left.rgba[i + 3];
        const a2 = right.rgba[i + 3];
        if (Math.abs(a1 - a2) > IMAGE_SIGNATURE_CHANNEL_TOLERANCE) {
            return false;
        }
        if (a1 === 0 && a2 === 0) {
            continue;
        }
        for (let channel = 0; channel < 3; channel++) {
            const p1 = Math.round((left.rgba[i + channel] * a1) / 255);
            const p2 = Math.round((right.rgba[i + channel] * a2) / 255);
            if (Math.abs(p1 - p2) > IMAGE_SIGNATURE_CHANNEL_TOLERANCE) {
                return false;
            }
        }
    }
    return true;
}

export async function decodeImageSignatureFromFile(file, view) {
    if (!file || !view || typeof view.Image !== 'function' || !view.URL || typeof view.URL.createObjectURL !== 'function' || !view.document) {
        return null;
    }
    const objectUrl = view.URL.createObjectURL(file);
    const decoded = new view.Image();
    let timeout;
    try {
        await new Promise((resolve, reject) => {
            timeout = view.setTimeout(() => reject(new Error('Decoding the pasted image timed out.')), 5000);
            decoded.onload = resolve;
            decoded.onerror = () => reject(new Error('The pasted image could not be decoded.'));
            decoded.src = objectUrl;
        });
        view.clearTimeout(timeout);
        const width = decoded.naturalWidth;
        const height = decoded.naturalHeight;
        if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
            return null;
        }
        return computeImageSignature(decoded, width, height, view.document);
    } catch (_error) {
        return null;
    } finally {
        view.clearTimeout(timeout);
        decoded.onload = decoded.onerror = null;
        decoded.removeAttribute('src');
        if (typeof view.URL.revokeObjectURL === 'function') {
            view.URL.revokeObjectURL(objectUrl);
        }
    }
}

export function createImageClipboardSnapshot(html, { document, imageAltText, serializePlainText }) {
    const container = document.createElement('div');
    container.innerHTML = html;
    const images = Array.from(container.querySelectorAll('img'));
    if (images.length === 0) return null;

    const originalHtml = container.innerHTML;
    const originalImages = images.map(image => ({
        alt: image.getAttribute('alt') || '',
        markdownPath: image.getAttribute('data-md-path') || image.getAttribute('src') || ''
    }));

    const imageOnlyContainer = container.cloneNode(true);
    imageOnlyContainer.querySelectorAll('img').forEach(image => image.remove());
    const singleImage = images.length === 1 &&
        !imageOnlyContainer.textContent.replace(/[\s\u200B\u2060\uFEFF]/g, '') &&
        !imageOnlyContainer.querySelector('hr, table, pre, input, [data-mdw-math]');

    let text = '';
    if (!singleImage) {
        const textContainer = container.cloneNode(true);
        const textImages = Array.from(textContainer.querySelectorAll('img'));
        // Alt text is a useful plain-text fallback for mixed selections; Markdown
        // image syntax belongs to Copy as Markdown, not to normal copy.
        textImages.forEach(image => image.replaceWith(document.createTextNode(imageAltText(image))));
        text = serializePlainText(textContainer);
    }

    return { container, images, originalHtml, originalImages, text, singleImage };
}

export async function rasterizeClipboardImage(image, { includeDataUrl = true } = {}) {
    if (image.hasAttribute('data-remote-image-blocked')) {
        throw new Error('Remote image loading is disabled.');
    }
    const src = image.getAttribute('src');
    if (!src) throw new Error('The image is not loaded.');
    const document = image.ownerDocument;
    const view = document.defaultView;
    const decoded = new view.Image();
    // Webview resource responses allow CORS. Reload in anonymous CORS mode so
    // drawing a local image does not taint the canvas. Remote servers must also
    // allow CORS; copying never bypasses the editor's image/network policy.
    decoded.crossOrigin = 'anonymous';
    let timeout;
    const canvas = document.createElement('canvas');
    try {
        await new Promise((resolve, reject) => {
            timeout = view.setTimeout(() => reject(new Error('Loading the image timed out.')), 10000);
            decoded.onload = resolve;
            decoded.onerror = () => reject(new Error('The image could not be read. It may be unavailable or block cross-origin access.'));
            decoded.src = src;
        });
        view.clearTimeout(timeout);
        const width = decoded.naturalWidth;
        const height = decoded.naturalHeight;
        if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
            throw new Error('The image is too large to copy.');
        }
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Image conversion is unavailable.');
        context.drawImage(decoded, 0, 0);
        const signature = computeImageSignature(canvas, width, height, document);
        const blob = await new Promise((resolve, reject) => {
            canvas.toBlob(value => value ? resolve(value) : reject(new Error('PNG conversion failed.')), 'image/png');
        });
        if (blob.size > MAX_CLIPBOARD_IMAGE_BYTES) throw new Error('The image is too large to copy.');
        let dataUrl = null;
        if (includeDataUrl) {
            dataUrl = await new Promise((resolve, reject) => {
                const reader = new view.FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(new Error('PNG conversion failed.'));
                reader.readAsDataURL(blob);
            });
        }
        return { blob, dataUrl, signature };
    } finally {
        view.clearTimeout(timeout);
        decoded.onload = decoded.onerror = null;
        decoded.removeAttribute('src');
        canvas.width = canvas.height = 0;
    }
}

export function writeImageClipboard(snapshot, {
    clipboard,
    ClipboardItem,
    Blob,
    markHtml,
    isCurrent = () => true,
    rasterizeImage = rasterizeClipboardImage
}) {
    if (!clipboard || typeof clipboard.write !== 'function' || typeof ClipboardItem !== 'function') {
        return Promise.reject(new Error('Image clipboard access is unavailable.'));
    }

    const prepare = async () => {
        const cache = new Map();
        let totalBytes = 0;
        let png;
        let signature = null;
        const includeDataUrl = !snapshot.singleImage;
        for (const image of snapshot.images) {
            if (!isCurrent()) throw new Error('Copy superseded.');
            const src = image.getAttribute('src');
            // Do not turn a blocked-image placeholder into a successful copy.
            if (image.hasAttribute('data-remote-image-blocked') || !src) {
                throw new Error('An image is blocked or is not loaded.');
            }
            let converted = cache.get(src);
            if (!converted) {
                converted = await rasterizeImage(image, { includeDataUrl });
                totalBytes += converted.blob.size;
                if (totalBytes > MAX_CLIPBOARD_IMAGE_BYTES) throw new Error('The selected images are too large to copy.');
                cache.set(src, converted);
            }
            png = converted.blob;
            signature = converted.signature || null;
            if (!snapshot.singleImage) {
                image.setAttribute('src', converted.dataUrl);
                image.removeAttribute('srcset');
                // Keep original paths only in the editor's in-memory clipboard
                // record. The portable HTML has no dependency on local files.
                Array.from(image.attributes).forEach(attribute => {
                    if (attribute.name.startsWith('data-')) image.removeAttribute(attribute.name);
                });
            }
        }
        if (!isCurrent()) throw new Error('Copy superseded.');
        return {
            html: snapshot.singleImage ? snapshot.originalHtml : snapshot.container.innerHTML,
            png: snapshot.singleImage ? png : undefined,
            signature: snapshot.singleImage ? signature : null
        };
    };

    // Start write() in the copy event, while user activation is still present.
    // ClipboardItem accepts promises so decoding may finish asynchronously.
    const prepared = prepare();
    const html = snapshot.singleImage
        ? null
        : prepared.then(result => new Blob([markHtml(result.html)], { type: 'text/html' }));
    const png = snapshot.singleImage ? prepared.then(result => result.png) : null;
    // If constructing/writing the item fails early, its data promises must not
    // become unhandled rejections later when an image fails to decode.
    for (const promise of [prepared, html, png]) promise?.catch(() => {});
    try {
        const formats = snapshot.singleImage
            ? { 'image/png': png }
            : {
                'text/html': html,
                'text/plain': new Blob([snapshot.text], { type: 'text/plain' })
            };
        return Promise.resolve(clipboard.write([new ClipboardItem(formats)]))
            .then(() => prepared);
    } catch (error) {
        return Promise.reject(error);
    }
}
