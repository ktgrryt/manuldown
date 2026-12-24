// @ts-nocheck
/**
 * Deprecated document.execCommand wrapper.
 * Centralizes all browser execCommand invocations so future replacements
 * (Input Events / Selection API / Clipboard API) have a single touchpoint.
 */

export function isExecCommandAvailable(targetDocument = typeof document !== 'undefined' ? document : null) {
    return Boolean(targetDocument && typeof targetDocument.execCommand === 'function');
}

let editingGuard = null;

/** `prepare` and `finish` run around every command that edits the document. */
export function guardEditingCommands(guard) {
    editingGuard = guard;
}

export function execEditorCommand(
    command,
    value = null,
    targetDocument = typeof document !== 'undefined' ? document : null
) {
    if (!isExecCommandAvailable(targetDocument)) {
        return false;
    }
    const guard = /^(?:copy|undo|redo)$/.test(command) ? null : editingGuard;
    guard?.prepare(command);
    try {
        return arguments.length < 2
            ? targetDocument.execCommand(command)
            : targetDocument.execCommand(command, false, value);
    } finally {
        guard?.finish(command);
    }
}
