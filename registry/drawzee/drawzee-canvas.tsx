'use client';

import { Popover } from '@base-ui/react/popover';
import { GROUND_PATTERNS, GROUND_SPACINGS, type GroundPattern, hexDigits } from 'drawzee';
import { useChromeWords, useCloseOnSurfacePress, useGround, useLayerProps, usePalette } from 'drawzee/react/toolbar';
import { type ReactNode, useState } from 'react';
import { ColorWheelButton } from '@/components/drawzee/drawzee-color-picker';
import { SegmentedControl } from '@/components/drawzee/drawzee-controls';
import { buttonClass, Hint, type Side } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

const popupClass =
  'bg-popover text-popover-foreground origin-(--transform-origin) rounded-xl border shadow-lg outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';

type Spacing = keyof typeof GROUND_SPACINGS;
const SPACINGS = Object.keys(GROUND_SPACINGS) as Spacing[];

/** The spacing offered nearest to `spacing`. */
function spacingOf(spacing: number): Spacing {
  let best: Spacing = 'medium';
  for (const key of SPACINGS) if (Math.abs(GROUND_SPACINGS[key] - spacing) < Math.abs(GROUND_SPACINGS[best] - spacing)) best = key;
  return best;
}

/** Whether a pattern over `color` is ruled light, as the renderer rules it. */
function darkGround(color: string | null): boolean {
  const digits = color ? hexDigits(color) : null;
  if (!digits) return false;
  const channel = (i: number) => {
    const c = Number.parseInt(digits.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4) < 0.45;
}

/** A pattern drawn small, on the ground's colour, as the drawing will wear it. */
export function PatternSwatch({ pattern, color, className }: { pattern: GroundPattern; color: string | null; className?: string }) {
  const ink = darkGround(color) ? 'rgba(255,255,255,0.45)' : 'rgba(15,23,42,0.4)';
  const marks: ReactNode[] = [];
  const step = 6;
  if (pattern === 'dots' || pattern === 'isometric') {
    const row = pattern === 'isometric' ? step * 0.866 : step;
    for (let j = 0; j * row <= 24; j++) {
      for (let i = -1; i * step <= 36; i++) {
        const x = i * step + (pattern === 'isometric' && j % 2 === 1 ? step / 2 : 0) + 3;
        marks.push(<circle key={`${i}:${j}`} cx={x} cy={j * row + 3} r={0.8} fill={ink} />);
      }
    }
  } else if (pattern === 'grid' || pattern === 'graph' || pattern === 'lines') {
    for (let k = 0; k * step <= 36; k++) {
      const major = pattern === 'graph' && k % 5 === 0;
      const width = major ? 0.9 : 0.5;
      if (pattern !== 'lines')
        marks.push(<line key={`v${k}`} x1={k * step + 0.5} y1={0} x2={k * step + 0.5} y2={24} stroke={ink} strokeWidth={width} />);
      if (k * step <= 24)
        marks.push(<line key={`h${k}`} x1={0} y1={k * step + 0.5} x2={36} y2={k * step + 0.5} stroke={ink} strokeWidth={width} />);
    }
  }
  return (
    <svg viewBox="0 0 36 24" className={cn('rounded-sm border border-black/10 dark:border-white/15', className)} aria-hidden>
      <rect width={36} height={24} fill={color ?? 'transparent'} />
      {marks}
    </svg>
  );
}

export interface CanvasPickerProps {
  /** Where the popover and the hint open: away from the edge the bar stands on. */
  side?: Side;
  /** The patterns offered, in order; every one the renderer draws by default. */
  patterns?: readonly GroundPattern[];
  className?: string;
}

/** What the drawing is made on: its background, the pattern ruled on it, and how far apart. */
export function CanvasPicker({ side = 'bottom', patterns = GROUND_PATTERNS, className }: CanvasPickerProps) {
  const words = useChromeWords();
  const layer = useLayerProps();
  const palette = usePalette();
  const [ground, setGround] = useGround();
  const [open, setOpen] = useState(false);
  useCloseOnSurfacePress(open, setOpen);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Hint label={words.canvas} side={side} suppressed={open}>
        <Popover.Trigger aria-label={words.canvas} className={cn(buttonClass, className)}>
          <PatternSwatch pattern={ground.pattern} color={ground.color} className="h-4 w-6" />
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Positioner {...layer} side={side} sideOffset={8} className="z-50">
          <Popover.Popup aria-label={words.canvas} className={cn(popupClass, 'flex w-64 flex-col gap-2 p-2')}>
            <ColorWheelButton
              row
              label={words.background}
              value={ground.color}
              presets={palette.backgrounds}
              side={side === 'bottom' ? 'right' : side}
              onPick={(color) => setGround({ color })}
            />
            <div role="radiogroup" aria-label={words.pattern} className="grid grid-cols-3 gap-1">
              {patterns.map((pattern) => (
                <button
                  key={pattern}
                  type="button"
                  role="radio"
                  aria-checked={ground.pattern === pattern}
                  onClick={() => setGround({ pattern })}
                  className={cn(
                    'focus-visible:ring-ring flex flex-col items-center gap-1 rounded-lg p-1.5 text-[11px] outline-none focus-visible:ring-2',
                    ground.pattern === pattern ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60',
                  )}
                >
                  <PatternSwatch pattern={pattern} color={ground.color} className="h-8 w-12" />
                  {words.patternName(pattern)}
                </button>
              ))}
            </div>
            {ground.pattern !== 'none' && (
              <SegmentedControl
                label={words.spacing}
                value={spacingOf(ground.spacing)}
                options={SPACINGS.map((key) => ({ value: key, label: words.spacingName(key) }))}
                onValueChange={(key) => setGround({ spacing: GROUND_SPACINGS[key] })}
              />
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
