'use client';

import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { Tooltip } from '@base-ui/react/tooltip';
import { alphaOf, type ParamState, type SelectionAction, tonesOf } from 'drawzee';
import type { Surface } from 'drawzee/dom';
import {
  hitData,
  HoldPopover,
  SelectionBar,
  type SelectionBarRootProps,
  useActionHint,
  useActionLayout,
  useChromeWords,
  useCloseOnSurfacePress,
  useGroupLabel,
  useLayerProps,
  useOptionLabels,
  usePalette,
  useParam,
  useParamLayout,
  useSelectionBarSide,
  useSelectionPopoverSide,
  useSwallowSurfacePress,
} from 'drawzee/react/toolbar';
import { cellHintSide, type ParamGroup, PRESSED_ACTIONS, soleChoice, storedPick, wornChoice } from 'drawzee/toolbar';
import { AlignStartVertical, Ellipsis } from 'lucide-react';
import { createContext, use, useState } from 'react';
import { colorPickerWidth, ColorWheelButton, type ControlSize } from '@/components/drawzee/drawzee-color-picker';
import { ChoiceRow, SwitchRow, ValueSlider } from '@/components/drawzee/drawzee-controls';
import { ACTION_ICONS, GroupIcon, OptionGlyph } from '@/components/drawzee/drawzee-icons';
import { barClass, buttonClass, Hint, separatorClass } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

/** A colour that may be taken away offers the clear swatch first. */
const CLEAR = '#00000000';
/** The colour picker's height with an opacity row, near enough to choose a side by: short of
 *  it, a side the picker does not fit is chosen and the popover then flips over the selection. */
const PICKER_H = 380;
/** A group popover's width, and each row's height in it. */
const GROUP_W = 280;
const ROW_H = 34;

const PICKER_SIZE = { w: colorPickerWidth(168, true) + 16, h: PICKER_H };

const popupClass =
  'bg-popover text-popover-foreground origin-(--transform-origin) rounded-xl border shadow-lg outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';

/** The bar's keys, by size: `md` takes a fingertip. */
const KEY: Record<ControlSize, string> = {
  sm: buttonClass,
  md: cn(buttonClass, "size-11 rounded-lg [&_svg:not([class*='size-'])]:size-5"),
};
/** A choice's cell in its popover, as big as the key it came from. */
const CELL: Record<ControlSize, string> = { sm: 'size-8 rounded-md', md: 'size-11 rounded-lg' };

const SizeContext = createContext<ControlSize>('sm');

/** The side hints open on: away from the selection, as the bar's popovers do. */
function useHintSide(): 'top' | 'bottom' {
  return useSelectionBarSide() === 'above' ? 'top' : 'bottom';
}

/** A primary colour on the bar, as a colour wheel button. A colour picked clear is stored as
 *  none, which has no colour to show: the picker keeps showing the clear colour it was handed,
 *  or the next pick on the ring would start from black. */
function ColorKey({
  param,
  presets,
  presetTones,
}: {
  param: ParamState;
  presets: readonly string[];
  presetTones: (base: string) => readonly string[];
}) {
  const size = use(SizeContext);
  const { label, set, value, mixed, decl } = useParam(param);
  const labels = useOptionLabels();
  const side = useSelectionPopoverSide(PICKER_SIZE);
  const hintSide = useHintSide();
  const swallow = useSwallowSurfacePress();
  const [picked, setPicked] = useState<string | null>(null);
  if (decl.control.kind !== 'color') return null;
  const control = decl.control;
  let none: string | null = null;
  if (control.none === true) none = picked !== null && alphaOf(picked) === 0 ? picked : CLEAR;
  return (
    <ColorWheelButton
      label={label}
      value={typeof value === 'string' ? value : none}
      alpha={control.alpha}
      presets={control.none === true ? [CLEAR, ...presets] : presets}
      presetTones={presetTones}
      side={side}
      size={size}
      className={KEY[size]}
      onOutsidePress={swallow}
      renderTrigger={(trigger, open) => (
        <Hint label={mixed ? `${label} · ${labels.mixed}` : label} side={hintSide} suppressed={open}>
          {trigger}
        </Hint>
      )}
      onPick={(c) => {
        setPicked(c);
        set(storedPick(control, c));
      }}
    />
  );
}

/**
 * A group that is one choice, standing on the bar as one button that wears what is chosen.
 * Tap opens its options; a hold slides across them and picks where it lets go; the wheel steps
 * through them without opening anything. A slide only lights the option under it until
 * release: crossing three stamps on the way to a fourth is not three changes to undo.
 */
function ChoiceKey({ param }: { param: ParamState }) {
  const layer = useLayerProps();
  const size = use(SizeContext);
  const { label, set, value: raw, mixed, decl } = useParam(param);
  const labels = useOptionLabels();
  const hintSide = useHintSide();
  const swallow = useSwallowSurfacePress();
  const options = decl.control.kind === 'choice' ? decl.control.options : [];
  const side = useSelectionPopoverSide({ w: options.length * 32 + 8, h: 40 });
  const value = !mixed && typeof raw === 'string' ? raw : null;
  const worn = value ?? options[0];
  if (worn === undefined) return null;
  return (
    <HoldPopover<string>
      aria-label={label}
      side={side}
      openOnTap
      pickOnCommit
      className={KEY[size]}
      onOutsidePress={swallow}
      layerProps={layer}
      renderTrigger={(trigger, open) => (
        <Hint label={`${label} · ${mixed ? labels.mixed : labels.option(decl.key, worn)}`} side={hintSide} suppressed={open}>
          {trigger}
        </Hint>
      )}
      onPick={(option) => set(option)}
      onTriggerWheel={(dir) => {
        const at = value === null ? -1 : options.indexOf(value);
        const next = options[Math.min(options.length - 1, Math.max(0, at + dir))];
        if (next !== undefined && next !== value) set(next);
      }}
      pickAt={(x, y, el) => hitData(el, 'choice', x, y)}
      popoverClassName={cn(popupClass, 'gap-0.5 p-1')}
      renderPopover={({ side: s, active }) => (
        <Tooltip.Provider>
          {options.map((option) => (
            <Hint key={option} label={labels.option(decl.key, option)} side={cellHintSide(s)} shown={active === option}>
              <div
                data-choice={option}
                className={cn(
                  CELL[size],
                  'flex items-center justify-center [&_svg]:pointer-events-none',
                  active === option || (active === null && option === value)
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground',
                )}
              >
                <OptionGlyph paramKey={decl.key} option={option} />
              </div>
            </Hint>
          ))}
        </Tooltip.Provider>
      )}
    >
      <span className={cn('pointer-events-none flex items-center justify-center', mixed && 'opacity-60')}>
        <OptionGlyph paramKey={decl.key} option={worn} />
      </span>
    </HoldPopover>
  );
}

/** One of a group's parameters, as a row of its popover. */
function ParamRow({ param }: { param: ParamState }) {
  const { label, set, decl, value, mixed, disabled } = useParam(param);
  const labels = useOptionLabels();
  const pickerSide = useSelectionPopoverSide(PICKER_SIZE);
  const swallow = useSwallowSurfacePress();
  const control = decl.control;
  switch (control.kind) {
    case 'number': {
      const n = typeof value === 'number' ? value : control.min;
      const percent = control.max <= 1 && control.step < 1;
      return (
        <ValueSlider
          label={label}
          value={n}
          min={control.min}
          max={control.max}
          step={control.step}
          disabled={disabled}
          format={(v) => {
            if (mixed && v === n) return labels.mixed;
            return percent ? `${Math.round(v * 100)}%` : String(v);
          }}
          onChange={(v) => set(v)}
        />
      );
    }
    case 'choice':
      return (
        <ChoiceRow
          label={label}
          paramKey={decl.key}
          options={control.options}
          value={!mixed && typeof value === 'string' ? value : null}
          optionLabel={labels.option}
          disabled={disabled}
          onPick={(v) => set(v)}
        />
      );
    case 'toggle':
      return <SwitchRow label={label} checked={value === true} disabled={disabled} onCheckedChange={(on) => set(on)} />;
    case 'color':
      break;
  }
  return (
    <ColorWheelButton
      row
      label={label}
      value={typeof value === 'string' ? value : null}
      alpha={control.alpha}
      side={pickerSide}
      onOutsidePress={swallow}
      renderTrigger={(trigger) => trigger}
      onPick={(c) => set(storedPick(control, c))}
    />
  );
}

/** A group's button, opening its parameters as rows. */
function GroupKey({ group }: { group: ParamGroup }) {
  const size = use(SizeContext);
  const [open, setOpen] = useState(false);
  useCloseOnSurfacePress(open, setOpen);
  const label = useGroupLabel(group.key);
  const labels = useOptionLabels();
  const hintSide = useHintSide();
  const side = useSelectionPopoverSide({ w: GROUP_W, h: group.params.length * ROW_H + 16 });
  const worn = wornChoice(group);
  const layer = useLayerProps();
  let hint = label;
  if (worn) hint = `${label} · ${worn.param.mixed ? labels.mixed : labels.option(worn.param.decl.key, worn.option)}`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Hint label={hint} side={hintSide} suppressed={open}>
        <Popover.Trigger render={<SelectionBar.Button aria-label={label} className={KEY[size]} />}>
          {worn ? (
            <span className={cn('pointer-events-none flex items-center justify-center', worn.param.mixed && 'opacity-60')}>
              <OptionGlyph paramKey={worn.param.decl.key} option={worn.option} />
            </span>
          ) : (
            <GroupIcon group={group.key} />
          )}
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Positioner {...layer} side={side} sideOffset={8} className="z-50">
          <Popover.Popup aria-label={label} className={cn(popupClass, 'flex w-max min-w-60 flex-col gap-1.5 p-2')}>
            {group.params.map((p) =>
              p.disabled === true ? (
                <div key={p.decl.key} inert aria-disabled className="opacity-50">
                  <ParamRow param={p} />
                </div>
              ) : (
                <ParamRow key={p.decl.key} param={p} />
              ),
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ActionItem({ action }: { action: SelectionAction }) {
  const size = use(SizeContext);
  const { label, shortcut } = useActionHint(action);
  const side = useHintSide();
  const Icon = ACTION_ICONS[action];
  const pressed = PRESSED_ACTIONS.includes(action);
  return (
    <Hint label={label} shortcut={shortcut} side={side}>
      <SelectionBar.Action
        action={action}
        aria-pressed={pressed || undefined}
        className={cn(
          KEY[size],
          pressed && 'bg-primary text-primary-foreground hover:bg-primary/90',
          action === 'delete' && 'hover:text-destructive',
        )}
      >
        <Icon />
      </SelectionBar.Action>
    </Hint>
  );
}

const itemClass =
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4 [&_svg]:shrink-0';

function MenuAction({ action }: { action: SelectionAction }) {
  const { label, shortcut } = useActionHint(action);
  const Icon = ACTION_ICONS[action];
  return (
    <SelectionBar.MenuAction action={action} className={itemClass}>
      <Icon />
      <span className="flex-1">{label}</span>
      {shortcut ? <kbd className="text-muted-foreground ml-4 font-sans text-xs">{shortcut}</kbd> : null}
    </SelectionBar.MenuAction>
  );
}

/** Everything on offer that does not stand on the bar, one menu of sections. */
function MoreMenu({ align, menu }: { align: readonly SelectionAction[]; menu: readonly (readonly SelectionAction[])[] }) {
  const size = use(SizeContext);
  const [open, setOpen] = useState(false);
  useCloseOnSurfacePress(open, setOpen);
  const side = useHintSide();
  const words = useChromeWords();
  const layer = useLayerProps();
  if (align.length === 0 && menu.length === 0) return null;
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Hint label={words.more} side={side} suppressed={open}>
        <Menu.Trigger render={<SelectionBar.Button aria-label={words.more} className={KEY[size]} />}>
          <Ellipsis />
        </Menu.Trigger>
      </Hint>
      <Menu.Portal>
        <Menu.Positioner {...layer} side={side} align="end" sideOffset={8} className="z-50">
          <Menu.Popup className={cn(popupClass, 'min-w-52 p-1')}>
            {align.length > 0 && (
              <Menu.SubmenuRoot>
                <Menu.SubmenuTrigger className={itemClass}>
                  <AlignStartVertical />
                  {words.align}
                </Menu.SubmenuTrigger>
                <Menu.Portal>
                  <Menu.Positioner {...layer} sideOffset={4} className="z-50">
                    <Menu.Popup className={cn(popupClass, 'min-w-52 p-1')}>
                      {align.map((a) => (
                        <MenuAction key={a} action={a} />
                      ))}
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.SubmenuRoot>
            )}
            {menu.map((section, i) => (
              <Menu.Group key={section.join()}>
                {(i > 0 || align.length > 0) && <Menu.Separator className="bg-border -mx-1 my-1 h-px" />}
                {section.map((a) => (
                  <MenuAction key={a} action={a} />
                ))}
              </Menu.Group>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface DrawzeeSelectionBarProps extends Omit<SelectionBarRootProps, 'surface'> {
  surface: Surface | null;
  /** The colours a colour button offers as presets; absent, the drawing's palette. */
  presets?: readonly string[];
  /** A preset's shades, darkest to lightest, which the wheel over it steps through. */
  presetTones?: (base: string) => readonly string[];
  /** `md` where a key has to take a fingertip. */
  size?: ControlSize;
}

/**
 * What the selection lets the user change, then what can be done to it. A primary colour stands
 * on the bar as a colour wheel; a group that is one choice as a button wearing it; any other
 * group as a button opening its rows. Then the actions that stand on the bar, and a menu of the
 * rest. The bar stands beside the selection, fixed in the viewport.
 */
export function DrawzeeSelectionBar({
  className,
  presets,
  presetTones = tonesOf,
  size = 'sm',
  gap = 14,
  margin = 8,
  ...props
}: DrawzeeSelectionBarProps) {
  const words = useChromeWords();
  const palette = usePalette();
  const { primary, groups } = useParamLayout();
  const { bar, align, menu } = useActionLayout();
  return (
    <SizeContext value={size}>
      <Tooltip.Provider>
        <SelectionBar.Root
          aria-label={words.selectionBar}
          gap={gap}
          margin={margin}
          className={cn(
            barClass,
            'z-40 gap-0.5 transition-[opacity,scale,translate] duration-200 ease-out data-[side=above]:origin-bottom data-[side=below]:origin-top motion-reduce:transition-none starting:scale-95 starting:opacity-0 data-[side=above]:starting:translate-y-1 data-[side=below]:starting:-translate-y-1',
            className,
          )}
          {...props}
        >
          {primary.map((p) => (
            <ColorKey
              key={p.decl.key}
              param={p}
              presets={p.decl.key === 'background' ? palette.backgrounds : (presets ?? palette.colors)}
              presetTones={presetTones}
            />
          ))}
          {groups.map((g) => {
            const only = soleChoice(g);
            return only ? <ChoiceKey key={g.key} param={only} /> : <GroupKey key={g.key} group={g} />;
          })}
          {bar.length + align.length + menu.length > 0 && primary.length + groups.length > 0 && (
            <SelectionBar.Separator className={separatorClass} />
          )}
          {bar.map((a) => (
            <ActionItem key={a} action={a} />
          ))}
          <MoreMenu align={align} menu={menu} />
        </SelectionBar.Root>
      </Tooltip.Provider>
    </SizeContext>
  );
}
