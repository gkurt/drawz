'use client';

import { alphaOf, brushDefaults, brushPresets, cmdOrCtrlHeld, colorChange, hexDigits, tonesOf, withOpacity } from 'drawzee';
import {
  HoldPopover,
  PICK_INERT_ATTR,
  PICK_SHAPE_ATTR,
  PICK_ZONE_ATTR,
  pickColorInZone,
  type PickOptions,
  pickZoneAt,
  scrollPick,
  useChromeClipboard,
  useChromeWords,
  useDragSelection,
  useKeptColors,
  useLayerProps,
  usePalette,
  useSampleColor,
  useToolSource,
  useWheel,
} from 'drawzee/react/toolbar';
import {
  channelsOf,
  type ColorFormat,
  contrastOn,
  formatColor,
  hexToHsv,
  hslToHsv,
  type Hsv,
  hsvToHex,
  hsvToHsl,
  nudgeBrightness,
  nudgeOpacity,
  parseColor,
  type PopoverSide,
  rgbOf,
  rgbToHex,
  shadeCorners,
  shadePoint,
  workingHue,
} from 'drawzee/toolbar';
import { Check, Pipette, Plus, X } from 'lucide-react';
import { type CSSProperties, type ReactElement, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { rowClass, rowLabelClass, SegmentedControl } from '@/components/drawzee/drawzee-controls';
import { Hint, useToolBarKeys } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

/** The transparency chequer, painted as the element's own background: a child would clip to
 *  the padding box and show a crescent at a rounded cap. Translucent, for either theme. */
export const CHEQUER: CSSProperties = {
  backgroundColor: 'rgba(255, 255, 255, 0.16)',
  backgroundImage:
    'linear-gradient(45deg, rgba(0,0,0,0.28) 25%, transparent 25%, transparent 75%, rgba(0,0,0,0.28) 75%), ' +
    'linear-gradient(45deg, rgba(0,0,0,0.28) 25%, transparent 25%, transparent 75%, rgba(0,0,0,0.28) 75%)',
  backgroundPosition: '0 0, 4px 4px',
  backgroundSize: '8px 8px, 8px 8px',
};

/** Any background layer over the chequer, in one background on one element (a child would clip
 *  to the padding box): a gradient ramp, an opacity track. Laid from the border box, so a ramp
 *  does not repeat a sliver of its far end under a bordered track's border. */
export function chequerUnder(image: string): CSSProperties {
  return {
    ...CHEQUER,
    backgroundImage: `${image}, ${String(CHEQUER.backgroundImage)}`,
    backgroundPosition: `0 0, ${String(CHEQUER.backgroundPosition)}`,
    backgroundSize: `auto, ${String(CHEQUER.backgroundSize)}`,
    backgroundOrigin: 'border-box',
  };
}

/** A flat colour over the chequer, so a faded colour reads as faded. */
export function overChequer(color: string | null): CSSProperties {
  const c = color ?? 'transparent';
  return chequerUnder(`linear-gradient(${c}, ${c})`);
}

const HUE_GRADIENT =
  'conic-gradient(from 0deg, hsl(0 100% 50%), hsl(60 100% 50%), hsl(120 100% 50%), hsl(180 100% 50%), hsl(240 100% 50%), hsl(300 100% 50%), hsl(360 100% 50%))';

const swatchEdge = 'border border-black/15 dark:border-white/20';

// The picker's surfaces.

/** `sm` for a pointer, `md` where a control has to take a fingertip. */
export type ControlSize = 'sm' | 'md';

/** A colour swatch: a preset, a kept colour. */
const SWATCH: Record<ControlSize, string> = { sm: 'size-5', md: 'size-6' };

/** The ring's thickness, and the clear space to the triangle's points. */
const RING = 14;
const RING_GAP = 6;

/** The fields' floor: a hex box and four number sections, plus the swatch and the eyedropper. */
const FIELDS_MIN_WIDTH = { opaque: 232, alpha: 288 };

/** How wide the picker lays out at this wheel size. */
export function colorPickerWidth(diameter: number, alpha: boolean): number {
  return Math.max(diameter, FIELDS_MIN_WIDTH[alpha ? 'alpha' : 'opaque']);
}

/** The triangle's pixels, per pixel rather than gradients: saturation is a ratio of two
 *  weights, which no gradient decomposition agrees with `shadeAt` on. */
function useShadeTriangle(hue: number, size: number) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(
    function paintTriangle() {
      const canvas = ref.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      // A smooth ramp carries no more at 2x, and the one crisp edge is cut by CSS.
      const n = Math.max(1, Math.round(size));
      canvas.width = n;
      canvas.height = n;
      const image = ctx.createImageData(n, n);
      const pure = channelsOf(hsvToHex(hue, 1, 1));
      const [a, b, c] = shadeCorners(hue);
      const area = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
      const det = area === 0 ? 1 : area;
      for (let py = 0; py < n; py += 1) {
        const fy = (py + 0.5) / n;
        for (let px = 0; px < n; px += 1) {
          const fx = (px + 0.5) / n;
          const wa = Math.max(0, ((b.y - c.y) * (fx - c.x) + (c.x - b.x) * (fy - c.y)) / det);
          const wb = Math.max(0, ((c.y - a.y) * (fx - c.x) + (a.x - c.x) * (fy - c.y)) / det);
          const total = wa + wb + Math.max(0, 1 - wa - wb);
          const sum = total === 0 ? 1 : total;
          const i = (py * n + px) * 4;
          image.data[i] = (wa * pure.r + wb * 255) / sum;
          image.data[i + 1] = (wa * pure.g + wb * 255) / sum;
          image.data[i + 2] = (wa * pure.b + wb * 255) / sum;
          image.data[i + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
    },
    [hue, size],
  );
  return ref;
}

const ICON_BUTTON =
  'text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 outline-none focus-visible:ring-[3px]';

/**
 * Choosing a colour: a hue ring round a shade triangle, an opacity row, the colour's numbers,
 * the presets and the colours the user kept. A ring and triangle rather than a disc, which has
 * no room for brightness: the triangle's corners are the pure hue, white and black, so the
 * whole colour is one surface. Its surfaces are pick zones the popover picks in.
 */
export function ColorPicker({
  value,
  onChange,
  presets,
  presetTones,
  hue: heldHue,
  alpha = false,
  diameter = 168,
  size = 'sm',
}: {
  value: string | null;
  /** Typed, sampled or kept changes; the zones are picked by the popover. */
  onChange: (color: string) => void;
  presets?: readonly string[];
  presetTones?: (base: string) => readonly string[];
  hue?: number | null;
  alpha?: boolean;
  diameter?: number;
  /** `md` where a swatch has to take a fingertip. */
  size?: ControlSize;
}) {
  const kept = useKeptColors();
  const words = useChromeWords();
  const swatch = SWATCH[size];
  const width = colorPickerWidth(diameter, alpha);
  const hsv = hexToHsv(value ?? '#ffffff');
  const hue = workingHue(heldHue, hsv);
  const shadeR = diameter / 2 - RING - RING_GAP;
  const canvas = useShadeTriangle(hue, shadeR * 2);
  const clipPath = `polygon(${shadeCorners(hue)
    .map((p) => `${(p.x * 100).toFixed(3)}% ${(p.y * 100).toFixed(3)}%`)
    .join(', ')})`;
  const thumb = shadePoint(hue, hsv.s, hsv.v);
  const ringMid = diameter / 2 - RING / 2;
  const angle = (hue * Math.PI) / 180;
  const hole = (diameter / 2 - RING) / (diameter / 2);
  const mask = `radial-gradient(closest-side, transparent ${(hole * 100).toFixed(2)}%, #000 ${(hole * 100 + 0.6).toFixed(2)}%)`;
  const dot =
    'pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.5)]';
  const shown = hsvToHex(hue, hsv.s, hsv.v, hsv.a);
  const sel = rgbOf(value);

  const keep = (
    <Hint label={words.keepColor} side="top">
      <button
        type="button"
        {...{ [PICK_INERT_ATTR]: '' }}
        aria-label={words.keepColor}
        aria-hidden={kept.has(value) || undefined}
        tabIndex={kept.has(value) ? -1 : undefined}
        disabled={!value}
        className={cn(
          swatch,
          'flex shrink-0 items-center justify-center rounded-md disabled:opacity-40',
          ICON_BUTTON,
          kept.has(value) && 'invisible',
        )}
        onClick={() => {
          if (value) kept.keep(value);
        }}
      >
        <Plus className="size-3" />
      </button>
    </Hint>
  );
  // Nothing kept yet: the plus joins the presets rather than standing on a row of its own.
  const keepWithPresets = kept.items.length === 0;

  return (
    <div className="flex flex-col gap-2" style={{ width }}>
      <div className="flex justify-center">
        <div className="relative shrink-0" style={{ width: diameter, height: diameter }}>
          {/* Declared an annulus, so a press in the middle is the triangle's. A mask, not a
              plug in the panel's colour, which a translucent panel would show as a disc. */}
          <div
            {...{ [PICK_ZONE_ATTR]: 'hue', [PICK_SHAPE_ATTR]: `ring:${hole.toFixed(4)}` }}
            data-hue={hue}
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{ background: HUE_GRADIENT, maskImage: mask, WebkitMaskImage: mask }}
          />
          <span
            aria-hidden
            className={dot}
            style={{
              left: diameter / 2 + Math.sin(angle) * ringMid,
              top: diameter / 2 - Math.cos(angle) * ringMid,
              backgroundColor: hsvToHex(hue, 1, 1),
            }}
          />
          <div
            {...{ [PICK_ZONE_ATTR]: 'shade' }}
            data-hue={hue}
            className="pointer-events-none absolute"
            style={{ left: diameter / 2 - shadeR, top: diameter / 2 - shadeR, width: shadeR * 2, height: shadeR * 2 }}
          >
            <canvas ref={canvas} aria-hidden className="pointer-events-none block size-full" style={{ clipPath }} />
            <span
              aria-hidden
              className={dot}
              style={{ left: `${thumb.x * 100}%`, top: `${thumb.y * 100}%`, backgroundColor: hsvToHex(hue, hsv.s, hsv.v) }}
            />
          </div>
        </div>
      </div>
      {alpha && (
        <div
          {...{ [PICK_ZONE_ATTR]: 'opacity' }}
          data-hue={hue}
          className="bg-foreground/[0.06] pointer-events-none relative flex h-7 items-center gap-2 overflow-hidden rounded-md px-2.5 text-xs"
        >
          <span aria-hidden className="bg-foreground/[0.1] absolute inset-y-0 left-0" style={{ width: `${hsv.a * 100}%` }} />
          <span
            aria-hidden
            className="bg-foreground/70 absolute top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ left: `${hsv.a * 100}%` }}
          />
          <span className="text-muted-foreground relative min-w-0 flex-1 truncate">{words.opacity}</span>
          <span className="text-foreground relative shrink-0 tabular-nums">{Math.round(hsv.a * 100)}%</span>
          <span aria-hidden className={cn('relative size-3.5 shrink-0 rounded-[4px]', swatchEdge)} style={overChequer(shown)} />
        </div>
      )}
      <ColorFields value={value} onChange={onChange} alpha={alpha} />
      {/* Always the bottom, whichever side the picker opened on: presets are targets, and a
          row that moves about is one nobody learns the shape of. */}
      <div className="flex flex-col gap-1.5">
        <div aria-hidden className="bg-border -mx-2 h-px" />
        <span className="text-muted-foreground text-xs">{words.presets}</span>
        {presets && presets.length > 0 && (
          <div {...{ [PICK_ZONE_ATTR]: 'presets' }} className="flex flex-wrap items-center gap-1">
            {presets.map((p) => {
              const chosen = presetTones ? presetTones(p).some((t) => rgbOf(t) === sel) : sel === rgbOf(p);
              const face = chosen ? (value ?? p) : p;
              return (
                <span
                  key={p}
                  data-preset={p}
                  className={cn(
                    swatch,
                    'pointer-events-none rounded-full transition-transform',
                    swatchEdge,
                    chosen && 'ring-foreground scale-110 ring-2',
                  )}
                  // A scrolled-to tone shows on the swatch, over the chequer where it is see-through.
                  style={alphaOf(face) < 1 ? overChequer(face) : { backgroundColor: face }}
                />
              );
            })}
            {keepWithPresets && keep}
          </div>
        )}
        {!(keepWithPresets && presets && presets.length > 0) && (
          // Oldest first, so a colour appears where the button that kept it was.
          <div {...{ [PICK_ZONE_ATTR]: 'kept' }} className="flex flex-wrap items-center gap-1">
            {[...kept.items].reverse().map((c) => {
              const on = hexDigits(c) === hexDigits(value ?? '');
              return (
                <span
                  key={c}
                  data-kept={c}
                  className={cn(
                    swatch,
                    'pointer-events-none relative rounded-full transition-transform',
                    swatchEdge,
                    on && 'ring-foreground scale-110 ring-2',
                  )}
                  style={overChequer(c)}
                >
                  {on && (
                    <button
                      type="button"
                      {...{ [PICK_INERT_ATTR]: '' }}
                      aria-label={words.forgetColor}
                      className="bg-background text-foreground hover:text-destructive focus-visible:ring-ring pointer-events-auto absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full border shadow-sm focus-visible:ring-2 focus-visible:outline-none"
                      onClick={(e) => {
                        e.stopPropagation();
                        kept.forget(c);
                      }}
                    >
                      <X className="size-2" />
                    </button>
                  )}
                </span>
              );
            })}
            {keep}
          </div>
        )}
      </div>
    </div>
  );
}

// The typed half: the colour's numbers, one segmented field.

const FORMATS: readonly { value: ColorFormat; label: string }[] = [
  { value: 'hex', label: 'HEX' },
  { value: 'rgb', label: 'RGB' },
  { value: 'hsl', label: 'HSL' },
  { value: 'hsb', label: 'HSB' },
];

/** The format last switched to, so a picker reopens in the model the user works in. */
let lastFormat: ColorFormat = 'hex';

const sectionInput =
  'text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent px-1 text-center text-xs tabular-nums outline-none select-text';

/** How far the pointer travels to scrub a section's whole range: one number, so no channel
 *  takes four times the drag of its neighbour. */
const SCRUB_TRAVEL = 240;
const SCRUB_SLOP = 6;

/** A numeric section: arrows and the wheel step it (Shift for ten), its letter scrubs it, and a
 *  finger scrubs from the number itself. A half-typed draft is kept as text, unclamped. */
function NumberSection({
  label,
  ariaLabel,
  value,
  min,
  max,
  wrap = false,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  /** Step past an end and come out the other one, for a hue. */
  wrap?: boolean;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const scrub = useRef<{ x: number; from: number; live: boolean } | null>(null);
  const drag = useDragSelection();
  const settle = (n: number) => {
    if (!wrap) return Math.min(max, Math.max(min, n));
    const span = max - min + 1;
    return ((((n - min) % span) + span) % span) + min;
  };
  const stepBy = (dir: 1 | -1, big: boolean) => {
    setDraft(null);
    onChange(settle(Math.round(value) + dir * (big ? 10 : 1)));
  };
  const bindWheel = useWheel((e) => {
    if (e.deltaY === 0) return;
    // Stopped, so the popover's own wheel does not also move the colour.
    e.preventDefault();
    e.stopPropagation();
    stepBy(e.deltaY > 0 ? -1 : 1, e.shiftKey);
  });
  const perStep = Math.max(0.5, SCRUB_TRAVEL / Math.max(1, max - min));
  const begin = (x: number, live: boolean) => {
    scrub.current = { x, from: Math.round(value), live };
    if (!live) return;
    setDraft(null);
    drag.grab();
  };
  const scrubTo = (x: number, big: boolean) => {
    const at = scrub.current;
    if (!at?.live) return;
    const steps = Math.round((x - at.x) / perStep);
    if (steps !== 0) onChange(settle(at.from + steps * (big ? 10 : 1)));
  };
  const end = () => {
    scrub.current = null;
    drag.release();
  };
  return (
    <div className="flex min-w-0 flex-1 items-center px-1">
      <span
        aria-hidden
        className="text-muted-foreground hover:text-foreground shrink-0 cursor-ew-resize touch-none py-1 pr-1 pl-0.5 text-[10px] font-medium transition-colors select-none"
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          begin(e.clientX, true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => scrubTo(e.clientX, e.shiftKey)}
        onLostPointerCapture={end}
      >
        {label}
      </span>
      <input
        ref={bindWheel}
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        className={cn(sectionInput, 'touch-pan-y')}
        value={draft ?? String(Math.round(value))}
        // A hand scrubs from the number; a mouse has the letter for that and wants its caret.
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse') begin(e.clientX, false);
        }}
        onPointerMove={(e) => {
          const at = scrub.current;
          if (!at) return;
          if (!at.live) {
            if (Math.abs(e.clientX - at.x) < SCRUB_SLOP) return;
            begin(e.clientX, true);
            e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.blur();
          }
          e.preventDefault();
          scrubTo(e.clientX, e.shiftKey);
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onChange={(e) => {
          const text = e.target.value.replace(/[^0-9-]/g, '');
          setDraft(text);
          const n = Number(text);
          if (text !== '' && text !== '-' && Number.isFinite(n)) onChange(settle(n));
        }}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') stepBy(1, e.shiftKey);
          else if (e.key === 'ArrowDown') stepBy(-1, e.shiftKey);
          else if (e.key === 'Enter') setDraft(null);
          else return;
          e.preventDefault();
        }}
      />
    </div>
  );
}

/** The hex section: commits whenever the text parses, snaps back on blur. */
function HexSection({
  value,
  alpha,
  parse,
  onChange,
}: {
  value: string;
  alpha: boolean;
  parse: (text: string) => string | null;
  onChange: (value: string) => void;
}) {
  const words = useChromeWords();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 items-center px-1" style={{ flex: '3 1 0%' }}>
      <input
        type="text"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        aria-label={words.hex}
        placeholder={alpha ? '#rrggbbaa' : '#rrggbb'}
        className={cn(sectionInput, 'font-mono')}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value);
          const parsed = parse(e.target.value);
          if (parsed !== null) onChange(parsed);
        }}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') setDraft(null);
        }}
      />
    </div>
  );
}

/**
 * The colour's numbers as one segmented field, a swatch that copies them, an eyedropper where
 * the browser has one, and the format switch. Inert to the popover's picking. A colour pasted
 * while it is up is read in whatever model it was written in. The HSV behind the fields is
 * held across a commit: hue does not survive a trip through hex once saturation is zero.
 */
function ColorFields({ value, onChange, alpha }: { value: string | null; onChange: (hex: string) => void; alpha: boolean }) {
  const [format, setFormat] = useState<ColorFormat>(lastFormat);
  const [held, setHeld] = useState<{ hex: string; hsv: Hsv } | null>(null);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const hex = value ?? '#000000';
  const read = hexToHsv(hex);
  const hsv: Hsv = held && rgbOf(held.hex) === rgbOf(hex) ? held.hsv : { h: read.h, s: read.s, v: read.v };
  const a = alpha ? read.a : 1;
  const rgb = channelsOf(hex);
  const hsl = hsvToHsl(hsv);
  const words = useChromeWords();
  const sample = useSampleColor();
  const clipboard = useChromeClipboard();

  const toValue = useCallback(
    (text: string): string | null => {
      const digits = hexDigits(text);
      if (!digits) return null;
      return alpha ? `#${digits}` : `#${digits.slice(0, 6)}`;
    },
    [alpha],
  );
  const commit = (next: Hsv, opacity = a) => {
    const out = hsvToHex(next.h, next.s, next.v, opacity);
    setHeld({ hex: out, hsv: next });
    onChange(out);
  };

  useEffect(
    function forgetCopied() {
      if (!copied) return undefined;
      const t = setTimeout(() => setCopied(false), 1200);
      return () => clearTimeout(t);
    },
    [copied],
  );

  const take = useRef<(text: string) => void>(() => {});
  useEffect(function keepLatestTake() {
    take.current = (text: string) => {
      const next = parseColor(text);
      if (!next) return;
      setHeld(null);
      onChange(toValue(next) ?? next);
    };
  });
  // The chord, where the app can read its own clipboard: a webview delivers no `paste` event
  // unless something editable has the focus, and an open picker rarely holds it.
  const readClipboard = clipboard.read;
  useEffect(
    function takePasteChord() {
      if (!readClipboard) return undefined;
      const onKey = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.key.toLowerCase() !== 'v' || e.altKey || e.shiftKey || !cmdOrCtrlHeld(e)) return;
        if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]')) return;
        e.preventDefault();
        void readClipboard().then(
          (text) => take.current(text ?? ''),
          () => {},
        );
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    },
    [readClipboard],
  );
  // On the document: an open picker rarely holds the focus. A paste into another field stays
  // that field's, and text that is no colour is left alone.
  useEffect(function takePaste() {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const inside = !!target && !!root.current?.contains(target);
      if (!inside && target?.closest('input, textarea, [contenteditable]')) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (!parseColor(text)) return;
      e.preventDefault();
      take.current(text);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  const opacity = alpha ? (
    <NumberSection
      key="a"
      label="A"
      ariaLabel={words.opacity}
      value={Math.round(a * 100)}
      min={0}
      max={100}
      onChange={(p) => commit(hsv, p / 100)}
    />
  ) : null;
  let sections: ReactNode[];
  switch (format) {
    case 'hex':
      sections = [
        <HexSection
          key="hex"
          value={hex}
          alpha={alpha}
          parse={toValue}
          onChange={(next) => {
            setHeld(null);
            onChange(next);
          }}
        />,
        opacity,
      ];
      break;
    case 'rgb':
      sections = [
        <NumberSection
          key="r"
          label="R"
          ariaLabel={words.red}
          value={rgb.r}
          min={0}
          max={255}
          onChange={(r) => onChange(rgbToHex(r, rgb.g, rgb.b, a))}
        />,
        <NumberSection
          key="g"
          label="G"
          ariaLabel={words.green}
          value={rgb.g}
          min={0}
          max={255}
          onChange={(g) => onChange(rgbToHex(rgb.r, g, rgb.b, a))}
        />,
        <NumberSection
          key="b"
          label="B"
          ariaLabel={words.blue}
          value={rgb.b}
          min={0}
          max={255}
          onChange={(b) => onChange(rgbToHex(rgb.r, rgb.g, b, a))}
        />,
        opacity,
      ];
      break;
    case 'hsl':
      sections = [
        <NumberSection
          key="h"
          label="H"
          ariaLabel={words.hue}
          value={hsl.h}
          min={0}
          max={359}
          wrap
          onChange={(h) => commit(hslToHsv({ ...hsl, h }))}
        />,
        <NumberSection
          key="s"
          label="S"
          ariaLabel={words.saturation}
          value={Math.round(hsl.s * 100)}
          min={0}
          max={100}
          onChange={(s) => commit(hslToHsv({ ...hsl, s: s / 100 }))}
        />,
        <NumberSection
          key="l"
          label="L"
          ariaLabel={words.lightness}
          value={Math.round(hsl.l * 100)}
          min={0}
          max={100}
          onChange={(l) => commit(hslToHsv({ ...hsl, l: l / 100 }))}
        />,
        opacity,
      ];
      break;
    case 'hsb':
      sections = [
        <NumberSection
          key="h"
          label="H"
          ariaLabel={words.hue}
          value={hsv.h}
          min={0}
          max={359}
          wrap
          onChange={(h) => commit({ ...hsv, h })}
        />,
        <NumberSection
          key="s"
          label="S"
          ariaLabel={words.saturation}
          value={Math.round(hsv.s * 100)}
          min={0}
          max={100}
          onChange={(s) => commit({ ...hsv, s: s / 100 })}
        />,
        <NumberSection
          key="b"
          label="B"
          ariaLabel={words.brightness}
          value={Math.round(hsv.v * 100)}
          min={0}
          max={100}
          onChange={(v) => commit({ ...hsv, v: v / 100 })}
        />,
        opacity,
      ];
      break;
  }

  return (
    <div
      ref={root}
      {...{ [PICK_INERT_ATTR]: '' }}
      className="flex touch-auto flex-col gap-1.5 select-none"
      style={{ minWidth: FIELDS_MIN_WIDTH[alpha ? 'alpha' : 'opaque'] }}
    >
      <div className="flex items-center gap-1.5">
        <Hint label={copied ? words.copied : words.copyColor(format.toUpperCase())} side="top">
          <button
            type="button"
            aria-label={words.copyColor(format.toUpperCase())}
            onClick={() => {
              void clipboard.write(formatColor(format, hex)).then(
                () => setCopied(true),
                () => {},
              );
            }}
            className={cn('relative size-7 shrink-0 rounded-md', swatchEdge)}
            style={overChequer(value)}
          >
            {copied && <Check className="pointer-events-none absolute inset-0 m-auto size-4" style={{ color: contrastOn(value) }} />}
          </button>
        </Hint>
        {sample && (
          <Hint label={words.pickFromScreen} side="top">
            <button
              type="button"
              aria-label={words.pickFromScreen}
              className={cn('flex size-7 shrink-0 items-center justify-center rounded-md', ICON_BUTTON)}
              onClick={() => {
                void sample().then(
                  (picked) => {
                    const next = picked === null ? null : toValue(picked);
                    if (!next) return;
                    setHeld(null);
                    onChange(next);
                  },
                  () => {},
                );
              }}
            >
              <Pipette className="size-4" />
            </button>
          </Hint>
        )}
        <div
          role="group"
          aria-label={words.colorFields(format.toUpperCase())}
          className="border-input divide-border focus-within:ring-ring flex h-7 min-w-0 flex-1 items-stretch divide-x overflow-hidden rounded-md border focus-within:ring-2"
        >
          {sections}
        </div>
      </div>
      <SegmentedControl
        stretch
        label={words.colorFormat}
        value={format}
        options={FORMATS}
        onValueChange={(next) => {
          lastFormat = next;
          setFormat(next);
        }}
      />
    </div>
  );
}

/**
 * A colour picker behind one button: tap, right-click or hold to open, then drag on the ring,
 * the triangle or the bar, or onto a swatch to snap to it. The wheel over the closed button
 * steps opacity, or brightness without an opacity bar. The wheel is the button's icon, the
 * colour in force at its centre over a chequer.
 */
export function ColorWheelButton({
  value,
  onPick,
  presets,
  presetTones,
  label,
  hint,
  side = 'top',
  alpha = false,
  className,
  onOutsidePress,
  renderTrigger,
  row = false,
  size = 'sm',
  onReset,
  showOpacity = false,
  wheelWhileClosed = false,
  diameter = 168,
  portal,
}: {
  value: string | null;
  onPick: (color: string) => void;
  presets?: readonly string[];
  presetTones?: (base: string) => readonly string[];
  label: string;
  /** The hint on the button, its name by default. */
  hint?: string;
  side?: PopoverSide;
  alpha?: boolean;
  className?: string;
  onOutsidePress?: (e: PointerEvent) => void;
  renderTrigger?: (trigger: ReactElement, open: boolean) => ReactNode;
  /** Drawn as a popover's named row, not a button: the name on the left, the colour's hex and
   *  its swatch on the right, the whole row the trigger. */
  row?: boolean;
  /** `md` where a swatch has to take a fingertip. */
  size?: ControlSize;
  /** A double-click or a double-tap puts the default colour back. */
  onReset?: () => void;
  /** Wear the opacity as a percentage under the wheel, for a palette where opacity used to be
   *  a control of its own. Only with an {@link alpha} bar. */
  showOpacity?: boolean;
  /** Scroll over the closed button steps the colour, for a palette where nothing around it
   *  scrolls; elsewhere a notch is the page's, and the colour answers only while open. */
  wheelWhileClosed?: boolean;
  /** The wheel's size, in CSS px. */
  diameter?: number;
  /** Open in a portal, for a button inside something that clips. */
  portal?: boolean;
}) {
  const layer = useLayerProps();
  // The hue the wheel is turned to, held rather than read from the colour: over a near-black
  // or near-white colour no hex records a turn of the ring, which would spring back.
  const [hue, setHue] = useState<number | null>(null);
  const opts: PickOptions = { alpha, presetTones, hue, onHue: setHue };
  return (
    <HoldPopover<string>
      aria-label={label}
      side={side}
      openOnTap
      continuous
      className={
        row ? cn(rowClass, 'focus-visible:ring-ring w-full cursor-pointer outline-none focus-visible:ring-2', className) : className
      }
      wrapperClassName={row ? 'w-full' : undefined}
      renderTrigger={
        renderTrigger ??
        ((trigger, open) => (
          <Hint label={hint ?? label} side={side} suppressed={open}>
            {trigger}
          </Hint>
        ))
      }
      onPick={onPick}
      onReset={onReset}
      portal={portal}
      triggerProps={layer}
      triggerWheelWhileOpen={!wheelWhileClosed}
      onTriggerWheel={(dir) => onPick(alpha ? nudgeOpacity(value, dir) : nudgeBrightness(value, dir))}
      pickAt={(x, y, popover, _sliding, zone) => pickColorInZone(zone ?? pickZoneAt(popover, x, y), x, y, value, opts)}
      onPopoverWheel={(e, popover, held) => {
        // The fields steer themselves, so a scroll over them is theirs.
        if (!held && e.target instanceof Element && e.target.closest(`[${PICK_INERT_ATTR}]`)) return;
        const next = scrollPick(popover, e.clientX, e.clientY, e.deltaY > 0 ? -1 : 1, value, { ...opts, held });
        if (!next) return;
        e.preventDefault();
        onPick(next);
      }}
      onOutsidePress={onOutsidePress}
      layerProps={layer}
      popoverClassName="bg-popover text-popover-foreground flex rounded-2xl border p-2 shadow-lg data-[side=bottom]:flex-col data-[side=top]:flex-col"
      renderPopover={() => (
        <ColorPicker
          value={value}
          onChange={onPick}
          presets={presets}
          presetTones={presetTones}
          hue={hue}
          alpha={alpha}
          size={size}
          diameter={diameter}
        />
      )}
    >
      {row ? (
        <>
          <span className={rowLabelClass}>{label}</span>
          <span className="text-foreground/80 shrink-0 font-mono text-[11px] tabular-nums uppercase">
            {value ? withOpacity(value, alphaOf(value)) : '—'}
          </span>
          <span className={cn('size-4 shrink-0 rounded-[4px]', swatchEdge)} style={overChequer(value)} />
        </>
      ) : (
        <span className="pointer-events-none flex flex-col items-center justify-center leading-none">
          <span className="block size-4 rounded-full" style={{ background: HUE_GRADIENT, padding: 2 }}>
            <span
              className="border-background block size-full rounded-full border"
              style={alpha ? overChequer(value) : { backgroundColor: value ?? 'transparent' }}
            />
          </span>
          {alpha && showOpacity ? (
            <span className={cn('mt-0.5 font-semibold tabular-nums', size === 'md' ? 'text-[10px]' : 'text-[8px]')}>
              {Math.round(alphaOf(value ?? '') * 100)}%
            </span>
          ) : null}
        </span>
      )}
    </HoldPopover>
  );
}

/**
 * The colour of the next mark, or of the selection while one is held, as a tool bar's key: its
 * ink, a marker's, or a mosaic's ground with the scrim as its opacity, offered the palette's
 * colours for what it edits (`brushPresets`) and named for it ({@link ChromeWords}'s
 * `colorLabel`). A double press puts the default back. Placed in a `ToolBar`'s layout as an
 * element, it reads the bar's tools.
 */
export function ColorKey() {
  const { controls, style, brush } = useToolSource();
  const { side, size, className } = useToolBarKeys();
  const words = useChromeWords();
  const palette = usePalette();
  return (
    <ColorWheelButton
      label={words.colorLabel[controls.colorRole]}
      value={controls.color}
      presets={brushPresets(controls, palette)}
      presetTones={tonesOf}
      alpha
      showOpacity
      wheelWhileClosed
      onPick={(color) => brush(colorChange(controls, style, color))}
      onReset={() => brush(colorChange(controls, style, brushDefaults(controls).color))}
      size={size}
      side={side}
      // The bar's square, so the percentage under the wheel never widens the key.
      className={className}
    />
  );
}
