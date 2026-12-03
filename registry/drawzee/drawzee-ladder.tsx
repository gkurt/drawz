'use client';

import type { Surface } from 'drawzee/dom';
import { type AttachLadder, type AttachLadderOptions, useAttachLadder, useChromeWords, useLook } from 'drawzee/react/toolbar';
import { contrastOn, type LadderBox, ladderWindow, peekStrength, type RungIcon, rungIcon, rungsSwiped } from 'drawzee/toolbar';
import { AppWindow, type LucideIcon, Monitor, RectangleHorizontal, Spline, SquareDashed, Type } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '@/lib/utils';

const RUNG_ICONS: Record<RungIcon, LucideIcon> = {
  screen: Monitor,
  window: AppWindow,
  text: Type,
  button: RectangleHorizontal,
  element: SquareDashed,
  mark: Spline,
};

/** A box moves between rungs rather than cutting: the movement is what explains a step. */
const MOVES = 'transition-[left,top,width,height] duration-150 ease-out motion-reduce:transition-none';

export interface LadderPanelProps {
  /** The ladder to draw, as `useAttachLadder` follows it; nothing while there is none. */
  ladder: AttachLadder | null;
  /** Room the page's own bars take from the canvas's left edge and corners, in px. */
  inset?: { top?: number; bottom?: number; left?: number };
  className?: string;
}

export interface DrawzeeLadderProps extends Omit<LadderPanelProps, 'ladder'> {
  surface: Surface | null;
  /** How the ladder is followed: `rungs` re-measures each rung's box, for things that move. */
  options?: AttachLadderOptions;
}

/** {@link LadderPanel} over the ladder `surface` is walking. Follow the ladder yourself and
 *  hand it to `LadderPanel` where something else reads it too, such as a grid scoped to it. */
export function DrawzeeLadder({ surface, options, ...props }: DrawzeeLadderProps) {
  return <LadderPanel ladder={useAttachLadder(surface, options)} {...props} />;
}

/**
 * What the shape being placed will belong to, over the canvas: an outline on the rung in
 * effect, the writing a stroke joins underlined, and a panel naming the rung with its
 * neighbours faded either side. The panel is swiped to step the ladder, the way a hand with a
 * stylus and no wheel can; it keeps to the bottom-left corner unless the pointer is in its way.
 * None of it is part of the picture, and only the panel takes a press.
 */
export function LadderPanel({ ladder, inset, className }: LadderPanelProps) {
  const words = useChromeWords();
  const { accent } = useLook();
  /** The swipe in hand: one finger at a time, where it started and the rungs it has spent, so a
   *  slow drag does not round away and dragging back gives the rungs back. */
  const swipe = useRef<{ id: number; from: number; taken: number } | null>(null);
  if (!ladder) return null;
  const { state, marks, corner } = ladder;
  const current = state.rungs[state.index];
  const from = state.startRung && state.startRung.name !== current?.name ? state.startRung.name : null;
  const edge = 16;

  return (
    <div className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}>
      {marks.start && <Outline box={marks.start} className="border border-dashed opacity-50" color={accent} />}
      {marks.outline && (
        <Outline
          box={marks.outline}
          // Never a wash over the target: tinting it says something about it. Solid while
          // inking, dashed while it is only an offer or a selection.
          className={cn('border-2', state.phase !== 'drawing' && 'border-dashed', state.phase === 'hover' && 'opacity-70')}
          color={accent}
        />
      )}
      {marks.underline && (
        <div
          aria-hidden
          className="absolute h-0.5 rounded-full transition-[left,top,width] duration-150 ease-out motion-reduce:transition-none"
          style={{
            left: marks.underline.x,
            top: marks.underline.y,
            width: marks.underline.w,
            background: accent,
            opacity: state.phase === 'hover' ? 0.7 : 1,
          }}
        />
      )}
      {state.shown && state.panel && (
        <div
          role="group"
          aria-label={words.ladder}
          className="bg-popover/90 text-popover-foreground pointer-events-auto absolute flex w-56 cursor-grab touch-none flex-col gap-0.5 rounded-xl border p-1.5 text-xs font-medium shadow-lg backdrop-blur-sm select-none active:cursor-grabbing"
          style={{
            left: (inset?.left ?? 0) + edge,
            ...(corner === 'top' ? { top: (inset?.top ?? 0) + edge } : { bottom: (inset?.bottom ?? 0) + edge }),
          }}
          onPointerDown={(e) => {
            // A swipe meant for the ladder must never leave a mark, and stays the panel's once
            // the finger slides off it, as it will on a long walk.
            e.preventDefault();
            e.stopPropagation();
            if (swipe.current) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            swipe.current = { id: e.pointerId, from: e.clientY, taken: 0 };
            ladder.hold();
          }}
          onPointerMove={(e) => {
            const held = swipe.current;
            if (held?.id !== e.pointerId) return;
            ladder.hold();
            const want = rungsSwiped(held.from, e.clientY);
            if (want === held.taken) return;
            const delta = want - held.taken;
            held.taken = want;
            ladder.step(delta);
          }}
          onPointerUp={(e) => {
            if (swipe.current?.id === e.pointerId) swipe.current = null;
          }}
          onPointerCancel={(e) => {
            if (swipe.current?.id === e.pointerId) swipe.current = null;
          }}
        >
          {from && <div className="truncate px-2 pt-1 pb-0.5 text-[11px] opacity-60">{words.ladderFrom(from)}</div>}
          {ladderWindow(state.rungs, state.index).map(({ rung, offset }) => {
            if (!rung) {
              // Past an end: a blank row keeps the height and the current rung in the middle.
              return (
                <div key={`blank:${offset}`} aria-hidden className="px-2 py-1">
                  &nbsp;
                </div>
              );
            }
            const Icon = RUNG_ICONS[rungIcon(rung)];
            // Not a button: the panel is swiped, and a row that looked pressable but only
            // sometimes answered would be worse.
            return (
              <div
                key={`${rung.target?.id ?? 'source'}:${offset}`}
                aria-current={offset === 0 ? 'true' : undefined}
                className="flex items-center gap-2 truncate rounded-md px-2 py-1 transition-opacity duration-150 motion-reduce:transition-none"
                style={{
                  opacity: peekStrength(offset),
                  background: offset === 0 ? accent : undefined,
                  color: offset === 0 ? contrastOn(accent) : undefined,
                }}
              >
                <Icon aria-hidden className="size-3.5 shrink-0 opacity-90" />
                <span className="truncate">{rung.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Outline({ box, className, color }: { box: LadderBox; className: string; color: string }) {
  return (
    <div
      aria-hidden
      className={cn('absolute rounded', MOVES, className)}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, borderColor: color }}
    />
  );
}
