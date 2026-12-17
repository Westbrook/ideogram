/**
 * Shared touch + trackpad pinch-to-zoom controller for all canvas surfaces
 * (`/canvas`, `/boards`, `/canvas-pro`, `/boards-pro`).
 *
 * Supports:
 * - Trackpad pinch-zoom (`wheel` with `ctrlKey` or `metaKey`)
 * - Multi-touch two-finger pinch (`touchstart` / `touchmove` / `touchend`)
 * - Safari trackpad `gesturestart` / `gesturechange` fallback
 */

export interface CanvasPinchZoomOptions {
  readonly element: HTMLElement;
  readonly getZoom: () => number;
  readonly setZoom: (nextZoom: number, clientX: number, clientY: number) => void;
  readonly minZoom?: number;
  readonly maxZoom?: number;
}

interface SafariGestureEvent extends UIEvent {
  readonly scale: number;
  readonly clientX?: number;
  readonly clientY?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function touchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

export function attachCanvasPinchZoom(options: CanvasPinchZoomOptions): () => void {
  const { element, getZoom, setZoom, minZoom = 0.15, maxZoom = 4 } = options;

  let activePinchDist: number | null = null;
  let activePinchStartZoom = 1;
  let gestureStartZoom = 1;

  const onWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const current = getZoom();
    const factor = Math.exp(-event.deltaY * 0.008);
    const next = clamp(current * factor, minZoom, maxZoom);
    setZoom(next, event.clientX, event.clientY);
  };

  const onTouchStart = (event: TouchEvent): void => {
    if (event.touches.length === 2) {
      const t1 = event.touches[0];
      const t2 = event.touches[1];
      if (!t1 || !t2) return;
      activePinchDist = touchDistance(t1, t2);
      activePinchStartZoom = getZoom();
    } else {
      activePinchDist = null;
    }
  };

  const onTouchMove = (event: TouchEvent): void => {
    if (event.touches.length !== 2 || activePinchDist === null || activePinchDist <= 0) return;
    const t1 = event.touches[0];
    const t2 = event.touches[1];
    if (!t1 || !t2) return;
    event.preventDefault();
    const dist = touchDistance(t1, t2);
    const ratio = dist / activePinchDist;
    const next = clamp(activePinchStartZoom * ratio, minZoom, maxZoom);
    const cx = (t1.clientX + t2.clientX) / 2;
    const cy = (t1.clientY + t2.clientY) / 2;
    setZoom(next, cx, cy);
  };

  const onTouchEnd = (event: TouchEvent): void => {
    if (event.touches.length < 2) {
      activePinchDist = null;
    }
  };

  const onGestureStart = (event: Event): void => {
    event.preventDefault();
    gestureStartZoom = getZoom();
  };

  const onGestureChange = (event: Event): void => {
    event.preventDefault();
    const ge = event as SafariGestureEvent;
    if (typeof ge.scale !== 'number' || !Number.isFinite(ge.scale)) return;
    const next = clamp(gestureStartZoom * ge.scale, minZoom, maxZoom);
    const rect = element.getBoundingClientRect();
    const cx = typeof ge.clientX === 'number' ? ge.clientX : rect.left + rect.width / 2;
    const cy = typeof ge.clientY === 'number' ? ge.clientY : rect.top + rect.height / 2;
    setZoom(next, cx, cy);
  };

  element.addEventListener('wheel', onWheel, { passive: false });
  element.addEventListener('touchstart', onTouchStart, { passive: true });
  element.addEventListener('touchmove', onTouchMove, { passive: false });
  element.addEventListener('touchend', onTouchEnd, { passive: true });
  element.addEventListener('touchcancel', onTouchEnd, { passive: true });
  element.addEventListener('gesturestart', onGestureStart, { passive: false });
  element.addEventListener('gesturechange', onGestureChange, { passive: false });

  return () => {
    element.removeEventListener('wheel', onWheel);
    element.removeEventListener('touchstart', onTouchStart);
    element.removeEventListener('touchmove', onTouchMove);
    element.removeEventListener('touchend', onTouchEnd);
    element.removeEventListener('touchcancel', onTouchEnd);
    element.removeEventListener('gesturestart', onGestureStart);
    element.removeEventListener('gesturechange', onGestureChange);
  };
}
