'use client';

import {
  addStop,
  centred,
  cloneStop,
  colorStop,
  type Gradient,
  GRADIENT_CENTRE,
  GRADIENT_PRESETS,
  type GradientChoice,
  gradientCss,
  gradientRampCss,
  type GradientShape,
  moveOrigin,
  moveStop,
  originOf,
  removeStop,
  reverseGradient,
  sameGradient,
  settleStop,
  splitEnd,
  turns,
} from 'drawzee';
import {
  HoldPopover,
  PICK_INERT_ATTR,
  pickColorInZone,
  pickZoneAt,
  POPOVER_SPINE_ATTR,
  scrollPick,
  useChromeWords,
  useDragSelection,
  useKeptGradients,
  useLayerProps,
  useWheel,
} from 'drawzee/react/toolbar';
import { type ChromeWords, contrastOn, type PopoverSide } from 'drawzee/toolbar';
import { ArrowLeftRight, Minus, Plus, X } from 'lucide-react';
import { Fragment, type PointerEvent, type ReactElement, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { chequerUnder, ColorPicker, type ControlSize } from '@/components/drawzee/drawzee-color-picker';
import { Hint } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

/** A gradient swatch: wide, because a ramp needs room to be a ramp. */
const CHIP = 'h-6 w-9';
/** The editing strip, and the handles on it. */
const STRIP_H = 32;
const HANDLE = 16;
/** How near a handle a press counts as reaching for it rather than for the strip. */
const GRAB = 12;
/** How near another stop counts as on top of it, on the release: they are touching by then. */
const MERGE = HANDLE / 2;
/** A panel of the popover: the ramp, or a stop's colour above it. */
const PANEL = 'bg-popover text-popover-foreground flex flex-col gap-2 rounded-2xl border p-2 shadow-lg';
/** A small square button in a panel: flip, remove, keep. */
const SMALL_BUTTON =
  'text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 flex shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-[3px] disabled:opacity-40';
const SWATCH: Record<ControlSize, string> = { sm: 'size-5', md: 'size-6' };
/** The shapes on offer, by how much of the ramp they use: across, outward, around. */
const SHAPES: readonly GradientShape[] = ['linear', 'radial', 'conic'];

/**
 * A ramp's shape as line art, solid where the ramp begins and dashed where it ends: two ends side
 * by side, one inside the other, and a sweep from a hand. Three fading smudges at this size would
 * differ only in outline.
 */
function ShapeIcon({ shape }: { shape: GradientShape }) {
  const dash = (length: number) => ({ strokeDasharray: `${length} ${length}` });
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className="block size-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="round"
    >
      {shape === 'linear' ? (
        <>
          <circle cx={4.7} cy={8} r={3.1} />
          <circle cx={11.3} cy={8} r={3.1} {...dash(1.8)} />
        </>
      ) : shape === 'radial' ? (
        <>
          <circle cx={8} cy={8} r={2.2} />
          <circle cx={8} cy={8} r={6} {...dash(2.4)} />
        </>
      ) : (
        <>
          <path d="M8 2.2 A5.8 5.8 0 0 1 8 13.8" />
          <path d="M8 13.8 A5.8 5.8 0 0 1 8 2.2" {...dash(2.4)} />
          <path d="M8 8 V2.2" />
        </>
      )}
    </svg>
  );
}

/** A direction set by pointing at it: 359 is next to 0, which a slider would put a track apart.
 *  Degrees clockwise from up; the wheel, the arrow keys (Shift for ten) and a double-click to
 *  revert reach it too, and Shift while dragging snaps to fifteen degrees. */
export function AngleDial({
  value,
  onChange,
  onReset,
  label,
  size = 28,
}: {
  value: number;
  onChange: (angle: number) => void;
  onReset?: () => void;
  label?: string;
  size?: number;
}) {
  const words = useChromeWords();
  const name = label ?? words.angle;
  const drag = useDragSelection();
  const wrap = (deg: number) => ((Math.round(deg) % 360) + 360) % 360;
  const at = (el: HTMLElement, x: number, y: number, snap: boolean) => {
    const r = el.getBoundingClientRect();
    const deg = wrap((Math.atan2(x - (r.left + r.width / 2), -(y - (r.top + r.height / 2))) * 180) / Math.PI);
    return snap ? wrap(Math.round(deg / 15) * 15) : deg;
  };
  const bindWheel = useWheel((e) => {
    e.preventDefault();
    onChange(wrap(value + (e.deltaY > 0 ? -5 : 5)));
  });
  return (
    <Hint label={words.angleReadout(name, value)} side="top">
      <div
        ref={bindWheel}
        role="slider"
        tabIndex={0}
        aria-label={name}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuetext={`${value}°`}
        className="bg-muted focus-visible:ring-ring relative shrink-0 cursor-pointer touch-none rounded-full border outline-none focus-visible:ring-2"
        style={{ width: size, height: size }}
        onPointerDown={(e) => {
          drag.grab();
          e.currentTarget.setPointerCapture(e.pointerId);
          onChange(at(e.currentTarget, e.clientX, e.clientY, e.shiftKey));
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) onChange(at(e.currentTarget, e.clientX, e.clientY, e.shiftKey));
        }}
        onLostPointerCapture={drag.release}
        onDoubleClick={() => onReset?.()}
        onKeyDown={(e) => {
          const by = e.shiftKey ? 10 : 1;
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onChange(wrap(value - by));
          else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onChange(wrap(value + by));
          else if (e.key === 'Home') onChange(0);
          else return;
          e.preventDefault();
        }}
      >
        <span aria-hidden className="absolute inset-0 flex justify-center" style={{ transform: `rotate(${value}deg)` }}>
          <span className="bg-primary h-1/2 w-0.5 rounded-full" />
        </span>
        <span
          aria-hidden
          className="bg-background absolute top-1/2 left-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full border"
        />
      </div>
    </Hint>
  );
}

/** A place in a box set by pointing at it, the other half of a ramp with a middle: a small
 *  picture of the box with a dot in it. The arrow keys (Shift for ten percent) and a
 *  double-click to revert reach it too, and Shift while dragging snaps to quarters. */
export function PositionDial({
  x,
  y,
  onChange,
  onReset,
  label,
  size = 28,
}: {
  /** `0..1` across and down the box. */
  x: number;
  y: number;
  onChange: (x: number, y: number) => void;
  onReset?: () => void;
  label?: string;
  size?: number;
}) {
  const words = useChromeWords();
  const name = label ?? words.position;
  const drag = useDragSelection();
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const pct = (v: number) => Math.round(v * 100);
  const at = (el: HTMLElement, cx: number, cy: number, snap: boolean): [number, number] => {
    const r = el.getBoundingClientRect();
    const fx = clamp01((cx - r.left) / Math.max(1, r.width));
    const fy = clamp01((cy - r.top) / Math.max(1, r.height));
    return snap ? [Math.round(fx * 4) / 4, Math.round(fy * 4) / 4] : [fx, fy];
  };
  const readout = words.positionReadout(name, pct(x), pct(y));
  return (
    <Hint label={readout} side="top">
      <div
        role="group"
        tabIndex={0}
        aria-label={readout}
        className="bg-muted focus-visible:ring-ring relative shrink-0 cursor-pointer touch-none overflow-hidden rounded-md border outline-none focus-visible:ring-2"
        style={{ width: size, height: size }}
        onPointerDown={(e) => {
          drag.grab();
          e.currentTarget.setPointerCapture(e.pointerId);
          onChange(...at(e.currentTarget, e.clientX, e.clientY, e.shiftKey));
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) onChange(...at(e.currentTarget, e.clientX, e.clientY, e.shiftKey));
        }}
        onLostPointerCapture={drag.release}
        onDoubleClick={() => onReset?.()}
        onKeyDown={(e) => {
          const by = e.shiftKey ? 0.1 : 0.02;
          if (e.key === 'ArrowLeft') onChange(clamp01(x - by), y);
          else if (e.key === 'ArrowRight') onChange(clamp01(x + by), y);
          else if (e.key === 'ArrowUp') onChange(x, clamp01(y - by));
          else if (e.key === 'ArrowDown') onChange(x, clamp01(y + by));
          else return;
          e.preventDefault();
        }}
      >
        <span aria-hidden className="bg-border absolute inset-x-1 top-1/2 h-px -translate-y-1/2" />
        <span aria-hidden className="bg-border absolute inset-y-1 left-1/2 w-px -translate-x-1/2" />
        <span
          aria-hidden
          className="bg-primary absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
        />
      </div>
    </Hint>
  );
}

function chosenColor(g: Gradient, chosen: GradientChoice | null): string {
  if (!chosen) return g.from;
  if ('end' in chosen) return chosen.end === 'from' ? g.from : g.to;
  return g.mid[chosen.mid]?.color ?? g.from;
}

function withChosenColor(g: Gradient, chosen: GradientChoice | null, color: string): Gradient {
  if (!chosen) return g;
  if ('end' in chosen) return chosen.end === 'from' ? { ...g, from: color } : { ...g, to: color };
  return colorStop(g, chosen.mid, color);
}

function sameChosen(a: GradientChoice | null, b: GradientChoice | null): boolean {
  if (!a || !b) return false;
  if ('end' in a) return 'end' in b && a.end === b.end;
  return 'mid' in b && a.mid === b.mid;
}

function chosenName(words: ChromeWords, g: Gradient, chosen: GradientChoice): string {
  if ('end' in chosen) return chosen.end === 'from' ? words.gradientStart : words.gradientEnd;
  const at = g.mid[chosen.mid]?.at;
  return at === undefined ? words.gradientStop : words.gradientStopAt(at);
}

export interface GradientButtonProps {
  value: Gradient;
  onPick: (next: Gradient) => void;
  /** The colours may be seen through, and the previews say so: only where what the ramp fills
   *  has an alpha channel to be seen through. */
  alpha?: boolean;
  /** Offer the angle; off where the ramp's direction is not the caller's to set. */
  angle?: boolean;
  /** Offer the choice of shape; off leaves every ramp linear. */
  shapes?: boolean;
  /** Ramps to start from. An empty list leaves the row out. */
  presets?: readonly Gradient[];
  /** Colours offered for a stop. */
  colorPresets?: readonly string[];
  /** The hint on the button, the control's name by default. */
  hint?: string;
  size?: ControlSize;
  side?: PopoverSide;
  /** Open in a portal, for a button inside something that clips. */
  portal?: boolean;
  /** Sizes the button strip, which fills its row by default. */
  className?: string;
  diameter?: number;
  renderTrigger?: (trigger: ReactElement, open: boolean) => ReactNode;
}

/**
 * A gradient, picked by opening the ramp itself: the button is the ramp, and pressing it opens
 * everything that decides it.
 *
 * Inside, the ramp lies left to right whatever way it runs, the strip a stop's position is a
 * place on. A press on a handle takes that stop; anywhere else adds one there in the colour
 * already there. The ends stay put: dragging one drags a copy of it; a right-press clones a
 * stop; and on the release nothing may share a place, so a stop dropped on an end gives that end
 * its colour, and one dropped on another stop replaces it.
 *
 * A stop's colour is its own panel above the ramp, there only while a stop is chosen; pressing
 * the chosen stop again lets go of it. The ramp is the popover's spine, the panel that lines up
 * with the button, so a stop's colour opening does not move the strip being worked on.
 */
export function GradientButton({
  value,
  onPick,
  alpha = false,
  angle = true,
  shapes = true,
  presets = GRADIENT_PRESETS,
  colorPresets,
  hint,
  size = 'sm',
  side = 'top',
  portal,
  className,
  diameter = 168,
  renderTrigger,
}: GradientButtonProps) {
  const words = useChromeWords();
  const layer = useLayerProps();
  const [held, setHeld] = useState<GradientChoice | null>(null);
  // Nothing is open once what was open is gone: a preset replaces every stop the ramp had.
  const chosen = held && 'mid' in held && !value.mid[held.mid] ? null : held;
  const kept = useKeptGradients();
  const selection = useDragSelection();
  const dragging = useRef<number | null>(null);
  const splitting = useRef<'from' | 'to' | null>(null);
  const cloned = useRef(false);
  const stripW = useRef(1);
  const letGo = useRef<GradientChoice | null>(null);
  const moved = useRef(false);
  // Read at pointer time, so the strip's handlers never go stale between renders.
  const live = useRef(value);
  useLayoutEffect(function followValue() {
    live.current = value;
  });

  const color = chosenColor(value, chosen);
  const set = (over: Partial<Gradient>) => onPick({ ...value, ...over });
  const pickColor = (next: string) => onPick(withChosenColor(live.current, chosen, next));
  // The hue the stop's wheel is turned to, which the colour cannot always carry.
  const [hue, setHue] = useState<number | null>(null);

  const pickAt = useCallback(
    (x: number, y: number, popover: HTMLElement, _sliding: boolean, zone: HTMLElement | null) => {
      const next = pickColorInZone(zone ?? pickZoneAt(popover, x, y), x, y, color, { alpha, hue, onHue: setHue });
      return next ? withChosenColor(live.current, chosen, next) : null;
    },
    [chosen, color, alpha, hue],
  );

  const atOf = (el: HTMLElement, clientX: number): number => {
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
  };

  const onStripDown = (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    moved.current = false;
    cloned.current = false;
    splitting.current = null;
    const strip = e.currentTarget;
    const r = strip.getBoundingClientRect();
    stripW.current = Math.max(1, r.width);
    const at = atOf(strip, e.clientX);
    const g = live.current;
    // The nearest handle; the ends are handles too, they just cannot be moved.
    const handlesAt: [GradientChoice, number][] = [
      [{ end: 'from' }, 0],
      [{ end: 'to' }, 1],
      ...g.mid.map((s, i): [GradientChoice, number] => [{ mid: i }, s.at]),
    ];
    let hit: { chosen: GradientChoice; d: number } | null = null;
    for (const [c, stopAt] of handlesAt) {
      const d = Math.abs(stopAt - at) * r.width;
      if (d <= GRAB && (hit === null || d < hit.d)) hit = { chosen: c, d };
    }
    selection.grab();
    strip.setPointerCapture(e.pointerId);
    if (hit !== null) {
      // Pressing the open stop closes it, decided on the release and only without a move: a
      // press is also how a stop is dragged.
      letGo.current = sameChosen(chosen, hit.chosen) ? hit.chosen : null;
      setHeld(hit.chosen);
      if ('end' in hit.chosen) {
        dragging.current = null;
        splitting.current = hit.chosen.end;
        return;
      }
      if (e.button === 2) {
        const copy = cloneStop(g, hit.chosen.mid);
        letGo.current = null;
        cloned.current = true;
        dragging.current = copy.index;
        setHeld({ mid: copy.index });
        onPick(copy.gradient);
        return;
      }
      dragging.current = hit.chosen.mid;
      return;
    }
    letGo.current = null;
    const added = addStop(g, at);
    dragging.current = added.index;
    setHeld({ mid: added.index });
    onPick(added.gradient);
  };
  const onStripMove = (e: PointerEvent<HTMLDivElement>) => {
    const end = splitting.current;
    if (end) {
      splitting.current = null;
      moved.current = true;
      const split = splitEnd(live.current, end);
      dragging.current = split.index;
      setHeld({ mid: split.index });
      onPick(moveStop(split.gradient, split.index, atOf(e.currentTarget, e.clientX)));
      return;
    }
    const index = dragging.current;
    if (index === null) return;
    moved.current = true;
    onPick(moveStop(live.current, index, atOf(e.currentTarget, e.clientX)));
  };
  const endStripDrag = () => {
    const index = dragging.current;
    if (letGo.current && !moved.current) {
      setHeld(null);
    } else if (index !== null && (moved.current || cloned.current)) {
      const settled = settleStop(live.current, index, MERGE / stripW.current);
      onPick(settled.gradient);
      setHeld(settled.chosen);
    }
    letGo.current = null;
    splitting.current = null;
    cloned.current = false;
    dragging.current = null;
    selection.release();
  };

  const handles = [
    { key: 'from', label: words.gradientStart, at: 0, color: value.from, on: sameChosen(chosen, { end: 'from' }) },
    ...value.mid.map((stop, i) => ({
      key: `mid-${i}`,
      label: words.gradientStop,
      at: stop.at,
      color: stop.color,
      on: sameChosen(chosen, { mid: i }),
    })),
    { key: 'to', label: words.gradientEnd, at: 1, color: value.to, on: sameChosen(chosen, { end: 'to' }) },
  ];

  // The end handles sit on the ramp's ends, half outside the strip: its edge is 0% and 100%.
  const strip = (
    <div {...{ [PICK_INERT_ATTR]: '' }} className="px-1.5">
      <div
        role="group"
        aria-label={words.gradientStrip}
        className="relative w-full touch-none rounded-lg border"
        style={{ height: STRIP_H, ...chequerUnder(gradientRampCss(value)) }}
        onPointerDown={onStripDown}
        onPointerMove={onStripMove}
        // A right-press here clones, so it must not also open the browser's menu.
        onContextMenu={(e) => e.preventDefault()}
        onPointerUp={endStripDrag}
        onPointerCancel={endStripDrag}
        onLostPointerCapture={endStripDrag}
      >
        {handles.map((h) => (
          <span
            key={h.key}
            aria-label={h.label}
            // Its edge comes from its own colour, so it reads at either end of the scale.
            className={cn('absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2', h.on && 'ring-foreground ring-2')}
            style={{ left: `${h.at * 100}%`, width: HANDLE, height: HANDLE, backgroundColor: h.color, borderColor: contrastOn(h.color) }}
          />
        ))}
      </div>
    </div>
  );

  const chip = (g: Gradient, on: boolean, onChoose: () => void, forget?: () => void) => (
    <span className="relative shrink-0">
      <button
        type="button"
        aria-label={words.gradientChip(words.gradientShapeName(g.shape), g.from, g.to)}
        aria-pressed={on}
        className={cn(
          CHIP,
          'focus-visible:ring-ring block rounded-md border border-black/15 transition-transform focus-visible:ring-2 focus-visible:outline-none dark:border-white/20',
          on ? 'ring-foreground scale-105 ring-2' : 'hover:scale-105',
        )}
        style={chequerUnder(gradientCss(g))}
        onClick={onChoose}
      />
      {on && forget ? (
        <button
          type="button"
          aria-label={words.forgetGradient}
          className="bg-background text-foreground hover:text-destructive focus-visible:ring-ring absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full border shadow-sm focus-visible:ring-2 focus-visible:outline-none"
          onClick={(e) => {
            e.stopPropagation();
            forget();
          }}
        >
          <X className="size-2" />
        </button>
      ) : null}
    </span>
  );

  const shapeRow = (
    <div role="radiogroup" aria-label={words.gradientShapes} className="bg-muted/60 flex shrink-0 items-center gap-0.5 rounded-lg p-1">
      {SHAPES.map((shape) => {
        const on = value.shape === shape;
        const name = words.gradientShapeName(shape);
        return (
          <Hint key={shape} label={name} side="top">
            <button
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={name}
              className={cn(
                'focus-visible:ring-ring flex items-center rounded-md px-1 py-1 transition-colors focus-visible:ring-2 focus-visible:outline-none',
                on ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
              onClick={() => set({ shape })}
            >
              <ShapeIcon shape={shape} />
            </button>
          </Hint>
        );
      })}
    </div>
  );

  const keptHas = kept.has(value);
  const ramp = (
    <div {...{ [POPOVER_SPINE_ATTR]: '' }} className={PANEL}>
      {strip}
      <div {...{ [PICK_INERT_ATTR]: '' }} className="flex items-center gap-2 select-none">
        {/* How the ramp actually runs: the strip above lies flat. */}
        <span aria-hidden className="size-8 shrink-0 rounded-md border" style={chequerUnder(gradientCss(value))} />
        <Hint label={words.reverseGradient} side="top">
          <button
            type="button"
            aria-label={words.reverseGradient}
            className={cn(SWATCH[size], SMALL_BUTTON)}
            onClick={() => onPick(reverseGradient(value))}
          >
            <ArrowLeftRight className="size-3" />
          </button>
        </Hint>
        {/* A dial per number the shape has, before the switcher, so a dial appearing grows the
            row leftward and the switcher just pressed stays under the finger. */}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {angle && turns(value.shape) ? (
            <AngleDial value={value.angle} onChange={(next) => set({ angle: next })} onReset={() => set({ angle: 160 })} />
          ) : null}
          {centred(value.shape) ? (
            <PositionDial
              x={originOf(value).x}
              y={originOf(value).y}
              onChange={(x, y) => onPick(moveOrigin(live.current, x, y))}
              onReset={() => onPick(moveOrigin(live.current, GRADIENT_CENTRE.x, GRADIENT_CENTRE.y))}
            />
          ) : null}
          {shapes ? shapeRow : null}
        </div>
      </div>
      <div {...{ [PICK_INERT_ATTR]: '' }} className="flex flex-col gap-1.5 select-none">
        <div aria-hidden className="bg-border -mx-2 h-px" />
        <span className="text-muted-foreground text-xs">{words.presets}</span>
        {presets.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {presets.map((preset) => (
              <Fragment key={JSON.stringify(preset)}>
                {/* A preset is its colours and stops; the angle stays the user's. */}
                {chip(preset, sameGradient(preset, value), () => onPick({ ...preset, angle: value.angle }))}
              </Fragment>
            ))}
          </div>
        ) : null}
        {/* Oldest first, so the newest is the one nearest the plus that kept it. */}
        <div className="flex flex-wrap items-center gap-1">
          {[...kept.items].reverse().map((g) => (
            <Fragment key={JSON.stringify(g)}>
              {chip(
                g,
                sameGradient(g, value),
                () => onPick(g),
                () => kept.forget(g),
              )}
            </Fragment>
          ))}
          <Hint label={words.keepGradient} side="top">
            <button
              type="button"
              aria-label={words.keepGradient}
              aria-hidden={keptHas || undefined}
              tabIndex={keptHas ? -1 : undefined}
              className={cn(CHIP, SMALL_BUTTON, keptHas && 'invisible')}
              onClick={() => kept.keep(value)}
            >
              <Plus className="size-3" />
            </button>
          </Hint>
        </div>
      </div>
    </div>
  );

  const stopPanel = (on: GradientChoice) => (
    <div className={PANEL}>
      <div {...{ [PICK_INERT_ATTR]: '' }} className="flex items-center gap-2 select-none">
        <span className="text-muted-foreground text-xs">{chosenName(words, value, on)}</span>
        <Hint label={'mid' in on ? words.removeStop : words.endNotRemovable} side="top">
          <button
            type="button"
            aria-label={words.removeStop}
            disabled={!('mid' in on)}
            className={cn(SWATCH[size], SMALL_BUTTON, 'ml-auto')}
            onClick={() => {
              if (!('mid' in on)) return;
              onPick(removeStop(live.current, on.mid));
              setHeld(null);
            }}
          >
            <Minus className="size-3" />
          </button>
        </Hint>
      </div>
      <ColorPicker value={color} onChange={pickColor} presets={colorPresets} hue={hue} alpha={alpha} size={size} diameter={diameter} />
    </div>
  );

  return (
    <HoldPopover<Gradient>
      aria-label={words.gradient}
      side={side}
      openOnTap
      continuous
      portal={portal}
      triggerProps={layer}
      layerProps={layer}
      // The strip is the control, so it fills its row.
      wrapperClassName="min-w-0 flex-1"
      className={cn('h-8 w-full rounded-lg border', className)}
      renderTrigger={
        renderTrigger ??
        ((trigger, open) => (
          <Hint label={hint ?? words.gradient} side={side} suppressed={open}>
            {trigger}
          </Hint>
        ))
      }
      onPick={onPick}
      onTriggerWheel={(dir) => {
        // Turning the ramp is what a wheel over it means.
        if (angle && turns(value.shape)) set({ angle: (value.angle + dir * 5 + 360) % 360 });
      }}
      pickAt={pickAt}
      onPopoverWheel={(e, popover, held) => {
        if (!held && e.target instanceof Element && e.target.closest(`[${PICK_INERT_ATTR}]`)) return;
        const next = scrollPick(popover, e.clientX, e.clientY, e.deltaY > 0 ? -1 : 1, color, { alpha, hue, onHue: setHue, held });
        if (!next) return;
        e.preventDefault();
        pickColor(next);
      }}
      // Two panels, the stop's colour above the ramp whichever side this opened on.
      popoverClassName="flex flex-col gap-2"
      renderPopover={() => (
        <>
          {chosen ? stopPanel(chosen) : null}
          {ramp}
        </>
      )}
    >
      <span className="pointer-events-none block size-full rounded-lg" style={chequerUnder(gradientCss(value))} />
    </HoldPopover>
  );
}
