import { clamp01 } from '@anydesk/shared';

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Computes the actual painted video rectangle inside an HTMLVideoElement styled with `object-fit: contain`.
 * Prevents letterbox/pillarbox black bars from offsetting normalized remote coordinates.
 */
export function computeRenderedVideoRect(
  elementRect: BoxRect,
  videoWidth: number,
  videoHeight: number,
): BoxRect {
  if (elementRect.width <= 0 || elementRect.height <= 0 || videoWidth <= 0 || videoHeight <= 0) {
    return elementRect;
  }

  const elementAspect = elementRect.width / elementRect.height;
  const videoAspect = videoWidth / videoHeight;

  if (Math.abs(elementAspect - videoAspect) < 0.0001) {
    return elementRect;
  }

  if (videoAspect > elementAspect) {
    // Letterboxed top/bottom
    const renderedHeight = elementRect.width / videoAspect;
    const offsetY = (elementRect.height - renderedHeight) / 2;
    return {
      left: elementRect.left,
      top: elementRect.top + offsetY,
      width: elementRect.width,
      height: renderedHeight,
    };
  }

  // Pillarboxed left/right
  const renderedWidth = elementRect.height * videoAspect;
  const offsetX = (elementRect.width - renderedWidth) / 2;
  return {
    left: elementRect.left + offsetX,
    top: elementRect.top,
    width: renderedWidth,
    height: elementRect.height,
  };
}

export function clientPointToNormalized(
  clientX: number,
  clientY: number,
  renderedRect: BoxRect,
): { x: number; y: number; inside: boolean } {
  if (renderedRect.width <= 0 || renderedRect.height <= 0) {
    return { x: 0, y: 0, inside: false };
  }

  const rawX = (clientX - renderedRect.left) / renderedRect.width;
  const rawY = (clientY - renderedRect.top) / renderedRect.height;
  const inside = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1;

  return {
    x: clamp01(rawX),
    y: clamp01(rawY),
    inside,
  };
}

export function normalizeWheelDeltas(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
): { deltaX: number; deltaY: number } {
  // 0 = DOM_DELTA_PIXEL, 1 = DOM_DELTA_LINE, 2 = DOM_DELTA_PAGE
  const multiplier = deltaMode === 1 ? 32 : deltaMode === 2 ? 400 : 1;
  const scaledX = Math.round(deltaX * multiplier * 100) / 100;
  const scaledY = Math.round(deltaY * multiplier * 100) / 100;
  return {
    deltaX: scaledX === 0 ? 0 : scaledX,
    deltaY: scaledY === 0 ? 0 : scaledY,
  };
}
