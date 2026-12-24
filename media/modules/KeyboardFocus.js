const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'CapsLock', 'Control', 'Fn', 'Meta', 'Shift']);

/**
 * Chromium does not count keys pressed with Ctrl or Cmd as keyboard use, so a
 * control reached with Ctrl+N/P/F/B after a click does not match :focus-visible.
 * This marks the root element while such a control has focus, and the styles
 * accept the mark as well. The mark is not set on the control, because the
 * editor's HTML is saved and kept for undo.
 */
export function trackKeyboardFocus(document) {
    const root = document.documentElement;
    let lastInputWasKey = false;

    // On the window, so that handlers which stop the event do not hide it.
    const window = document.defaultView;
    window.addEventListener('keydown', event => {
        if (!MODIFIER_KEYS.has(event.key)) lastInputWasKey = true;
    }, true);
    window.addEventListener('pointerdown', () => { lastInputWasKey = false; }, true);
    window.addEventListener('focusin', event => {
        root.toggleAttribute('data-keyboard-focus', lastInputWasKey && !event.target.matches?.(':focus-visible'));
    }, true);
}
