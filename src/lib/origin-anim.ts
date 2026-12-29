export interface OriginRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function captureElementRect(el: Element | null | undefined): OriginRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/**
 * Computes CSS transform-origin relative to a popover container's bounding box
 * so origin-aware overlays unfold directly from the trigger button edge.
 */
export function computeRelativeOrigin(
  triggerRect: OriginRect | null,
  containerRect: OriginRect | null
): string {
  if (!triggerRect || !containerRect || containerRect.width === 0 || containerRect.height === 0) {
    return '50% 0%';
  }
  const triggerCenterX = triggerRect.x + triggerRect.width / 2;
  const triggerCenterY = triggerRect.y + triggerRect.height / 2;
  const px = Math.min(100, Math.max(0, ((triggerCenterX - containerRect.x) / containerRect.width) * 100));
  const py = Math.min(100, Math.max(0, ((triggerCenterY - containerRect.y) / containerRect.height) * 100));
  return `${px.toFixed(1)}% ${py.toFixed(1)}%`;
}
