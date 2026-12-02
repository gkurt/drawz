'use client';

import { useDragSelection, useWheel } from 'drawzee/react/toolbar';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { OptionGlyph } from '@/components/drawzee/drawzee-icons';
import { Hint } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

/**
 * A popover's named controls, one object each: the row is the control, its name inside it on
 * the left and its value on the right, so the name is never a caption standing apart from
 * what it names.
 */
export const rowClass =
  'group/row relative flex h-7 min-w-0 items-center gap-2 rounded-md bg-foreground/[0.06] px-2.5 text-xs transition-colors hover:bg-foreground/[0.09]';

/** A row's name: quiet until the row is under the pointer. */
export const rowLabelClass = 'text-muted-foreground group-hover/row:text-foreground min-w-0 flex-1 truncate text-left transition-colors';

/** How far a press may travel and still be a click, which jumps, rather than a scrub. */
const CLICK_SLOP = 3;
/** How far past either end the track gives however hard it is pulled. */
const STRETCH = 10;
/** A scrub with Shift held moves this fraction as far, for landing on a value exactly. */
const FINE = 0.1;
/** Ticks are drawn only for a range with this few steps or fewer; more is a texture. */
const MAX_TICKS = 24;

/**
 * A number to scrub, the whole row its track: the fill runs under the name and the value. A
 * press takes hold of the value where it is and scrubs it from there, so grabbing never jumps
 * it; a click that does not travel moves the value to where it landed. Shift scrubs finely.
 * Pulled past an end the track gives a little and springs back, which says the end was
 * reached rather than the drag ignored. The value is a button that types a number in; the
 * arrow keys (Shift for ten steps) reach it too.
 */
export function ValueSlider({
  label,
  value,
  min,
  max,
  step = 1,
  format,
  disabled,
  onChange,
  className,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (value: number) => string;
  disabled?: boolean;
  onChange: (value: number) => void;
  className?: string;
}) {
  const track = useRef<HTMLDivElement | null>(null);
  const selection = useDragSelection();
  const [editing, setEditing] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [stretch, setStretch] = useState(0);
  const press = useRef<{ x: number; from: number; moved: boolean; id: number } | null>(null);

  const span = max - min;
  const clampTo = (v: number) => Math.max(min, Math.min(max, v));
  const snap = (v: number) => clampTo(min + Math.round((v - min) / step) * step);
  const fractionOf = (v: number) => (span > 0 ? (clampTo(v) - min) / span : 0);
  // A range across zero fills from zero, so a signed value reads as which way and how far.
  const origin = min < 0 && max > 0 ? fractionOf(0) : 0;
  const at = fractionOf(value);
  const width = () => Math.max(1, track.current?.getBoundingClientRect().width ?? 1);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || editing || e.button !== 0) return;
    selection.grab();
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.clientX, from: value, moved: false, id: e.pointerId };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    if (!p.moved) {
      if (Math.abs(dx) < CLICK_SLOP) return;
      p.moved = true;
      setScrubbing(true);
    }
    const raw = p.from + (dx / width()) * span * (e.shiftKey ? FINE : 1);
    // Past an end the value stops and the track takes up the rest, giving less the further.
    const over = ((raw - clampTo(raw)) / (span > 0 ? span : 1)) * width();
    // Kept as a fraction of the track, which is what the stretch scales.
    setStretch((Math.sign(over) * STRETCH * (1 - 1 / (1 + Math.abs(over) / (STRETCH * 3)))) / width());
    const next = snap(raw);
    if (next !== value) onChange(next);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (!p.moved) {
      const box = track.current?.getBoundingClientRect();
      const next = box ? snap(min + ((e.clientX - box.left) / Math.max(1, box.width)) * span) : value;
      if (next !== value) onChange(next);
    }
    setScrubbing(false);
    setStretch(0);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const by = e.shiftKey ? step * 10 : step;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onChange(snap(value - by));
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onChange(snap(value + by));
    else if (e.key === 'Home') onChange(min);
    else if (e.key === 'End') onChange(max);
    else if (e.key === 'Enter') setEditing(true);
    else return;
    e.preventDefault();
  };

  const steps = span > 0 ? span / step : 0;
  const ticks = steps > 1 && steps <= MAX_TICKS ? Math.round(steps) : 0;
  const text = format ? format(value) : String(value);
  // Under the hand the fill is the hand's, so it follows without easing.
  const follow = scrubbing ? '' : 'transition-[left,width] duration-200 ease-out motion-reduce:transition-none';

  return (
    <div
      ref={track}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={text}
      aria-disabled={disabled}
      data-scrubbing={scrubbing || undefined}
      style={{
        scale: `${1 + Math.abs(stretch)} 1`,
        transformOrigin: stretch < 0 ? 'right' : 'left',
      }}
      className={cn(
        'group/slider bg-foreground/[0.06] hover:bg-foreground/[0.09] data-scrubbing:bg-foreground/[0.09] focus-visible:ring-ring relative flex h-7 min-w-0 cursor-ew-resize touch-none items-center overflow-hidden rounded-md px-2.5 text-xs outline-none transition-[background-color,scale] select-none focus-visible:ring-2',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={selection.release}
      onKeyDown={onKeyDown}
    >
      <div
        aria-hidden
        className={cn(
          'bg-foreground/[0.1] group-hover/slider:bg-foreground/[0.13] group-data-scrubbing/slider:bg-foreground/[0.16] absolute inset-y-0',
          follow,
        )}
        style={{ left: `${Math.min(at, origin) * 100}%`, width: `${Math.abs(at - origin) * 100}%` }}
      />
      {ticks > 0 && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-1 opacity-0 transition-opacity group-data-scrubbing/slider:opacity-100"
        >
          {Array.from({ length: ticks - 1 }, (_, i) => (
            <span
              key={i}
              className="bg-foreground/40 absolute size-0.5 -translate-x-1/2 rounded-full"
              style={{ left: `${((i + 1) / ticks) * 100}%` }}
            />
          ))}
        </div>
      )}
      {/* Where the value is: a hairline at rest, standing taller under the pointer. */}
      <div
        aria-hidden
        className={cn(
          'bg-foreground/45 group-hover/slider:bg-foreground/70 group-data-scrubbing/slider:bg-foreground absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full group-hover/slider:h-4 group-data-scrubbing/slider:h-5',
          scrubbing
            ? 'transition-[height,background-color]'
            : 'transition-[left,height,background-color] duration-200 ease-out motion-reduce:transition-none',
        )}
        style={{ left: `${at * 100}%` }}
      />
      <span className="text-muted-foreground group-hover/slider:text-foreground relative min-w-0 flex-1 truncate transition-colors">
        {label}
      </span>
      {editing ? (
        <ValueEntry
          initial={text}
          scale={displayScale(format, min, max)}
          onDone={(typed) => {
            setEditing(false);
            track.current?.focus();
            if (typed !== null && Number.isFinite(typed)) onChange(snap(typed));
          }}
        />
      ) : (
        <button
          type="button"
          tabIndex={-1}
          className="text-foreground hover:bg-foreground/10 relative -mr-1 shrink-0 cursor-text rounded px-1 tabular-nums"
          // The value takes its own press: a click on it types, it does not jump the fill.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            if (!disabled) setEditing(true);
          }}
        >
          {text}
        </button>
      )}
    </div>
  );
}

/** How many of what `format` writes make one of the value, so a number typed the way it reads
 *  lands as the value it reads as: a fraction shown as a percentage is typed as one. */
function displayScale(format: ((v: number) => string) | undefined, min: number, max: number): number {
  if (!format) return 1;
  const probe = max !== 0 ? max : min;
  if (probe === 0) return 1;
  const shown = parseLoose(format(probe));
  return shown !== null && shown !== 0 ? shown / probe : 1;
}

function parseLoose(text: string): number | null {
  const m = /-?\d+(?:[.,]\d+)?/.exec(text.replace(/−/g, '-'));
  return m ? Number(m[0].replace(',', '.')) : null;
}

function ValueEntry({ initial, scale, onDone }: { initial: string; scale: number; onDone: (value: number | null) => void }) {
  const [draft, setDraft] = useState(() => String(parseLoose(initial) ?? ''));
  const done = useRef(false);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const n = keep ? parseLoose(draft) : null;
    onDone(n === null ? null : n / scale);
  };
  return (
    <input
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- the value was clicked to be typed
      autoFocus
      inputMode="decimal"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => finish(true)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      }}
      className="bg-background text-foreground ring-ring relative -mr-1 w-14 shrink-0 rounded px-1 text-right tabular-nums outline-none ring-1"
    />
  );
}

/** On or off, the whole row the switch. */
export function SwitchRow({
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cn(
        rowClass,
        'focus-visible:ring-ring w-full cursor-pointer outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50',
      )}
      onClick={() => onCheckedChange(!checked)}
    >
      <span className={rowLabelClass}>{label}</span>
      <span
        aria-hidden
        className={cn(
          'relative flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200',
          checked ? 'bg-primary' : 'bg-foreground/20',
        )}
      >
        {/* Overshoots a hair and widens while pressed: a switch is thrown, not slid. */}
        <span
          className={cn(
            'block h-3 w-3 rounded-full bg-white shadow-sm transition-[translate,width] duration-200 ease-[cubic-bezier(0.34,1.4,0.64,1)] group-active/row:w-4 motion-reduce:transition-none',
            checked ? 'translate-x-3 group-active/row:translate-x-2' : 'translate-x-0',
          )}
        />
      </span>
    </button>
  );
}

/**
 * What marks the chosen one of a row of options: one piece that slides from the old choice to
 * the new, so the eye follows the change rather than finding it. Placed by writing the chosen
 * option's box to it, which only layout knows; the first placement does not slide in.
 */
function ChosenMark({ row, chosen }: { row: HTMLElement | null; chosen: string | null }) {
  const mark = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(
    function placeOnChosen() {
      const el = mark.current;
      if (!el) return;
      const target = chosen === null ? null : row?.querySelector<HTMLElement>(`[data-option="${CSS.escape(chosen)}"]`);
      if (!target) {
        el.style.visibility = 'hidden';
        return;
      }
      el.style.transition = el.style.visibility === 'visible' ? '' : 'none';
      el.style.left = `${target.offsetLeft}px`;
      el.style.top = `${target.offsetTop}px`;
      el.style.width = `${target.offsetWidth}px`;
      el.style.height = `${target.offsetHeight}px`;
      el.style.visibility = 'visible';
    },
    [row, chosen],
  );
  return (
    <span
      ref={mark}
      aria-hidden
      className="bg-primary pointer-events-none absolute rounded-md shadow-sm transition-[left,top,width,height] duration-200 ease-out motion-reduce:transition-none"
      style={{ visibility: 'hidden' }}
    />
  );
}

/**
 * A few named options as glyph buttons. The wheel over the row steps through them; a press
 * slides the mark across them and picks where it lets go, one change however many it crossed.
 */
export function ChoiceRow({
  label,
  paramKey,
  options,
  value,
  optionLabel,
  disabled,
  onPick,
}: {
  label: string;
  paramKey: string;
  options: readonly string[];
  value: string | null;
  optionLabel: (paramKey: string, option: string) => string;
  disabled?: boolean;
  onPick: (value: string) => void;
}) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  // The option a press is over, shown as chosen until the release says so.
  const [held, setHeld] = useState<string | null>(null);
  const shown = held ?? value;
  const optionAt = (el: HTMLElement, x: number): string | null => {
    for (const o of el.querySelectorAll<HTMLElement>('[data-option]')) {
      const r = o.getBoundingClientRect();
      if (x >= r.left && x <= r.right) return o.dataset.option ?? null;
    }
    return null;
  };
  const bindWheel = useWheel((e) => {
    if (e.deltaY === 0 || disabled) return;
    e.preventDefault();
    const at = value === null ? -1 : options.indexOf(value);
    const next = options[Math.min(options.length - 1, Math.max(0, at + (e.deltaY > 0 ? -1 : 1)))];
    if (next !== undefined && next !== value) onPick(next);
  });
  return (
    <div ref={bindWheel} className={cn(rowClass, 'h-auto gap-3 py-0.5 pr-0.5', disabled && 'pointer-events-none opacity-50')}>
      <span className={cn(rowLabelClass, 'flex-none')}>{label}</span>
      <div
        ref={setRow}
        role="radiogroup"
        aria-label={label}
        className="relative ml-auto flex shrink-0 touch-none gap-0.5"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const option = optionAt(e.currentTarget, e.clientX);
          if (option === null) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setHeld(option);
        }}
        onPointerMove={(e) => {
          if (held === null) return;
          const option = optionAt(e.currentTarget, e.clientX);
          if (option !== null && option !== held) setHeld(option);
        }}
        onPointerUp={() => {
          if (held !== null && held !== value) onPick(held);
          setHeld(null);
        }}
        onPointerCancel={() => setHeld(null)}
      >
        <ChosenMark row={row} chosen={shown} />
        {options.map((option) => {
          const name = optionLabel(paramKey, option);
          return (
            <Hint key={option} label={name} side="top">
              <button
                type="button"
                role="radio"
                aria-checked={option === value}
                aria-label={name}
                data-option={option}
                className={cn(
                  'relative flex size-7 items-center justify-center rounded-md transition-colors',
                  option === shown ? 'text-primary-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                )}
                // The keyboard's way in: a pointer's pick is the row's, on release.
                onClick={(e) => {
                  if (e.detail === 0) onPick(option);
                }}
              >
                <OptionGlyph paramKey={paramKey} option={option} />
              </button>
            </Hint>
          );
        })}
      </div>
    </div>
  );
}

/** A small set of named values filling a row, the chosen one marked by the sliding piece. */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onValueChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onValueChange: (value: T) => void;
}) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setRow}
      role="radiogroup"
      aria-label={label}
      className="bg-muted/60 relative flex w-full min-w-0 items-center gap-0.5 rounded-lg p-1"
    >
      <ChosenMark row={row} chosen={value} />
      {options.map((o): ReactNode => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          data-option={o.value}
          onClick={() => onValueChange(o.value)}
          className={cn(
            'focus-visible:ring-ring relative min-w-0 flex-1 truncate rounded-md px-1 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none',
            o.value === value ? 'text-primary-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
