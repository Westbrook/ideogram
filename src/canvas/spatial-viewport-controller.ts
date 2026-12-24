/**
 * Pure, SSR-safe `Signal.State` / `Signal.Computed` 2D viewport & coordinate controller.
 *
 * Reusable across `/harvest`, `/canvas`, `/boards`, and `/boards-pro`.
 * Zero browser globals accessed at module evaluation time.
 */
import { Signal } from 'signal-polyfill';
import { attachCanvasPinchZoom } from '../components/canvas-pinch-zoom.js';
import type { IdeogramBBox } from '../schema/ideogram-types.js';

export interface SpatialPoint {
  readonly x: number;
  readonly y: number;
}

export interface SpatialRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SpatialNodeBounds {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SpatialViewportSnapshot {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export interface SpatialViewportOptions {
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly initialZoom?: number;
  readonly initialPanX?: number;
  readonly initialPanY?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class SpatialViewportController {
  readonly minZoom: number;
  readonly maxZoom: number;

  readonly panX = new Signal.State<number>(0);
  readonly panY = new Signal.State<number>(0);
  readonly zoom = new Signal.State<number>(1);
  readonly viewportWidth = new Signal.State<number>(1280);
  readonly viewportHeight = new Signal.State<number>(720);

  readonly snapshot = new Signal.Computed<SpatialViewportSnapshot>(() => ({
    panX: this.panX.get(),
    panY: this.panY.get(),
    zoom: this.zoom.get(),
    viewportWidth: this.viewportWidth.get(),
    viewportHeight: this.viewportHeight.get(),
  }));

  constructor(options?: SpatialViewportOptions) {
    this.minZoom = options?.minZoom ?? 0.08;
    this.maxZoom = options?.maxZoom ?? 4.0;
    this.panX.set(options?.initialPanX ?? 0);
    this.panY.set(options?.initialPanY ?? 0);
    this.zoom.set(clamp(options?.initialZoom ?? 1, this.minZoom, this.maxZoom));
  }

  setViewportSize(width: number, height: number): void {
    this.viewportWidth.set(Math.max(1, width));
    this.viewportHeight.set(Math.max(1, height));
  }

  setCamera(panX: number, panY: number, zoom: number): void {
    this.panX.set(panX);
    this.panY.set(panY);
    this.zoom.set(clamp(zoom, this.minZoom, this.maxZoom));
  }

  screenToWorld(sx: number, sy: number): SpatialPoint {
    const z = this.zoom.get();
    return {
      x: (sx - this.panX.get()) / z,
      y: (sy - this.panY.get()) / z,
    };
  }

  worldToScreen(wx: number, wy: number): SpatialPoint {
    const z = this.zoom.get();
    return {
      x: wx * z + this.panX.get(),
      y: wy * z + this.panY.get(),
    };
  }

  /**
   * Maps a world-space point into `[y_min, x_min, y_max, x_max]` normalized `0..1000`
   * coordinates relative to `node`. Useful for hit-testing and read-only bbox inspection.
   */
  worldToNormalizedPoint(
    node: SpatialRect,
    wx: number,
    wy: number,
  ): { readonly nx: number; readonly ny: number } {
    const nx = node.width > 0 ? clamp(((wx - node.x) / node.width) * 1000, 0, 1000) : 0;
    const ny = node.height > 0 ? clamp(((wy - node.y) / node.height) * 1000, 0, 1000) : 0;
    return { nx: Math.round(nx), ny: Math.round(ny) };
  }

  worldToNormalizedBBox(node: SpatialRect, rect: SpatialRect): IdeogramBBox {
    const p1 = this.worldToNormalizedPoint(node, rect.x, rect.y);
    const p2 = this.worldToNormalizedPoint(node, rect.x + rect.width, rect.y + rect.height);
    const yMin = Math.min(p1.ny, p2.ny);
    const xMin = Math.min(p1.nx, p2.nx);
    const yMax = Math.max(p1.ny, p2.ny);
    const xMax = Math.max(p1.nx, p2.nx);
    return [yMin, xMin, yMax, xMax];
  }

  normalizedBBoxToScreen(node: SpatialRect, bbox: IdeogramBBox): SpatialRect {
    const [yMin, xMin, yMax, xMax] = bbox;
    const wx0 = node.x + (xMin / 1000) * node.width;
    const wy0 = node.y + (yMin / 1000) * node.height;
    const wx1 = node.x + (xMax / 1000) * node.width;
    const wy1 = node.y + (yMax / 1000) * node.height;
    const p0 = this.worldToScreen(wx0, wy0);
    const p1 = this.worldToScreen(wx1, wy1);
    return {
      x: p0.x,
      y: p0.y,
      width: Math.max(0, p1.x - p0.x),
      height: Math.max(0, p1.y - p0.y),
    };
  }

  panByScreenDelta(dx: number, dy: number): void {
    this.panX.set(this.panX.get() + dx);
    this.panY.set(this.panY.get() + dy);
  }

  zoomAtScreenPoint(nextZoom: number, sx: number, sy: number): void {
    const clamped = clamp(nextZoom, this.minZoom, this.maxZoom);
    const current = this.zoom.get();
    if (Math.abs(clamped - current) < 0.0001) return;
    const worldBefore = this.screenToWorld(sx, sy);
    this.zoom.set(clamped);
    this.panX.set(sx - worldBefore.x * clamped);
    this.panY.set(sy - worldBefore.y * clamped);
  }

  fitBounds(bounds: SpatialRect, padding = 48): void {
    const vw = Math.max(1, this.viewportWidth.get());
    const vh = Math.max(1, this.viewportHeight.get());
    const bw = Math.max(1, bounds.width);
    const bh = Math.max(1, bounds.height);
    const availW = Math.max(32, vw - padding * 2);
    const availH = Math.max(32, vh - padding * 2);
    const nextZoom = clamp(Math.min(availW / bw, availH / bh), this.minZoom, this.maxZoom);
    const centerX = bounds.x + bw / 2;
    const centerY = bounds.y + bh / 2;
    this.zoom.set(nextZoom);
    this.panX.set(vw / 2 - centerX * nextZoom);
    this.panY.set(vh / 2 - centerY * nextZoom);
  }

  fitAll(nodes: readonly SpatialNodeBounds[], padding = 48): void {
    if (nodes.length === 0) {
      this.setCamera(0, 0, 1);
      return;
    }
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const node of nodes) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.width);
      maxY = Math.max(maxY, node.y + node.height);
    }
    this.fitBounds({ x: minX, y: minY, width: maxX - minX, height: maxY - minY }, padding);
  }

  fitSelection(
    nodes: readonly SpatialNodeBounds[],
    selectedIds: ReadonlySet<string>,
    padding = 48,
  ): void {
    const subset = nodes.filter((n) => selectedIds.has(n.id));
    if (subset.length === 0) {
      this.fitAll(nodes, padding);
      return;
    }
    this.fitAll(subset, padding);
  }

  hitTestMarquee(worldRect: SpatialRect, nodes: readonly SpatialNodeBounds[]): readonly string[] {
    const rx0 = Math.min(worldRect.x, worldRect.x + worldRect.width);
    const ry0 = Math.min(worldRect.y, worldRect.y + worldRect.height);
    const rx1 = Math.max(worldRect.x, worldRect.x + worldRect.width);
    const ry1 = Math.max(worldRect.y, worldRect.y + worldRect.height);
    const hits: string[] = [];
    for (const node of nodes) {
      const nx1 = node.x + node.width;
      const ny1 = node.y + node.height;
      const intersects = node.x <= rx1 && nx1 >= rx0 && node.y <= ry1 && ny1 >= ry0;
      if (intersects) hits.push(node.id);
    }
    return hits;
  }

  /**
   * Computes updated `{ x, y }` positions for selected nodes when nudging via keyboard arrows.
   */
  nudgeSelection(
    dx: number,
    dy: number,
    nodes: readonly SpatialNodeBounds[],
    selectedIds: ReadonlySet<string>,
  ): readonly { readonly id: string; readonly x: number; readonly y: number }[] {
    const updates: { id: string; x: number; y: number }[] = [];
    for (const node of nodes) {
      if (!selectedIds.has(node.id)) continue;
      updates.push({ id: node.id, x: node.x + dx, y: node.y + dy });
    }
    return updates;
  }

  attachPointerAndPinchHandlers(element: HTMLElement, onChange?: () => void): () => void {
    const detachPinch = attachCanvasPinchZoom({
      element,
      minZoom: this.minZoom,
      maxZoom: this.maxZoom,
      getZoom: () => this.zoom.get(),
      setZoom: (nextZoom, clientX, clientY) => {
        const rect = element.getBoundingClientRect();
        this.zoomAtScreenPoint(nextZoom, clientX - rect.left, clientY - rect.top);
        onChange?.();
      },
    });

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.panByScreenDelta(-event.deltaX, -event.deltaY);
      onChange?.();
    };

    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      detachPinch();
      element.removeEventListener('wheel', onWheel);
    };
  }
}
