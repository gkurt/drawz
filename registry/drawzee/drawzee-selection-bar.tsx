'use client';

import { Popover } from '@base-ui/react/popover';
import { Slider } from '@base-ui/react/slider';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Tooltip } from '@base-ui/react/tooltip';
import { alphaOf, opaqueOf, type ParamState, type SelectionAction, withOpacity } from 'drawzee';
import type { Surface } from 'drawzee/dom';
import {
  SelectionBar,
  type SelectionBarRootProps,
  useActionLabel,
  useGroupLabel,
  useParam,
  useParamLayout,
  useSelectionBarSide,
} from 'drawzee/react/toolbar';
import type { ParamGroup } from 'drawzee/toolbar';
import { Ban } from 'lucide-react';
import type { ReactNode } from 'react';
import { ACTION_ICONS, GroupIcon } from '@/components/drawzee/drawzee-icons';
import { barClass, buttonClass, Hint, separatorClass } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';

const sliderClass = {
  control: 'flex h-6 w-full items-center',
  track: 'bg-muted relative h-1.5 w-full rounded-full',
  indicator: 'bg-primary rounded-full',
  thumb:
    'border-primary bg-background focus-visible:ring-ring/50 size-3.5 rounded-full border-2 shadow-sm outline-none focus-visible:ring-[3px]',
};
const chipClass =
  'text-muted-foreground hover:bg-accent hover:text-accent-foreground data-pressed:bg-primary data-pressed:text-primary-foreground focus-visible:ring-ring/50 h-7 rounded-md px-2 text-xs capitalize outline-none focus-visible:ring-[3px] disabled:opacity-40';

function ActionItem({ action }: { action: SelectionAction }) {
  const label = useActionLabel(action);
  const Icon = ACTION_ICONS[action];
  return (
    <Hint label={label} side="top">
      <SelectionBar.Action action={action} className={buttonClass}>
        <Icon />
      </SelectionBar.Action>
    </Hint>
  );
}

function Row({ label, mixed, children }: { label: string; mixed: boolean; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6rem_1fr] items-center gap-2 text-xs">
      <span className={cn('text-muted-foreground truncate', mixed && 'italic')}>{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** One of the selection's parameters, drawn by what it declares. */
export function ParamControl({ param }: { param: ParamState }) {
  const { label, set, decl, value, mixed, disabled } = useParam(param);
  const control = decl.control;
  switch (control.kind) {
    case 'color': {
      const hex = typeof value === 'string' ? value : '#000000';
      return (
        <Row label={label} mixed={mixed}>
          <input
            type="color"
            aria-label={label}
            disabled={disabled || value === null}
            value={opaqueOf(hex).slice(0, 7)}
            onChange={(e) => set(withOpacity(e.target.value, alphaOf(hex)))}
            className="size-6 shrink-0 cursor-pointer rounded-md border bg-transparent p-0 disabled:opacity-40 [&::-webkit-color-swatch]:rounded-[5px] [&::-webkit-color-swatch]:border-none [&::-webkit-color-swatch-wrapper]:p-0"
          />
          {control.alpha && (
            <Slider.Root
              aria-label={`${label} opacity`}
              className="w-full"
              min={0}
              max={1}
              step={0.05}
              disabled={disabled || value === null}
              value={alphaOf(hex)}
              onValueChange={(v) => set(withOpacity(hex, Array.isArray(v) ? (v[0] ?? 1) : v))}
            >
              <Slider.Control className={sliderClass.control}>
                <Slider.Track className={sliderClass.track}>
                  <Slider.Indicator className={sliderClass.indicator} />
                  <Slider.Thumb className={sliderClass.thumb} />
                </Slider.Track>
              </Slider.Control>
            </Slider.Root>
          )}
          {control.none === true && (
            <Toggle className={chipClass} pressed={value === null} disabled={disabled} onPressedChange={(on) => set(on ? null : '#000000')}>
              None
            </Toggle>
          )}
        </Row>
      );
    }
    case 'number':
      return (
        <Row label={label} mixed={mixed}>
          <Slider.Root
            aria-label={label}
            className="w-full"
            min={control.min}
            max={control.max}
            step={control.step}
            disabled={disabled}
            value={typeof value === 'number' ? value : control.min}
            onValueChange={(v) => set(Array.isArray(v) ? (v[0] ?? null) : v)}
          >
            <Slider.Control className={sliderClass.control}>
              <Slider.Track className={sliderClass.track}>
                <Slider.Indicator className={sliderClass.indicator} />
                <Slider.Thumb className={sliderClass.thumb} />
              </Slider.Track>
            </Slider.Control>
          </Slider.Root>
        </Row>
      );
    case 'choice':
      return (
        <Row label={label} mixed={mixed}>
          <ToggleGroup
            aria-label={label}
            className="bg-muted flex flex-wrap gap-0.5 rounded-lg p-0.5"
            disabled={disabled}
            value={mixed ? [] : [String(value)]}
            onValueChange={(v) => {
              const next = v[0];
              if (next !== undefined) set(next);
            }}
          >
            {control.options.map((o) => (
              <Toggle key={o} value={o} className={chipClass}>
                {o}
              </Toggle>
            ))}
          </ToggleGroup>
        </Row>
      );
    case 'toggle':
      break;
  }
  return (
    <Row label={label} mixed={mixed}>
      <Toggle
        aria-label={label}
        pressed={value === true}
        disabled={disabled}
        onPressedChange={(on) => set(on)}
        className="bg-input data-pressed:bg-primary focus-visible:ring-ring/50 relative h-5 w-9 shrink-0 rounded-full outline-none transition-colors focus-visible:ring-[3px] disabled:opacity-40"
      >
        <span className="bg-background absolute top-0.5 left-0.5 size-4 rounded-full shadow-sm transition-transform in-data-pressed:translate-x-4" />
      </Toggle>
    </Row>
  );
}

const popupClass =
  'bg-background text-foreground flex w-72 origin-(--transform-origin) flex-col gap-2 rounded-xl border p-3 shadow-md outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';

/** A bar button opening a popover of parameters, away from the selection. */
function ParamPopover({ label, face, children }: { label: string; face: ReactNode; children: ReactNode }) {
  const side = useSelectionBarSide() === 'above' ? 'top' : 'bottom';
  return (
    <Popover.Root>
      <Hint label={label} side={side === 'top' ? 'bottom' : 'top'}>
        <Popover.Trigger render={<SelectionBar.Button aria-label={label} className={buttonClass} />}>{face}</Popover.Trigger>
      </Hint>
      <Popover.Portal>
        {/* Takes the press that closes the popover, which would otherwise also draw on the canvas under it. */}
        <Popover.Backdrop className="fixed inset-0 z-50" />
        <Popover.Positioner side={side} sideOffset={8} className="z-50">
          <Popover.Popup className={popupClass}>
            <Popover.Title className="text-xs font-medium">{label}</Popover.Title>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** A primary parameter on the bar: a colour shows as its swatch, anything else by its group. */
function PrimaryParam({ param }: { param: ParamState }) {
  const { label, value, mixed, decl } = useParam(param);
  let face: ReactNode = <GroupIcon group={decl.group} />;
  if (decl.control.kind === 'color') {
    face =
      typeof value === 'string' ? (
        <span
          className={cn('size-4 rounded-full border border-black/10 dark:border-white/15', mixed && 'opacity-60')}
          style={{ backgroundColor: value }}
        />
      ) : (
        <Ban />
      );
  }
  return (
    <ParamPopover label={label} face={face}>
      <ParamControl param={param} />
    </ParamPopover>
  );
}

function GroupParams({ group }: { group: ParamGroup }) {
  const label = useGroupLabel(group.key);
  return (
    <ParamPopover label={label} face={<GroupIcon group={group.key} />}>
      {group.params.map((p) => (
        <ParamControl key={p.decl.key} param={p} />
      ))}
    </ParamPopover>
  );
}

export interface DrawzeeSelectionBarProps extends Omit<SelectionBarRootProps, 'surface'> {
  surface: Surface | null;
}

/** The selection's verbs, then what its shapes let the user change: the primary parameters
 *  as their own buttons, the rest a popover per group. Stands beside the selection inside the
 *  surface's positioned parent. */
export function DrawzeeSelectionBar({ className, ...props }: DrawzeeSelectionBarProps) {
  const { primary, groups } = useParamLayout();
  return (
    <Tooltip.Provider>
      <SelectionBar.Root aria-label="Selection" className={cn(barClass, 'z-20 max-w-[calc(100%-1rem)] flex-wrap', className)} {...props}>
        <SelectionBar.Group className="flex flex-wrap items-center gap-0.5">
          <SelectionBar.Actions>{(a) => <ActionItem key={a} action={a} />}</SelectionBar.Actions>
        </SelectionBar.Group>
        {primary.length + groups.length > 0 && (
          <>
            <SelectionBar.Separator className={separatorClass} />
            <SelectionBar.Group className="flex flex-wrap items-center gap-0.5">
              {primary.map((p) => (
                <PrimaryParam key={p.decl.key} param={p} />
              ))}
              {groups.map((g) => (
                <GroupParams key={g.key} group={g} />
              ))}
            </SelectionBar.Group>
          </>
        )}
      </SelectionBar.Root>
    </Tooltip.Provider>
  );
}
