/**
 * The attachment ladder as a panel draws it: what the next shape will belong to, an outline on
 * that rung and a list naming it with its neighbours faded either side. The list is swiped, not
 * tapped, since a hand holding a stylus has no wheel and a 20px row at arm's length is worse aim
 * than a drag that needs none. It runs innermost at the top, so the highlight travels the way
 * the wheel does.
 *
 * Writing is said with an underline rather than a box, and never morphs into one: growing a
 * word and attaching to a window are different acts.
 */
import { type AttachRung, type AttachState, type Bounds, type FrameRect, toScreen, type Viewport, viewportScale } from '#src/index.ts';

/** How many rungs show on each side of the current one. */
export const PEEK_DEPTH = 2;

/** How strongly a row `offset` rungs from the current one shows, 0–1. */
export function peekStrength(offset: number): number {
  const d = Math.abs(offset);
  if (d === 0) return 1;
  if (d > PEEK_DEPTH) return 0;
  return 0.5 / d;
}

/**
 * The rows a panel draws, innermost first, always the same number with the current rung in the
 * middle and `null` where the ladder runs out: the row being read never moves, and the current
 * rung never drifts into the fade.
 */
export function ladderWindow<T>(rungs: readonly T[], index: number): { rung: T | null; offset: number }[] {
  const rows: { rung: T | null; offset: number }[] = [];
  for (let offset = PEEK_DEPTH; offset >= -PEEK_DEPTH; offset--) rows.push({ rung: rungs[index + offset] ?? null, offset });
  return rows;
}

/** Swipe travel a rung costs, about a row's height, so the list follows the finger. */
export const SWIPE_STEP_PX = 26;

/**
 * Rungs a swipe from `from` to `y` (client px) asks for, positive inward. Down is inward, the
 * opposite of a wheel: a finger drags the list itself. Truncated, so the first rung costs a
 * whole step and dragging back returns rungs where it spent them.
 */
export function rungsSwiped(from: number, y: number): number {
  // `+ 0` folds away the -0 a small upward drag truncates to.
  return Math.trunc((y - from) / SWIPE_STEP_PX) + 0;
}

/** The two left corners the panel sits in: it reads top-down, and moving it sideways too
 *  would leave the user hunting for it. */
export type LadderCorner = 'bottom' | 'top';

/** The panel's footprint at its corner (px), rounded up: a box too small flips late. */
const PANEL = { w: 224, h: 160, inset: 16 };
/** How near counts as in the way, and how far it takes to be out of it (px): two thresholds,
 *  so a wavering hand does not flip it. */
const ENTER = 28;
const LEAVE = 96;

/**
 * Where the panel sits: bottom-left, where a right-handed pen rests too, and top-left while
 * the pointer (container px) is in its way. No pointer is the bottom.
 */
export function ladderCorner(at: { x: number; y: number } | null, stage: { w: number; h: number }, now: LadderCorner): LadderCorner {
  if (!at || stage.h <= 0) return 'bottom';
  const box = { x: PANEL.inset, y: stage.h - PANEL.inset - PANEL.h, w: PANEL.w, h: PANEL.h };
  const dx = Math.max(box.x - at.x, 0, at.x - (box.x + box.w));
  const dy = Math.max(box.y - at.y, 0, at.y - (box.y + box.h));
  const d = Math.hypot(dx, dy);
  if (d <= ENTER) return 'top';
  if (d >= LEAVE) return 'bottom';
  return now;
}

/** The picture a rung wears. */
export type RungIcon = 'screen' | 'window' | 'text' | 'button' | 'element' | 'mark';

const TEXT_ROLES = /^(textfield|textarea|statictext|securetextfield|combobox|textbox|searchbox|heading|paragraph|text)$/;
const BUTTON_ROLES = /^(button|menubutton|checkbox|radiobutton|radio|popupbutton|toggle|switch|menuitem|link|tab|option)$/;

/** A rung's picture from its kind and role: an accessibility role from any platform (macOS's
 *  `AXButton`, ARIA's `button`), grouped, since a picture per role is a picture nobody reads. */
export function rungIcon(rung: Pick<AttachRung, 'kind' | 'role'>): RungIcon {
  if (rung.kind !== 'element') return rung.kind;
  const role = (rung.role ?? '').replace(/^AX/, '').toLowerCase();
  if (TEXT_ROLES.test(role)) return 'text';
  if (BUTTON_ROLES.test(role)) return 'button';
  return 'element';
}

/** A box in container px. */
export interface LadderBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a panel draws over the picture, in container px. */
export interface LadderMarks {
  /** The rung in effect, or the mark a shape joins. */
  outline: LadderBox | null;
  /** The writing a stroke here joins, as a line along its foot. */
  underline: { x: number; y: number; w: number } | null;
  /** An arrow's first end while the second is aimed, where the two disagree. */
  start: LadderBox | null;
}

/** Room left round ink a shape joins, in page units. */
const MARK_PAD = 8;

/**
 * Where the outline, the underline and an arrow's first end go. The outline of a mark is a fact
 * about the ink and shows whatever `shown` says; a rung's box is a claim about a thing and keeps
 * the panel's company. A rung that is writing has no box: it is underlined.
 */
export function ladderMarks(state: AttachState | null, v: Viewport): LadderMarks {
  if (!state) return { outline: null, underline: null, start: null };
  const rung = state.rungs[state.index];
  const outline = state.mark ? bounds(state.mark, v, MARK_PAD) : state.shown && rung && rung.kind !== 'mark' ? rect(rung.rect, v) : null;
  const underline = state.writing ? underlineOf(state.writing, v) : null;
  const start = state.shown && state.startRung && state.startRung.name !== rung?.name ? rect(state.startRung.rect, v) : null;
  return { outline, underline, start };
}

function rect(r: FrameRect, v: Viewport): LadderBox {
  const a = toScreen(v, r.x, r.y);
  const s = viewportScale(v);
  return { x: a.x, y: a.y, w: r.w * s, h: r.h * s };
}

function bounds(b: Bounds, v: Viewport, pad: number): LadderBox {
  return rect({ x: b.minX - pad, y: b.minY - pad, w: b.maxX - b.minX + pad * 2, h: b.maxY - b.minY + pad * 2 }, v);
}

/** `maxY` is already the line under the writing. */
function underlineOf(b: Bounds, v: Viewport): { x: number; y: number; w: number } {
  const a = toScreen(v, b.minX, b.maxY);
  return { x: a.x, y: a.y, w: (b.maxX - b.minX) * viewportScale(v) };
}

/** Whether two states say the same, so a panel read every frame changes only when it does. A
 *  rung's place is part of what it says: a scroll moves the rung without changing which it is. */
export function sameLadder(a: AttachState | null, b: AttachState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.index !== b.index || a.phase !== b.phase || a.shown !== b.shown || a.panel !== b.panel) return false;
  if (a.rungs.length !== b.rungs.length || !sameBounds(a.mark, b.mark) || !sameBounds(a.writing, b.writing)) return false;
  if ((a.startRung?.name ?? null) !== (b.startRung?.name ?? null)) return false;
  return a.rungs.every((rung, i) => {
    const other = b.rungs[i];
    if (!other || rung.name !== other.name || (rung.target?.id ?? null) !== (other.target?.id ?? null)) return false;
    const p = rung.rect;
    const q = other.rect;
    return p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
  });
}

function sameBounds(a: Bounds | null, b: Bounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;
}
