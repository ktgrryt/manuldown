export function transcriptionHtml() {
    const icon = (name: string) => `<span class="md-icon md-icon--${name}" aria-hidden="true"></span>`;
    const menuTrigger = 'aria-haspopup="menu" aria-controls="transcript-menu" aria-expanded="false"';
    const popupTrigger = 'aria-haspopup="dialog" aria-controls="transcript-popup" aria-expanded="false"';
    const iconButton = (action: string, name: string, label: string) =>
        `<button type="button" class="transcript-button icon-only" data-transcript-action="${action}" title="${label}" aria-label="${label}">${icon(name)}</button>`;
    const title = 'Transcription';
    return {
        button: `<button type="button" class="toolbar-btn" data-command="transcribe" ${menuTrigger} title="${title}" aria-label="${title}">
            ${icon('microphone')}
        </button>`,
        panel: `<section id="transcript-panel" aria-labelledby="transcript-title" hidden>
            <div class="transcript-header">
                <h2 id="transcript-title" tabindex="-1">
                    <span id="transcript-status" role="status">${title}</span>
                    <span id="transcript-clock" role="timer" hidden></span>
                </h2>
                ${iconButton('save', 'download', 'Save as Markdown…')}
                ${iconButton('pause', 'pause', 'Pause')}
                ${iconButton('stop', 'stop--filled', 'Stop recording')}
                ${iconButton('close', 'close', 'Close transcription')}
            </div>
            <p id="transcript-error" role="alert" hidden></p>
            <div id="transcript-empty" hidden>
                <p></p>
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="start" ${popupTrigger}>
                    ${icon('microphone')}Start recording
                </button>
            </div>
            <div id="transcript-entries" role="group" tabindex="0" aria-label="Timestamped speech" hidden></div>
            <button type="button" class="transcript-button" data-transcript-action="latest" hidden>
                ${icon('arrow--down')}Back to latest
            </button>
            <div id="transcript-selection" hidden>
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="selectAll">Select all</button>
                <button type="button" class="transcript-button" data-transcript-action="clear" hidden>Clear</button>
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="copy" hidden>
                    ${icon('copy')}<span>Copy</span>
                </button>
            </div>
        </section>`,
        popup: `<div id="transcript-menu" role="menu" aria-label="${title}" tabindex="-1" hidden>
            <button type="button" class="toolbar-overflow-item" role="menuitem" data-transcript-view="sources" aria-haspopup="menu" aria-controls="transcript-popup" aria-expanded="false">Record</button>
            <button type="button" class="toolbar-overflow-item" role="menuitem" data-transcript-view="history" aria-haspopup="menu" aria-controls="transcript-popup" aria-expanded="false" disabled>History</button>
        </div>
        <div id="transcript-popup" role="dialog" aria-label="${title}" tabindex="-1" hidden>
            <div id="transcript-sources" hidden>
                <button type="button" class="toolbar-overflow-item" role="menuitem" data-record-source="mic">Microphone</button>
                <button type="button" class="toolbar-overflow-item" role="menuitem" data-record-source="system">System audio</button>
                <button type="button" class="toolbar-overflow-item" role="menuitem" data-record-source="both">Microphone + system audio</button>
            </div>
            <div id="transcript-history" hidden></div>
        </div>`,
    };
}
