/**
 * `drawz/react`: a drawing in a React tree, with no chrome. {@link useDrawing} keeps one
 * drawing for the component's life; {@link DrawingCanvas} shows it, filling its parent's box.
 * The toolbar is the page's own, driving `drawing.controller`.
 */
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createDrawing, type Drawing, type DrawingHooks, type MountOptions, type Surface } from '#dom/index.ts';
import type { Controller } from '#src/index.ts';
import { following } from './latest.ts';

/**
 * One drawing for the component's life. Its callbacks are the latest render's, so one that
 * reads state, or was edited and hot reloaded, is never stale; the values (`author`,
 * `palette`, ...) and which callbacks are given are the first render's.
 */
export function useDrawing(hooks: DrawingHooks): Drawing {
  // Made with the drawing rather than as a ref: the drawing is state, kept through a hot
  // reload, where a memo would be thrown away and the user's work with it.
  const [made] = useState(() => {
    const latest = { current: hooks };
    const keep = (next: DrawingHooks) => void (latest.current = next);
    return { keep, drawing: createDrawing(following(hooks, latest)) };
  });
  useLayoutEffect(function keepLatestHooks() {
    made.keep(hooks);
  });
  return made.drawing;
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

/** Options the surface is told of as they change, rather than read through `following`. */
const SYNCED = ['interactive', 'backdrop', 'pictureSources'];

/**
 * The drawing, shown in a box that fills its parent. Its callbacks (`viewport`, `pointer`,
 * `onSurface`, ...) are the latest render's, a new `viewport` refitting the page;
 * `interactive`, `backdrop` and `pictureSources` follow the prop; the rest, and which
 * callbacks are given, are read when it mounts.
 */
export function DrawingCanvas({ drawing, className, style, onSurface, ...options }: DrawingCanvasProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<Surface | null>(null);
  const latest = useRef(options);
  const heard = useRef(onSurface);
  useLayoutEffect(function keepLatestOptions() {
    latest.current = options;
    heard.current = onSurface;
  });
  // The surface is outside React: it mounts on the committed DOM node and must be torn down
  // with it, and mounts again on a remount (strict mode, a hot reload) from the latest options.
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const surface = drawing.mount(container, following(latest.current, latest, SYNCED));
    surfaceRef.current = surface;
    heard.current?.(surface);
    return () => {
      surface.unmount();
      if (surfaceRef.current === surface) surfaceRef.current = null;
      heard.current?.(null);
    };
  }, [drawing]);
  // Syncs the prop into the surface, an external system that only exists once mounted.
  useEffect(() => {
    surfaceRef.current?.setInteractive(options.interactive ?? true);
  }, [options.interactive]);
  // The same, for what mosaics and lenses show: a picture that came later, or another one.
  useEffect(() => {
    surfaceRef.current?.setBackdrop(options.backdrop);
  }, [options.backdrop]);
  // And for where the Image tool's picture may come from.
  useEffect(() => {
    if (options.pictureSources) surfaceRef.current?.setPictureSources(options.pictureSources);
  }, [options.pictureSources]);
  // A new placement may put the page somewhere else; the surface reads it only on a resize.
  useEffect(() => {
    surfaceRef.current?.refit();
  }, [options.viewport]);
  return <div ref={ref} className={className} style={{ position: 'relative', width: '100%', height: '100%', ...style }} />;
}
