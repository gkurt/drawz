/**
 * One button behind which a popover is picked from by pointer position, with no look of its
 * own. Three ways to open it:
 *
 * - Hold: after `holdMs` the popover shows and the same still-down pointer slides across it,
 *   picking whatever is under it, then lifts to commit.
 * - Right- or middle-click: opens it at once. The same press may still slide across it and
 *   pick, but released on the trigger it picks nothing: choosing there is the left button's.
 * - Tap: opens it until dismissed when `openOnTap`; otherwise fires `onTap`.
 *
 * On an open popover a `continuous` picker is dragged like the slider it is, while a discrete
 * one is a menu: a press and release on the same item picks it, and a press that slides onto
 * another picks nothing, so a finger that slipped reaches nothing it did not mean. A popover of
 * several controls divides into {@link PICK_ZONE_ATTR} zones; a press inside one belongs to it
 * for the whole drag. {@link PICK_INERT_ATTR} marks parts typed in rather than slid across.
 *
 * The popover is portalled and fixed against the trigger, so nothing that clips or transforms
 * the trigger cuts it; or, with `portal` off, laid beside the trigger inside its wrapper. The
 * trigger and the wrapper say `data-open`, the popover `data-side`, by which a page lays it
 * out: its contents run across a popover beside the trigger and down one above or below.
 */
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { Box, PopoverSide } from '#toolbar/index.ts';

/** Marks a region of a popover a pick zone: one surface a drag belongs to. The zone is handed
 *  to `pickAt` so a drag that leaves it can clamp instead of falling off. */
export const PICK_ZONE_ATTR = 'data-pick-zone';

/** Marks a region of a popover that is not a pick surface: anything typed in or clicked. */
export const PICK_INERT_ATTR = 'data-pick-inert';

/** Marks a zone a shape other than its box: `ring:<hole>`, the hole the fraction of the radius
 *  not part of it, since a hue ring's box would swallow every press meant for its middle. */
export const PICK_SHAPE_ATTR = 'data-pick-shape';

/** Marks the panel a popover of several panels is anchored by: its top lines up with the
 *  trigger's, so a panel appearing above it grows away rather than moving the one in use. */
export const POPOVER_SPINE_ATTR = 'data-popover-spine';

/** How far outside a zone still counts as it, so the gaps between zones go to the nearest. */
const ZONE_SLOP = 8;
/** Max gap between two taps to read them as a double press (reset). */
const DOUBLE_PRESS_MS = 300;
/** How long a wheel step's glimpse of the popover stays. */
const WHEEL_PEEK_MS = 900;
/** Room a side needs before the popover flips off it, until the popover is measured. */
const NOMINAL_ROOM = 160;
const GAP = 8;
const MARGIN = 8;

function distanceToRect(r: DOMRect, x: number, y: number): number {
  return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
}

function distanceToZone(el: HTMLElement, x: number, y: number): number {
  const r = el.getBoundingClientRect();
  const shape = el.getAttribute(PICK_SHAPE_ATTR);
  if (!shape?.startsWith('ring:')) return distanceToRect(r, x, y);
  const outer = Math.min(r.width, r.height) / 2;
  const hole = outer * Number(shape.slice(5));
  const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
  if (d > outer) return d - outer;
  return d < hole ? hole - d : 0;
}

function overInert(popover: HTMLElement, x: number, y: number): boolean {
  for (const el of popover.querySelectorAll<HTMLElement>(`[${PICK_INERT_ATTR}]`))
    if (distanceToRect(el.getBoundingClientRect(), x, y) === 0) return true;

  return false;
}

/** The pick zone a point is in, or the nearest within reach; null off all of them, or over
 *  something inert. Two zones holding the point go to the one written first: a ring is
 *  declared before what sits inside it. */
export function pickZoneAt(popover: HTMLElement, x: number, y: number): HTMLElement | null {
  if (overInert(popover, x, y)) return null;
  let best: HTMLElement | null = null;
  let bestD = Infinity;
  for (const el of popover.querySelectorAll<HTMLElement>(`[${PICK_ZONE_ATTR}]`)) {
    const d = distanceToZone(el, x, y);
    if (d <= ZONE_SLOP && d < bestD) {
      bestD = d;
      best = el;
    }
  }
  return best;
}

/** Marks an item a slide passes over: only a press on it picks it. For a row that leaves or
 *  acts elsewhere, which a hold sliding past must not set off. */
export const SLIDE_SKIP_ATTR = 'data-no-slide';

/** The `data-<key>` value of the element under a point, or null in the gaps: the rule for a
 *  menu, where the dead space by a delete must not pick it. `sliding` passes over items
 *  marked {@link SLIDE_SKIP_ATTR}. */
export function hitData(popover: HTMLElement, key: string, x: number, y: number, sliding = false): string | null {
  for (const el of popover.querySelectorAll<HTMLElement>(`[data-${key}]`)) {
    if (sliding && el.hasAttribute(SLIDE_SKIP_ATTR)) continue;
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el.getAttribute(`data-${key}`);
  }
  return null;
}

/** The `data-<key>` value of the element nearest a point. */
export function nearestData(popover: HTMLElement, key: string, x: number, y: number): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const el of popover.querySelectorAll<HTMLElement>(`[data-${key}]`)) {
    const r = el.getBoundingClientRect();
    const d = (r.left + r.width / 2 - x) ** 2 + (r.top + r.height / 2 - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = el.getAttribute(`data-${key}`);
    }
  }
  return best;
}

/**
 * A wheel handler that can stop the scroll: React's own is passive, so `preventDefault` there
 * is ignored and the page scrolls away under the pointer. Returns a ref callback.
 */
export function useWheel(handler: ((e: WheelEvent) => void) | undefined): (el: HTMLElement | null) => void {
  const latest = useRef(handler);
  useLayoutEffect(function keepLatestHandler() {
    latest.current = handler;
  });
  const bound = useRef<{ el: HTMLElement; fn: (e: WheelEvent) => void } | null>(null);
  return useCallback((el: HTMLElement | null) => {
    if (bound.current?.el === el) return;
    if (bound.current) {
      bound.current.el.removeEventListener('wheel', bound.current.fn);
      bound.current = null;
    }
    if (!el) return;
    const fn = (e: WheelEvent) => latest.current?.(e);
    el.addEventListener('wheel', fn, { passive: false });
    bound.current = { el, fn };
  }, []);
}

let selectionHeld = 0;
let selectionRestore: string | null = null;

/** Text selection off for the length of a drag: a press that moves is also how text gets
 *  selected, and `select-none` on the control does not stop one that travels over a paragraph.
 *  Counted, so nested holders do not restore early. */
export function holdSelection(): () => void {
  if (typeof document === 'undefined') return () => {};
  const style = document.documentElement.style;
  if (selectionHeld === 0) {
    selectionRestore = style.userSelect;
    style.userSelect = 'none';
    style.setProperty('-webkit-user-select', 'none');
  }
  selectionHeld += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    selectionHeld -= 1;
    if (selectionHeld > 0 || selectionRestore === null) return;
    style.userSelect = selectionRestore;
    style.setProperty('-webkit-user-select', selectionRestore);
    selectionRestore = null;
  };
}

/** {@link holdSelection} for a component: grab on the way down, release when the press ends,
 *  and never leave the page unselectable after an unmount mid-drag. */
export function useDragSelection(): { grab: () => void; release: () => void } {
  const release = useRef<(() => void) | null>(null);
  const api = useMemo(
    () => ({
      grab: () => {
        release.current?.();
        release.current = holdSelection();
      },
      release: () => {
        release.current?.();
        release.current = null;
      },
    }),
    [],
  );
  useEffect(
    function releaseOnUnmount() {
      return () => api.release();
    },
    [api],
  );
  return api;
}

const OPPOSITE: Record<PopoverSide, PopoverSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

/** Keeps `preferred` unless it has less than `need` px of room and its opposite has more. */
function resolveSide(rect: Box, preferred: PopoverSide, need: number): PopoverSide {
  const room: Record<PopoverSide, number> = {
    top: rect.top,
    bottom: window.innerHeight - rect.bottom,
    left: rect.left,
    right: window.innerWidth - rect.right,
  };
  const opposite = OPPOSITE[preferred];
  return room[preferred] < need && room[opposite] > room[preferred] ? opposite : preferred;
}

export function isVerticalSide(side: PopoverSide): boolean {
  return side === 'top' || side === 'bottom';
}

/**
 * Fixed coordinates for a popover on `side` of `rect`. It pins the far edge on the main axis
 * rather than translating by its own size: a transform moves what is painted, not what is laid
 * out, so a popover opening leftward and pinned by `left` would wrap in the room to its right.
 * Once measured it is kept on screen along the other axis.
 */
function placementStyle(rect: Box, side: PopoverSide, panel: PanelBox | null): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const fit = (want: number, extent: number, limit: number) =>
    extent + MARGIN * 2 >= limit ? want : Math.min(Math.max(want, MARGIN), limit - MARGIN - extent);
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const left = panel ? fit(cx - panel.w / 2, panel.w, vw) : null;
  // The spine lines up with the trigger's top; without one the whole popover is centred on it.
  const top = panel ? fit(panel.spineTop === undefined ? cy - panel.h / 2 : rect.top - panel.spineTop, panel.h, vh) : null;
  switch (side) {
    case 'top':
      return {
        position: 'fixed',
        left: left ?? cx,
        bottom: vh - (rect.top - GAP),
        transform: left === null ? 'translateX(-50%)' : undefined,
      };
    case 'bottom':
      return { position: 'fixed', left: left ?? cx, top: rect.bottom + GAP, transform: left === null ? 'translateX(-50%)' : undefined };
    case 'left':
      return { position: 'fixed', right: vw - (rect.left - GAP), top: top ?? cy, transform: top === null ? 'translateY(-50%)' : undefined };
    case 'right':
      break;
  }
  return { position: 'fixed', left: rect.right + GAP, top: top ?? cy, transform: top === null ? 'translateY(-50%)' : undefined };
}

/** A popover's measured box, and how far down its spine ({@link POPOVER_SPINE_ATTR}) starts. */
interface PanelBox {
  w: number;
  h: number;
  spineTop?: number;
}

/** A popover laid inside the trigger's wrapper, on `side` of the trigger. */
function inlineStyle(side: PopoverSide): CSSProperties {
  switch (side) {
    case 'top':
      return { position: 'absolute', bottom: '100%', left: '50%', marginBottom: GAP, transform: 'translateX(-50%)' };
    case 'bottom':
      return { position: 'absolute', top: '100%', left: '50%', marginTop: GAP, transform: 'translateX(-50%)' };
    case 'left':
      return { position: 'absolute', right: '100%', top: '50%', marginRight: GAP, transform: 'translateY(-50%)' };
    case 'right':
      break;
  }
  return { position: 'absolute', left: '100%', top: '50%', marginLeft: GAP, transform: 'translateY(-50%)' };
}

function sameBox(a: Box, b: Box): boolean {
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.bottom - b.bottom) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.right - b.right) < 0.5
  );
}

export interface HoldPopoverProps<T> {
  'aria-label': string;
  /** The trigger's contents. */
  children: ReactNode;
  className?: string;
  /** The trigger and its popover's wrapper. */
  wrapperClassName?: string;
  /** For a trigger whose tap toggles something: whether it is on, announced as `aria-pressed`. */
  pressed?: boolean;
  /** Attributes for the trigger, as {@link HoldPopoverProps.layerProps} are the popover's. */
  triggerProps?: Readonly<Record<string, string>>;
  /** Wraps the trigger, for a hint; `open` says the popover is up, when a hint should step aside. */
  renderTrigger?: (trigger: ReactElement, open: boolean) => ReactNode;
  /** The side to open on, flipped when it lacks room. */
  side?: PopoverSide;
  /** The popover's contents. `active` is the value under the pointer; `side` where it opened. */
  renderPopover: (ctx: { side: PopoverSide; active: T | null }) => ReactNode;
  popoverClassName?: string;
  /** The value nearest a point, or null off every surface. `sliding` is true during a hold
   *  from the trigger; `zone` is the surface the drag began on, or null. */
  pickAt: (x: number, y: number, popover: HTMLElement, sliding: boolean, zone: HTMLElement | null) => T | null;
  /** Commits, or live-updates, a pick. `false` keeps the popover open: a menu that arms on its
   *  first pick and acts on its second. */
  onPick: (value: T) => void | boolean;
  /** A picker that updates live and stays open, as against a menu that commits and closes. */
  continuous?: boolean;
  /** Lights the item under a crossing pointer on an open popover. A menu always does; a picker
   *  of surfaces does not, since lighting a swatch merely crossed reads as choosing it. */
  hoverLights?: boolean;
  /** Whether a hold slides across the popover picking as it passes. Off for a menu of actions,
   *  where a hold only opens it and every pick is a press on a row. */
  slide?: boolean;
  /** A hold picks only once the pointer has left the trigger, so a flick on it sets nothing. */
  armOnLeaveTrigger?: boolean;
  /** A quick tap opens the popover instead of firing `onTap`. */
  openOnTap?: boolean;
  onTap?: () => void;
  /** Previews while sliding and picks only on release, for a pick that switches something on:
   *  releasing away, the gesture for "never mind", must leave nothing applied. */
  pickOnCommit?: boolean;
  /** The wheel over the open popover. `held` is the zone a press is dragging in, or under a
   *  hold from the trigger the zone under the pointer; null with no button down. */
  onPopoverWheel?: (e: WheelEvent, popover: HTMLElement, held: HTMLElement | null) => void;
  holdMs?: number;
  /** A double press reverts the control, for one with a default worth reverting to. */
  onReset?: () => void;
  /** On each opening, for contents fetched rather than fixed. */
  onOpen?: () => void;
  /** Opens the popover, or closes it, each time this changes: for a key that opens it. A
   *  counter, so two presses in a row both count; the value it mounts with is no press. */
  openSignal?: number;
  /** The wheel over the closed trigger steps the control (`dir` +1 for up), glimpsing the popover. */
  onTriggerWheel?: (dir: 1 | -1) => void;
  /** Leave the wheel over a closed trigger to what scrolls around it. */
  triggerWheelWhileOpen?: boolean;
  /** A press outside an open popover, before it closes: to keep that press from also reaching
   *  what is under it. */
  onOutsidePress?: (e: PointerEvent) => void;
  /** Attributes for the popover, which is portalled out of the app's tree: see
   *  `ToolbarProvider`'s `layer`. */
  layerProps?: Readonly<Record<string, string>>;
  /** Portal the popover, fixed against the trigger. Off, it is laid inside the wrapper beside
   *  the trigger, for a toolbar floating over what it should move with. */
  portal?: boolean;
}

type Mode = 'closed' | 'gesture' | 'sticky';

/** The hold-to-pick button. */
export function HoldPopover<T>({
  'aria-label': ariaLabel,
  children,
  className,
  wrapperClassName,
  pressed,
  triggerProps,
  renderTrigger,
  side: preferredSide = 'top',
  renderPopover,
  popoverClassName,
  pickAt,
  onPick,
  continuous = false,
  hoverLights = !continuous,
  slide = true,
  armOnLeaveTrigger = false,
  openOnTap = false,
  onTap,
  pickOnCommit = false,
  onPopoverWheel,
  holdMs = 180,
  onReset,
  onOpen,
  openSignal = 0,
  onTriggerWheel,
  triggerWheelWhileOpen = false,
  onOutsidePress,
  layerProps,
  portal = true,
}: HoldPopoverProps<T>) {
  const [mode, setMode] = useState<Mode>('closed');
  const [active, setActive] = useState<T | null>(null);
  const [side, setSide] = useState<PopoverSide>(preferredSide);
  const [anchor, setAnchor] = useState<Box | null>(null);
  const [panel, setPanel] = useState<PanelBox | null>(null);
  const modeRef = useRef<Mode>('closed');
  const holdTimer = useRef<number | undefined>(undefined);
  const peekTimer = useRef<number | undefined>(undefined);
  /** Whether this hold ever landed on a value: a release in a gap then is not a tap. */
  const didPick = useRef(false);
  /** The mode when the press began: a press on an open popover's trigger closes it. */
  const downMode = useRef<Mode>('closed');
  /** A right or middle press: opens at once, and picks only away from the trigger. */
  const secondary = useRef(false);
  const armed = useRef(false);
  /** Whether the press began on the trigger, not on the popover and slid back. */
  const pressedTrigger = useRef(false);
  const lastTapUp = useRef(0);
  const resetPress = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const dragZone = useRef<HTMLElement | null>(null);
  const dragPicks = useRef(false);
  /** What a discrete popover's press landed on: the one value its release may pick. */
  const pressValue = useRef<T | null>(null);
  /** Whether the side was asked again against the measured popover, once per opening. */
  const sized = useRef(false);
  const drag = useDragSelection();
  const open = mode !== 'closed';
  const setModeNow = (next: Mode) => {
    modeRef.current = next;
    setMode(next);
  };

  const measure = useCallback(() => {
    const el = popoverRef.current;
    if (!el || !portal) return;
    const r = el.getBoundingClientRect();
    const spine = el.querySelector<HTMLElement>(`[${POPOVER_SPINE_ATTR}]`);
    const spineTop = spine ? spine.getBoundingClientRect().top - r.top : undefined;
    setPanel((prev) =>
      prev && Math.abs(prev.w - r.width) < 1 && Math.abs(prev.h - r.height) < 1 && Math.abs((prev.spineTop ?? -1) - (spineTop ?? -1)) < 1
        ? prev
        : { w: r.width, h: r.height, ...(spineTop === undefined ? {} : { spineTop }) },
    );
    if (sized.current) return;
    sized.current = true;
    const trigger = triggerRef.current?.getBoundingClientRect();
    if (trigger) setSide(resolveSide(trigger, preferredSide, Math.max(NOMINAL_ROOM, isVerticalSide(preferredSide) ? r.height : r.width)));
  }, [preferredSide, portal]);

  useLayoutEffect(
    function measureWhileOpen() {
      if (!open) return undefined;
      const el = popoverRef.current;
      if (!el) return undefined;
      measure();
      // Contents change size for reasons no render sees: a webfont, an image.
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    },
    [open, measure],
  );
  // And after every render: a panel appearing inside is placed in the commit that added it,
  // where an observer would deliver a frame later, one painted flinch. An unchanged box renders nothing.
  useLayoutEffect(function measureEachRender() {
    if (open) measure();
  });

  const clearHold = () => {
    window.clearTimeout(holdTimer.current);
    holdTimer.current = undefined;
  };
  const clearPeek = () => {
    window.clearTimeout(peekTimer.current);
    peekTimer.current = undefined;
  };
  const close = useCallback(() => {
    window.clearTimeout(holdTimer.current);
    holdTimer.current = undefined;
    modeRef.current = 'closed';
    setMode('closed');
    setActive(null);
    // Measured again on the next opening, whose contents may differ.
    sized.current = false;
    setPanel(null);
  }, []);
  const openWith = (next: Mode) => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setSide(resolveSide(rect, preferredSide, NOMINAL_ROOM));
      setAnchor({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    }
    if (modeRef.current === 'closed') onOpen?.();
    setModeNow(next);
  };

  // A key toggled it. Only a change since the last render counts: the value this mounted with
  // is history, and a remounted toolbar must not open its menu.
  const openWithRef = useRef(openWith);
  useLayoutEffect(function keepLatestOpenWith() {
    openWithRef.current = openWith;
  });
  const seenSignal = useRef(openSignal);
  useEffect(
    function toggleOnSignal() {
      if (openSignal === seenSignal.current) return;
      seenSignal.current = openSignal;
      if (modeRef.current === 'closed') openWithRef.current('sticky');
      else close();
    },
    [openSignal, close],
  );

  const outside = useRef(onOutsidePress);
  useLayoutEffect(function keepLatestOutsidePress() {
    outside.current = onOutsidePress;
  });
  // An open popover closes on a press anywhere else, or Escape.
  useEffect(
    function dismissOnOutside() {
      if (mode !== 'sticky') return undefined;
      const onDown = (e: PointerEvent) => {
        const target = e.target instanceof Node ? e.target : null;
        if (target && (popoverRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
        outside.current?.(e);
        close();
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') close();
      };
      window.addEventListener('pointerdown', onDown, true);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('keydown', onKey);
      };
    },
    [mode, close],
  );

  // The trigger moves for reasons no event reports (a scroll, an ancestor's transform), so
  // its rect is read every frame the popover is up; a still one renders nothing.
  useEffect(
    function followTrigger() {
      if (mode === 'closed' || !portal) return undefined;
      let frame = 0;
      const follow = () => {
        frame = requestAnimationFrame(follow);
        const r = triggerRef.current?.getBoundingClientRect();
        if (!r) return;
        const next = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        setAnchor((prev) => (prev && sameBox(prev, next) ? prev : next));
      };
      follow();
      return () => cancelAnimationFrame(frame);
    },
    [mode, portal],
  );

  useEffect(function clearTimersOnUnmount() {
    return () => {
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(peekTimer.current);
    };
  }, []);

  const onWheel = (e: WheelEvent) => {
    if (!onTriggerWheel || e.deltaY === 0) return;
    if (triggerWheelWhileOpen && modeRef.current === 'closed') return;
    e.preventDefault();
    onTriggerWheel(e.deltaY > 0 ? -1 : 1);
    // A popover opened on purpose stays the user's; otherwise the wheel glimpses it.
    if (modeRef.current === 'closed') openWith('sticky');
    else if (peekTimer.current === undefined) return;
    window.clearTimeout(peekTimer.current);
    peekTimer.current = window.setTimeout(() => {
      peekTimer.current = undefined;
      close();
    }, WHEEL_PEEK_MS);
  };
  const bindTriggerWheel = useWheel(onTriggerWheel ? onWheel : undefined);
  const bindPopoverWheel = useWheel(
    onPopoverWheel
      ? (e) => {
          const el = popoverRef.current;
          if (!el) return;
          let held: HTMLElement | null = null;
          if (modeRef.current === 'gesture') held = pickZoneAt(el, e.clientX, e.clientY);
          else if (dragPicks.current) held = dragZone.current;
          onPopoverWheel(e, el, held);
        }
      : undefined,
  );
  const setTrigger = useCallback(
    (el: HTMLButtonElement | null) => {
      triggerRef.current = el;
      bindTriggerWheel(el);
    },
    [bindTriggerWheel],
  );
  const setPopover = useCallback(
    (el: HTMLDivElement | null) => {
      popoverRef.current = el;
      bindPopoverWheel(el);
    },
    [bindPopoverWheel],
  );

  const insideTrigger = (x: number, y: number) => {
    const r = triggerRef.current?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  /** A secondary press picks only once it has left the trigger, since choosing is the left
   *  button's; and any hold does with `armOnLeaveTrigger`. */
  const mayPick = (x: number, y: number) => {
    if (!armOnLeaveTrigger && !secondary.current) return true;
    if (!armed.current && !insideTrigger(x, y)) armed.current = true;
    return armed.current;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    pressedTrigger.current = true;
    clearPeek();
    if (onReset && e.button === 0 && Date.now() - lastTapUp.current <= DOUBLE_PRESS_MS) {
      clearHold();
      lastTapUp.current = 0;
      resetPress.current = true;
      close();
      onReset();
      return;
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic press has no pointer to capture; the hold still works.
    }
    drag.grab();
    didPick.current = false;
    armed.current = false;
    downMode.current = modeRef.current;
    if (e.button !== 0) {
      secondary.current = modeRef.current === 'closed';
      if (secondary.current) openWith('gesture');
      else close();
      return;
    }
    secondary.current = false;
    holdTimer.current = window.setTimeout(() => openWith('gesture'), holdMs);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (modeRef.current !== 'gesture' || !popoverRef.current || !slide || !mayPick(e.clientX, e.clientY)) return;
    const v = pickAt(e.clientX, e.clientY, popoverRef.current, true, null);
    setActive(v);
    if (v === null) return;
    didPick.current = true;
    if (!pickOnCommit) onPick(v);
  };
  const commitGesture = (e: ReactPointerEvent, stickyFallback: boolean) => {
    const v =
      slide && mayPick(e.clientX, e.clientY) && popoverRef.current ? pickAt(e.clientX, e.clientY, popoverRef.current, false, null) : null;
    // A pick that asked to stay open leaves the popover up.
    if (v !== null && onPick(v) === false) {
      setModeNow('sticky');
      return;
    }
    if (v !== null || didPick.current) {
      close();
    } else if (stickyFallback) {
      setModeNow('sticky');
    } else {
      onTap?.();
      close();
    }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    clearHold();
    drag.release();
    if (resetPress.current) {
      resetPress.current = false;
      return;
    }
    if (e.button !== 0) {
      if (secondary.current && modeRef.current === 'gesture') commitGesture(e, true);
      secondary.current = false;
      return;
    }
    if (modeRef.current === 'gesture') {
      commitGesture(e, openOnTap);
      return;
    }
    if (onReset) lastTapUp.current = Date.now();
    if (downMode.current !== 'closed' || !pressedTrigger.current) {
      close();
      return;
    }
    if (openOnTap) openWith('sticky');
    else onTap?.();
  };
  const onPointerCancel = () => {
    clearHold();
    drag.release();
    resetPress.current = false;
    secondary.current = false;
    if (modeRef.current === 'gesture') close();
  };
  // The menu event is the control's: neither the system's menu nor a surface's own answers a
  // click on a control, and a portalled popover still bubbles through React to the surface.
  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const stickyPick = (e: ReactPointerEvent, pressed: boolean) => {
    const el = popoverRef.current;
    if (modeRef.current !== 'sticky' || !el) return;
    if (!pressed) {
      if (hoverLights) setActive(pickAt(e.clientX, e.clientY, el, false, null));
      return;
    }
    if (!dragPicks.current) return;
    const v = pickAt(e.clientX, e.clientY, el, false, dragZone.current);
    if (!continuous) {
      // A menu's row lights while the press stays on it; nothing is picked until the release.
      setActive(Object.is(v, pressValue.current) ? v : null);
      return;
    }
    setActive(v);
    if (v !== null && !pickOnCommit) onPick(v);
  };
  const onPopoverPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    pressedTrigger.current = false;
    const el = popoverRef.current;
    const inert = !!el && overInert(el, e.clientX, e.clientY);
    const zoned = !!el?.querySelector(`[${PICK_ZONE_ATTR}]`);
    dragZone.current = el && zoned && !inert ? pickZoneAt(el, e.clientX, e.clientY) : null;
    dragPicks.current = !inert && (zoned ? dragZone.current !== null : true);
    if (!dragPicks.current) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Nothing to capture for a synthetic press.
    }
    drag.grab();
    if (continuous) {
      stickyPick(e, true);
      return;
    }
    pressValue.current = el ? pickAt(e.clientX, e.clientY, el, false, dragZone.current) : null;
    setActive(pressValue.current);
  };
  const endPopoverDrag = () => {
    dragZone.current = null;
    dragPicks.current = false;
    pressValue.current = null;
    drag.release();
  };
  const onPopoverPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const zone = dragZone.current;
    const picked = dragPicks.current;
    const pressed = pressValue.current;
    endPopoverDrag();
    if (modeRef.current !== 'sticky' || !picked || continuous) return;
    // A menu picks the item pressed on and released on. Released in a gap it closes; released
    // on another item it stays, since the slide said nothing anyone meant.
    const v = popoverRef.current ? pickAt(e.clientX, e.clientY, popoverRef.current, false, zone) : null;
    if (v === null) {
      close();
      return;
    }
    if (!Object.is(v, pressed)) {
      setActive(null);
      return;
    }
    if (onPick(v) === false) return;
    close();
  };

  const trigger = (
    <button
      ref={setTrigger}
      type="button"
      {...triggerProps}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-open={open || undefined}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      className={className}
      style={{ touchAction: 'none' }}
    >
      {children}
    </button>
  );

  const box =
    open && (anchor || !portal) ? (
      <div
        {...layerProps}
        ref={setPopover}
        data-side={side}
        onPointerDown={onPopoverPointerDown}
        onPointerMove={(e) => stickyPick(e, e.buttons > 0)}
        onPointerLeave={(e) => {
          if (modeRef.current === 'sticky' && hoverLights && e.buttons === 0) setActive(null);
        }}
        onPointerUp={onPopoverPointerUp}
        onPointerCancel={endPopoverDrag}
        onContextMenu={onContextMenu}
        className={popoverClassName}
        style={{
          ...(portal && anchor ? placementStyle(anchor, side, panel) : inlineStyle(side)),
          // Portalled, it is a sibling of the whole app and has to outrank everything.
          zIndex: portal ? 50 : 20,
          touchAction: 'none',
        }}
      >
        {renderPopover({ side, active })}
      </div>
    ) : null;
  let shown: ReactNode = box;
  if (box && portal) shown = typeof document === 'undefined' ? null : createPortal(box, document.body);

  return (
    <div className={wrapperClassName} data-open={open || undefined} style={{ position: 'relative', userSelect: 'none' }}>
      {shown}
      {renderTrigger ? renderTrigger(trigger, open) : trigger}
    </div>
  );
}
