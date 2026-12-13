// @ts-nocheck
/**
 * Deprecated document.execCommand wrapper.
 * Centralizes all browser execCommand invocations so future replacements
 * (Input Events / Selection API / Clipboard API) have a single touchpoint.
 */

export function isExecCommandAvailable(targetDocument = typeof document !== 'undefined' ? document : null) {
    return Boolean(targetDocument && typeof targetDocument.execCommand === 'function');
}

export function execEditorCommand(
    command,
    value = null,
    targetDocument = typeof document !== 'undefined' ? document : null
) {
    if (!isExecCommandAvailable(targetDocument)) {
        return false;
    }
    if (arguments.length < 2) {
        return targetDocument.execCommand(command);
    }
    return targetDocument.execCommand(command, false, value);
}
