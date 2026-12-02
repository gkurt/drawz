'use client';

import { ContextMenu } from '@base-ui/react/context-menu';
import type { Surface } from 'drawzee/dom';
import { type SurfaceMap, useChromeWords, useLayerProps, useSurfaceMap } from 'drawzee/react/toolbar';
import { Expand, Move, Shrink, ZoomIn, ZoomOut } from 'lucide-react';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { Hint, type Side } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

/** The map's longest side for a drawing of ordinary shape, in CSS px. */
const MAX_EXTENT = 144;
/** The least the target gets, so the map of a very long drawing is still findable; the drawing
 *  inside keeps its own shape. */
const MIN_EXTENT = 56;
/** A second press this soon and this near is a double-click. Counted here: the press is held
 *  from the page, and the browser's own double-click with it. */
const DOUBLE_MS = 400;
const DOUBLE_SLOP = 6;

/** The corners in the order the grip walks them, away from the first since moving means it is wanted. */
const CORNERS = ['bottom-right', 'bottom-left', 'top-left', 'top-right'] as const;
export type MapCorner = (typeof CORNERS)[number];

type Edge = 'top' | 'bottom' | 'left' | 'right';

/** Where each corner puts the map, which way its hint opens, and where its grip sits: the
 *  corner furthest into the canvas, never under the canvas's own edge. */
const PLACE: Record<MapCorner, { edges: [Edge, Edge]; side: Side; grip: string }> = {
  'bottom-right': { edges: ['bottom', 'right'], side: 'left', grip: 'left-1 top-1' },
  'bottom-left': { edges: ['bottom', 'left'], side: 'right', grip: 'right-1 top-1' },
  'top-left': { edges: ['top', 'left'], side: 'right', grip: 'bottom-1 right-1' },
  'top-right': { edges: ['top', 'right'], side: 'left', grip: 'bottom-1 left-1' },
};

/** Room the map keeps from the canvas's edges, inside any inset. */
const MARGIN = 12;

const GRIP_ATTR = 'data-drawzee-map-grip';

export interface DrawzeeMinimapProps {
  surface: Surface | null;
  /** The corner it starts in; the grip walks it round the others. */
  corner?: MapCorner;
  /** Room the page's own bars take from the canvas's edges, in px, as the selection bar takes it. */
  inset?: { top?: number; bottom?: number; left?: number; right?: number };
  className?: string;
}

/**
 * The drawing small in a corner of a canvas, and where on it the view is, shown only while some
 * of it is out of view. A press or a drag aims the view at that point; a double-click fits the
 * whole drawing, at which point the map goes. It covers a corner the user may want to draw in,
 * so its grip walks it round the four.
 */
export function DrawzeeMinimap({ surface, corner: first = 'bottom-right', inset, className }: DrawzeeMinimapProps) {
  const map = useSurfaceMap(surface);
  const words = useChromeWords();
  const [corner, setCorner] = useState<MapCorner>(first);
  const box = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const last = useRef({ t: 0, x: 0, y: 0 });
  if (!map?.cut) return null;

  const { target, picture } = extent(map.frame.w, map.frame.h);
  const place = PLACE[corner];
  const [v, h] = place.edges;
  const aim = (e: PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !(r.width > 0) || !(r.height > 0)) return;
    map.centreOn({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  };

  return (
    <div
      aria-label={words.map}
      role="group"
      className={cn(
        'group pointer-events-auto absolute z-10 flex cursor-pointer items-center justify-center opacity-85 transition-opacity select-none hover:opacity-100',
        className,
      )}
      style={{ width: target.w, height: target.h, [v]: (inset?.[v] ?? 0) + MARGIN, [h]: (inset?.[h] ?? 0) + MARGIN }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (e.target instanceof Element && e.target.closest(`[${GRIP_ATTR}]`)) return;
        e.preventDefault();
        const again =
          e.timeStamp - last.current.t < DOUBLE_MS &&
          Math.abs(e.clientX - last.current.x) < DOUBLE_SLOP &&
          Math.abs(e.clientY - last.current.y) < DOUBLE_SLOP;
        last.current = { t: e.timeStamp, x: e.clientX, y: e.clientY };
        if (again) {
          dragging.current = false;
          map.fit();
          return;
        }
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        aim(e);
      }}
      onPointerMove={(e) => {
        if (dragging.current) aim(e);
      }}
      onPointerUp={() => {
        dragging.current = false;
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
    >
      <div
        ref={box}
        className="bg-background/80 relative overflow-hidden rounded-md border shadow-lg"
        style={{ width: picture.w, height: picture.h }}
      >
        <MapInk map={map} width={picture.w} height={picture.h} />
        {/* Clear inside, dimmed outside: the part on screen, said the way a crop says it. */}
        <div
          className="border-primary pointer-events-none absolute border"
          style={{ ...percent(map.window), boxShadow: '0 0 0 100vmax rgb(0 0 0 / 0.18)' }}
        />
        <Hint label={words.moveMap} side={place.side}>
          <button
            type="button"
            {...{ [GRIP_ATTR]: '' }}
            aria-label={words.moveMap}
            onClick={() => setCorner((at) => CORNERS[(CORNERS.indexOf(at) + 1) % CORNERS.length] ?? at)}
            className={cn(
              'absolute flex size-5 items-center justify-center rounded bg-black/55 text-white/80 opacity-0 transition-opacity group-hover:opacity-100 hover:text-white focus-visible:opacity-100 [&_svg]:size-3',
              place.grip,
            )}
          >
            <Move />
          </button>
        </Hint>
      </div>
    </div>
  );
}

/** The drawing at the map's size, in device px so the marks are lines rather than a grey wash. */
function MapInk({ map, width, height }: { map: SurfaceMap; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(
    function paintTheMap() {
      const el = canvas.current;
      const ctx = el?.getContext('2d');
      if (!el || !ctx) return;
      const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const w = Math.max(1, Math.round(width * dpr));
      const h = Math.max(1, Math.round(height * dpr));
      if (el.width !== w || el.height !== h) {
        el.width = w;
        el.height = h;
      }
      map.paint(ctx);
    },
    [map, width, height],
  );
  return <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 size-full" />;
}

export interface DrawzeeViewMenuProps {
  surface: Surface | null;
}

/** One press of Zoom in. */
const ZOOM_STEP = 1.6;

/**
 * The zoom menu a right-click on a canvas opens, for what the gestures can't say: the zoom as
 * a number, one step in or out, actual size, and the whole drawing. The surface's canvas is not
 * the page's to render, so the click is passed to a hidden anchor the menu opens at.
 */
export function DrawzeeViewMenu({ surface }: DrawzeeViewMenuProps) {
  const map = useSurfaceMap(surface);
  const words = useChromeWords();
  const layer = useLayerProps();
  const anchor = useRef<HTMLSpanElement | null>(null);
  const element = surface?.camera ? surface.element : null;
  useEffect(
    function openAtTheClick() {
      if (!element) return undefined;
      const onMenu = (e: MouseEvent) => {
        e.preventDefault();
        anchor.current?.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }),
        );
      };
      element.addEventListener('contextmenu', onMenu);
      return () => element.removeEventListener('contextmenu', onMenu);
    },
    [element],
  );
  if (!surface?.camera) return null;
  const camera = surface.camera;
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={<span ref={anchor} aria-hidden className="pointer-events-none fixed top-0 left-0 size-0" />} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner {...layer} className="z-50">
          <ContextMenu.Popup className={cn(popupClass, 'min-w-48 p-1')}>
            <ContextMenu.Group>
              <ContextMenu.GroupLabel className="text-muted-foreground px-2 py-1.5 text-xs">
                {words.zoomLevel(Math.round(camera.view.zoom * 100))}
              </ContextMenu.GroupLabel>
              <ContextMenu.Item className={itemClass} disabled={map?.atMax} onClick={() => camera.zoomBy(ZOOM_STEP)}>
                <ZoomIn />
                {words.zoomIn}
              </ContextMenu.Item>
              <ContextMenu.Item className={itemClass} disabled={map?.atMin} onClick={() => camera.zoomBy(1 / ZOOM_STEP)}>
                <ZoomOut />
                {words.zoomOut}
              </ContextMenu.Item>
            </ContextMenu.Group>
            <ContextMenu.Separator className="bg-border -mx-1 my-1 h-px" />
            <ContextMenu.Item className={itemClass} onClick={() => camera.actualSize()}>
              <Expand />
              {words.actualSize}
            </ContextMenu.Item>
            <ContextMenu.Item className={itemClass} disabled={!map} onClick={() => camera.fit()}>
              <Shrink />
              {words.fit}
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

const popupClass =
  'bg-popover text-popover-foreground origin-(--transform-origin) rounded-xl border shadow-lg outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';

const itemClass =
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0';

/** The map's two boxes: the target a pointer must find, and the drawing inside it at its own
 *  shape. Only the target is floored: a map wider than what it maps would lie about the one thing it is for. */
function extent(w: number, h: number): { target: { w: number; h: number }; picture: { w: number; h: number } } {
  const scale = MAX_EXTENT / Math.max(w, h);
  const picture = { w: w * scale, h: h * scale };
  return { target: { w: Math.max(MIN_EXTENT, picture.w), h: Math.max(MIN_EXTENT, picture.h) }, picture };
}

function percent(r: { x: number; y: number; width: number; height: number }) {
  return { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` };
}
