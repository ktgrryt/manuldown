import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import {
    isUnsafeFileUri,
    isUriLexicallyWithinDirectory,
    isUriSecurelyWithinDirectory,
    normalizeExternalLinkHref,
} from '../utils/workspaceLinks';

export type LinkOpenTarget = {
    uri: vscode.Uri;
    external: boolean;
} | {
    uri: null;
    message: string;
};

export interface LinkResolverDeps {
    vscodeApi?: typeof vscode;
    getBooleanSetting: (key: string, defaultValue: boolean) => boolean;
    resolveImageSourceUri: (sourceText: string, document: vscode.TextDocument) => vscode.Uri;
}

export async function resolveLinkOpenTarget(
    rawUrl: string,
    document: vscode.TextDocument,
    deps: LinkResolverDeps
): Promise<LinkOpenTarget> {
    const vscodeApi = deps.vscodeApi ?? vscode;
    const invalid: LinkOpenTarget = { uri: null, message: 'This link is invalid or uses an unsupported URL scheme.' };
    const unavailable: LinkOpenTarget = { uri: null, message: 'This file does not exist or cannot be accessed.' };
    const fileLinksDisabled: LinkOpenTarget = {
        uri: null,
        message: 'Opening file:// links is disabled. Enable ManulDown › Security: Allow File Links in User Settings to open them.',
    };
    const outsideWorkspace: LinkOpenTarget = {
        uri: null,
        message: 'Opening files outside the current workspace folder is blocked.' + (document.uri.scheme === 'file'
            ? ' To allow local files outside the project, enable ManulDown › Security: Allow File Links in User Settings.' : ''),
    };
    if (!rawUrl || rawUrl !== rawUrl.trim() || rawUrl.length > 4096 ||
        /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\s\\]/u.test(rawUrl)) {
        return invalid;
    }
    try {
        const decodedUrl = decodeURIComponent(rawUrl);
        if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\\]/u.test(decodedUrl)) {
            return invalid;
        }
        const externalHref = normalizeExternalLinkHref(rawUrl);
        if (externalHref) {
            return { uri: vscodeApi.Uri.parse(externalHref), external: true };
        }

        const allowFileLinks = deps.getBooleanSetting('security.allowFileLinks', false);
        if (/^file:/i.test(rawUrl)) {
            if (!allowFileLinks) {
                return fileLinksDisabled;
            }
            const uri = vscodeApi.Uri.parse(rawUrl);
            if (uri.scheme !== 'file' || isUnsafeFileUri(uri)) {
                return invalid;
            }
            try {
                await vscodeApi.workspace.fs.stat(uri.with({ fragment: '' }));
            } catch {
                return unavailable;
            }
            return { uri, external: false };
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(rawUrl) || rawUrl.startsWith('#')) {
            return invalid;
        }
        const fragmentIndex = rawUrl.indexOf('#');
        const rawPath = fragmentIndex >= 0 ? rawUrl.slice(0, fragmentIndex) : rawUrl;
        const fragment = fragmentIndex >= 0 ? rawUrl.slice(fragmentIndex + 1) : '';
        const decodedPath = decodeURIComponent(rawPath);
        if (
            !decodedPath ||
            rawPath.startsWith('//') ||
            decodedPath.startsWith('//') ||
            decodedPath.includes('\\') ||
            (/^[a-z][a-z0-9+.-]*:/i.test(decodedPath) &&
                !(path.win32.isAbsolute(decodedPath) && !decodedPath.startsWith('/')))
        ) {
            return invalid;
        }
        const isHomeRelativePath = decodedPath === '~' || decodedPath.startsWith('~/');
        if (isHomeRelativePath && document.uri.scheme !== 'file') {
            return {
                uri: null,
                message: 'Home-relative paths (~/…) are supported in local Markdown files. Use a path in the remote workspace for this document.',
            };
        }
        // Expand only the leading home-directory shorthand. Explicit
        // relative paths such as ./~/notes.md keep their literal meaning.
        const target = isHomeRelativePath
            ? vscodeApi.Uri.file(path.join(os.homedir(), decodedPath === '~' ? '' : decodedPath.slice(2)))
            : deps.resolveImageSourceUri(decodedPath, document);
        const uri = target.with({ fragment });
        if (isUnsafeFileUri(uri)) {
            return invalid;
        }
        const targetsDocumentFileSystem = uri.scheme === document.uri.scheme &&
            uri.authority === document.uri.authority;
        const isOptInLocalFileTarget = allowFileLinks && uri.scheme === 'file';
        if (!targetsDocumentFileSystem && !isOptInLocalFileTarget) {
            return invalid;
        }

        const workspaceFolder = vscodeApi.workspace.getWorkspaceFolder(document.uri);
        const isLexicallyInside = targetsDocumentFileSystem && !!workspaceFolder &&
            isUriLexicallyWithinDirectory(uri, workspaceFolder.uri);
        if (!isLexicallyInside && !isOptInLocalFileTarget) {
            return outsideWorkspace;
        }
        try {
            await vscodeApi.workspace.fs.stat(uri.with({ fragment: '' }));
        } catch {
            return unavailable;
        }
        const isInsideWorkspace = isLexicallyInside && !!workspaceFolder &&
            await isUriSecurelyWithinDirectory(
                uri.with({ fragment: '' }), workspaceFolder.uri,
                componentUri => vscodeApi.workspace.fs.stat(componentUri)
            );
        if (!isInsideWorkspace && !isOptInLocalFileTarget) {
            return document.uri.scheme === 'file' ? outsideWorkspace : {
                uri: null, message: 'This path is outside the current workspace folder or passes through a symbolic link.',
            };
        }
        return { uri, external: false };
    } catch {
        return invalid;
    }
}
