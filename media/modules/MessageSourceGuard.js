// @ts-nocheck

/**
 * Returns true when a Window MessageEvent source is a child (or nested
 * descendant) iframe inside the current Webview document.
 *
 * VS Code host-to-webview messages can arrive with different event.source
 * values across VS Code Desktop, Web, and Electron frame/port topologies
 * (for example window.parent, window.top, null, or a host bridge proxy).
 * Rejecting only embedded child frames keeps defense-in-depth against
 * untrusted iframes without dropping legitimate host messages.
 */
export function isChildFrameMessageSource(source) {
    if (!source) {
        return false;
    }
    if (typeof window !== 'undefined') {
        if (source === window || source === window.parent || source === window.top) {
            return false;
        }
        try {
            const frameCount = window.frames ? window.frames.length : 0;
            for (let i = 0; i < frameCount; i++) {
                if (window.frames[i] === source) {
                    return true;
                }
            }
        } catch {
            // Ignore restricted frame access in non-browser/mocked environments.
        }
        try {
            let current = source.parent;
            for (let depth = 0; depth < 8 && current; depth++) {
                if (current === window) {
                    return true;
                }
                const next = current.parent;
                if (!next || next === current) {
                    break;
                }
                current = next;
            }
        } catch {
            // Ignore restricted parent traversal in non-browser/mocked environments.
        }
    }
    if (typeof document !== 'undefined' && typeof document.getElementsByTagName === 'function') {
        try {
            const iframes = document.getElementsByTagName('iframe');
            for (let i = 0; i < iframes.length; i++) {
                if (iframes[i] && iframes[i].contentWindow === source) {
                    return true;
                }
            }
        } catch {
            // Ignore restricted DOM access in non-browser/mocked environments.
        }
    }
    return false;
}
