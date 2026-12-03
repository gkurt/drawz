/**
 * What the app chooses of how the drawing's own chrome looks and which faces its text is set
 * in. One per page, as fonts are: set it before the first paint; a surface repaints when it
 * changes, so a theme switch can set it again. `crates/draw`'s `render/look.rs` is the same,
 * handed over by `drawzee/web`.
 */
import { hexDigits } from '#src/model/color.ts';
import type { TextFont } from '#src/model/shapes.ts';

export interface Look {
  /**
   * The one accent everything drawn over the picture wears: the selection's frame, handles
   * and caret, the grid, the attachment outline. One colour, since a second accent reads as a
   * second thing happening; armed and selected differ by stroke, not hue. Not the destructive
   * colour: "the surface is armed" is not "this will delete something". The default is deep
   * enough to hold 3:1 over a white window and a dark one alike, since a surface over the
   * screen cannot know which it is drawn over.
   */
  accent: string;
  /** A handle's face at rest. */
  handle: string;
  /** A handle's face under the pointer, tinting in from {@link handle}. */
  hover: string;
  /** A pointer nobody paints, as a dot. */
  dot: string;
  /**
   * Each face text can be set in, as a CSS font stack. Every peer must resolve them to the
   * same faces, or the same words wrap differently from one machine to the next: ship the
   * faces named here (a page's `@font-face`; natively `register_font`). The default hand is
   * bundled; sans and mono are the platform's, so they wrap alike only where peers share one.
   */
  fonts: Readonly<Record<TextFont, string>>;
}

export const DEFAULT_LOOK: Look = {
  accent: '#8369B8',
  handle: '#ffffff',
  hover: '#e4dcf9',
  dot: '#E5484D',
  fonts: {
    // Bundled (`crates/draw/fonts/`), so the hand looks the same on every machine once the page loads it.
    hand: '"Patrick Hand", "Comic Sans MS", "Comic Neue", "Chalkboard SE", "Comic Relief", cursive',
    sans: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
    mono: "ui-monospace, Menlo, Consolas, 'Cascadia Mono', monospace",
  },
};

/** A change to the look: any of its colours, any of its faces. */
export type LookChange = Partial<Omit<Look, 'fonts'>> & { fonts?: Partial<Record<TextFont, string>> };

const TEXT_FONTS: readonly TextFont[] = ['hand', 'sans', 'mono'];

let current = DEFAULT_LOOK;
const listeners = new Set<() => void>();

/** The look paints use now. */
export function look(): Look {
  return current;
}

/** A colour as the renderer takes it, six digits; null for anything else (an alpha is
 *  dropped: the renderer makes its own tints from it). */
function sixDigits(color: string | undefined): string | null {
  if (color === undefined) return null;
  const digits = hexDigits(color);
  return digits ? `#${digits.slice(0, 6)}` : null;
}

/**
 * Paint in `change` over the current look from now on. Colours are hex; one that is not
 * keeps what was there. Every mounted surface repaints.
 */
export function setLook(change: LookChange): void {
  const color = (key: 'accent' | 'handle' | 'hover' | 'dot') => sixDigits(change[key]) ?? current[key];
  const next: Look = {
    accent: color('accent'),
    handle: color('handle'),
    hover: color('hover'),
    dot: color('dot'),
    fonts: { ...current.fonts, ...stacks(change.fonts) },
  };
  current = next;
  for (const listener of listeners) listener();
}

/** The faces given, without the empty ones. */
function stacks(fonts: LookChange['fonts']): Partial<Record<TextFont, string>> {
  const out: Partial<Record<TextFont, string>> = {};
  for (const face of TEXT_FONTS) {
    const stack = fonts?.[face];
    if (stack?.trim()) out[face] = stack;
  }
  return out;
}

/** Hear every change to the look; the answer stops. */
export function subscribeLook(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Back to the defaults, for a test. */
export function resetLook(): void {
  setLook({ ...DEFAULT_LOOK, fonts: { ...DEFAULT_LOOK.fonts } });
}
