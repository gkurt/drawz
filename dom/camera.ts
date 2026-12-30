import { scaleTranslate, type Viewport } from '#src/index.ts';

/** Where a camera looks: page units to container px, `zoom` px a unit, the page's origin at
 *  (`x`, `y`) in the container. */
export interface View {
  zoom: number;
  x: number;
  y: number;
}

export interface CameraOptions {
  /** The least zoom, a unit to so many px. 0.1 by default. */
  min?: number;
  /** The most. 8 by default. */
  max?: number;
  /** Room left round what {@link Camera.fit} fits, in px. 32 by default. */
  margin?: number;
  /** Where the view starts once the surface has a size: a view, or `fit` for what
   *  {@link Camera.fit} shows. Absent, the drawing's extent at actual size where it fits, else
   *  fitted, in the middle. A view set before then stays. */
  view?: View | 'fit';
  /** What {@link Camera.fit} and the opening show, in page units; absent, or answering `null`,
   *  the drawing's own extent. A drawing over a picture answers the picture's part of the page. */
  extent?: () => { x: number; y: number; w: number; h: number } | null;
}

/** A surface's own view of an edgeless page: panned and zoomed by the user, or by the page. */
export interface Camera {
  readonly view: View;
  /** The zoom range, as {@link CameraOptions} set it. */
  readonly min: number;
  readonly max: number;
  /** Look at `view`, held within the zoom range. */
  set(view: View): void;
  /** Zoom by `factor` about a point of the container (px), the middle by default. */
  zoomBy(factor: number, at?: { x: number; y: number }): void;
  panBy(dx: number, dy: number): void;
  /** The drawing's extent (its sheet, else its marks) whole and in the middle; in a container
   *  with no size yet, once it has one. */
  fit(): void;
  /** One unit to a px, about the middle. */
  actualSize(): void;
  /** Hear every move; the answer stops. */
  subscribe(listener: (view: View) => void): () => void;
}

/** What a camera needs of its surface. */
export interface CameraHost {
  size(): { width: number; height: number };
  extent(): { x: number; y: number; w: number; h: number } | null;
  moved(): void;
}

/** A camera as its surface holds it. */
export interface SurfaceCamera extends Camera {
  /** Take the view that waited for the container to have a size, once it has one: where the
   *  camera starts, or a fit asked for before there was anything to fit in. */
  open(): void;
}

export function viewportOf(view: View): Viewport {
  return scaleTranslate(view.zoom, view.x, view.y);
}

/** `extent` whole in a box of `size` with `margin` round it, at `most` zoom, in the middle. */
export function fitted(
  extent: { x: number; y: number; w: number; h: number },
  size: { width: number; height: number },
  margin: number,
  most: number,
): View {
  const room = { w: Math.max(1, size.width - margin * 2), h: Math.max(1, size.height - margin * 2) };
  const zoom = Math.min(most, room.w / Math.max(1e-6, extent.w), room.h / Math.max(1e-6, extent.h));
  return {
    zoom,
    x: size.width / 2 - (extent.x + extent.w / 2) * zoom,
    y: size.height / 2 - (extent.y + extent.h / 2) * zoom,
  };
}

export function createCamera(host: CameraHost, options: CameraOptions = {}): SurfaceCamera {
  const min = options.min ?? 0.1;
  const max = options.max ?? 8;
  const margin = options.margin ?? 32;
  const start = options.view;
  let view: View = typeof start === 'object' ? start : { zoom: 1, x: 0, y: 0 };
  /** The view to take when the container has a size; none once the page or the user chose one. */
  let waiting: 'opening' | 'fit' | null = start === 'fit' ? 'fit' : start ? null : 'opening';
  const sized = () => {
    const s = host.size();
    return s.width > 0 && s.height > 0;
  };
  const listeners = new Set<(view: View) => void>();
  const middle = () => {
    const s = host.size();
    return { x: s.width / 2, y: s.height / 2 };
  };
  const set = (next: View) => {
    const zoom = Math.min(max, Math.max(min, next.zoom));
    if (!Number.isFinite(zoom) || !Number.isFinite(next.x) || !Number.isFinite(next.y)) return;
    waiting = null;
    if (zoom === view.zoom && next.x === view.x && next.y === view.y) return;
    view = { zoom, x: next.x, y: next.y };
    host.moved();
    for (const listener of listeners) listener(view);
  };
  const zoomTo = (zoom: number, at: { x: number; y: number }) => {
    const z = Math.min(max, Math.max(min, zoom));
    // The page point under `at` stays under it.
    const k = z / view.zoom;
    set({ zoom: z, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k });
  };
  const fit = () => {
    if (!sized()) {
      waiting = 'fit';
      return;
    }
    const extent = host.extent();
    set(extent ? fitted(extent, host.size(), margin, max) : { zoom: 1, x: 0, y: 0 });
  };
  return {
    get view() {
      return view;
    },
    min,
    max,
    set,
    zoomBy(factor, at = middle()) {
      zoomTo(view.zoom * factor, at);
    },
    panBy(dx, dy) {
      set({ ...view, x: view.x + dx, y: view.y + dy });
    },
    fit,
    open() {
      if (!waiting || !sized()) return;
      if (waiting === 'fit') fit();
      else set(opening(host, options));
    },
    actualSize() {
      zoomTo(1, middle());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Where a camera with no view of its own starts: the extent at actual size where it fits
 *  with its margin, else fitted, in the middle; the origin at the top-left with none. */
export function opening(host: CameraHost, options: CameraOptions = {}): View {
  const extent = host.extent();
  if (!extent) return { zoom: 1, x: 0, y: 0 };
  return fitted(extent, host.size(), options.margin ?? 32, 1);
}

/** A wheel turn as a zoom factor: a trackpad's pinch comes as a wheel with Ctrl and small
 *  steps, a mouse's notch as a large one, so each step is capped. */
export function wheelZoom(e: WheelEvent): number {
  const lines = e.deltaMode === 1 ? 16 : 1;
  const dy = Math.max(-25, Math.min(25, e.deltaY * lines));
  return Math.exp(-dy * 0.01);
}
