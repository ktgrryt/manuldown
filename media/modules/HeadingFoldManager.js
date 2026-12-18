// @ts-nocheck
/**
 * 見出し折りたたみ管理モジュール
 *
 * 見出しを起点に、その見出しが束ねる節（次の同レベル以上の見出しの直前まで）を
 * WYSIWYG ビュー上で折りたたむ。折りたたみは表示状態であり、Markdown には保存しない。
 *
 * - 状態の持ち主: 見出し要素の `data-mdw-heading-folded` 属性
 * - 非表示の実体: 節に属する最上位ブロックへ付ける `mdw-heading-fold-hidden` クラス
 * - 対象: エディタ直下（最上位）の見出しのみ。引用やコールアウト内の見出しは対象外
 */

export const HEADING_FOLD_ATTR = 'data-mdw-heading-folded';
export const HEADING_FOLD_HIDDEN_CLASS = 'mdw-heading-fold-hidden';

const HEADING_TAG_PATTERN = /^H([1-6])$/;
const NAVIGATION_INTENT_WINDOW_MS = 500;
const INVISIBLE_TEXT_PATTERN = /[\s​‌‍⁠﻿]/g;

/**
 * エディタ直下には、表の挿入ガイド線のような UI 用の要素も並ぶ。
 * それらは文書のブロックではないので、節の中身としても隠す対象としても数えない。
 */
function isDocumentBlock(element) {
    return !!element && element.nodeType === 1 &&
        element.getAttribute('data-exclude-from-markdown') !== 'true';
}

function siblingDocumentBlock(element, forward) {
    let current = element;
    do {
        current = forward ? current.nextElementSibling : current.previousElementSibling;
    } while (current && !isDocumentBlock(current));
    return current || null;
}

/** 見出し要素ならレベル（1〜6）、それ以外は 0 を返す。 */
export function getHeadingLevel(node) {
    if (!node || node.nodeType !== 1) return 0;
    const match = HEADING_TAG_PATTERN.exec(String(node.tagName || '').toUpperCase());
    return match ? Number(match[1]) : 0;
}

export class HeadingFoldManager {
    constructor(editor, options = {}) {
        this.editor = editor;
        this.onDidChange = typeof options.onDidChange === 'function' ? options.onDidChange : null;
        this.isBlocked = typeof options.isBlocked === 'function' ? options.isBlocked : () => false;
        this.isMac = options.isMac === true;
        this.now = typeof options.now === 'function' ? options.now : () => Date.now();
        this.observer = null;
        this.lastNavigation = null;
        this.swallowPointerGesture = false;
        this.renameTimer = null;
        // 「折りたたみ無し」は初期状態と同じなので、最初の通知は変化があったときだけ送る。
        this.lastNotifiedKeys = '[]';
    }

    /** イベントと DOM 監視を登録する。 */
    setup() {
        const view = this.editor.ownerDocument?.defaultView;
        if (!view) return;

        // 折りたたみ記号は見出しの擬似要素なので、クリックは見出し自身に届く。
        // エディタ側のキャレット処理より先に受け取るため window の capture で聞く。
        view.addEventListener('mousedown', (e) => this.handleMouseDown(e), true);
        const swallow = (e) => {
            if (!this.swallowPointerGesture) return;
            if (e.type === 'click') this.swallowPointerGesture = false;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        view.addEventListener('mouseup', swallow, true);
        view.addEventListener('click', swallow, true);
        view.addEventListener('keydown', (e) => this.handleKeydown(e), true);
        // 折りたたんだ見出しの文字を書き換えると照合キーが変わる。保存済みの状態を追従させる。
        this.editor.addEventListener('input', () => {
            if (this.renameTimer !== null || this.lastNotifiedKeys === '[]') return;
            this.renameTimer = setTimeout(() => {
                this.renameTimer = null;
                this.notifyIfChanged();
            }, 300);
        });

        if (typeof MutationObserver === 'function') {
            // 最上位ブロックの増減だけを見る。属性・クラスは監視しないので、
            // refresh() 自身の書き換えで再入しない。
            this.observer = new MutationObserver(() => this.refresh());
            this.observer.observe(this.editor, { childList: true });
        }
    }

    /** エディタ直下にあり、折りたたみの起点にできる見出しかどうか。 */
    isFoldableHeading(node) {
        return getHeadingLevel(node) > 0 && node.parentNode === this.editor;
    }

    isFolded(heading) {
        return this.isFoldableHeading(heading) && heading.hasAttribute(HEADING_FOLD_ATTR);
    }

    isHidden(node) {
        const block = this.getTopLevelBlock(node);
        return !!block && block.classList.contains(HEADING_FOLD_HIDDEN_CLASS);
    }

    /** node を含むエディタ直下の要素を返す。 */
    getTopLevelBlock(node) {
        let current = node;
        while (current && current.parentNode !== this.editor) {
            current = current.parentNode;
        }
        return current && current.nodeType === 1 ? current : null;
    }

    /**
     * 見出しが束ねる節のブロックを返す。
     * 節は、次に現れる同レベル以上（レベルの数値が同じか小さい）の見出しの直前まで。
     */
    getSectionBlocks(heading) {
        const level = getHeadingLevel(heading);
        if (!level || heading.parentNode !== this.editor) return [];
        const blocks = [];
        for (let block = siblingDocumentBlock(heading, true); block; block = siblingDocumentBlock(block, true)) {
            const blockLevel = getHeadingLevel(block);
            if (blockLevel && blockLevel <= level) break;
            blocks.push(block);
        }
        return blocks;
    }

    /**
     * 見出しの折りたたみ状態を設定する。
     * 隠す対象が無い見出しは折りたためない。状態が変わったときだけ true を返す。
     */
    setFolded(heading, folded) {
        if (!this.isFoldableHeading(heading)) return false;
        const next = Boolean(folded);
        if (this.isFolded(heading) === next) return false;
        if (next) {
            if (this.getSectionBlocks(heading).length === 0) return false;
            heading.setAttribute(HEADING_FOLD_ATTR, 'true');
        } else {
            heading.removeAttribute(HEADING_FOLD_ATTR);
        }
        this.refresh();
        if (next) this.moveSelectionOutOfSection(heading);
        return true;
    }

    /**
     * 折りたたんだ節の中にキャレットや選択範囲の端が残っていたら、見出しの末尾へ出す。
     * 見えない位置に文字が入力されるのを防ぐ。
     */
    moveSelectionOutOfSection(heading) {
        const selection = this.editor.ownerDocument?.defaultView?.getSelection?.();
        if (!selection || selection.rangeCount === 0) return false;
        const inHiddenBlock = (node) => !!node && this.editor.contains(node) && this.isHidden(node);
        if (!inHiddenBlock(selection.anchorNode) && !inHiddenBlock(selection.focusNode)) return false;
        this.placeCaret(selection, heading, false);
        return true;
    }

    toggle(heading) {
        return this.setFolded(heading, !this.isFolded(heading));
    }

    /**
     * 属性（どの見出しが折りたたまれているか）から、各ブロックの表示・非表示を計算し直す。
     *
     * 最上位ブロックを先頭から走査し、「いま隠している節の見出しレベル」を 1 つだけ持つ。
     * そのレベル以上の見出しに出会ったら節が終わる。隠れている見出しの属性は触らないので、
     * 親を開いたときに子の折りたたみ状態が戻る。
     */
    refresh() {
        let changed = false;
        let hidingLevel = 0;
        let openFold = null;
        const closeFold = () => {
            // 節の中身が無くなった見出しは、折りたたみ状態を解除する。
            if (openFold && openFold.hiddenCount === 0) {
                openFold.heading.removeAttribute(HEADING_FOLD_ATTR);
                changed = true;
            }
            openFold = null;
        };

        for (const block of Array.from(this.editor.children)) {
            const level = getHeadingLevel(block);
            if (level && hidingLevel && level <= hidingLevel) {
                hidingLevel = 0;
                closeFold();
            }
            const hidden = hidingLevel > 0 && isDocumentBlock(block);
            if (block.classList.contains(HEADING_FOLD_HIDDEN_CLASS) !== hidden) {
                if (hidden) {
                    block.classList.add(HEADING_FOLD_HIDDEN_CLASS);
                } else {
                    block.classList.remove(HEADING_FOLD_HIDDEN_CLASS);
                    if (block.getAttribute('class') === '') block.removeAttribute('class');
                }
                changed = true;
            }
            if (hidden) {
                if (openFold) openFold.hiddenCount += 1;
            } else if (level && block.hasAttribute(HEADING_FOLD_ATTR)) {
                hidingLevel = level;
                openFold = { heading: block, hiddenCount: 0 };
            }
        }
        closeFold();

        // 貼り付けや構造変更で最上位以外へ移った状態は、意味を持たないので消す。
        this.editor.querySelectorAll(`.${HEADING_FOLD_HIDDEN_CLASS}, [${HEADING_FOLD_ATTR}]`).forEach(element => {
            if (element.parentNode === this.editor) return;
            element.classList.remove(HEADING_FOLD_HIDDEN_CLASS);
            if (element.getAttribute('class') === '') element.removeAttribute('class');
            element.removeAttribute(HEADING_FOLD_ATTR);
            changed = true;
        });

        this.notifyIfChanged();
        return changed;
    }

    /**
     * node を隠している折りたたみをすべて開く。
     * node から前へ遡り、アウトライン上の祖先にあたる見出し（より上位のレベル）だけを開く。
     */
    reveal(node) {
        const block = this.getTopLevelBlock(node);
        if (!block || !block.classList.contains(HEADING_FOLD_HIDDEN_CLASS)) return false;
        let boundaryLevel = getHeadingLevel(block) || 7;
        let opened = false;
        for (let prev = block.previousElementSibling; prev && boundaryLevel > 1; prev = prev.previousElementSibling) {
            const level = getHeadingLevel(prev);
            if (!level || level >= boundaryLevel) continue;
            boundaryLevel = level;
            if (prev.hasAttribute(HEADING_FOLD_ATTR)) {
                prev.removeAttribute(HEADING_FOLD_ATTR);
                opened = true;
            }
        }
        this.refresh();
        return opened;
    }

    /** すべての折りたたみを開く。 */
    unfoldAll() {
        let opened = false;
        this.editor.querySelectorAll(`[${HEADING_FOLD_ATTR}]`).forEach(heading => {
            heading.removeAttribute(HEADING_FOLD_ATTR);
            opened = true;
        });
        this.refresh();
        return opened;
    }

    /**
     * 折りたたまれている見出しを、DOM を作り直しても照合できるキーの配列で返す。
     * キーは「レベル・同じ見出し文字列の中での出現順・見出し文字列」。
     */
    capture() {
        const keys = [];
        this.forEachHeadingKey((heading, key) => {
            if (heading.hasAttribute(HEADING_FOLD_ATTR)) keys.push(key);
        });
        return keys;
    }

    /** capture() のキーに一致する見出しだけを折りたたんだ状態にする。 */
    restore(keys) {
        const wanted = new Set(Array.isArray(keys) ? keys.filter(key => typeof key === 'string') : []);
        this.editor.querySelectorAll(`[${HEADING_FOLD_ATTR}]`).forEach(heading => {
            heading.removeAttribute(HEADING_FOLD_ATTR);
        });
        if (wanted.size > 0) {
            this.forEachHeadingKey((heading, key) => {
                if (wanted.has(key)) heading.setAttribute(HEADING_FOLD_ATTR, 'true');
            });
        }
        this.refresh();
    }

    forEachHeadingKey(callback) {
        const seen = new Map();
        for (const block of Array.from(this.editor.children)) {
            const level = getHeadingLevel(block);
            if (!level) continue;
            const base = `h${level}:${(block.textContent || '').trim()}`;
            const occurrence = seen.get(base) || 0;
            seen.set(base, occurrence + 1);
            callback(block, `${occurrence}:${base}`);
        }
    }

    notifyIfChanged() {
        if (!this.onDidChange) return;
        const keys = this.capture();
        const serialized = JSON.stringify(keys);
        if (serialized === this.lastNotifiedKeys) return;
        this.lastNotifiedKeys = serialized;
        this.onDidChange(keys);
    }

    /** 見出しの左（余白側）に出る折りたたみ記号の上で押されたかどうか。 */
    isToggleHit(event) {
        const heading = event.target;
        if (!this.isFoldableHeading(heading)) return false;
        if (heading.classList.contains(HEADING_FOLD_HIDDEN_CLASS)) return false;
        const rect = heading.getBoundingClientRect();
        // 見出しの箱より左で見出し自身が的になるのは、余白に置いた擬似要素だけ。
        return event.clientX < rect.left;
    }

    handleMouseDown(event) {
        this.lastNavigation = null;
        this.swallowPointerGesture = false;
        if (event.button !== 0 || this.isBlocked()) return false;
        if (!this.isToggleHit(event)) return false;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.swallowPointerGesture = true;
        this.toggle(event.target);
        return true;
    }

    /** 矢印キーなど、キャレットを動かす操作の向きを控える。 */
    noteNavigation(direction) {
        const forward = direction === 'down' || direction === 'right' || direction === 'forward';
        const backward = direction === 'up' || direction === 'left' || direction === 'backward';
        this.lastNavigation = forward || backward
            ? { direction: forward ? 'forward' : 'backward', time: this.now() }
            : null;
    }

    handleKeydown(event) {
        if (event.isComposing || event.keyCode === 229) return;
        const key = event.key || '';
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(key)) return;
        const lower = key.toLowerCase();
        // macOS の Ctrl+N/P/F/B/H/D/K は、矢印キーや削除キーと同じ働きをする。
        const emacsKey = this.isMac && event.ctrlKey && !event.metaKey && !event.altKey ? lower : '';

        if (key === 'ArrowDown' || key === 'ArrowRight' || key === 'PageDown' || emacsKey === 'n' || emacsKey === 'f') {
            this.noteNavigation('forward');
            return;
        }
        if (key === 'ArrowUp' || key === 'ArrowLeft' || key === 'PageUp' || emacsKey === 'p' || emacsKey === 'b') {
            this.noteNavigation('backward');
            return;
        }
        this.lastNavigation = null;

        if (this.isBlocked()) return;
        const node = event.target;
        if (!node || (node !== this.editor && !this.editor.contains(node))) return;
        if (key === 'Backspace' || emacsKey === 'h') {
            this.revealBeforeDelete('backward');
        } else if (key === 'Delete' || emacsKey === 'd' || emacsKey === 'k') {
            this.revealBeforeDelete('forward');
        }
    }

    /**
     * 削除キーが、隠れている節を巻き込む位置で押されたら、先にその節を開く。
     * 見えていない内容を気付かれないまま消さないための安全装置。
     */
    revealBeforeDelete(direction) {
        const selection = this.editor.ownerDocument?.defaultView?.getSelection?.();
        if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        const block = this.getTopLevelBlock(range.startContainer);
        if (!block) return false;
        const neighbor = siblingDocumentBlock(block, direction !== 'backward');
        if (!neighbor || !neighbor.classList.contains(HEADING_FOLD_HIDDEN_CLASS)) return false;
        if (!this.isCaretAtBlockEdge(block, range, direction)) return false;
        return this.reveal(neighbor);
    }

    isCaretAtBlockEdge(block, range, direction) {
        const probe = block.ownerDocument.createRange();
        probe.selectNodeContents(block);
        if (direction === 'backward') {
            probe.setEnd(range.startContainer, range.startOffset);
        } else {
            probe.setStart(range.startContainer, range.startOffset);
        }
        if (probe.toString().replace(INVISIBLE_TEXT_PATTERN, '') !== '') return false;
        // 文字を持たない画像や数式なども、キャレットとブロック端の間にあれば内容として扱う。
        const fragment = probe.cloneContents();
        return !fragment.querySelector?.('img, input, hr, table, [contenteditable="false"]');
    }

    /**
     * キャレットが隠れた節の中に入ったときの補正。
     *
     * - 矢印キーで入った場合: 節を開かず、進行方向の見えている見出しへキャレットを送る。
     *   隠れた並びの直前は必ず折りたたんだ見出し、直後は必ず次の見出し（または文書末）になる。
     * - それ以外（検索、Undo、入力など）: その位置を見せるために節を開く。
     */
    normalizeCaret(selection) {
        if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;
        const node = selection.getRangeAt(0).startContainer;
        if (!node || !this.editor.contains(node)) return false;
        const block = this.getTopLevelBlock(node);
        if (!block || !block.classList.contains(HEADING_FOLD_HIDDEN_CLASS)) return false;

        const navigation = this.lastNavigation;
        this.lastNavigation = null;
        if (navigation && this.now() - navigation.time <= NAVIGATION_INTENT_WINDOW_MS) {
            let before = siblingDocumentBlock(block, false);
            while (before && before.classList.contains(HEADING_FOLD_HIDDEN_CLASS)) {
                before = siblingDocumentBlock(before, false);
            }
            let after = siblingDocumentBlock(block, true);
            while (after && after.classList.contains(HEADING_FOLD_HIDDEN_CLASS)) {
                after = siblingDocumentBlock(after, true);
            }
            if (navigation.direction === 'forward' && after) {
                this.placeCaret(selection, after, true);
                return true;
            }
            if (before) {
                this.placeCaret(selection, before, false);
                return true;
            }
        }
        this.reveal(block);
        return true;
    }

    placeCaret(selection, block, atStart) {
        const doc = block.ownerDocument;
        const walker = doc.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */);
        let target = null;
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (text.parentElement?.closest?.('[contenteditable="false"]')) continue;
            target = text;
            if (atStart) break;
        }
        const range = doc.createRange();
        if (target) {
            range.setStart(target, atStart ? 0 : target.textContent.length);
        } else {
            range.setStart(block, 0);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }
}
