import * as vscode from 'vscode';
import { getNonce } from '../utils/getNonce';
import { sanitizeNotificationText } from '../utils/notificationText';

export async function exportDocumentFile(
    sourceUri: vscode.Uri,
    format: string,
    extensions: string[],
    build: () => Promise<{ bytes: Buffer; warnings: string[] }>,
): Promise<void> {
    const target = await vscode.window.showSaveDialog({
        defaultUri: sourceUri.with({ path: sourceUri.path.replace(/\.md$/i, '') + '.' + extensions[0] }),
        filters: { [format]: extensions }, saveLabel: `Export ${format}`,
    });
    if (!target) { return; }
    if (!extensions.some(ext => target.path.toLowerCase().endsWith('.' + ext))) {
        throw new Error(`Choose a filename ending in ${extensions.map(ext => '.' + ext).join(' or ')}.`);
    }

    const { bytes, warnings } = await build();
    let temporary: vscode.Uri | undefined = target.with({ path: `${target.path}.${getNonce()}.tmp` });
    try {
        await vscode.workspace.fs.writeFile(temporary, bytes);
        await vscode.workspace.fs.rename(temporary, target, { overwrite: true });
        temporary = undefined;
    } finally {
        if (temporary) {
            await vscode.workspace.fs.delete(temporary).then(undefined, () => {});
        }
    }
    if (warnings.length) {
        const maxDisplayedWarnings = 20;
        const displayed = warnings.slice(0, maxDisplayedWarnings).map(warning => sanitizeNotificationText(warning, 300));
        if (warnings.length > maxDisplayedWarnings) {
            displayed.push(`And ${warnings.length - maxDisplayedWarnings} more warnings.`);
        }
        const sanitizedWarnings = displayed.join(' ');
        void vscode.window.showWarningMessage(`${format} exported. ${sanitizedWarnings}`);
    } else {
        void vscode.window.showInformationMessage(`${format} exported.`);
    }
}
