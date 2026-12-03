'use client';

import { brushDefaults, sizeChange } from 'drawzee';
import { HoldPopover, useChromeWords, useLayerProps, useToolSource } from 'drawzee/react/toolbar';
import type { PopoverSide } from 'drawzee/toolbar';
import { type ReactElement, type ReactNode, useCallback } from 'react';
import { chequerUnder } from '@/components/drawzee/drawzee-color-picker';
import { SIZE_ICONS } from '@/components/drawzee/drawzee-icons';
import { buttonClass, Hint, useToolBarKeys } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

/** Which way a slider runs: across a bar along the top or bottom, up a bar along a side. */
export type SliderOrientation = 'horizontal' | 'vertical';

/** `sm` for a pointer, `md` where a control has to take a fingertip. */
export type ControlSize = 'sm' | 'md';

/** The popover's track: its length along the slider, and the thickest a size wedge gets. */
export const TRACK_LEN = 132;
export const TRACK_THICK = 18;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** A value written to its step's precision: whole steps as whole numbers. */
function stepped(v: number, step: number): string {
  const places = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  return v.toFixed(places).replace(/\.0+$/, '');
}

export interface SliderButtonProps {
  /** What the value is, as a screen reader and the popover name it. */
  label: string;
  /** The hint on the button, its name by default. */
  hint?: string;
  /** A line under the hint, for what the name alone does not say. */
  hintDetail?: string;
  icon: ReactNode;
  /** The value as the button wears it, under its icon. */
  valueLabel: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** A selection that disagrees about the value: the button wears a dash. */
  indeterminate?: boolean;
  onChange: (value: number) => void;
  /** A double-click or a double-tap puts the default back. */
  onReset?: () => void;
  /** What the slider is about, drawn faintly under its fill: {@link sizeSliderTrack} for a size,
   *  {@link opacitySliderTrack} for an opacity. */
  track: (orientation: SliderOrientation) => ReactNode;
  orientation?: SliderOrientation;
  /** How a value reads in the popover. The number to the step's precision by default. */
  format?: (value: number) => string;
  size?: ControlSize;
  side?: PopoverSide;
  /** Open in a portal, for a button inside something that clips. */
  portal?: boolean;
  className?: string;
  renderTrigger?: (trigger: ReactElement, open: boolean) => ReactNode;
}

/**
 * A number behind one button: its icon and value on the key, a slider in a popover. Tap,
 * right-click or hold to open; a hold from the key slides straight onto the track, so one
 * gesture opens, sets and lets go. The wheel over the closed key steps it. The slider's
 * counterpart of `ColorWheelButton`, for a palette with no room for a track of its own.
 */
export function SliderButton({
  label,
  hint,
  hintDetail,
  icon,
  valueLabel,
  value,
  min,
  max,
  step = 1,
  indeterminate,
  onChange,
  onReset,
  track,
  orientation = 'horizontal',
  format,
  size = 'sm',
  side = 'top',
  portal,
  className,
  renderTrigger,
}: SliderButtonProps) {
  const layer = useLayerProps();
  const pickAt = useCallback(
    (x: number, y: number, popover: HTMLElement): number | null => {
      const el = popover.querySelector<HTMLElement>('[data-slider-track]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const t = orientation === 'horizontal' ? (x - r.left) / Math.max(1, r.width) : 1 - (y - r.top) / Math.max(1, r.height);
      return clamp(Math.round((min + clamp(t, 0, 1) * (max - min)) / step) * step, min, max);
    },
    [min, max, step, orientation],
  );
  return (
    <HoldPopover<number>
      aria-label={label}
      side={side}
      openOnTap
      continuous
      armOnLeaveTrigger
      className={cn(buttonClass, indeterminate && 'opacity-60', className)}
      triggerProps={layer}
      layerProps={layer}
      portal={portal}
      renderTrigger={
        renderTrigger ??
        ((trigger, open) => (
          <Hint label={hint ?? label} {...(hintDetail ? { detail: hintDetail } : {})} side={side} suppressed={open}>
            {trigger}
          </Hint>
        ))
      }
      onPick={onChange}
      onReset={onReset}
      onTriggerWheel={(dir) => onChange(clamp(Math.round((value + dir * step) / step) * step, min, max))}
      pickAt={pickAt}
      popoverClassName="bg-popover text-popover-foreground flex rounded-xl border p-1.5 shadow-lg"
      renderPopover={({ active }) => {
        const shown = active ?? value;
        return (
          <PopoverSlider
            label={label}
            text={format ? format(shown) : stepped(shown, step)}
            value={shown}
            min={min}
            max={max}
            orientation={orientation}
            track={track}
          />
        );
      }}
    >
      <span className="pointer-events-none flex flex-col items-center justify-center leading-none">
        <span className={cn('flex items-center justify-center', size === 'md' ? 'size-4' : 'size-3.5')}>{icon}</span>
        <span className={cn('mt-0.5 font-semibold tabular-nums', size === 'md' ? 'text-[10px]' : 'text-[8px]')}>
          {indeterminate ? '—' : valueLabel}
        </span>
      </span>
    </HoldPopover>
  );
}

/**
 * The slider in a {@link SliderButton}'s popover, drawn as `ValueSlider` is: the row is the
 * track, its fill runs under its name and value, and a hairline stands where the value is.
 * The track's own picture lies faintly under it all. Upright on a side-docked bar, where the
 * name gives way to the value alone.
 */
function PopoverSlider({
  label,
  text,
  value,
  min,
  max,
  orientation,
  track,
}: {
  label: string;
  text: string;
  value: number;
  min: number;
  max: number;
  orientation: SliderOrientation;
  track: (orientation: SliderOrientation) => ReactNode;
}) {
  const frac = clamp((value - min) / (max - min), 0, 1);
  const horizontal = orientation === 'horizontal';
  return (
    <div
      data-slider-track
      className={cn(
        'bg-foreground/[0.06] relative flex touch-none overflow-hidden rounded-md text-xs select-none',
        horizontal ? 'h-7 items-center px-2.5' : 'w-7 flex-col items-center py-2',
      )}
      style={horizontal ? { width: TRACK_LEN } : { height: TRACK_LEN }}
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-25">
        <div className="relative" style={{ width: horizontal ? TRACK_LEN : 24, height: horizontal ? 24 : TRACK_LEN }}>
          {track(orientation)}
        </div>
      </div>
      <div
        aria-hidden
        className="bg-foreground/[0.12] pointer-events-none absolute"
        style={
          horizontal ? { left: 0, top: 0, bottom: 0, width: `${frac * 100}%` } : { left: 0, right: 0, bottom: 0, height: `${frac * 100}%` }
        }
      />
      <div
        aria-hidden
        className={cn(
          'bg-foreground pointer-events-none absolute rounded-full',
          horizontal ? 'top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2' : 'left-1/2 h-0.5 w-5 -translate-x-1/2 translate-y-1/2',
        )}
        style={horizontal ? { left: `${frac * 100}%` } : { bottom: `${frac * 100}%` }}
      />
      {horizontal ? <span className="text-foreground pointer-events-none relative min-w-0 flex-1 truncate">{label}</span> : null}
      <span className="text-foreground pointer-events-none relative shrink-0 font-medium tabular-nums">{text}</span>
    </div>
  );
}

/** An opacity's track: clear to `color` over the chequer, along the slider. */
export function opacitySliderTrack(color: string, orientation: SliderOrientation): ReactNode {
  const dir = orientation === 'horizontal' ? 'to right' : 'to top';
  return (
    <div
      className={cn(
        'border-border absolute rounded-full border',
        orientation === 'horizontal' ? 'inset-x-0 top-1/2 h-3.5 -translate-y-1/2' : 'inset-y-0 left-1/2 w-3.5 -translate-x-1/2',
      )}
      style={chequerUnder(`linear-gradient(${dir}, transparent, ${color})`)}
    />
  );
}

/** A size's track: a wedge from thin to thick with round ends. */
export function sizeSliderTrack(orientation: SliderOrientation): ReactNode {
  const long = TRACK_LEN;
  const r0 = 1.5;
  const r1 = TRACK_THICK / 2;
  const horizontal = orientation === 'horizontal';
  const w = horizontal ? long : 24;
  const h = horizontal ? 24 : long;
  const cross = horizontal ? h / 2 : w / 2;
  const a = r0;
  const b = long - r1;
  const pt = (along: number, off: number) => (horizontal ? `${along},${off}` : `${off},${long - along}`);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="text-foreground absolute inset-0" aria-hidden>
      <g opacity={0.7} fill="currentColor">
        <circle cx={horizontal ? a : cross} cy={horizontal ? cross : long - a} r={r0} />
        <circle cx={horizontal ? b : cross} cy={horizontal ? cross : long - b} r={r1} />
        <polygon points={`${pt(a, cross - r0)} ${pt(b, cross - r1)} ${pt(b, cross + r1)} ${pt(a, cross + r0)}`} />
      </g>
    </svg>
  );
}

/**
 * The size of the next mark, or of the selection while one is held, as a tool bar's key: a
 * width, a glyph's size, an eraser's reach or a mosaic's strength, each on its own scale and
 * named for what it is ({@link ChromeWords}'s `sizeLabel`). A double press puts the default
 * back. Placed in a `ToolBar`'s layout as an element, it reads the bar's tools.
 */
export function SizeKey() {
  const { controls, style, brush } = useToolSource();
  const { side, size } = useToolBarKeys();
  const words = useChromeWords();
  const meaning = controls.sizeMeaning;
  const Icon = SIZE_ICONS[meaning];
  const detail = words.sizeDetail[meaning];
  return (
    <SliderButton
      label={words.sizeLabel[meaning]}
      {...(detail ? { hintDetail: detail } : {})}
      icon={<Icon className="size-3.5" />}
      valueLabel={`${controls.sizeShown}`}
      value={controls.size}
      // Its own scale: a strength on a width's track would lie.
      min={controls.sizeRange.min}
      max={controls.sizeRange.max}
      step={meaning === 'strength' ? 1 : 0.5}
      indeterminate={controls.sizeMixed}
      onChange={(v) => brush(sizeChange(controls, style, v))}
      onReset={() => brush(sizeChange(controls, style, brushDefaults(controls).size))}
      track={(o) => sizeSliderTrack(o)}
      orientation={side === 'left' || side === 'right' ? 'vertical' : 'horizontal'}
      size={size}
      side={side}
    />
  );
}
