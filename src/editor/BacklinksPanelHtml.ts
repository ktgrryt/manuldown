export function backlinksHtml() {
    const icon = (name: string) => `<span class="md-icon md-icon--${name}" aria-hidden="true"></span>`;
    const title = 'Backlinks';
    return {
        button: `<button type="button" class="toolbar-btn" data-command="backlinks" data-overflow-only aria-controls="backlinks-panel" aria-expanded="false" title="${title}" aria-label="${title}" hidden>
            ${icon('text-link')}
        </button>`,
        panel: `<section id="backlinks-panel" tabindex="-1" aria-labelledby="backlinks-title" hidden>
            <div class="side-panel-header backlinks-header">
                <h2 id="backlinks-title" class="side-panel-title">
                    <button type="button" class="side-panel-title-trigger" data-side-panel-switcher="backlinks" aria-haspopup="menu" aria-controls="side-panel-switcher-menu" aria-expanded="false" title="Switch side panel">
                        <span id="backlinks-heading">${title}</span>
                        <span id="backlinks-count" hidden></span>
                        <span class="md-icon md-icon--chevron--right side-panel-switcher-chevron" aria-hidden="true"></span>
                    </button>
                </h2>
                <div class="backlinks-actions">
                    <button type="button" class="transcript-button icon-only" data-backlinks-action="refresh" title="Refresh backlinks" aria-label="Refresh backlinks">${icon('renew')}</button>
                    <button type="button" class="transcript-button icon-only" data-backlinks-action="close" title="Close backlinks" aria-label="Close backlinks">${icon('close')}</button>
                </div>
            </div>
            <div id="backlinks-filter" hidden>
                <input id="backlinks-search" type="text" placeholder="Filter backlinks…" aria-label="Filter backlinks" autocomplete="off" spellcheck="false">
                <button type="button" id="backlinks-filter-clear" aria-label="Clear filter" title="Clear filter" hidden>${icon('close')}</button>
            </div>
            <p id="backlinks-error" role="alert" hidden></p>
            <div id="backlinks-empty" hidden>
                <p></p>
                <button type="button" class="transcript-button transcript-primary" data-backlinks-action="retry" hidden>
                    ${icon('renew')}<span>Try again</span>
                </button>
            </div>
            <div id="backlinks-list" role="list" tabindex="-1" aria-label="${title}" hidden></div>
            <p id="backlinks-note" role="status" hidden></p>
        </section>`,
        switcherMenu: `<div id="side-panel-switcher-menu" class="toolbar-overflow-menu has-checkable-items" role="menu" aria-label="Switch side panel" tabindex="-1" hidden>
            <button type="button" class="toolbar-overflow-item" role="menuitemradio" aria-checked="false" data-side-panel-view="transcription" tabindex="-1">Transcription</button>
            <button type="button" class="toolbar-overflow-item" role="menuitemradio" aria-checked="false" data-side-panel-view="backlinks" tabindex="-1">Backlinks</button>
        </div>`,
    };
}
