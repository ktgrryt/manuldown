// @ts-nocheck
import { assignStableHeadingIds } from './MarkdownHeadingSlug.js';

/**
 * 目次管理モジュール
 * 目次の表示、更新、ナビゲーション機能を提供
 */

export const DEFAULT_TOC_MAX_LEVEL = 3;
export const MIN_TOC_MAX_LEVEL = 1;
export const MAX_TOC_MAX_LEVEL = 6;

export function normalizeTocMaxLevel(level) {
    if (
        typeof level === 'number' &&
        Number.isInteger(level) &&
        level >= MIN_TOC_MAX_LEVEL &&
        level <= MAX_TOC_MAX_LEVEL
    ) {
        return level;
    }
    return DEFAULT_TOC_MAX_LEVEL;
}

export class TableOfContentsManager {
    constructor(editor, tocContainer, tocContent, tocEmpty, options = {}) {
        this.editor = editor;
        this.tocContainer = tocContainer;
        this.tocContent = tocContent;
        this.tocEmpty = tocEmpty;
        this.tocUpdateTimeout = null;
        this.enabled = options.enabled !== false;
        this.maxLevel = normalizeTocMaxLevel(options.maxLevel);
        this.observer = null;
        this.headings = [];
        this.tocItems = [];
        this.headingTops = [];
        this.activeIndex = -1;
        this.scrollRaf = null;
        this.onScroll = null;
        this.activeOffset = 12;
        this.scrollAnimationRaf = null;
        this.revealRaf = null;
        this.scrollDuration = this.normalizeScrollDuration(options.scrollDuration);
        this.lastMeasuredClientWidth = -1;
        this.lastMeasuredScrollHeight = -1;
        this._lockedActiveTarget = null;
    }

    /**
     * 目次機能をセットアップ
     */
    setup() {
        this.setTocVisibleState(false);

        // エディタの変更時に目次を更新
        const updateTOCDebounced = () => {
            if (this.tocUpdateTimeout) {
                clearTimeout(this.tocUpdateTimeout);
            }
            this.tocUpdateTimeout = setTimeout(() => {
                this.update();
            }, 300);
        };

        // エディタの変更を監視
        this.observer = new MutationObserver(updateTOCDebounced);
        this.observer.observe(this.editor, {
            childList: true,
            subtree: true,
            characterData: true
        });

        if (!this.onScroll) {
            this.onScroll = () => {
                if (!this.enabled || this.headings.length === 0) return;
                if (this.scrollRaf) return;
                this.scrollRaf = requestAnimationFrame(() => {
                    this.scrollRaf = null;
                    this.updateActiveFromScroll();
                });
            };
        }
        this.editor.addEventListener('scroll', this.onScroll, { passive: true });

        if (!this.enabled && !this.transcriptVisible) {
            this.hide();
            return;
        }

        this.tocContainer.classList.add('hidden');
        this.update();
    }

    /**
     * 目次の有効/無効を切り替える
     * @param {boolean} enabled - 有効にするかどうか
     */
    setEnabled(enabled) {
        const nextEnabled = Boolean(enabled);
        if (this.enabled === nextEnabled) return;
        this.enabled = nextEnabled;
        if (!this.enabled && !this.transcriptVisible) {
            this.hide();
            return;
        }
        this.update();
    }

    /**
     * 目次に表示する見出しの最大レベルを設定する（1〜6）
     * @param {number} maxLevel - 表示する最大見出しレベル
     */
    setMaxLevel(maxLevel) {
        const nextMaxLevel = normalizeTocMaxLevel(maxLevel);
        if (this.maxLevel === nextMaxLevel) return;
        this.maxLevel = nextMaxLevel;
        if (!this.enabled && !this.transcriptVisible) {
            return;
        }
        this.update();
    }

    /**
     * 目次を非表示にする（Transcription / Backlinks などのサイドパネル表示時）
     */
    setToolPanelVisible(visible) {
        this.transcriptVisible = Boolean(visible);
        this.update();
    }

    setTranscriptVisible(visible) {
        this.setToolPanelVisible(visible);
    }

    hide() {
        this.cancelPendingReveal();
        this.tocContainer.classList.add('hidden');
        this.setTocVisibleState(false);
        this.cancelScrollAnimation();
        this.clearActive();
    }

    /**
     * 目次を更新
     */
    update() {
        this.cancelPendingReveal();
        this._lockedActiveTarget = null;

        if (this.transcriptVisible) {
            this.tocContainer.classList.remove('hidden', 'no-headings');
            this.setTocVisibleState(true);
            return;
        }
        if (!this.enabled && !this.transcriptVisible) {
            this.hide();
            return;
        }

        const allHeadings = Array.from(this.editor.querySelectorAll('h1, h2, h3, h4, h5, h6'))
            .filter(heading => !heading.closest?.('[data-mdw-toc="true"], [data-mdw-opaque-source], [data-exclude-from-markdown="true"]'));
        assignStableHeadingIds(allHeadings);
        const visibleHeadings = allHeadings.filter(heading => {
            const level = parseInt(heading.tagName.substring(1), 10);
            return level <= this.maxLevel && heading.textContent.trim().length > 0;
        });

        if (visibleHeadings.length === 0) {
            this.tocContent.innerHTML = '<div id="toc-empty">No headings yet</div>';
            this.tocContainer.classList.add('no-headings');
            this.tocContainer.classList.add('hidden');
            this.setTocVisibleState(false);
            this.headings = [];
            this.tocItems = [];
            this.headingTops = [];
            this.lastMeasuredClientWidth = -1;
            this.lastMeasuredScrollHeight = -1;
            this.clearActive();
            return;
        }

        // 見出しがある場合は目次を表示
        const wasHidden = this.tocContainer.classList.contains('hidden');
        this.tocContainer.classList.remove('no-headings');
        if (!wasHidden) {
            this.tocContainer.classList.remove('hidden');
            this.setTocVisibleState(true);
        }

        this.tocContent.innerHTML = '';
        this.clearActive();
        this.headings = [];
        this.tocItems = [];
        this.headingTops = [];

        visibleHeadings.forEach((heading) => {
            const level = parseInt(heading.tagName.substring(1), 10);
            const text = heading.textContent.trim();

            const tocItem = document.createElement('div');
            tocItem.className = `toc-item level-${level}`;
            tocItem.textContent = text;
            const tocIndex = this.headings.length;
            tocItem.dataset.index = tocIndex;
            
            tocItem.addEventListener('click', () => {
                const targetScrollTop = this.scrollToHeading(heading);
                if (typeof targetScrollTop === 'number') {
                    this._lockedActiveTarget = { index: tocIndex, targetScrollTop };
                }
                this.setActiveIndex(tocIndex, { scrollIntoView: true });
            });
            
            this.headings.push(heading);
            this.tocItems.push(tocItem);
            this.tocContent.appendChild(tocItem);
        });

        this.refreshHeadingPositions();
        this.updateActiveFromScroll(true, { scrollIntoView: !wasHidden });

        if (wasHidden) {
            // Keep the hidden start state for one frame so the browser can animate in.
            this.revealRaf = requestAnimationFrame(() => {
                this.revealRaf = null;
                this.setTocVisibleState(true);
                this.tocContainer.classList.remove('hidden');
            });
        }
    }

    /**
     * 見出しにスクロール
     * @param {HTMLElement} heading - スクロール先の見出し要素
     */
    scrollToHeading(heading) {
        if (!heading || !this.editor.contains(heading)) return;
        const editorRect = this.editor.getBoundingClientRect();
        const headingRect = heading.getBoundingClientRect();
        const rawTargetScrollTop = this.editor.scrollTop + (headingRect.top - editorRect.top);
        const maxScrollTop = Math.max(0, this.editor.scrollHeight - this.editor.clientHeight);
        const targetScrollTop = Math.max(0, Math.min(maxScrollTop, rawTargetScrollTop));
        this.scrollEditorTo(targetScrollTop, this.scrollDuration);
        
        // スクロール先を示すために見出しをフラッシュ
        if (!this._highlightStates) {
            this._highlightStates = new WeakMap();
        }
        const existing = this._highlightStates.get(heading);
        const originalBackground = existing ? existing.originalBackground : heading.style.backgroundColor;
        if (existing) {
            clearTimeout(existing.fadeTimer);
            clearTimeout(existing.clearTimer);
        }
        heading.style.backgroundColor = 'var(--vscode-editor-findMatchHighlightBackground)';
        heading.style.transition = 'background-color 0.3s';
        
        const state = { originalBackground, fadeTimer: null, clearTimer: null };
        state.fadeTimer = setTimeout(() => {
            heading.style.backgroundColor = originalBackground;
            state.clearTimer = setTimeout(() => {
                heading.style.transition = '';
                if (this._highlightStates.get(heading) === state) {
                    this._highlightStates.delete(heading);
                }
            }, 300);
        }, 500);
        this._highlightStates.set(heading, state);
        return targetScrollTop;
    }

    refreshHeadingPositions() {
        if (this.headings.length === 0) {
            this.headingTops = [];
            this.lastMeasuredClientWidth = this.editor.clientWidth;
            this.lastMeasuredScrollHeight = this.editor.scrollHeight;
            return;
        }
        const editorRect = this.editor.getBoundingClientRect();
        const editorScrollTop = this.editor.scrollTop;
        this.headingTops = this.headings.map(heading => {
            const rect = heading.getBoundingClientRect();
            return rect.top - editorRect.top + editorScrollTop;
        });
        this.lastMeasuredClientWidth = this.editor.clientWidth;
        this.lastMeasuredScrollHeight = this.editor.scrollHeight;
    }

    needsHeadingPositionRefresh() {
        if (this.headingTops.length !== this.headings.length) {
            return true;
        }
        return (
            this.editor.clientWidth !== this.lastMeasuredClientWidth ||
            this.editor.scrollHeight !== this.lastMeasuredScrollHeight
        );
    }

    updateActiveFromScroll(force = false, { scrollIntoView = true } = {}) {
        if (!this.enabled || this.headings.length === 0) {
            this.clearActive();
            return;
        }
        if (this.needsHeadingPositionRefresh()) {
            this.refreshHeadingPositions();
        }
        if (this.headingTops.length === 0) {
            this.clearActive();
            return;
        }

        if (this._lockedActiveTarget) {
            const { index: lockedIndex, targetScrollTop } = this._lockedActiveTarget;
            if (
                lockedIndex >= 0 &&
                lockedIndex < this.headings.length &&
                (this.scrollAnimationRaf !== null || Math.abs(this.editor.scrollTop - targetScrollTop) <= 4)
            ) {
                if (force || lockedIndex !== this.activeIndex) {
                    this.setActiveIndex(lockedIndex, { scrollIntoView });
                }
                return;
            }
            this._lockedActiveTarget = null;
        }

        const scrollTop = this.editor.scrollTop + this.activeOffset;
        let nextIndex = -1;

        for (let i = 0; i < this.headingTops.length; i++) {
            if (this.headingTops[i] <= scrollTop) {
                nextIndex = i;
            } else {
                break;
            }
        }

        if (force || nextIndex !== this.activeIndex) {
            this.setActiveIndex(nextIndex, { scrollIntoView });
        }
    }

    setActiveIndex(index, { scrollIntoView = true } = {}) {
        if (index === this.activeIndex && index >= 0) return;
        this.clearActive();
        this.activeIndex = index;
        if (index < 0 || index >= this.tocItems.length) return;
        const tocItem = this.tocItems[index];
        if (!tocItem) return;
        tocItem.classList.add('active');
        if (scrollIntoView) {
            this.revealTocItem(tocItem);
        }
    }

    revealTocItem(item) {
        const height = this.tocContent.clientHeight;
        if (height <= 0) return;
        const top = this.tocContent.getBoundingClientRect().top + this.tocContent.clientTop;
        const bottom = top + height;
        const rect = item.getBoundingClientRect();
        let delta = 0;
        if (rect.top < top) {
            delta = rect.top - top;
        } else if (rect.bottom > bottom) {
            // An oversized item aligns at its start and stays there on later reveals.
            delta = Math.min(rect.top - top, rect.bottom - bottom);
        }
        const current = this.tocContent.scrollTop;
        const max = Math.max(0, this.tocContent.scrollHeight - height);
        const next = Math.max(0, Math.min(max, current + delta));
        if (next !== current) {
            // Native scrollIntoView can also move the overflow-hidden editor
            // container. Following the active heading must scroll only the TOC.
            this.tocContent.scrollTop = next;
        }
    }

    clearActive() {
        this.tocContent.querySelectorAll('.toc-item.active').forEach(item => {
            item.classList.remove('active');
        });
        this.activeIndex = -1;
    }

    setTocVisibleState(visible) {
        document.body.dataset.tocVisible = visible ? 'true' : 'false';
        this.tocContainer.inert = !visible || this.tocContainer.clientWidth === 0;
    }

    normalizeScrollDuration(duration) {
        if (typeof duration !== 'number' || !Number.isFinite(duration)) {
            return 120;
        }
        return Math.max(0, Math.min(2000, Math.round(duration)));
    }

    cancelScrollAnimation() {
        if (this.scrollAnimationRaf !== null) {
            cancelAnimationFrame(this.scrollAnimationRaf);
            this.scrollAnimationRaf = null;
        }
        this._lockedActiveTarget = null;
    }

    cancelPendingReveal() {
        if (this.revealRaf !== null) {
            cancelAnimationFrame(this.revealRaf);
            this.revealRaf = null;
        }
    }

    scrollEditorTo(targetScrollTop, duration) {
        this.cancelScrollAnimation();
        if (duration <= 0) {
            this.editor.scrollTop = targetScrollTop;
            return;
        }

        const startScrollTop = this.editor.scrollTop;
        const distance = targetScrollTop - startScrollTop;
        if (Math.abs(distance) < 1) {
            this.editor.scrollTop = targetScrollTop;
            return;
        }

        const startTime = performance.now();
        const step = (now) => {
            const elapsed = now - startTime;
            const progress = Math.min(1, elapsed / duration);
            const easedProgress = 1 - Math.pow(1 - progress, 3);
            this.editor.scrollTop = Math.round(startScrollTop + (distance * easedProgress));
            if (progress < 1) {
                this.scrollAnimationRaf = requestAnimationFrame(step);
                return;
            }
            this.editor.scrollTop = targetScrollTop;
            this.scrollAnimationRaf = null;
        };

        this.scrollAnimationRaf = requestAnimationFrame(step);
    }
}

// Made with Bob
