'use client';

import { Tooltip } from '@base-ui/react/tooltip';
import type { ToolId } from 'drawzee';
import { DrawingToolbar, Size, useChromeWords, useItemLabel, useLayerProps } from 'drawzee/react/toolbar';
import type { HistoryAction } from 'drawzee/toolbar';
import { type ComponentProps, Fragment, type ReactElement } from 'react';
import { HISTORY_ICONS, TOOL_ICONS } from '@/components/drawzee/drawzee-icons';
import { cn } from '@/lib/utils';

/** The tools a bar offers, in groups a separator divides. */
export type ToolGroups = readonly (readonly ToolId[])[];

export const DEFAULT_TOOLS: ToolGroups = [
  ['select'],
  ['pen', 'highlighter'],
  ['line', 'arrow', 'rect', 'ellipse'],
  ['text', 'counter'],
  ['mosaic', 'spotlight'],
  ['eraser'],
];

export const barClass =
  'bg-background text-foreground flex items-center gap-1 rounded-xl border p-1 shadow-md data-[orientation=vertical]:flex-col';
export const separatorClass =
  'bg-border mx-0.5 h-5 w-px shrink-0 data-[orientation=horizontal]:mx-0 data-[orientation=horizontal]:my-0.5 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-5';
export const buttonClass =
  "text-muted-foreground hover:bg-accent hover:text-accent-foreground data-pressed:bg-primary data-pressed:text-primary-foreground focus-visible:ring-ring/50 inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-none transition-colors select-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4";

/** A popover or menu's panel, scaling in from where it opened. */
export const popupClass =
  'bg-popover text-popover-foreground origin-(--transform-origin) rounded-xl border shadow-lg outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';
/** A menu's row. */
export const menuItemClass =
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4 [&_svg]:shrink-0';

export type Side = 'top' | 'bottom' | 'left' | 'right';

/** A control's name and shortcut, shown on hover and focus. `children` is the one element it
 *  describes. `suppressed` steps it aside for a popover coming out of the same control;
 *  `shown` holds it up, for the cell a slide is over. */
export function Hint({
  label,
  detail,
  shortcut,
  side = 'bottom',
  suppressed,
  shown,
  children,
}: {
  label: string;
  /** A line under the name, for what the name alone does not say. */
  detail?: string;
  shortcut?: string;
  side?: Side;
  suppressed?: boolean;
  shown?: boolean;
  children: ReactElement;
}) {
  const layer = useLayerProps();
  return (
    <Tooltip.Root disabled={suppressed} {...(shown === undefined ? {} : { open: shown })}>
      <Tooltip.Trigger render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner {...layer} side={side} sideOffset={8} className="z-50">
          <Tooltip.Popup className="bg-foreground text-background flex origin-(--transform-origin) items-center gap-2 rounded-md px-2.5 py-1 text-xs transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-instant:transition-none data-starting-style:scale-95 data-starting-style:opacity-0">
            {detail ? (
              <span className="flex max-w-56 flex-col">
                {label}
                <span className="opacity-70">{detail}</span>
              </span>
            ) : (
              label
            )}
            {shortcut ? <kbd className="font-sans opacity-60">{shortcut}</kbd> : null}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function ToolItem({ tool, side }: { tool: ToolId; side: Side }) {
  const { label, shortcut } = useItemLabel(tool);
  const Icon = TOOL_ICONS[tool];
  return (
    <Hint label={label} shortcut={shortcut} side={side}>
      <DrawingToolbar.Tool tool={tool} className={buttonClass}>
        <Icon />
      </DrawingToolbar.Tool>
    </Hint>
  );
}

export interface ToolBarProps extends ComponentProps<typeof DrawingToolbar.Root> {
  tools?: ToolGroups;
  /** Where hints open: away from the edge the bar stands on. */
  hintSide?: Side;
}

/** The tools, grouped. */
export function ToolBar({ tools = DEFAULT_TOOLS, hintSide = 'bottom', className, ...props }: ToolBarProps) {
  const layer = useLayerProps();
  const words = useChromeWords();
  return (
    <Tooltip.Provider>
      <DrawingToolbar.Root {...layer} aria-label={words.toolBar} className={cn(barClass, className)} {...props}>
        {tools.map((group, i) => (
          <Fragment key={group.join()}>
            {i > 0 && <DrawingToolbar.Separator className={separatorClass} />}
            <DrawingToolbar.Group className="flex items-center gap-0.5 in-data-[orientation=vertical]:flex-col">
              {group.map((tool) => (
                <ToolItem key={tool} tool={tool} side={hintSide} />
              ))}
            </DrawingToolbar.Group>
          </Fragment>
        ))}
      </DrawingToolbar.Root>
    </Tooltip.Provider>
  );
}

function HistoryItem({ action, side }: { action: HistoryAction; side: Side }) {
  const { label, shortcut } = useItemLabel(action);
  const Icon = HISTORY_ICONS[action];
  return (
    <Hint label={label} shortcut={shortcut} side={side}>
      <DrawingToolbar.History action={action} className={buttonClass}>
        <Icon />
      </DrawingToolbar.History>
    </Hint>
  );
}

export interface StyleBarProps extends ComponentProps<typeof DrawingToolbar.Root> {
  hintSide?: Side;
  /** Leave out the undo, redo and clear buttons. */
  noHistory?: boolean;
}

/** The colour and size of the selection, or of the next mark, and the history. */
export function StyleBar({ hintSide = 'top', noHistory, className, ...props }: StyleBarProps) {
  const layer = useLayerProps();
  const words = useChromeWords();
  return (
    <Tooltip.Provider>
      <DrawingToolbar.Root {...layer} aria-label={words.styleBar} className={cn(barClass, 'gap-2 px-2', className)} {...props}>
        <DrawingToolbar.Swatches className="flex items-center gap-1 data-mixed:opacity-70">
          {(color) => (
            <DrawingToolbar.Swatch
              key={color}
              color={color}
              className="ring-offset-background data-pressed:ring-ring size-6 shrink-0 rounded-full border border-black/10 bg-(--swatch) outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-offset-2 data-pressed:ring-2 data-pressed:ring-offset-2 dark:border-white/15"
            />
          )}
        </DrawingToolbar.Swatches>
        <DrawingToolbar.Separator className={separatorClass} />
        <Size.Root className="w-28 shrink-0 data-mixed:opacity-70">
          <Size.Control className="flex h-8 items-center">
            <Size.Track className="bg-muted relative h-1.5 w-full rounded-full">
              <Size.Indicator className="bg-primary rounded-full" />
              <Size.Thumb className="border-primary bg-background focus-visible:ring-ring/50 size-4 rounded-full border-2 shadow-sm outline-none focus-visible:ring-[3px]" />
            </Size.Track>
          </Size.Control>
        </Size.Root>
        {!noHistory && (
          <>
            <DrawingToolbar.Separator className={separatorClass} />
            <DrawingToolbar.Group className="flex items-center gap-0.5">
              <HistoryItem action="undo" side={hintSide} />
              <HistoryItem action="redo" side={hintSide} />
              <HistoryItem action="clear" side={hintSide} />
            </DrawingToolbar.Group>
          </>
        )}
      </DrawingToolbar.Root>
    </Tooltip.Provider>
  );
}
