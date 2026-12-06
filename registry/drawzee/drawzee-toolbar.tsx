'use client';

import { Tooltip } from '@base-ui/react/tooltip';
import type { ToolId } from 'drawzee';
import {
  DrawingToolbar,
  HoldPopover,
  nearestData,
  Size,
  type ToolbarRootProps,
  useChromeWords,
  useItemLabel,
  useItemLabels,
  useLayerProps,
  useToolSource,
  useToolStack,
} from 'drawzee/react/toolbar';
import { cellHintSide, type HistoryAction, type PopoverSide } from 'drawzee/toolbar';
import { createContext, Fragment, isValidElement, type ReactElement, type ReactNode, use } from 'react';
import { HISTORY_ICONS, ToolIcon } from '@/components/drawzee/drawzee-icons';
import { cn } from '@/lib/utils';

/**
 * One entry of a tool bar's group: a tool; several tools stacked behind one key, which wears
 * the one last in hand and offers the rest on a hold, a right-click or the wheel; undo, redo or
 * clear; or anything of the app's own, as an element.
 */
export type ToolEntry = ToolId | readonly ToolId[] | HistoryAction | ReactElement;

/** A bar's entries in groups, a separator between each two. */
export type ToolLayout = readonly (readonly ToolEntry[])[];

/** Every tool, the kinds of one thing stacked behind one key: a stack wears the first until
 *  another of it is picked. */
export const DEFAULT_TOOLS: ToolLayout = [
  [
    'none',
    'select',
    ['brush', 'pen', 'highlighter'],
    ['arrow', 'line'],
    // The Callout and the Stamp each stand behind the tool they are a kind of.
    ['ellipse', 'rect'],
    // What acts on the picture under it rather than drawing on it.
    ['mosaic', 'spotlight', 'magnifier', 'ruler'],
    ['text', 'callout'],
    'image',
    ['counter', 'stamp'],
    'comment',
    // The Eraser takes ink away in part, the Deleter whole.
    ['eraser', 'deleter'],
  ],
];

export const barClass =
  'bg-background text-foreground flex items-center gap-1 rounded-xl border p-1 shadow-md data-[orientation=vertical]:flex-col';
export const separatorClass =
  'bg-border mx-0.5 h-5 w-px shrink-0 data-[orientation=horizontal]:mx-0 data-[orientation=horizontal]:my-0.5 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-5';
export const buttonClass =
  "text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground focus-visible:ring-ring/50 inline-flex size-8 shrink-0 items-center justify-center rounded-md outline-none transition-colors select-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4";
const groupClass = 'flex items-center gap-0.5 in-data-[orientation=vertical]:flex-col';

/** A popover or menu's panel, scaling in from where it opened. */
export const popupClass =
  'bg-popover text-popover-foreground origin-(--transform-origin) rounded-xl border shadow-lg outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';
/** A menu's row. */
export const menuItemClass =
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4 [&_svg]:shrink-0';

/** The notch folded into a key's corner that says there is more behind it. */
export const moreMarkClass =
  'pointer-events-none absolute top-0 right-0 size-2.5 rounded-tr-[inherit] bg-current opacity-50 [clip-path:polygon(100%_0,100%_100%,0_0)]';

export type Side = 'top' | 'bottom' | 'left' | 'right';

/** A key's size: `md` takes a fingertip. */
export type KeySize = 'sm' | 'md';

const KEY: Record<KeySize, string> = {
  sm: buttonClass,
  md: cn(buttonClass, "size-11 rounded-lg [&_svg:not([class*='size-'])]:size-5"),
};
/** A stack's cell in its popover, as big as the key it came from. */
const CELL: Record<KeySize, string> = { sm: 'size-8 rounded-md', md: 'size-11 rounded-lg' };
const ICON: Record<KeySize, string> = { sm: 'size-4', md: 'size-5' };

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
            {shortcut ? <kbd className="font-sans text-inherit opacity-60">{shortcut}</kbd> : null}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

interface BarKeys {
  /** Where hints and popovers open: away from the edge the bar stands on. */
  side: Side;
  size: KeySize;
  /** The bar and its groups lay out nothing: see {@link ToolBarProps.flat}. */
  flat: boolean;
}

const BarContext = createContext<BarKeys>({ side: 'bottom', size: 'sm', flat: false });

/** The side the bar round a part opens its hints and popovers on, and its keys' size: for a
 *  key of the app's own to match the bar's. */
export function useToolBarKeys(): BarKeys & { className: string; iconClassName: string } {
  const keys = use(BarContext);
  return { ...keys, className: KEY[keys.size], iconClassName: ICON[keys.size] };
}

/** The side and size the keys under it take outside a {@link ToolBar}: a {@link StackKey} or a
 *  {@link ToolStack} laid in a strip of the app's own. */
export function ToolBarKeys({
  side = 'bottom',
  size = 'sm',
  flat = false,
  children,
}: {
  side?: Side;
  size?: KeySize;
  flat?: boolean;
  children: ReactNode;
}) {
  return <BarContext value={{ side, size, flat }}>{children}</BarContext>;
}

/** One tool, pressed while it is in hand. */
export function ToolKey({ tool }: { tool: ToolId }) {
  const { side, size } = use(BarContext);
  const { label, shortcut } = useItemLabel(tool);
  const { nextCounter } = useToolSource();
  return (
    <Hint label={label} shortcut={shortcut} side={side}>
      <DrawingToolbar.Tool tool={tool} className={KEY[size]}>
        <ToolIcon tool={tool} next={nextCounter} className={ICON[size]} />
      </DrawingToolbar.Tool>
    </Hint>
  );
}

/** Undo, redo or clear, disabled while there is nothing for it to do. */
export function HistoryKey({ action }: { action: HistoryAction }) {
  const { side, size } = use(BarContext);
  const { label, shortcut } = useItemLabel(action);
  const Icon = HISTORY_ICONS[action];
  return (
    <Hint label={label} shortcut={shortcut} side={side}>
      <DrawingToolbar.History action={action} className={KEY[size]}>
        <Icon className={ICON[size]} />
      </DrawingToolbar.History>
    </Hint>
  );
}

/** One of what a {@link StackKey} holds. */
export interface StackItem<T extends string> {
  id: T;
  icon: ReactNode;
  label: string;
  shortcut?: string;
  /** `false` for a cell that does something rather than being one of them, which the wheel
   *  passes over. */
  cycle?: boolean;
}

/** The first item nearest the key, whichever side the popover opens on. */
function nearestFirst<T>(items: readonly T[], side: PopoverSide): readonly T[] {
  return side === 'top' || side === 'left' ? [...items].reverse() : items;
}

/**
 * Several things behind one key, which wears one of them: a tap picks it, a hold opens the rest
 * and slides across them picking where it lets go, a right-click opens them until dismissed,
 * and the wheel steps through them without opening anything. The corner notch says there is
 * more behind it. {@link ToolStack} is one for tools; an app stacks anything of its own.
 */
export function StackKey<T extends string>({
  items,
  worn,
  pressed,
  onPick,
  detail,
  pickOnCommit,
}: {
  items: readonly StackItem<T>[];
  /** The one the key wears. */
  worn: T;
  /** One of them is on: a tool in hand. */
  pressed: boolean;
  onPick: (id: T) => void;
  /** A line under the worn one's name in the key's hint. */
  detail?: string;
  /** Light what a slide crosses, picking only where it lets go: for a stack whose pick turns
   *  something on, where crossing three would turn three on and off. */
  pickOnCommit?: boolean;
}) {
  const layer = useLayerProps();
  const { side, size } = use(BarContext);
  const shown = items.find((it) => it.id === worn) ?? items[0];
  if (shown === undefined) return null;
  return (
    <HoldPopover<T>
      aria-label={shown.label}
      pressed={pressed}
      side={side}
      pickOnCommit={pickOnCommit}
      className={cn(KEY[size], 'relative touch-none')}
      triggerProps={layer}
      layerProps={layer}
      renderTrigger={(trigger, open) => (
        <Hint label={shown.label} shortcut={shown.shortcut} detail={detail} side={side} suppressed={open}>
          {trigger}
        </Hint>
      )}
      onTap={() => onPick(shown.id)}
      onPick={onPick}
      onTriggerWheel={(dir) => {
        const members = items.filter((it) => it.cycle !== false);
        const at = Math.max(
          0,
          members.findIndex((it) => it.id === shown.id),
        );
        const next = members[(at + dir + members.length) % members.length];
        if (next !== undefined) onPick(next.id);
      }}
      pickAt={(x, y, el) => {
        const id = nearestData(el, 'stack', x, y);
        return items.find((it) => it.id === id)?.id ?? null;
      }}
      popoverClassName={cn(popupClass, 'flex touch-none gap-0.5 p-1 data-[side=bottom]:flex-col data-[side=top]:flex-col')}
      renderPopover={({ side: s, active }) => (
        <Tooltip.Provider>
          {nearestFirst(items, s).map((it) => (
            <Hint key={it.id} label={it.label} shortcut={it.shortcut} side={cellHintSide(s)} shown={active === it.id}>
              <div
                data-stack={it.id}
                className={cn(
                  CELL[size],
                  'flex items-center justify-center [&_svg]:pointer-events-none',
                  active === it.id || (active === null && it.id === shown.id)
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {it.icon}
              </div>
            </Hint>
          ))}
        </Tooltip.Provider>
      )}
    >
      <span className="pointer-events-none flex items-center justify-center">{shown.icon}</span>
      <span aria-hidden className={moreMarkClass} />
    </HoldPopover>
  );
}

/** Several tools behind one key, wearing the one in hand or last in hand. */
export function ToolStack({ tools }: { tools: readonly ToolId[] }) {
  const { size } = use(BarContext);
  const { worn, inHand, pick } = useToolStack(tools);
  const { nextCounter } = useToolSource();
  const labelOf = useItemLabels();
  const items = tools.map((tool) => ({
    id: tool,
    icon: <ToolIcon tool={tool} next={nextCounter} className={ICON[size]} />,
    ...labelOf(tool),
  }));
  return <StackKey items={items} worn={worn} pressed={inHand} onPick={pick} />;
}

/** A run of keys, between separators. */
export function ToolGroup({ className, children }: { className?: string; children: ReactNode }) {
  const { flat } = use(BarContext);
  return <DrawingToolbar.Group className={cn(flat ? 'contents' : groupClass, className)}>{children}</DrawingToolbar.Group>;
}

export function ToolSeparator({ className }: { className?: string }) {
  return <DrawingToolbar.Separator className={cn(separatorClass, className)} />;
}

const HISTORY: readonly string[] = ['undo', 'redo', 'clear'] satisfies HistoryAction[];

function isHistory(entry: string): entry is HistoryAction {
  return HISTORY.includes(entry);
}

function Entry({ entry }: { entry: ToolEntry }) {
  if (isValidElement(entry)) return entry;
  if (typeof entry === 'string') return isHistory(entry) ? <HistoryKey action={entry} /> : <ToolKey tool={entry} />;
  return <ToolStack tools={entry} />;
}

function entryKey(entry: ToolEntry, at: number): string {
  if (isValidElement(entry)) return entry.key ?? `at${at}`;
  return typeof entry === 'string' ? entry : entry.join();
}

/** A layout's groups, a separator between each two: what a {@link ToolBar} lays out from its
 *  `tools`, for a bar composed around them. */
export function ToolGroups({ layout }: { layout: ToolLayout }) {
  return layout.map((group, i) => (
    <Fragment key={group.map(entryKey).join('|')}>
      {i > 0 && <ToolSeparator />}
      <ToolGroup>
        {group.map((entry, at) => (
          <Fragment key={entryKey(entry, at)}>
            <Entry entry={entry} />
          </Fragment>
        ))}
      </ToolGroup>
    </Fragment>
  ));
}

export interface ToolBarProps extends ToolbarRootProps {
  /** What the bar offers, in groups: tools, stacks of them, history and the app's own
   *  elements. {@link DEFAULT_TOOLS} by default. Composed `children` take its place. */
  tools?: ToolLayout;
  /** Where hints and stacks open: away from the edge the bar stands on. */
  hintSide?: Side;
  size?: KeySize;
  /** Lay out nothing: the bar and its groups are `display: contents`, so its keys and
   *  separators are laid out by the element the bar is in, beside anything else there. For a
   *  container that folds its keys itself, as a grid wrapping them into rows does. */
  flat?: boolean;
}

/**
 * The tools, in groups. Laid out from `tools`, or composed of {@link ToolGroup},
 * {@link ToolKey}, {@link ToolStack}, {@link StackKey}, {@link HistoryKey},
 * {@link ToolSeparator}, {@link ToolGroups} and the app's own keys ({@link useToolBarKeys}).
 * `held` feeds it tools the app holds itself, in place of a provider's drawing.
 */
export function ToolBar({
  tools = DEFAULT_TOOLS,
  hintSide = 'bottom',
  size = 'sm',
  flat = false,
  className,
  children,
  ...props
}: ToolBarProps) {
  const layer = useLayerProps();
  const words = useChromeWords();
  return (
    <Tooltip.Provider>
      <ToolBarKeys side={hintSide} size={size} flat={flat}>
        <DrawingToolbar.Root {...layer} aria-label={words.toolBar} className={cn(flat ? 'contents' : barClass, className)} {...props}>
          {children ?? <ToolGroups layout={tools} />}
        </DrawingToolbar.Root>
      </ToolBarKeys>
    </Tooltip.Provider>
  );
}

export interface StyleBarProps extends ToolbarRootProps {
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
      <ToolBarKeys side={hintSide}>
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
          <ToolSeparator />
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
              <ToolSeparator />
              <ToolGroup>
                <HistoryKey action="undo" />
                <HistoryKey action="redo" />
                <HistoryKey action="clear" />
              </ToolGroup>
            </>
          )}
        </DrawingToolbar.Root>
      </ToolBarKeys>
    </Tooltip.Provider>
  );
}
