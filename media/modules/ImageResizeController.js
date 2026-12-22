// @ts-nocheck
/**
 * 画像リサイズオーバーレイ・ドラッグ＆キーボードリサイズ制御モジュール
 */
import { imageRenderMaxWidthPx } from '../vendor/image-size.bundle.js';

export function createImageResizeController(deps) {
    const {
        IMAGE_RESIZE_ACTIVE_CLASS,
        applyImageRenderSizeFromAlt,
        buildImageAltWithSizeSpec,
        clearImageResizeActiveClass,
        compositionUpdateGate,
        cursorManager,
        editor,
        focusEditorWithoutScroll,
        getImageRenderMaxWidth,
        getIsComposing,
        getSelectedImageNodeFromRange,
        hideImageResizeOverlay,
        imageResizeRefs,
        isMac,
        notifyChange,
        notifyChangeImmediate,
        placeCaretAfterImageRemoval,
        repositionLinkPopoverWithinViewport,
        repositionSlashCommandMenu,
        scheduleEditorOverflowStateUpdate,
        selectImageNode,
        selectionContainsImage,
        setImageRenderSize,
        stateManager,
        syncImageAltSizeFromRenderedSize,
        typingUndoGroup,
    } = deps;

    function syncImageResizeOverlayPosition() {
        if (!imageResizeRefs.imageResizeOverlay) return;
        if (!imageResizeRefs.activeResizeImage || !imageResizeRefs.activeResizeImage.isConnected || !editor.contains(imageResizeRefs.activeResizeImage)) {
            imageResizeRefs.imageResizeOverlay.style.display = 'none';
            clearImageResizeActiveClass(imageResizeRefs.activeResizeImage);
            imageResizeRefs.activeResizeImage = null;
            return;
        }
        const rect = imageResizeRefs.activeResizeImage.getBoundingClientRect();
        const editorRect = editor.getBoundingClientRect ? editor.getBoundingClientRect() : null;
        if (
            editorRect &&
            editorRect.height > 0 &&
            editorRect.width > 0 &&
            (
                rect.bottom <= editorRect.top ||
                rect.top >= editorRect.bottom ||
                rect.right <= editorRect.left ||
                rect.left >= editorRect.right
            )
        ) {
            imageResizeRefs.imageResizeOverlay.style.display = 'none';
            return;
        }
        imageResizeRefs.imageResizeOverlay.style.display = 'block';
        imageResizeRefs.imageResizeOverlay.style.top = `${rect.top + window.scrollY}px`;
        imageResizeRefs.imageResizeOverlay.style.left = `${rect.left + window.scrollX}px`;
        imageResizeRefs.imageResizeOverlay.style.width = `${rect.width}px`;
        imageResizeRefs.imageResizeOverlay.style.height = `${rect.height}px`;
    }

    function deleteActiveResizeImage() {
        const image = imageResizeRefs.activeResizeImage;
        if (!image || !image.isConnected || !editor.contains(image)) {
            hideImageResizeOverlay();
            return false;
        }

        let target = image;
        const parentLink = image.parentElement;
        if (parentLink && parentLink.tagName === 'A' && parentLink.childNodes.length === 1) {
            target = parentLink;
        }

        const parentNode = target.parentNode;
        if (!parentNode) {
            hideImageResizeOverlay();
            return false;
        }

        const nextSibling = target.nextSibling;
        const prevSibling = target.previousSibling;

        target.remove();
        hideImageResizeOverlay();
        editor.focus();
        placeCaretAfterImageRemoval(parentNode, nextSibling, prevSibling);
        scheduleEditorOverflowStateUpdate();
        return true;
    }

    function ensureImageResizeOverlay() {
        if (imageResizeRefs.imageResizeOverlay) return imageResizeRefs.imageResizeOverlay;

        const overlay = document.createElement('div');
        overlay.className = 'image-resize-overlay';
        overlay.setAttribute('data-exclude-from-markdown', 'true');
        ['nw', 'ne', 'sw', 'se'].forEach((corner) => {
            const handle = document.createElement('div');
            handle.className = `image-resize-handle ${corner}`;
            handle.setAttribute('data-corner', corner);
            overlay.appendChild(handle);
        });

        overlay.addEventListener('mousedown', (e) => {
            const handle = e.target && e.target.closest ? e.target.closest('.image-resize-handle') : null;
            if (!handle || !imageResizeRefs.activeResizeImage) return;
            e.preventDefault();
            e.stopPropagation();

            const rect = imageResizeRefs.activeResizeImage.getBoundingClientRect();
            const startWidth = rect.width;
            const startHeight = rect.height;
            const naturalWidth = imageResizeRefs.activeResizeImage.naturalWidth || startWidth;
            const naturalHeight = imageResizeRefs.activeResizeImage.naturalHeight || startHeight;
            const aspectRatio = (naturalWidth > 0 && naturalHeight > 0)
                ? naturalWidth / naturalHeight
                : (startWidth > 0 && startHeight > 0 ? startWidth / startHeight : 1);
            const corner = handle.getAttribute('data-corner') || 'se';

            imageResizeRefs.imageResizeState = {
                corner,
                startX: e.clientX,
                startY: e.clientY,
                startWidth,
                aspectRatio,
                changed: false
            };
            document.body.classList.add('image-resizing');

            const onMouseMove = (moveEvent) => {
                if (!imageResizeRefs.imageResizeState || !imageResizeRefs.activeResizeImage) return;
                moveEvent.preventDefault();

                const dx = moveEvent.clientX - imageResizeRefs.imageResizeState.startX;
                const dy = moveEvent.clientY - imageResizeRefs.imageResizeState.startY;
                const signX = imageResizeRefs.imageResizeState.corner.includes('w') ? -1 : 1;
                const signY = imageResizeRefs.imageResizeState.corner.includes('n') ? -1 : 1;
                const deltaX = dx * signX;
                const deltaY = dy * signY;

                const widthFromX = imageResizeRefs.imageResizeState.startWidth + deltaX;
                const widthFromY = imageResizeRefs.imageResizeState.startWidth + (deltaY * imageResizeRefs.imageResizeState.aspectRatio);
                let targetWidth = Math.abs(deltaX) >= Math.abs(deltaY * imageResizeRefs.imageResizeState.aspectRatio)
                    ? widthFromX
                    : widthFromY;

                const minWidth = 40;
                const maxWidth = Math.max(minWidth, getImageRenderMaxWidth());
                targetWidth = Math.max(minWidth, Math.min(targetWidth, maxWidth));
                const targetHeight = targetWidth / imageResizeRefs.imageResizeState.aspectRatio;

                if (!imageResizeRefs.imageResizeState.changed) {
                    typingUndoGroup.break();
                    stateManager.saveState();
                }
                setImageRenderSize(imageResizeRefs.activeResizeImage, targetWidth, targetHeight);
                imageResizeRefs.imageResizeState.changed = true;
                syncImageResizeOverlayPosition();
            };

            const onMouseUp = (endEvent) => {
                document.removeEventListener('mousemove', onMouseMove);
                document.removeEventListener('mouseup', onMouseUp);
                document.documentElement.removeEventListener('mouseleave', onMouseUp);
                window.removeEventListener('blur', onMouseUp);
                document.body.classList.remove('image-resizing');

                const cancelled = endEvent === 'cancel';
                const resized = !cancelled && !!(imageResizeRefs.imageResizeState && imageResizeRefs.imageResizeState.changed && imageResizeRefs.activeResizeImage);
                const wasChanged = !!(imageResizeRefs.imageResizeState && imageResizeRefs.imageResizeState.changed);
                const targetImage = imageResizeRefs.activeResizeImage;
                imageResizeRefs.imageResizeState = null;

                if (cancelled && wasChanged && targetImage) {
                    applyImageRenderSizeFromAlt(targetImage);
                    stateManager.pendingChangeSelection = null;
                } else if (resized && targetImage) {
                    if (syncImageAltSizeFromRenderedSize(targetImage)) {
                        stateManager.commitStateAfterChange();
                        notifyChange();
                    }
                }
                syncImageResizeOverlayPosition();
            };
            imageResizeRefs.imageResizeState.cancel = () => onMouseUp('cancel');

            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
            document.documentElement.addEventListener('mouseleave', onMouseUp);
            window.addEventListener('blur', onMouseUp);
        });

        document.body.appendChild(overlay);
        imageResizeRefs.imageResizeOverlay = overlay;
        return overlay;
    }

    function showImageResizeOverlay(image, options = {}) {
        if (!image || image.tagName !== 'IMG' || !editor.contains(image)) return;
        const { preserveSelection = false } = options;
        ensureImageResizeOverlay();
        if (imageResizeRefs.activeResizeImage !== image) {
            clearImageResizeActiveClass(imageResizeRefs.activeResizeImage);
        }
        imageResizeRefs.activeResizeImage = image;
        image.classList.add(IMAGE_RESIZE_ACTIVE_CLASS);
        focusEditorWithoutScroll();
        if (!preserveSelection) {
            selectImageNode(image);
        }
        syncImageResizeOverlayPosition();
    }

    function shouldKeepImageResizeOverlayForSelection(image) {
        if (!image || image.tagName !== 'IMG' || !image.isConnected || !editor.contains(image)) {
            return false;
        }
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) {
            return false;
        }
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) {
            return false;
        }

        if (!range.collapsed) {
            const selectedImage = getSelectedImageNodeFromRange(range) ||
                ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                    ? cursorManager._getSelectedImageNode(range)
                    : null);
            return selectedImage === image;
        }
        return false;
    }

    window.addEventListener('resize', () => {
        syncImageResizeOverlayPosition();
        repositionLinkPopoverWithinViewport();
        repositionSlashCommandMenu();
        scheduleEditorOverflowStateUpdate();
    });
    editor.addEventListener('scroll', () => {
        syncImageResizeOverlayPosition();
        repositionLinkPopoverWithinViewport();
    });

    const IMAGE_KEYBOARD_RESIZE_STEP_PX = 16;
    const IMAGE_KEYBOARD_RESIZE_MIN_WIDTH_PX = 40;

    function getSelectedImageForKeyboardResize() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) {
            return null;
        }

        const range = selection.getRangeAt(0);
        if (
            range.collapsed &&
            range.startContainer &&
            range.startContainer.nodeType === Node.ELEMENT_NODE &&
            range.startContainer.tagName === 'IMG' &&
            editor.contains(range.startContainer)
        ) {
            return range.startContainer;
        }

        const selectedImage = getSelectedImageNodeFromRange(range) ||
            ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                ? cursorManager._getSelectedImageNode(range)
                : null);
        if (!selectedImage || selectedImage.tagName !== 'IMG' || !editor.contains(selectedImage)) {
            return null;
        }
        return selectedImage;
    }

    function resizeImageByKeyboardStep(image, direction, beforeApply = null) {
        if (!image || image.tagName !== 'IMG' || !editor.contains(image)) {
            return false;
        }
        if (!Number.isFinite(direction) || direction === 0) {
            return false;
        }

        const rect = image.getBoundingClientRect ? image.getBoundingClientRect() : null;
        let currentWidth = rect && Number.isFinite(rect.width) ? rect.width : 0;
        if (!(currentWidth > 0)) {
            const widthAttr = Number.parseFloat(image.getAttribute('width') || '');
            if (Number.isFinite(widthAttr) && widthAttr > 0) {
                currentWidth = widthAttr;
            }
        }
        if (!(currentWidth > 0) && image.naturalWidth > 0) {
            currentWidth = Math.min(image.naturalWidth, getImageRenderMaxWidth());
        }
        if (!(currentWidth > 0)) {
            return false;
        }

        let aspectRatio = 0;
        if (image.naturalWidth > 0 && image.naturalHeight > 0) {
            aspectRatio = image.naturalWidth / image.naturalHeight;
        }
        if (!(aspectRatio > 0) && rect && Number.isFinite(rect.height) && rect.height > 0) {
            aspectRatio = currentWidth / rect.height;
        }
        if (!(aspectRatio > 0)) {
            aspectRatio = 1;
        }

        const minWidth = IMAGE_KEYBOARD_RESIZE_MIN_WIDTH_PX;
        const maxWidth = Math.max(minWidth, getImageRenderMaxWidth());
        const rawWidth = currentWidth + (IMAGE_KEYBOARD_RESIZE_STEP_PX * direction);
        const targetWidth = Math.max(minWidth, Math.min(rawWidth, maxWidth));
        const roundedTargetWidth = Math.round(targetWidth);
        const roundedCurrentWidth = Math.round(currentWidth);
        if (roundedTargetWidth === roundedCurrentWidth) {
            return false;
        }

        if (typeof beforeApply === 'function') {
            beforeApply();
        }

        const targetHeight = roundedTargetWidth / aspectRatio;
        setImageRenderSize(image, roundedTargetWidth, targetHeight);
        syncImageResizeOverlayPosition();
        if (syncImageAltSizeFromRenderedSize(image)) {
            return true;
        }

        const previousAlt = image.getAttribute('alt') || '';
        const fallbackAlt = buildImageAltWithSizeSpec(previousAlt, roundedTargetWidth, targetHeight);
        if (fallbackAlt === previousAlt) {
            return false;
        }
        image.setAttribute('alt', fallbackAlt);
        return true;
    }

    document.addEventListener('keydown', (e) => {
        if (e.isComposing || getIsComposing() || compositionUpdateGate.composing) return;
        const keyTarget = e.target && e.target.nodeType === Node.ELEMENT_NODE
            ? e.target
            : e.target?.parentElement;
        if (keyTarget?.closest?.('input, textarea, select, [data-exclude-from-markdown="true"]')) {
            return;
        }
        const activeEl = document.activeElement;
        if (activeEl && !editor.contains(activeEl) && activeEl.matches?.('input, textarea, select')) {
            return;
        }
        const isResizeDown =
            e.key === 'ArrowDown' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
        const isResizeUp =
            e.key === 'ArrowUp' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
        if (isResizeDown || isResizeUp) {
            const selectedImage = getSelectedImageForKeyboardResize();
            if (selectedImage) {
                e.preventDefault();
                e.stopPropagation();
                showImageResizeOverlay(selectedImage, { preserveSelection: true });
                const resized = resizeImageByKeyboardStep(selectedImage, isResizeUp ? 1 : -1, () => {
                    stateManager.saveState();
                });
                if (resized) {
                    notifyChange();
                }
                return;
            }
        }

        if (!imageResizeRefs.activeResizeImage) return;

        const key = (e.key || '').toLowerCase();
        const isCopyShortcut = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'c';
        if (isCopyShortcut) {
            const selection = window.getSelection();
            const hasImageSelection = selectionContainsImage(selection);
            const hasNonCollapsedSelection = !!(selection && selection.rangeCount && !selection.isCollapsed);
            if (!hasImageSelection && !hasNonCollapsedSelection) {
                focusEditorWithoutScroll();
                selectImageNode(imageResizeRefs.activeResizeImage);
            }
            return;
        }
        const isCtrlH = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'h';
        const isDeleteKey = (e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && !e.altKey && !e.ctrlKey;
        if (!isDeleteKey && !isCtrlH) return;

        e.preventDefault();
        e.stopPropagation();
        stateManager.saveState();
        if (deleteActiveResizeImage()) {
            notifyChangeImmediate();
        }
    }, true);


    return {
        syncImageResizeOverlayPosition,
        showImageResizeOverlay,
        shouldKeepImageResizeOverlayForSelection,
    };
}
