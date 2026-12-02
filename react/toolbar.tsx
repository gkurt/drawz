/**
 * `drawzee/react/toolbar`: a drawing's chrome with no look of its own, on Base UI. Every part
 * forwards Base UI's props (`className`, `render`, ...) and says its state in data attributes
 * (`data-pressed`, `data-disabled`, `data-mixed`, `data-side`), so a page styles it as it
 * likes. Words come from {@link ToolbarProvider}'s `labels`, English otherwise.
 */
import { Slider } from '@base-ui/react/slider';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { Toolbar } from '@base-ui/react/toolbar';
import {
  type ComponentProps,
  createContext,
  type CSSProperties,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Surface } from '#dom/index.ts';
import { alphaOf, opaqueOf, type ParamState, type ParamValue, type SelectionAction, type ToolId, withOpacity } from '#src/index.ts';
import {
  ACTION_LABELS,
  actionOf,
  type BarPlacement,
  type DrawingSource,
  groupLabel,
  HISTORY_LABELS,
  type HistoryAction,
  layoutParams,
  paramLabel,
  type ParamLayout,
  type PlaceOptions,
  placeSelectionBar,
  shortcutOf,
  showsColor,
  TOOL_LABELS,
  ToolbarModel,
  type ToolbarState,
} from '#toolbar/index.ts';

/** An app's own words for the chrome, and how it spells a shortcut. */
export interface ToolbarLabels {
  tools?: Partial<Record<ToolId, string>>;
  actions?: Partial<Record<SelectionAction, string>>;
  history?: Partial<Record<HistoryAction, string>>;
  size?: string;
  color?: string;
  /** A parameter's name; absent, its declared label or its key spelled out. */
  param?: (param: ParamState) => string;
  /** A parameter group's name, for the control that opens it. */
  group?: (key: string) => string;
  /** The shortcut shown for a tool or a history button, `''` for none; absent, the default
   *  bindings as this platform spells them. */
  shortcut?: (item: ToolId | HistoryAction) => string;
}

interface Chrome {
  model: ToolbarModel;
  labels: ToolbarLabels;
}

const ChromeContext = createContext<Chrome | null>(null);

function useChrome(): Chrome {
  const chrome = use(ChromeContext);
  if (!chrome) throw new Error('drawzee/react/toolbar: render this inside a <ToolbarProvider>.');
  return chrome;
}

/** One toolbar model per drawing, for the component's life. */
export function useToolbarModel(drawing: DrawingSource): ToolbarModel {
  return useMemo(() => new ToolbarModel(drawing), [drawing]);
}

/** The toolbar's state, read again when it changes. Inside a {@link ToolbarProvider}, or of
 *  the model given. */
export function useToolbarState(model?: ToolbarModel): ToolbarState {
  const chrome = use(ChromeContext);
  const m = model ?? chrome?.model;
  if (!m) throw new Error('drawzee/react/toolbar: pass a model or render inside a <ToolbarProvider>.');
  return useSyncExternalStore(
    useCallback((listener) => m.subscribe(listener), [m]),
    () => m.state,
  );
}

/** The provider's model, for a part of the page's own. */
export function useToolbar(): ToolbarModel {
  return useChrome().model;
}

/** The words for a tool or a history button: its name and its shortcut. */
export function useItemLabel(item: ToolId | HistoryAction): { label: string; shortcut: string } {
  const { labels } = useChrome();
  const history = item === 'undo' || item === 'redo' || item === 'clear';
  const label = history ? (labels.history?.[item] ?? HISTORY_LABELS[item]) : (labels.tools?.[item] ?? TOOL_LABELS[item]);
  const shortcut = labels.shortcut ? labels.shortcut(item) : shortcutOf(actionOf(item));
  return { label, shortcut };
}

export function useActionLabel(action: SelectionAction): string {
  return useChrome().labels.actions?.[action] ?? ACTION_LABELS[action];
}

export interface ToolbarProviderProps {
  drawing: DrawingSource;
  labels?: ToolbarLabels;
  children: ReactNode;
}

/** Gives every part under it the drawing's toolbar model, and the app's words. */
export function ToolbarProvider({ drawing, labels, children }: ToolbarProviderProps) {
  const model = useToolbarModel(drawing);
  const chrome = useMemo(() => ({ model, labels: labels ?? {} }), [model, labels]);
  return <ChromeContext value={chrome}>{children}</ChromeContext>;
}

type ButtonProps = Omit<ComponentProps<typeof Toolbar.Button>, 'value'>;

export interface ToolButtonProps extends ButtonProps {
  tool: ToolId;
}

/** A tool, pressed while it is in hand. Its children are the face, its name absent. */
function ToolButton({ tool, children, ...props }: ToolButtonProps) {
  const { model } = useChrome();
  const state = useToolbarState();
  const { label, shortcut } = useItemLabel(tool);
  const pressed = state.tool === tool && state.pointer === null;
  return (
    <Toolbar.Button
      aria-label={label}
      data-tool={tool}
      data-shortcut={shortcut || undefined}
      {...props}
      render={<Toggle pressed={pressed} onPressedChange={() => model.setTool(tool)} />}
    >
      {children ?? label}
    </Toolbar.Button>
  );
}

export interface HistoryButtonProps extends ButtonProps {
  action: HistoryAction;
}

/** Undo, redo or clear, disabled while there is nothing for it to do. */
function HistoryButton({ action, children, ...props }: HistoryButtonProps) {
  const { model } = useChrome();
  const state = useToolbarState();
  const { label, shortcut } = useItemLabel(action);
  const idle = action === 'undo' ? !state.canUndo : action === 'redo' ? !state.canRedo : state.empty;
  return (
    <Toolbar.Button
      aria-label={label}
      data-action={action}
      data-shortcut={shortcut || undefined}
      disabled={idle}
      onClick={() => model[action]()}
      {...props}
    >
      {children ?? label}
    </Toolbar.Button>
  );
}

export interface SwatchProps extends Omit<ButtonProps, 'style'> {
  color: string;
  style?: CSSProperties;
}

/** One colour of the palette, pressed while it is the colour shown. `--swatch` carries the
 *  colour for a style to paint with. */
function Swatch({ color, style, ...props }: SwatchProps) {
  const { model } = useChrome();
  const state = useToolbarState();
  const pressed = !state.colorMixed && showsColor(color, state.color);
  return (
    <Toolbar.Button
      aria-label={color}
      data-color={color}
      style={{ '--swatch': color, ...style } as CSSProperties}
      {...props}
      render={<Toggle pressed={pressed} onPressedChange={() => model.setColor(color)} />}
    />
  );
}

export interface SwatchesProps extends Omit<ComponentProps<typeof Toolbar.Group>, 'children'> {
  /** Draws each colour; absent, a bare {@link Swatch}. */
  children?: (color: string, index: number) => ReactNode;
}

/** The palette's colours for what the colour control edits now. */
function Swatches({ children, ...props }: SwatchesProps) {
  const { labels } = useChrome();
  const state = useToolbarState();
  return (
    <Toolbar.Group aria-label={labels.color ?? 'Colour'} data-mixed={state.colorMixed || undefined} {...props}>
      {state.swatches.map((c, i) => (children ? children(c, i) : <Swatch key={c} color={c} />))}
    </Toolbar.Group>
  );
}

/** The size, the selection's while something is held. Compose `Slider` parts inside. */
function SizeRoot(props: Omit<ComponentProps<typeof Slider.Root>, 'value' | 'onValueChange' | 'min' | 'max'>) {
  const { model, labels } = useChrome();
  const state = useToolbarState();
  return (
    <Slider.Root
      aria-label={labels.size ?? 'Size'}
      data-mixed={state.sizeMixed || undefined}
      min={state.sizeRange.min}
      max={state.sizeRange.max}
      step={1}
      value={state.size}
      onValueChange={(v) => model.setSize(Array.isArray(v) ? (v[0] ?? state.size) : v)}
      {...props}
    />
  );
}

/** The size as a slider: {@link SizeRoot} bound, and Base UI's parts to lay inside it. */
export const Size = {
  Root: SizeRoot,
  Control: Slider.Control,
  Track: Slider.Track,
  Indicator: Slider.Indicator,
  Thumb: Slider.Thumb,
  Value: Slider.Value,
};

/** The tools, history and palette, as parts of Base UI's toolbar. */
export const DrawingToolbar = {
  Root: Toolbar.Root,
  Group: Toolbar.Group,
  Separator: Toolbar.Separator,
  Button: Toolbar.Button,
  Tool: ToolButton,
  History: HistoryButton,
  Swatches,
  Swatch,
};

function useSelectionPlace(
  surface: Surface | null,
  measured: { width: number; height: number },
  options: PlaceOptions,
): BarPlacement | null {
  const { model } = useChrome();
  // The same object until the answer changes, as `useSyncExternalStore` asks.
  const kept = useRef<{ key: string; at: BarPlacement | null }>({ key: '', at: null });
  return useSyncExternalStore(
    useCallback((listener) => model.subscribeChanges(listener), [model]),
    () => {
      const place = surface ? model.controller.selectionBarPlace(surface.viewport) : null;
      const at =
        surface && place
          ? placeSelectionBar(place, measured, { width: surface.element.clientWidth, height: surface.element.clientHeight }, options)
          : null;
      const key = JSON.stringify(at);
      if (key !== kept.current.key) kept.current = { key, at };
      return kept.current.at;
    },
  );
}

export interface SelectionBarRootProps extends Omit<ComponentProps<typeof Toolbar.Root>, 'style'>, PlaceOptions {
  style?: CSSProperties;
  /** The surface the selection is on; the bar is placed in its box, so give it the same
   *  positioned parent. */
  surface: Surface | null;
}

const SideContext = createContext<'above' | 'below'>('below');
const SurfaceContext = createContext<Surface | null>(null);

/** Which side of the selection its bar stands on, for a popover to open away from it. */
export function useSelectionBarSide(): 'above' | 'below' {
  return use(SideContext);
}

/** While `open`, a press on the selection bar's drawing only calls `setOpen(false)`, so
 *  dismissing a popover of the bar does not also draw or drop the selection. Presses elsewhere
 *  on the page go on as they would. `setOpen` should be stable, as a state setter is. */
export function useCloseOnSurfacePress(open: boolean, setOpen: (open: boolean) => void): void {
  const surface = use(SurfaceContext);
  const element = open ? (surface?.element ?? null) : null;
  // A window listener in capture, the only place that runs before the surface's own.
  useEffect(
    function swallowSurfacePress() {
      if (!element) return undefined;
      const onDown = (e: PointerEvent) => {
        if (e.target !== element) return;
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
      };
      window.addEventListener('pointerdown', onDown, true);
      return () => window.removeEventListener('pointerdown', onDown, true);
    },
    [element, setOpen],
  );
}

/** A toolbar beside the selection, there only while something is held. */
function SelectionBarRoot({ surface, gap, inset, style, ...props }: SelectionBarRootProps) {
  const state = useToolbarState();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  // Its size decides which side has room, and changes with what is held.
  const measure = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el) return;
    observer.current = new ResizeObserver(() => setSize({ width: el.offsetWidth, height: el.offsetHeight }));
    observer.current.observe(el);
  }, []);
  const at = useSelectionPlace(surface, size, { gap, inset });
  if (!at || state.actions.length === 0) return null;
  return (
    <SurfaceContext value={surface}>
      <SideContext value={at.side}>
        <Toolbar.Root ref={measure} data-side={at.side} style={{ position: 'absolute', left: at.left, top: at.top, ...style }} {...props} />
      </SideContext>
    </SurfaceContext>
  );
}

export interface ActionButtonProps extends ButtonProps {
  action: SelectionAction;
}

function ActionButton({ action, children, ...props }: ActionButtonProps) {
  const { model } = useChrome();
  const label = useActionLabel(action);
  return (
    <Toolbar.Button aria-label={label} data-action={action} onClick={() => model.act(action)} {...props}>
      {children ?? label}
    </Toolbar.Button>
  );
}

/** What can be done to the selection now, each drawn by `children` or as a bare button. */
function Actions({ children }: { children?: (action: SelectionAction) => ReactNode }) {
  const state = useToolbarState();
  return <>{state.actions.map((a) => (children ? children(a) : <ActionButton key={a} action={a} />))}</>;
}

/** What the selection lets the user change, each drawn by `children` or by {@link Param}. */
function Params({ children }: { children?: (param: ParamState) => ReactNode }) {
  const state = useToolbarState();
  return <>{state.params.map((p) => (children ? children(p) : <Param key={p.decl.key} param={p} />))}</>;
}

/** The selection's toolbar: placed beside it, with its verbs and its parameters. `Button`
 *  is a bare toolbar button, to open a parameter group's popover. */
export const SelectionBar = {
  Root: SelectionBarRoot,
  Group: Toolbar.Group,
  Separator: Toolbar.Separator,
  Button: Toolbar.Button,
  Action: ActionButton,
  Actions,
  Params,
};

/** The selection's parameters as they ask to be laid out: the primary ones on their own,
 *  the rest by group. */
export function useParamLayout(): ParamLayout {
  const { params } = useToolbarState();
  return useMemo(() => layoutParams(params), [params]);
}

export function useGroupLabel(key: string): string {
  const { labels } = useChrome();
  return labels.group ? labels.group(key) : groupLabel(key);
}

/** A parameter with its name and its setter, for a page drawing its own control. */
export function useParam(param: ParamState): ParamState & { label: string; set: (value: ParamValue) => void } {
  const { model, labels } = useChrome();
  return {
    ...param,
    label: labels.param ? labels.param(param) : paramLabel(param.decl),
    set: (value) => model.setParam(param.decl.key, value),
  };
}

export interface ParamProps {
  param: ParamState;
  className?: string;
}

/** A parameter's own control, unstyled: a colour well, a slider, a set of choices or a
 *  switch. Each part says `data-param` and `data-kind`; draw one differently by switching on
 *  `param.decl.control.kind` before it. */
export function Param({ param, className }: ParamProps) {
  const { label, set, decl, value, mixed, disabled } = useParam(param);
  const common = {
    className,
    'data-param': decl.key,
    'data-kind': decl.control.kind,
    'data-mixed': mixed || undefined,
    'data-disabled': disabled || undefined,
  };
  const control = decl.control;
  switch (control.kind) {
    case 'color': {
      const hex = typeof value === 'string' ? value : '#000000';
      return (
        <label {...common}>
          <span>{label}</span>
          <input
            type="color"
            disabled={disabled}
            value={opaqueOf(hex).slice(0, 7)}
            onChange={(e) => set(withOpacity(e.target.value, alphaOf(hex)))}
          />
          {control.alpha && (
            <Slider.Root
              aria-label={`${label} opacity`}
              data-part="opacity"
              min={0}
              max={1}
              step={0.05}
              disabled={disabled}
              value={alphaOf(hex)}
              onValueChange={(v) => set(withOpacity(hex, Array.isArray(v) ? (v[0] ?? 1) : v))}
            >
              <Slider.Control>
                <Slider.Track>
                  <Slider.Indicator />
                  <Slider.Thumb />
                </Slider.Track>
              </Slider.Control>
            </Slider.Root>
          )}
          {control.none === true && (
            <Toggle pressed={value === null} disabled={disabled} onPressedChange={(on) => set(on ? null : '#000000')}>
              None
            </Toggle>
          )}
        </label>
      );
    }
    case 'number':
      return (
        <Slider.Root
          {...common}
          aria-label={label}
          min={control.min}
          max={control.max}
          step={control.step}
          disabled={disabled}
          value={typeof value === 'number' ? value : control.min}
          onValueChange={(v) => set(Array.isArray(v) ? (v[0] ?? null) : v)}
        >
          <span>{label}</span>
          <Slider.Control>
            <Slider.Track>
              <Slider.Indicator />
              <Slider.Thumb />
            </Slider.Track>
          </Slider.Control>
        </Slider.Root>
      );
    case 'choice':
      return (
        <ToggleGroup
          {...common}
          aria-label={label}
          disabled={disabled}
          value={mixed ? [] : [String(value)]}
          onValueChange={(v) => {
            const next = v[0];
            if (next !== undefined) set(next);
          }}
        >
          {control.options.map((o) => (
            <Toggle key={o} value={o} aria-label={o}>
              {o}
            </Toggle>
          ))}
        </ToggleGroup>
      );
    case 'toggle':
      break;
  }
  return (
    <Toggle {...common} pressed={value === true} disabled={disabled} onPressedChange={(on) => set(on)}>
      {label}
    </Toggle>
  );
}
