export function transcriptionHtml() {
    const icon = (name: string) => `<span class="md-icon md-icon--${name}" aria-hidden="true"></span>`;
    const micMeter = `<span class="md-mic-meter" aria-hidden="true"><span class="md-mic-meter-capsule"><span class="md-mic-meter-fill"></span></span>${icon('microphone')}</span>`;
    const sourceTrigger = 'aria-haspopup="menu" aria-controls="transcript-popup" aria-expanded="false"';
    const dialogTrigger = 'aria-haspopup="dialog" aria-controls="transcript-popup" aria-expanded="false"';
    const iconButton = (action: string, name: string, label: string, extra = '') =>
        `<button type="button" class="transcript-button icon-only" data-transcript-action="${action}" title="${label}" aria-label="${label}"${extra ? ' ' + extra : ''}>${icon(name)}</button>`;
    const title = 'Transcription';
    return {
        button: `<button type="button" class="toolbar-btn" data-command="transcribe" aria-controls="transcript-panel" aria-expanded="false" title="${title}" aria-label="${title}">
            ${micMeter}
        </button>`,
        panel: `<section id="transcript-panel" tabindex="-1" aria-labelledby="transcript-title" hidden>
            <div class="transcript-header">
                <h2 id="transcript-title">
                    <button type="button" class="side-panel-title-trigger" data-side-panel-switcher="transcription" aria-haspopup="menu" aria-controls="side-panel-switcher-menu" aria-expanded="false" title="Switch side panel">
                        <span id="transcript-status" role="status">${title}</span>
                        <span class="md-icon md-icon--chevron--right side-panel-switcher-chevron" aria-hidden="true"></span>
                    </button>
                    <span id="transcript-clock" role="timer" hidden></span>
                </h2>
                <div class="transcript-actions">
                    ${iconButton('record', 'play--filled', 'Start recording', sourceTrigger)}
                    ${iconButton('pause', 'pause', 'Pause')}
                    ${iconButton('stop', 'stop--filled', 'Stop recording')}
                    ${iconButton('save', 'download', 'Save as Markdown…')}
                    ${iconButton('discard', 'trash-can', 'Discard recording', dialogTrigger)}
                    ${iconButton('history', 'time', 'Recording history', dialogTrigger)}
                    ${iconButton('close', 'close', 'Close transcription')}
                    <button type="button" class="transcript-button icon-only transcript-overflow-toggle" title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded="false" aria-controls="transcript-overflow-menu" hidden>${icon('overflow-menu--horizontal')}</button>
                </div>
            </div>
            <p id="transcript-error" role="alert" hidden></p>
            <div id="transcript-empty" hidden>
                <p></p>
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="start" ${sourceTrigger}>
                    ${icon('play--filled')}<span>Start recording</span>
                </button>
            </div>
            <div id="transcript-entries" role="group" tabindex="0" aria-label="Timestamped speech" hidden></div>
            <button type="button" class="transcript-button" data-transcript-action="latest" hidden>
                ${icon('arrow--down')}<span>Back to latest</span>
            </button>
            <div id="transcript-selection" hidden>
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="selectAll"><span>Select all</span></button>
                <button type="button" class="transcript-button" data-transcript-action="clear" hidden><span>Clear</span></button>
                <button type="button" class="transcript-button transcript-primary" data-transcript-action="copy" hidden>
                    ${icon('copy')}<span>Copy</span>
                </button>
            </div>
        </section>`,
        popup: `<div id="transcript-popup" role="dialog" aria-label="${title}" tabindex="-1" hidden>
            <div id="transcript-sources" hidden>
                <button type="button" class="toolbar-overflow-item" role="menuitem" data-record-source="mic">Microphone</button>
                <button type="button" class="toolbar-overflow-item" role="menuitem" data-record-source="system">System audio</button>
                <button type="button" class="toolbar-overflow-item" role="menuitem" data-record-source="both">Microphone + system audio</button>
            </div>
            <div id="transcript-discard" hidden>
                <p class="transcript-discard-message">Discard this recording?</p>
                <div class="transcript-discard-actions">
                    <button type="button" class="transcript-history-confirm-btn" data-discard-action="cancel">Cancel</button>
                    <button type="button" class="transcript-history-confirm-btn danger" data-discard-action="confirm">Discard recording</button>
                </div>
            </div>
            <div id="transcript-history-filter" hidden>
                <input id="transcript-history-search" type="text" placeholder="Filter recordings…" aria-label="Filter recordings" autocomplete="off" spellcheck="false">
                <button type="button" id="transcript-history-filter-clear" aria-label="Clear filter" title="Clear filter" hidden>${icon('close')}</button>
            </div>
            <div id="transcript-history" hidden></div>
        </div>
        <div id="transcript-overflow-menu" class="toolbar-overflow-menu" role="menu" aria-label="More actions" tabindex="-1" hidden></div>`,
    };
}
