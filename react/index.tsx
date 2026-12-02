/**
 * `drawzee/react`: a drawing in a React tree, with no chrome. {@link useDrawing} keeps one
 * drawing for the component's life; {@link DrawingCanvas} shows it, filling its parent's box.
 * The toolbar is the page's own, driving `drawing.controller`.
 */
import { type CSSProperties, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createDrawing, type Drawing, type DrawingHooks, type MountOptions, type Surface } from '#dom/index.ts';
import type { Controller } from '#src/index.ts';

/** One drawing for the component's life, made from the hooks it first rendered with. */
export function useDrawing(hooks: DrawingHooks): Drawing {
  const [drawing] = useState(() => createDrawing(hooks));
  return drawing;
}

/**
 * What `read` answers of the controller, kept current: the component renders again only when
 * the answer changes, so a toolbar reading the tool is not rendered on every pointer move.
 * `read` must answer a primitive, or the same object until it changes.
 */
export function useDrawingState<T>(drawing: Drawing, read: (controller: Controller) => T): T {
  return useSyncExternalStore(
    useCallback((listener) => drawing.subscribe(listener), [drawing]),
    () => read(drawing.controller),
  );
}

export interface DrawingCanvasProps extends MountOptions {
  drawing: Drawing;
  className?: string;
  style?: CSSProperties;
  /** Hears the mounted surface, and `null` once it is gone. */
  onSurface?: (surface: Surface | null) => void;
}

/** The drawing, shown in a box that fills its parent. Options are read when it mounts, but
 *  for `interactive` and `backdrop`, which follow the prop. */
export function DrawingCanvas({ drawing, className, style, onSurface, ...options }: DrawingCanvasProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<Surface | null>(null);
  const first = useRef(options);
  // The surface is outside React: it mounts on the committed DOM node and must be torn down with it.
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const surface = drawing.mount(container, first.current);
    surfaceRef.current = surface;
    onSurface?.(surface);
    return () => {
      surface.unmount();
      surfaceRef.current = null;
      onSurface?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing]);
  // Syncs the prop into the surface, an external system that only exists once mounted.
  useEffect(() => {
    surfaceRef.current?.setInteractive(options.interactive ?? true);
  }, [options.interactive]);
  // The same, for what mosaics and lenses show: a picture that came later, or another one.
  useEffect(() => {
    surfaceRef.current?.setBackdrop(options.backdrop);
  }, [options.backdrop]);
  return <div ref={ref} className={className} style={{ position: 'relative', width: '100%', height: '100%', ...style }} />;
}
