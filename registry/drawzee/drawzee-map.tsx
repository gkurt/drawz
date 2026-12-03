'use client';

import { ContextMenu } from '@base-ui/react/context-menu';
import type { MapRegion } from 'drawzee/dom';
import { useChromeWords, useDragSelection, useLayerProps, type ViewControls, type ViewMap } from 'drawzee/react/toolbar';
import type { ChromeWords } from 'drawzee/toolbar';
import { Crop, Expand, Move, Shrink, ZoomIn, ZoomOut } from 'lucide-react';
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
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

/** All of what is mapped. */
const WHOLE: MapRegion = { x: 0, y: 0, width: 1, height: 1 };

export interface DrawzeeMinimapProps {
  /** The view mapped: `useSurfaceMap(surface)` for a drawzee canvas, or a page's own. */
  map: ViewMap | null;
  /** The corner it starts in; the grip walks it round the others. */
  corner?: MapCorner;
  /** Room the page's own bars take from the canvas's edges, in px, as the selection bar takes it. */
  inset?: { top?: number; bottom?: number; left?: number; right?: number };
  /** What the drawing is made over, under the ink: the picture a page draws on, laid out to
   *  fill the whole of what is mapped. Absent for a canvas, whose ground the ink paints. */
  underlay?: ReactNode;
  /** The part of what is mapped the map shows, the rest cut away: a picture's crop. Whole by default. */
  region?: MapRegion;
  /** A crop being chosen, outlined dashed while it differs from {@link region}. */
  crop?: MapRegion;
  /** What the map is of, as a screen reader says it. */
  label?: string;
  /** The page's own words, over the chrome's: for a page with no `ToolbarProvider` round it. */
  words?: Partial<ChromeWords>;
  className?: string;
}

/**
 * The drawing small in a corner of a canvas, and where on it the view is, shown only while some
 * of it is out of view. A press or a drag aims the view at that point; a double-click fits the
 * whole drawing, at which point the map goes. It covers a corner the user may want to draw in,
 * so its grip walks it round the four. Every press on it is the map's: it is taken before the
 * canvas under it can start a stroke.
 */
export function DrawzeeMinimap({
  map,
  corner: first = 'bottom-right',
  inset,
  underlay,
  region = WHOLE,
  crop,
  label,
  words: own,
  className,
}: DrawzeeMinimapProps) {
  const words = { ...useChromeWords(), ...own };
  const selection = useDragSelection();
  const [corner, setCorner] = useState<MapCorner>(first);
  const box = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const last = useRef({ t: 0, x: 0, y: 0 });
  if (!map?.cut) return null;

  const rw = Math.max(0.001, region.width);
  const rh = Math.max(0.001, region.height);
  const { target, picture } = extent(map.size.width * rw, map.size.height * rh);
  // What is mapped, laid out whole and pulled up and left until `region` fills the box.
  const inside = {
    width: `${100 / rw}%`,
    height: `${100 / rh}%`,
    left: `${(-region.x * 100) / rw}%`,
    top: `${(-region.y * 100) / rh}%`,
  };
  const onMap = (r: MapRegion) =>
    percent({ x: (r.x - region.x) / rw, y: (r.y - region.y) / rh, width: r.width / rw, height: r.height / rh });
  const cropShown = crop !== undefined && !sameRegion(crop, region);
  const place = PLACE[corner];
  const [v, h] = place.edges;
  const aim = (e: PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !(r.width > 0) || !(r.height > 0)) return;
    map.centreOn({
      x: region.x + ((e.clientX - r.left) / r.width) * region.width,
      y: region.y + ((e.clientY - r.top) / r.height) * region.height,
    });
  };

  return (
    <div
      aria-label={label ?? words.map}
      role="group"
      className={cn(
        'group pointer-events-auto absolute z-10 flex cursor-pointer items-center justify-center opacity-85 transition-opacity select-none hover:opacity-100',
        className,
      )}
      style={{ width: target.w, height: target.h, [v]: (inset?.[v] ?? 0) + MARGIN, [h]: (inset?.[h] ?? 0) + MARGIN }}
      // Taken in the capture phase and kept: what is under the map is a drawing surface, and a
      // stroke must not start under a scrub across it.
      onPointerDownCapture={(e) => {
        if (e.button !== 0) return;
        if (e.target instanceof Element && e.target.closest(`[${GRIP_ATTR}]`)) return;
        e.preventDefault();
        e.stopPropagation();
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
        selection.grab();
        aim(e);
      }}
      onPointerMove={(e) => {
        if (!dragging.current) return;
        e.stopPropagation();
        aim(e);
      }}
      onPointerUp={(e) => {
        if (!dragging.current) return;
        e.stopPropagation();
        dragging.current = false;
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
      onLostPointerCapture={selection.release}
    >
      <div
        ref={box}
        className="bg-background/80 relative overflow-hidden rounded-md border shadow-lg"
        style={{ width: picture.w, height: picture.h }}
      >
        {underlay !== undefined && underlay !== null ? (
          <div aria-hidden className="pointer-events-none absolute" style={inside}>
            {underlay}
          </div>
        ) : null}
        <MapInk map={map} width={picture.w / rw} height={picture.h / rh} style={inside} />
        {/* The crop being chosen: dashed and unfilled, so it reads as a boundary, in two tones
            so it reads over a light picture and a dark one. */}
        {cropShown ? (
          <div className="pointer-events-none absolute" style={onMap(crop)}>
            <div className="absolute -inset-px border border-black/70" />
            <div className="absolute inset-0 border border-dashed border-white" />
          </div>
        ) : null}
        {/* Clear inside, dimmed outside: the part on screen, said the way a crop says it. */}
        <div
          className="border-primary pointer-events-none absolute border"
          style={{ ...onMap(map.window), boxShadow: '0 0 0 100vmax rgb(0 0 0 / 0.18)' }}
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
function MapInk({
  map,
  width,
  height,
  style,
}: {
  map: ViewMap;
  width: number;
  height: number;
  style: { width: string; height: string; left: string; top: string };
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const { paint, painted } = map;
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
      ctx.clearRect(0, 0, w, h);
      paint?.(ctx);
    },
    [paint, painted, width, height],
  );
  if (!map.paint) return null;
  return <canvas ref={canvas} aria-hidden className="pointer-events-none absolute" style={style} />;
}

export interface DrawzeeViewMenuProps {
  /** The view zoomed: `useSurfaceMap(surface)` for a drawzee canvas, or a page's own. */
  map: ViewControls | null;
  /** The element whose right-click opens the menu: the canvas, or the page's viewport. */
  target: HTMLElement | null;
  /** Whether this right-click is the menu's, for a page that gives some away: a ctrl-click
   *  that starts a pan raises `contextmenu` too on macOS. Every one by default. */
  opens?: (event: MouseEvent) => boolean;
  /** A crop being chosen, which Zoom to crop shows whole; needs the view's `frameRegion`. */
  crop?: MapRegion;
  /** What Fit shows, by name. */
  fitLabel?: string;
  /** The page's own words, over the chrome's: for a page with no `ToolbarProvider` round it. */
  words?: Partial<ChromeWords>;
}

/** One press of Zoom in. */
export const ZOOM_STEP = 1.6;

/**
 * The zoom menu a right-click on a canvas opens, for what the gestures can't say: the zoom as
 * a number, one step in or out, actual size, the crop, and the whole drawing. The target is not
 * the page's to render, so the click is passed to a hidden anchor the menu opens at.
 */
export function DrawzeeViewMenu({ map, target, opens, crop, fitLabel, words: own }: DrawzeeViewMenuProps) {
  const words = { ...useChromeWords(), ...own };
  const layer = useLayerProps();
  const anchor = useRef<HTMLSpanElement | null>(null);
  const shown = map !== null;
  useEffect(
    function openAtTheClick() {
      if (!target || !shown) return undefined;
      const onMenu = (e: MouseEvent) => {
        e.preventDefault();
        if (opens && !opens(e)) return;
        anchor.current?.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }),
        );
      };
      target.addEventListener('contextmenu', onMenu);
      return () => target.removeEventListener('contextmenu', onMenu);
    },
    [target, shown, opens],
  );
  if (!map) return null;
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={<span ref={anchor} aria-hidden className="pointer-events-none fixed top-0 left-0 size-0" />} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner {...layer} className="z-50">
          <ContextMenu.Popup className={cn(popupClass, 'min-w-48 p-1')}>
            <ContextMenu.Group>
              <ContextMenu.GroupLabel className="text-muted-foreground px-2 py-1.5 text-xs">
                {words.zoomLevel(Math.round(map.zoom * 100))}
              </ContextMenu.GroupLabel>
              <ContextMenu.Item className={itemClass} disabled={map.atMax} onClick={() => map.zoomBy(ZOOM_STEP)}>
                <ZoomIn />
                {words.zoomIn}
              </ContextMenu.Item>
              <ContextMenu.Item className={itemClass} disabled={map.atMin} onClick={() => map.zoomBy(1 / ZOOM_STEP)}>
                <ZoomOut />
                {words.zoomOut}
              </ContextMenu.Item>
            </ContextMenu.Group>
            <ContextMenu.Separator className="bg-border -mx-1 my-1 h-px" />
            {crop && map.frameRegion ? (
              <ContextMenu.Item className={itemClass} onClick={() => map.frameRegion?.(crop)}>
                <Crop />
                {words.zoomToCrop}
              </ContextMenu.Item>
            ) : null}
            <ContextMenu.Item className={itemClass} onClick={() => map.actualSize()}>
              <Expand />
              {words.actualSize}
            </ContextMenu.Item>
            <ContextMenu.Item className={itemClass} disabled={map.atFit} onClick={() => map.fit()}>
              <Shrink />
              {fitLabel ?? words.fit}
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
  if (!(w > 0) || !(h > 0)) return { target: { w: MAX_EXTENT, h: MAX_EXTENT }, picture: { w: MAX_EXTENT, h: MAX_EXTENT } };
  const scale = MAX_EXTENT / Math.max(w, h);
  const picture = { w: w * scale, h: h * scale };
  return { target: { w: Math.max(MIN_EXTENT, picture.w), h: Math.max(MIN_EXTENT, picture.h) }, picture };
}

function sameRegion(a: MapRegion, b: MapRegion): boolean {
  const near = (p: number, q: number) => Math.abs(p - q) < 1e-4;
  return near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);
}

function percent(r: { x: number; y: number; width: number; height: number }) {
  return { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` };
}
