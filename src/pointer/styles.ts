/**
 * The pointers drawzee ships, as the engine keeps them: how much of a hand's history each
 * reads, and whether it is still moving with no new input. What they look like is painted
 * natively (`crates/pointer`); these timings are that crate's, and must stay so, or a trail is
 * cut short or a surface stops painting before a ripple has faded.
 *
 * - `aim`: a translucent dot.
 * - `laser`: a lit dot, a streak behind every held button, a pulse for a tap.
 * - `arrowhead`: a dart that leans into its travel, flaps a wing for a press and sends copies
 *   of itself for a scroll.
 * - `os`: nothing, for a hand whose own arrow is already on the screen.
 *
 * Any other kind is the app's to paint (`setPointerPainter`, or a native painter of its own),
 * and one nobody paints is the plain dot.
 */
import type { PointerHistory } from './history.ts';
import { plainPointer, type PointerStyle } from './style.ts';

/** The kinds drawzee paints itself. */
export const BUILTIN_POINTERS = ['aim', 'laser', 'arrowhead', 'os'] as const;
export type BuiltinPointer = (typeof BUILTIN_POINTERS)[number];

export function isBuiltinPointer(kind: string | null): kind is BuiltinPointer {
  return kind !== null && (BUILTIN_POINTERS as readonly string[]).includes(kind);
}

// The gesture alphabet's lives (`crates/pointer/src/alphabet.rs`).
const RIPPLE_SECS = 0.42;
const RELEASE_SECS = 0.3;
const BURST_SECS = 0.5;
const BURST_GAP_SECS = 0.15;
/** The longest any letter stays on screen after its event, but for a held press, which stays
 *  while it is held. */
const MARKS_SECS = Math.max(RIPPLE_SECS + RELEASE_SECS, BURST_SECS + BURST_GAP_SECS);

// The laser's (`renderers.rs`).
const LASER_TRAIL_SECS = 0.55;
const LASER_PULSE_SECS = 0.34;
const LASER_TAP_SECS = 0.25;

// The arrowhead's (`arrowhead.rs`, `heading.rs`).
const HEADING_SECS = 0.16;
const HEADING_EASE_SECS = 0.4;
const FLAP_OUT_SECS = 0.09;
const FLAP_BACK_SECS = 0.22;
const WHEEL_FLAP_SECS = FLAP_OUT_SECS + FLAP_BACK_SECS;
const ARROWHEAD_SECS = Math.max(HEADING_SECS + HEADING_EASE_SECS, WHEEL_FLAP_SECS, BURST_SECS + BURST_GAP_SECS);

/** How much history each body reads, and whether it still moves. */
const BODIES: Record<BuiltinPointer, { secs: number; animating: (h: PointerHistory, at: number) => boolean }> = {
  os: { secs: 0, animating: () => false },
  aim: { secs: 0, animating: () => false },
  laser: {
    secs: Math.max(LASER_TRAIL_SECS, LASER_TAP_SECS + LASER_PULSE_SECS),
    animating: (h, at) => h.presses(at - Math.max(LASER_TRAIL_SECS, LASER_TAP_SECS + LASER_PULSE_SECS), at).length > 0,
  },
  arrowhead: { secs: ARROWHEAD_SECS, animating: arrowheadAnimating },
};

function arrowheadAnimating(history: PointerHistory, at: number): boolean {
  // The aim decays over a chord, and the dart is still coming round for an ease after.
  const last = history.at(at);
  if (last && at - last.at < HEADING_SECS + HEADING_EASE_SECS) return true;
  for (const press of history.presses(at - FLAP_BACK_SECS, at)) {
    if (press.until === null || at < press.until) {
      if (at - press.at < FLAP_OUT_SECS) return true;
      continue;
    }
    if (at - press.until < FLAP_BACK_SECS) return true;
  }
  for (const event of history.between(at - WHEEL_FLAP_SECS, at)) if (event.kind === 'down' && event.button === 'middle') return true;

  return history.bursts(at - BURST_SECS, at, BURST_GAP_SECS).length > 0;
}

/** Whether any letter of the gesture alphabet is still on screen at `at`: a press held or
 *  still rippling, a scroll burst, a press of the wheel. */
export function marksLive(history: PointerHistory, at: number): boolean {
  for (const press of history.presses(at - RIPPLE_SECS - RELEASE_SECS, at)) {
    if (at < press.at) continue;
    if (press.until === null || at < press.until) return true;
    if (at - press.until < RELEASE_SECS) return true;
  }
  for (const burst of history.bursts(at - BURST_SECS, at, BURST_GAP_SECS)) {
    const since = at - burst.at;
    if (since >= 0 && since < BURST_SECS) return true;
  }
  for (const event of history.between(at - RIPPLE_SECS, at))
    if (event.kind === 'down' && event.button === 'middle' && at - event.at < RIPPLE_SECS) return true;

  return false;
}

export interface PointerStylesOptions {
  /**
   * Whether the gesture alphabet is drawn around a pointer: a ripple for a press, a caret
   * for the wheel, a halo for a held modifier. Off by default, as a pen on a drawing wants;
   * on for a presenter showing what their hand does. Per kind with a function; the plain dot
   * and an app's own kinds take it too.
   */
  marks?: boolean | ((kind: string | null) => boolean);
}

/**
 * The style of every kind: drawzee's own for {@link BUILTIN_POINTERS}, the plain dot's for the
 * rest. What a controller uses with no `ControllerHooks.pointerStyle`; an app with kinds of
 * its own answers those and hands the rest here.
 */
export function pointerStyles(options: PointerStylesOptions = {}): (kind: string | null) => PointerStyle {
  const marksFor = (kind: string | null) => (typeof options.marks === 'function' ? options.marks(kind) : options.marks === true);
  return (kind) => {
    const marks = marksFor(kind);
    const base = isBuiltinPointer(kind) ? { id: kind, ...BODIES[kind] } : null;
    const plain = plainPointer(kind);
    const secs = Math.max(base?.secs ?? plain.keepSecs, marks ? MARKS_SECS : 0, plain.keepSecs);
    const body = base ? base.animating : (h: PointerHistory, at: number) => plain.animating(h, at);
    return {
      id: base?.id ?? plain.id,
      keepSecs: secs,
      animating: marks ? (h, at) => body(h, at) || marksLive(h, at) : body,
      marks,
    };
  };
}

/** {@link pointerStyles} with nothing changed. */
export const builtinPointerStyle = pointerStyles();
