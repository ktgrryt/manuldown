export function transcriptionHtml() {
    const icon = (name: string) => `<span class="md-icon md-icon--${name}" aria-hidden="true"></span>`;
    const popupTrigger = 'aria-haspopup="dialog" aria-controls="transcript-popup" aria-expanded="false"';
    const iconButton = (action: string, name: string, label: string) =>
        `<button type="button" class="transcript-button icon-only" data-transcript-action="${action}" ${action === 'history' ? popupTrigger : ''} title="${label}" aria-label="${label}">${icon(name)}</button>`;
    const title = 'Transcription';
    return {
        button: `<button type="button" class="toolbar-btn" data-command="transcribe" ${popupTrigger} title="${title}" aria-label="${title}">
            ${icon('microphone')}
            <span id="toolbar-recording" hidden>
                <span id="toolbar-recording-label" role="status"></span>
                <span id="transcript-clock" role="timer" hidden></span>
            </span>
        </button>`,
        panel: `<section id="transcript-panel" aria-labelledby="transcript-title" hidden>
            <div class="transcript-header">
                <h2 id="transcript-title" tabindex="-1">${title}</h2>
                <span id="transcript-status" role="status" hidden></span>
                ${iconButton('save', 'download', 'Save as Markdown…')}
                ${iconButton('pause', 'pause', 'Pause')}
                ${iconButton('stop', 'stop--filled', 'Stop recording')}
                ${iconButton('history', 'time', 'Recording history')}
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
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="insert"></button>
                ${iconButton('copy', 'copy', 'Copy selected speech')}
            </div>
        </section>`,
        popup: `<div id="transcript-popup" role="dialog" aria-labelledby="transcript-popup-title" tabindex="-1" hidden>
            <h2 id="transcript-popup-title"></h2>
            <div id="transcript-sources">
                <button type="button" class="toolbar-overflow-item" data-record-source="mic">Microphone</button>
                <button type="button" class="toolbar-overflow-item" data-record-source="system">System audio</button>
                <button type="button" class="toolbar-overflow-item" data-record-source="both">Microphone + system audio</button>
            </div>
            <div id="transcript-history" hidden></div>
        </div>`,
    };
}
