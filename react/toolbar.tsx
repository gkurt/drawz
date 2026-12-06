/**
 * `drawzee/react/toolbar`: a drawing's chrome with no look of its own, on Base UI. Every part
 * forwards Base UI's props (`className`, `render`, ...) and says its state in data attributes
 * (`data-pressed`, `data-disabled`, `data-mixed`, `data-side`), so a page styles it as it
 * likes. Words come from {@link ToolbarProvider}'s `labels`, English otherwise.
 */
import { Menu } from '@base-ui/react/menu';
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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  mapCentredOn,
  mapCut,
  mapFrame,
  type MapRegion,
  mapWindow,
  paintMap,
  type PictureSource,
  type Surface,
  type ThreadMedia,
  type VoiceRecorder,
} from '#dom/index.ts';
import {
  alphaOf,
  type AttachRung,
  type AttachState,
  type BrushChange,
  type BrushControls,
  type Controller,
  DEFAULT_PALETTE,
  type Gradient,
  type Ground,
  type GroundFields,
  type Look,
  look,
  normalizeGradient,
  opaqueOf,
  type Palette,
  type ParamValue,
  type PicturePlace,
  sameGradient,
  type SelectionAction,
  type Style,
  subscribeLook,
  type ToolId,
  toScreen,
  type Viewport,
  withOpacity,
} from '#src/index.ts';
import {
  ACTION_LABELS,
  type ActionLayout,
  actionOf,
  type BarAt,
  type Box,
  CHROME_WORDS,
  type ChromeWords,
  type DrawingSource,
  groupLabel,
  HISTORY_LABELS,
  type HistoryAction,
  type LadderCorner,
  ladderCorner,
  type LadderMarks,
  ladderMarks,
  layoutActions,
  layoutParams,
  MIXED_LABEL,
  optionLabel,
  paramLabel,
  type ParamLayout,
  type PlaceOptions,
  type PopoverSide,
  popoverSide,
  sameLadder,
  selectionActionOf,
  selectionBarAt,
  shortcutOf,
  type ShownParam,
  showsColor,
  type ThreadWords,
  TOOL_LABELS,
  ToolbarModel,
  type ToolbarState,
} from '#toolbar/index.ts';
import {
  browserClipboard,
  browserSampleColor,
  type ChromeClipboard,
  type KeptColors,
  keptForm,
  type KeptGradients,
  localKeptColors,
  localKeptGradients,
  type SampleColor,
} from './host.ts';
import { drawingThreads, ThreadsProvider, useThreadsLayer } from './threads.tsx';

/** An app's own words for the chrome, and how it spells a shortcut. */
export interface ToolbarLabels {
  tools?: Partial<Record<ToolId, string>>;
  actions?: Partial<Record<SelectionAction, string>>;
  history?: Partial<Record<HistoryAction, string>>;
  size?: string;
  color?: string;
  /** A parameter's name; absent, its declared label or its key spelled out. */
  param?: (param: ShownParam) => string;
  /** A parameter group's name, for the control that opens it. */
  group?: (key: string) => string;
  /** One of a parameter's options. */
  option?: (paramKey: string, option: string) => string;
  /** What a value reads as across shapes that disagree. */
  mixed?: string;
  /** The chrome's other words: the bars' names, the picker's rows and hints. */
  words?: Partial<ChromeWords>;
  /** The words of comment threads. */
  threadWords?: Partial<ThreadWords>;
  /** The shortcut shown for a tool, a history button or a selection action, `''` for none;
   *  absent, the default bindings as this platform spells them. */
  shortcut?: (item: ToolId | HistoryAction | SelectionAction) => string;
}

interface Chrome {
  model: ToolbarModel;
}

/** What the chrome can do and say, whether or not a drawing is round it: a colour picker on a
 *  settings page needs the kept colours and the eyedropper as much as one on a toolbar. */
interface Abilities {
  /** The app's words for tools, actions, parameters and options, and how it spells a shortcut. */
  labels: ToolbarLabels;
  words: ChromeWords;
  sampleColor: SampleColor | null;
  keptColors: KeptColors;
  keptGradients: KeptGradients;
  clipboard: ChromeClipboard;
  layer: Readonly<Record<string, string>> | null;
}

const ChromeContext = createContext<Chrome | null>(null);
const AbilitiesContext = createContext<Abilities | null>(null);

/** What a page gets with no provider round it: the browser's eyedropper and clipboard, the
 *  page's `localStorage` for kept colours, the default words. Made once. */
let pageAbilities: Abilities | null = null;
function defaultAbilities(): Abilities {
  pageAbilities ??= {
    labels: {},
    words: CHROME_WORDS,
    sampleColor: browserSampleColor(),
    keptColors: localKeptColors,
    keptGradients: localKeptGradients,
    clipboard: browserClipboard,
    layer: null,
  };
  return pageAbilities;
}

function useAbilities(): Abilities {
  return use(AbilitiesContext) ?? defaultAbilities();
}

export interface ChromeProviderProps {
  /** The app's names for tools, actions, parameters and options, and its shortcuts, over a
   *  provider round this one: a selection bar fed by the app ({@link HeldSelection}) reads them
   *  with no drawing round it. Its `words` join {@link words}. */
  labels?: ToolbarLabels;
  /** The chrome's words, over the defaults (and over a provider round this one). */
  words?: Partial<ChromeWords>;
  /** Picks a colour off the screen. The browser's eyedropper by default, where it has one;
   *  `null` offers none. */
  sampleColor?: SampleColor | null;
  /** Where the user's kept colours live. The page's `localStorage` by default. */
  keptColors?: KeptColors;
  /** Where the user's kept gradients live. The page's `localStorage` by default. */
  keptGradients?: KeptGradients;
  /** The clipboard a picker copies to, and reads from where the page gets no `paste` event.
   *  The page's own by default, write only. */
  clipboard?: ChromeClipboard;
  /** Attributes put on every layer of the chrome, beside `data-drawzee`: see
   *  {@link ToolbarProviderProps.layer}. */
  layer?: Readonly<Record<string, string>>;
  children: ReactNode;
}

/**
 * The app's words and abilities for every drawzee part under it, with or without a drawing:
 * a colour picker, a map, a zoom menu. A {@link ToolbarProvider} inside takes what it does not
 * set itself from here, so an app sets its eyedropper and kept colours once at its root.
 */
export function ChromeProvider({ labels, words, sampleColor, keptColors, keptGradients, clipboard, layer, children }: ChromeProviderProps) {
  const outer = useAbilities();
  const abilities = useMemo<Abilities>(
    () => ({
      labels: labels ? { ...outer.labels, ...labels } : outer.labels,
      words: labels?.words || words ? { ...outer.words, ...labels?.words, ...words } : outer.words,
      sampleColor: sampleColor === undefined ? outer.sampleColor : sampleColor,
      keptColors: keptColors ?? outer.keptColors,
      keptGradients: keptGradients ?? outer.keptGradients,
      clipboard: clipboard ?? outer.clipboard,
      layer: layer ?? outer.layer,
    }),
    [outer, labels, words, sampleColor, keptColors, keptGradients, clipboard, layer],
  );
  return <AbilitiesContext value={abilities}>{children}</AbilitiesContext>;
}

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

/** The words for any tool or history button: for a part naming several at once, as a stack
 *  of tools does. */
export function useItemLabels(): (item: ToolId | HistoryAction) => { label: string; shortcut: string } {
  const { labels } = useAbilities();
  return useCallback(
    (item: ToolId | HistoryAction) => {
      const history = item === 'undo' || item === 'redo' || item === 'clear';
      const label = history ? (labels.history?.[item] ?? HISTORY_LABELS[item]) : (labels.tools?.[item] ?? TOOL_LABELS[item]);
      const shortcut = labels.shortcut ? labels.shortcut(item) : shortcutOf(actionOf(item));
      return { label, shortcut };
    },
    [labels],
  );
}

/** The words for a tool or a history button: its name and its shortcut. */
export function useItemLabel(item: ToolId | HistoryAction): { label: string; shortcut: string } {
  return useItemLabels()(item);
}

export function useActionLabel(action: SelectionAction): string {
  return useAbilities().labels.actions?.[action] ?? ACTION_LABELS[action];
}

/** A selection action's name and the shortcut it already has, `''` for none. */
export function useActionHint(action: SelectionAction): { label: string; shortcut: string } {
  const { labels } = useAbilities();
  const label = useActionLabel(action);
  if (labels.shortcut) return { label, shortcut: labels.shortcut(action) };
  const key = selectionActionOf(action);
  return { label, shortcut: key ? shortcutOf(key) : '' };
}

/** How the app names a parameter's options, and a value shapes disagree on. */
export function useOptionLabels(): { option: (paramKey: string, option: string) => string; mixed: string } {
  const { labels } = useAbilities();
  return { option: labels.option ?? optionLabel, mixed: labels.mixed ?? MIXED_LABEL };
}

export interface ToolbarProviderProps {
  /** The drawing, or a model of it the page already holds ({@link useToolbarModel}) and reads
   *  itself: one model to a drawing. */
  drawing: DrawingSource | ToolbarModel;
  labels?: ToolbarLabels;
  /** Picks a colour off the screen. The browser's eyedropper by default, where it has one;
   *  `null` offers none. */
  sampleColor?: SampleColor | null;
  /** Where the user's kept colours live. The page's `localStorage` by default. */
  keptColors?: KeptColors;
  /** The clipboard a picker copies to, and reads from where the page gets no `paste` event.
   *  The page's own by default, write only. */
  clipboard?: ChromeClipboard;
  /** Attributes put on every layer of the chrome, those floated over the page in a portal (the
   *  selection bar, its popovers, menus and hints) included, beside `data-drawzee`: for a host
   *  that tells its interface apart from what is under it, as a click-through window does. */
  layer?: Readonly<Record<string, string>>;
  /** Where the files a comment carries are kept, as `ThreadsProvider` takes it. */
  media?: ThreadMedia;
  /** What records a voice note, as `ThreadsProvider` takes it. */
  recorder?: VoiceRecorder | null;
  children: ReactNode;
}

/** Gives every part under it the drawing's toolbar model, and the app's words and abilities. */
export function ToolbarProvider({
  drawing,
  labels,
  sampleColor,
  keptColors,
  clipboard,
  layer,
  media,
  recorder,
  children,
}: ToolbarProviderProps) {
  const model = useMemo(() => (drawing instanceof ToolbarModel ? drawing : new ToolbarModel(drawing)), [drawing]);
  const chrome = useMemo<Chrome>(() => ({ model }), [model]);
  const threads = useMemo(() => drawingThreads({ controller: model.controller, subscribe: (l) => model.subscribeChanges(l) }), [model]);
  const outerLayer = useAbilities().layer;
  const shownLayer = layer ?? outerLayer ?? undefined;
  return (
    <ChromeContext value={chrome}>
      <ChromeProvider
        {...(labels ? { labels } : {})}
        {...(sampleColor === undefined ? {} : { sampleColor })}
        {...(keptColors ? { keptColors } : {})}
        {...(clipboard ? { clipboard } : {})}
        {...(layer ? { layer } : {})}
      >
        <ThreadsProvider
          source={threads}
          {...(labels?.threadWords ? { words: labels.threadWords } : {})}
          {...(media === undefined ? {} : { media })}
          {...(recorder === undefined ? {} : { recorder })}
          {...(shownLayer ? { layer: shownLayer } : {})}
        >
          {children}
        </ThreadsProvider>
      </ChromeProvider>
    </ChromeContext>
  );
}

/** What the drawing is made on, and the way to change it. */
export function useGround(): [Ground, (change: GroundFields) => void] {
  const model = useToolbar();
  const ground = useToolbarState(model).ground;
  return [ground, useCallback((change: GroundFields) => model.setGround(change), [model])];
}

/** What a map and a zoom menu read of a view, any view: a drawzee surface's camera
 *  ({@link useSurfaceMap}) or a page's own pan and zoom over a picture. Points and regions are
 *  fractions of what is mapped. */
export interface ViewControls {
  /** The part of what is mapped on screen now. May run past its edges where the view does. */
  window: MapRegion;
  /** The zoom, as a multiple of whatever 100% means to this view. */
  zoom: number;
  atMin: boolean;
  atMax: boolean;
  /** Whether the view shows the whole already, when the view knows; Fit is then idle. */
  atFit?: boolean;
  /** Put a point in the middle of the view. */
  centreOn(at: { x: number; y: number }): void;
  /** Show the whole of what is mapped. */
  fit(): void;
  /** Zoom by `factor` about the middle of the view. */
  zoomBy(factor: number): void;
  /** One screen pixel to one pixel of what is shown. */
  actualSize(): void;
  /** Show `region` whole, for a view that can: the zoom menu's Zoom to crop. */
  frameRegion?(region: MapRegion): void;
}

/** A view's map: its {@link ViewControls}, the shape of what it maps and how to paint it small. */
export interface ViewMap extends ViewControls {
  /** The shape of what is mapped, in any unit: a drawing's page units, a picture's pixels. */
  size: { width: number; height: number };
  /** Whether some of it is out of view, the only time a map is worth showing. */
  cut: boolean;
  /** Changes whenever what is painted or the view did, for a map that must paint again. */
  painted: number;
  /** Paint the drawing into `ctx`, what is mapped filling its canvas. */
  paint?: (ctx: CanvasRenderingContext2D) => void;
}

/** The look the drawing's chrome wears ({@link setLook}), followed as the page changes it. */
export function useLook(): Look {
  return useSyncExternalStore(subscribeLook, look, look);
}

/** The attachment ladder as a panel shows it: the state, where its marks go on screen, which
 *  corner the panel keeps to, and the ways a hand on the panel walks it. */
export interface AttachLadder {
  state: AttachState;
  marks: LadderMarks;
  corner: LadderCorner;
  /** Step the ladder: positive inward, to a smaller thing. */
  step(delta: number): void;
  /** A hand is on the panel: keep the ladder up though nothing has changed. */
  hold(): void;
}

/** Follows the ladder at the rate the canvas paints, and the pointer for the panel's corner. */
class LadderFollower {
  private snapshot: AttachLadder | null = null;
  private corner: LadderCorner = 'bottom';
  private viewport: Viewport | null = null;
  private readonly surface: Surface | null;
  private readonly controller: Controller;
  private readonly options: { current: AttachLadderOptions };
  constructor(surface: Surface | null, controller: Controller, options: { current: AttachLadderOptions }) {
    this.surface = surface;
    this.controller = controller;
    this.options = options;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    const surface = this.surface;
    if (!surface) return () => {};
    const read = (v: Viewport) => {
      const resolved = this.controller.attachState();
      const state = resolved && { ...resolved, rungs: this.options.current.rungs?.(resolved.rungs) ?? resolved.rungs };
      const moved = !this.viewport || v.some((n, i) => n !== this.viewport?.[i]);
      if (!moved && sameLadder(state, this.snapshot?.state ?? null) && this.snapshot?.corner === this.corner) return;
      this.viewport = v;
      this.snapshot = state ? this.ladderOf(state, v) : null;
      listener();
    };
    const element = surface.element;
    const onMove = (e: PointerEvent) => {
      const r = element.getBoundingClientRect();
      const next = ladderCorner({ x: e.clientX - r.left, y: e.clientY - r.top }, { w: r.width, h: r.height }, this.corner);
      if (next === this.corner) return;
      this.corner = next;
      read(surface.viewport);
    };
    const stop = surface.onPaint(read);
    element.addEventListener('pointermove', onMove);
    read(surface.viewport);
    return () => {
      stop();
      element.removeEventListener('pointermove', onMove);
    };
  };
  readonly read = (): AttachLadder | null => this.snapshot;
  private ladderOf(state: AttachState, v: Viewport): AttachLadder {
    const controller = this.controller;
    return {
      state,
      marks: ladderMarks(state, v),
      corner: this.corner,
      step: (delta) => controller.stepAttachRung(delta),
      hold: () => controller.keepAttachLadder(),
    };
  }
}

/** How an app follows the things a ladder names. */
export interface AttachLadderOptions {
  /** Where each rung stands now, read every frame, for an app that tracks the things rungs name
   *  as they move: a rung's box is not settled with it. `rungs` itself where nothing moved. */
  rungs?: (rungs: AttachRung[]) => AttachRung[];
}

/** The attachment ladder of `surface`'s drawing, while something is being placed; `null` otherwise. */
export function useAttachLadder(surface: Surface | null, options: AttachLadderOptions = {}): AttachLadder | null {
  const { controller } = useToolbar();
  const latest = useRef(options);
  // Read by the follower every frame; it is never rebuilt for a function passed inline.
  useLayoutEffect(() => void (latest.current = options));
  const follower = useMemo(() => new LadderFollower(surface, controller, latest), [surface, controller]);
  return useSyncExternalStore(follower.subscribe, follower.read, follower.read);
}

/** The Image tool asking where its picture comes from, on a surface offering several
 *  sources: what `DrawzeePictureSources` opens on. */
export interface PictureAsk {
  /** Where the picture will land, in client px (the page's viewport): where to ask. */
  client: { x: number; y: number };
  /** The sources that can give a picture now. */
  sources: PictureSource[];
  /** Take the picture from `source` and put it down. Call it from the press that chose it:
   *  a dialog, a camera or a screen share opens only inside one. */
  choose(source: PictureSource): void;
  /** Place nothing. */
  dismiss(): void;
}

/** Follows the controller's picture ask and where its place is on the page. */
class PictureAskFollower {
  private snapshot: PictureAsk | null = null;
  private readonly surface: Surface | null;
  private readonly model: ToolbarModel;
  constructor(surface: Surface | null, model: ToolbarModel) {
    this.surface = surface;
    this.model = model;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    const surface = this.surface;
    const controller = this.model.controller;
    let asked: PicturePlace | null = null;
    const refresh = () => {
      const place = surface ? controller.pictureAsk() : null;
      if (!surface || !place) {
        asked = null;
        if (this.snapshot === null) return;
        this.snapshot = null;
        listener();
        return;
      }
      const box = surface.element.getBoundingClientRect();
      const at = toScreen(surface.viewport, place.at.x, place.at.y);
      const client = { x: box.left + at.x, y: box.top + at.y };
      const was = this.snapshot;
      if (was && asked === place && was.client.x === client.x && was.client.y === client.y) return;
      asked = place;
      this.snapshot = {
        client,
        sources: surface.pictureSources(),
        choose: (source) => {
          controller.dropPictureAsk();
          void source.pick().then((file) => file && surface.placePicture(file, place.at, place.box));
        },
        dismiss: () => controller.dropPictureAsk(),
      };
      listener();
    };
    const stops = [this.model.subscribeChanges(refresh)];
    if (surface) stops.push(surface.onPaint(refresh));
    refresh();
    return () => {
      for (const stop of stops) stop();
    };
  };
  readonly read = (): PictureAsk | null => this.snapshot;
}

/** Where the Image tool asked `surface` for a picture, while it waits for an answer. */
export function usePictureAsk(surface: Surface | null): PictureAsk | null {
  const model = useToolbar();
  const follower = useMemo(() => new PictureAskFollower(surface, model), [surface, model]);
  return useSyncExternalStore(follower.subscribe, follower.read, follower.read);
}

/** Counts what a map must paint again for: the drawing changing, the camera moving, the
 *  container resizing. */
class MapChanges {
  private painted = 0;
  private readonly surface: Surface | null;
  private readonly model: ToolbarModel;
  constructor(surface: Surface | null, model: ToolbarModel) {
    this.surface = surface;
    this.model = model;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    const surface = this.surface;
    const camera = surface?.camera;
    if (!surface || !camera) return () => {};
    const changed = () => {
      this.painted += 1;
      listener();
    };
    const stops = [camera.subscribe(changed), this.model.subscribeChanges(changed)];
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(changed);
    resized?.observe(surface.element);
    return () => {
      for (const stop of stops) stop();
      resized?.disconnect();
    };
  };
  readonly read = (): number => this.painted;
}

/** The map of `surface`, followed as its drawing changes and its camera or container moves;
 *  `null` for a surface with no camera or a drawing with nothing in it. */
export function useSurfaceMap(surface: Surface | null): ViewMap | null {
  const model = useToolbar();
  const store = useMemo(() => new MapChanges(surface, model), [surface, model]);
  const painted = useSyncExternalStore(store.subscribe, store.read, store.read);
  const camera = surface?.camera;
  if (!surface || !camera) return null;
  const { controller } = model;
  const frame = mapFrame(controller);
  if (!frame) return null;
  const size = { width: surface.element.clientWidth, height: surface.element.clientHeight };
  const view = camera.view;
  const window = mapWindow(view, size, frame);
  return {
    size: { width: frame.w, height: frame.h },
    window,
    cut: mapCut(window),
    zoom: view.zoom,
    atMin: view.zoom <= camera.min * 1.001,
    atMax: view.zoom >= camera.max * 0.999,
    painted,
    centreOn: (at) => camera.set(mapCentredOn(camera.view, size, frame, at)),
    fit: () => camera.fit(),
    zoomBy: (factor) => camera.zoomBy(factor),
    actualSize: () => camera.actualSize(),
    paint: (ctx) => paintMap(ctx, surface, controller, frame),
  };
}

/** The colours the drawing offers: every swatch row, key and bar reads this one. */
export function usePalette(): Palette {
  return use(ChromeContext)?.model.controller.palette() ?? DEFAULT_PALETTE;
}

/** The chrome's own words, the app's where it gave them. */
export function useChromeWords(): ChromeWords {
  return useAbilities().words;
}

/** How to pick a colour off the screen, or null where there is none. */
export function useSampleColor(): SampleColor | null {
  return useAbilities().sampleColor;
}

/** The app's clipboard. */
export function useChromeClipboard(): ChromeClipboard {
  return useAbilities().clipboard;
}

/** The attributes for a layer the chrome floats in a portal: the provider's `layer`. */
export function useLayerProps(): Readonly<Record<string, string>> {
  const threads = useThreadsLayer();
  const own = use(AbilitiesContext)?.layer;
  return own ? { ...threads, ...own } : threads;
}

/** The user's kept colours, newest first, followed live wherever they change. */
export function useKeptColors(): {
  items: readonly string[];
  has: (color: string | null) => boolean;
  keep: (color: string) => void;
  forget: (color: string) => void;
} {
  const { keptColors: store } = useAbilities();
  // The same array until the list changes, as `useSyncExternalStore` asks.
  const kept = useRef<{ key: string; items: readonly string[] }>({ key: '', items: [] });
  const items = useSyncExternalStore(
    useCallback((listener) => store.subscribe(listener), [store]),
    () => {
      const read = store.read();
      const key = read.join();
      // A copy: a store may hand back the array it keeps, changed in place.
      if (key !== kept.current.key) kept.current = { key, items: [...read] };
      return kept.current.items;
    },
    () => kept.current.items,
  );
  return useMemo(
    () => ({
      items,
      has: (color) => {
        const k = keptForm(color);
        return k !== null && items.includes(k);
      },
      keep: (color) => {
        const k = keptForm(color);
        if (k) store.write([k, ...store.read().filter((c) => c !== k)]);
      },
      forget: (color) => {
        const k = keptForm(color);
        if (k) store.write(store.read().filter((c) => c !== k));
      },
    }),
    [items, store],
  );
}

/** The user's kept gradients, newest first, followed live wherever they change. */
export function useKeptGradients(): {
  items: readonly Gradient[];
  has: (gradient: Gradient) => boolean;
  keep: (gradient: Gradient) => void;
  forget: (gradient: Gradient) => void;
} {
  const { keptGradients: store } = useAbilities();
  const kept = useRef<{ key: string; items: readonly Gradient[] }>({ key: '', items: [] });
  const items = useSyncExternalStore(
    useCallback((listener) => store.subscribe(listener), [store]),
    () => {
      const read = store.read();
      const key = JSON.stringify(read);
      if (key !== kept.current.key) kept.current = { key, items: [...read] };
      return kept.current.items;
    },
    () => kept.current.items,
  );
  return useMemo(
    () => ({
      items,
      has: (gradient) => items.some((g) => sameGradient(g, gradient)),
      keep: (gradient) => {
        const g = normalizeGradient(gradient);
        if (g) store.write([g, ...store.read().filter((k) => !sameGradient(k, g))]);
      },
      forget: (gradient) => store.write(store.read().filter((k) => !sameGradient(k, gradient))),
    }),
    [items, store],
  );
}

type ButtonProps = Omit<ComponentProps<typeof Toolbar.Button>, 'value'>;

export interface ToolButtonProps extends ButtonProps {
  tool: ToolId;
}

/**
 * What a tool bar shows and does: the tool in hand, the number the Counter stamps next, the
 * history, and how to change them. A {@link ToolbarProvider}'s model by default; an app that
 * holds them itself hands them to the bar's root as `held`.
 */
export interface ToolSource {
  tool: ToolId;
  /** The pointer shown in place of a tool, or `null`: no tool is in hand while one is. */
  pointer: string | null;
  nextCounter: number;
  canUndo: boolean;
  canRedo: boolean;
  empty: boolean;
  /** What the colour and size controls show (`brushControls`), and the next mark's style
   *  they change. */
  controls: BrushControls;
  style: Style;
  setTool: (tool: ToolId) => void;
  history: (action: HistoryAction) => void;
  /** Make a colour or size pick (`colorChange`, `sizeChange`). */
  brush: (change: BrushChange) => void;
}

const ToolsContext = createContext<ToolSource | null>(null);

/** The provider's model as a {@link ToolSource}, or nothing with no provider round. */
function useModelTools(): ToolSource | null {
  const model = use(ChromeContext)?.model ?? null;
  const state = useSyncExternalStore(
    useCallback((listener: () => void) => (model ? model.subscribe(listener) : () => {}), [model]),
    () => model?.state ?? null,
    () => model?.state ?? null,
  );
  return useMemo(
    () =>
      model && state
        ? {
            tool: state.tool,
            pointer: state.pointer,
            nextCounter: state.nextCounter,
            canUndo: state.canUndo,
            canRedo: state.canRedo,
            empty: state.empty,
            controls: {
              held: state.held,
              colorRole: state.colorRole,
              color: state.color,
              colorMixed: state.colorMixed,
              sizeMeaning: state.sizeMeaning,
              size: state.size,
              sizeShown: state.sizeShown,
              sizeMixed: state.sizeMixed,
              sizeRange: state.sizeRange,
            },
            style: state.style,
            setTool: (tool: ToolId) => model.setTool(tool),
            history: (action: HistoryAction) => model[action](),
            brush: (change: BrushChange) => model.applyBrush(change),
          }
        : null,
    [model, state],
  );
}

/** What the tool bar round this part shows and does: the tools its root was given as `held`,
 *  or the provider's model. */
export function useToolSource(): ToolSource {
  const held = use(ToolsContext);
  const own = useModelTools();
  const source = held ?? own;
  if (!source) throw new Error('drawzee/react/toolbar: render this inside a <ToolbarProvider> or a toolbar given `held`.');
  return source;
}

/**
 * Several tools behind one key: the one it wears (the tool in hand if it is one of them, else
 * the last of them in hand, else the first), whether one of them is in hand, and picking one.
 */
export function useToolStack(tools: readonly ToolId[]): { worn: ToolId; inHand: boolean; pick: (tool: ToolId) => void } {
  const source = useToolSource();
  const inHand = source.pointer === null && tools.includes(source.tool);
  const [last, setLast] = useState<ToolId | null>(null);
  // Remembered as it is seen in hand, however it got there: a shortcut picks a member too.
  if (inHand && last !== source.tool) setLast(source.tool);
  const worn = inHand ? source.tool : last !== null && tools.includes(last) ? last : (tools[0] ?? source.tool);
  const pick = useCallback(
    (tool: ToolId) => {
      setLast(tool);
      source.setTool(tool);
    },
    [source],
  );
  return { worn, inHand, pick };
}

export interface ToolbarRootProps extends ComponentProps<typeof Toolbar.Root> {
  /** Tools the app holds itself, in place of the provider's model: the bar drawn in a window
   *  other than the drawing's, from what that window was told. */
  held?: ToolSource;
}

/** Base UI's toolbar, fed the app's own tools when it is given them. */
function ToolbarRoot({ held, ...props }: ToolbarRootProps) {
  const root = <Toolbar.Root {...props} />;
  return held ? <ToolsContext value={held}>{root}</ToolsContext> : root;
}

/** A tool, pressed while it is in hand. Its children are the face, its name absent. */
function ToolButton({ tool, children, ...props }: ToolButtonProps) {
  const source = useToolSource();
  const { label, shortcut } = useItemLabel(tool);
  const pressed = source.tool === tool && source.pointer === null;
  return (
    <Toolbar.Button
      aria-label={label}
      data-tool={tool}
      data-shortcut={shortcut || undefined}
      {...props}
      render={<Toggle pressed={pressed} onPressedChange={() => source.setTool(tool)} />}
    >
      {children ?? label}
    </Toolbar.Button>
  );
}

export interface HistoryButtonProps extends ButtonProps {
  action: HistoryAction;
}

/** Undo, redo or clear, disabled while there is nothing for it to do. */
function HistoryButton({ action, children, onClick, ...props }: HistoryButtonProps) {
  const source = useToolSource();
  const { label, shortcut } = useItemLabel(action);
  const idle = action === 'undo' ? !source.canUndo : action === 'redo' ? !source.canRedo : source.empty;
  return (
    <Toolbar.Button
      aria-label={label}
      data-action={action}
      data-shortcut={shortcut || undefined}
      disabled={idle}
      {...props}
      // A caller's own, a tooltip's trigger round it among them, runs beside it, never instead.
      onClick={(e) => {
        onClick?.(e);
        source.history(action);
      }}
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
  const { labels } = useAbilities();
  const state = useToolbarState();
  return (
    <Toolbar.Group aria-label={labels.color ?? 'Colour'} data-mixed={state.colorMixed || undefined} {...props}>
      {state.swatches.map((c, i) => (children ? children(c, i) : <Swatch key={c} color={c} />))}
    </Toolbar.Group>
  );
}

/** The size, the selection's while something is held. Compose `Slider` parts inside. */
function SizeRoot(props: Omit<ComponentProps<typeof Slider.Root>, 'value' | 'onValueChange' | 'min' | 'max'>) {
  const { model } = useChrome();
  const { labels } = useAbilities();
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
  Root: ToolbarRoot,
  Group: Toolbar.Group,
  Separator: Toolbar.Separator,
  Button: Toolbar.Button,
  Tool: ToolButton,
  History: HistoryButton,
  Swatches,
  Swatch,
};

function useSelectionPlace(surface: Surface | null, measured: { width: number; height: number }, options: PlaceOptions): BarAt | null {
  const model = use(ChromeContext)?.model ?? null;
  // The same object until the answer changes, as `useSyncExternalStore` asks.
  const kept = useRef<{ key: string; at: BarAt | null }>({ key: '', at: null });
  return useSyncExternalStore(
    useCallback(
      (listener) => {
        // The bar stands in the viewport, which a scroll or a resize moves under the stage.
        if (!model) return () => {};
        window.addEventListener('scroll', listener, true);
        window.addEventListener('resize', listener);
        const off = model.subscribeChanges(listener);
        return () => {
          off();
          window.removeEventListener('scroll', listener, true);
          window.removeEventListener('resize', listener);
        };
      },
      [model],
    ),
    () => {
      const place = surface && model ? model.controller.selectionBarPlace(surface.viewport) : null;
      let at: BarAt | null = null;
      if (surface && place) {
        const stage = surface.element.getBoundingClientRect();
        at = selectionBarAt(
          {
            ...place,
            left: stage.left + place.left,
            top: stage.top + place.top,
            right: stage.left + place.right,
            bottom: stage.top + place.bottom,
          },
          {
            left: stage.left,
            top: stage.top,
            right: stage.left + surface.element.clientWidth,
            bottom: stage.top + surface.element.clientHeight,
          },
          measured,
          options,
        );
      }
      const key = JSON.stringify(at);
      if (key !== kept.current.key) kept.current = { key, at };
      return kept.current.at;
    },
  );
}

/** What a selection bar shows and does: the parameters it lays out, the actions it offers, and
 *  how it changes them. A {@link ToolbarProvider}'s model by default. */
export interface SelectionSource {
  params: readonly ShownParam[];
  actions: readonly SelectionAction[];
  setParam(key: string, value: ParamValue): void;
  act(action: SelectionAction): void;
}

/**
 * A selection the app holds itself rather than one read off a drawing beside the bar: the bar
 * drawn in a window other than the drawing's, from what that window was told, or over a
 * drawing with no surface. Its place is given in viewport px.
 */
export interface HeldSelection extends SelectionSource {
  /** The selection's box in the viewport and the side the bar prefers; `null` hides the bar. */
  selection: (Box & { prefer: 'above' | 'below' }) | null;
  /** The part of the viewport the bar keeps inside. */
  area: Box;
}

const SelectionContext = createContext<SelectionSource | null>(null);

/** The provider's model as a {@link SelectionSource}, or nothing with no provider round. */
function useModelSelection(): SelectionSource | null {
  const model = use(ChromeContext)?.model ?? null;
  const state = useSyncExternalStore(
    useCallback((listener: () => void) => (model ? model.subscribe(listener) : () => {}), [model]),
    () => model?.state ?? null,
    () => model?.state ?? null,
  );
  return useMemo(
    () =>
      model && state
        ? {
            params: state.params,
            actions: state.actions,
            setParam: (key: string, value: ParamValue) => model.setParam(key, value),
            act: (action: SelectionAction) => model.act(action),
          }
        : null,
    [model, state],
  );
}

/** What the selection bar round this part shows and does: the app's {@link HeldSelection}, or
 *  the provider's model. */
export function useSelectionSource(): SelectionSource {
  const held = use(SelectionContext);
  const own = useModelSelection();
  const source = held ?? own;
  if (!source) throw new Error('drawzee/react/toolbar: render this inside a <ToolbarProvider> or a selection bar given `held`.');
  return source;
}

export interface SelectionBarRootProps extends Omit<ComponentProps<typeof Toolbar.Root>, 'style'>, PlaceOptions {
  style?: CSSProperties;
  /** The surface the selection is on. The bar stands beside the selection, fixed in the
   *  viewport through a portal, so nothing that clips or transforms the surface cuts it. */
  surface?: Surface | null;
  /** A selection the app holds, in place of the provider's model and `surface`. */
  held?: HeldSelection;
}

interface BarContext {
  surface: Surface | null;
  side: 'above' | 'below';
  /** The bar's and the selection's boxes in the viewport, for a popover to keep clear of. */
  bar: Box;
  selection: Box;
}

const BarContext = createContext<BarContext | null>(null);

/** Which side of the selection its bar stands on, for a popover to open away from it. */
export function useSelectionBarSide(): 'above' | 'below' {
  return use(BarContext)?.side ?? 'below';
}

/** The side a popover of `size` opens on from the selection bar: away from the selection if it
 *  fits, else beside the bar, and over the selection only where nothing else fits. */
export function useSelectionPopoverSide(size: { w: number; h: number }): PopoverSide {
  const bar = use(BarContext);
  if (!bar) return 'top';
  return popoverSide(bar.bar, bar.selection, size, bar.side === 'above' ? 'top' : 'bottom', {
    w: window.innerWidth,
    h: window.innerHeight,
  });
}

/** A handler for a press outside a popover of the selection bar: on the bar's drawing it only
 *  dismisses, so it does not also draw or drop the selection. Presses elsewhere go on, and so
 *  does one that takes hold of the selection, a handle dragged or the held ink moved, which
 *  is never a slip. */
export function useSwallowSurfacePress(): (e: PointerEvent) => void {
  const surface = use(BarContext)?.surface ?? null;
  const controller = use(ChromeContext)?.model.controller ?? null;
  return useCallback(
    (e: PointerEvent) => {
      if (!surface || e.target !== surface.element) return;
      if (controller?.takesSelectionAt(surface.toPage(e.clientX, e.clientY))) return;
      e.stopPropagation();
      e.preventDefault();
    },
    [surface, controller],
  );
}

/** While `open`, a press on the selection bar's drawing only calls `setOpen(false)`: see
 *  {@link useSwallowSurfacePress}. `setOpen` should be stable, as a state setter is. */
export function useCloseOnSurfacePress(open: boolean, setOpen: (open: boolean) => void): void {
  const swallow = useSwallowSurfacePress();
  // A window listener in capture, the only place that runs before the surface's own.
  useEffect(
    function swallowSurfacePress() {
      if (!open) return undefined;
      const onDown = (e: PointerEvent) => {
        swallow(e);
        if (e.defaultPrevented) setOpen(false);
      };
      window.addEventListener('pointerdown', onDown, true);
      return () => window.removeEventListener('pointerdown', onDown, true);
    },
    [open, swallow, setOpen],
  );
}

/** A toolbar beside the selection, there only while something is held. */
function SelectionBarRoot({ surface = null, held, gap, inset, margin, style, ...props }: SelectionBarRootProps) {
  const layer = useLayerProps();
  const own = useModelSelection();
  const source = held ?? own;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  // Its size decides which side has room, and changes with what is held.
  const measure = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el) return;
    observer.current = new ResizeObserver(() => setSize({ width: el.offsetWidth, height: el.offsetHeight }));
    observer.current.observe(el);
  }, []);
  const fromSurface = useSelectionPlace(held ? null : surface, size, { gap, inset, margin });
  const heldKey = held?.selection ? JSON.stringify([held.selection, held.area, size, gap, inset, margin]) : '';
  const fromHeld = useMemo(
    () => (held?.selection ? selectionBarAt(held.selection, held.area, size, { gap, inset, margin }) : null),
    // The boxes by value: an app hands a fresh object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [heldKey],
  );
  const at = held ? fromHeld : fromSurface;
  const barSurface = held ? null : surface;
  const context = useMemo<BarContext | null>(
    () => at && { surface: barSurface, side: at.side, bar: at.bar, selection: at.selection },
    [at, barSurface],
  );
  if (!at || !context || !source || source.actions.length === 0 || typeof document === 'undefined') return null;
  return createPortal(
    <SelectionContext value={source}>
      <BarContext value={context}>
        <Toolbar.Root
          ref={measure}
          data-side={at.side}
          // Placed once measured, so it never flashes at the corner.
          data-placed={size.width > 0 || undefined}
          style={{ position: 'fixed', left: at.bar.left, top: at.bar.top, visibility: size.width > 0 ? undefined : 'hidden', ...style }}
          // Still inside the surface for React's bubbling: neither a press nor a right-click
          // on the bar is the drawing's.
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          {...layer}
          {...props}
        />
      </BarContext>
    </SelectionContext>,
    document.body,
  );
}

export interface ActionButtonProps extends ButtonProps {
  action: SelectionAction;
}

function ActionButton({ action, children, onClick, ...props }: ActionButtonProps) {
  const source = useSelectionSource();
  const label = useActionLabel(action);
  return (
    <Toolbar.Button
      aria-label={label}
      data-action={action}
      {...props}
      onClick={(e) => {
        onClick?.(e);
        source.act(action);
      }}
    >
      {children ?? label}
    </Toolbar.Button>
  );
}

export interface MenuActionProps extends Omit<ComponentProps<typeof Menu.Item>, 'onClick'> {
  action: SelectionAction;
}

/** A selection action as an item of a Base UI menu. Its children are the item, its name absent. */
function MenuAction({ action, children, ...props }: MenuActionProps) {
  const source = useSelectionSource();
  const label = useActionLabel(action);
  return (
    <Menu.Item data-action={action} onClick={() => source.act(action)} {...props}>
      {children ?? label}
    </Menu.Item>
  );
}

/** What can be done to the selection now, each drawn by `children` or as a bare button. */
function Actions({ children }: { children?: (action: SelectionAction) => ReactNode }) {
  const source = useSelectionSource();
  return <>{source.actions.map((a) => (children ? children(a) : <ActionButton key={a} action={a} />))}</>;
}

/** What the selection lets the user change, each drawn by `children` or by {@link Param}. */
function Params({ children }: { children?: (param: ShownParam) => ReactNode }) {
  const source = useSelectionSource();
  return <>{source.params.map((p) => (children ? children(p) : <Param key={p.decl.key} param={p} />))}</>;
}

/** The selection's toolbar: placed beside it, with its verbs and its parameters. `Button`
 *  is a bare toolbar button, to open a parameter group's popover. */
export const SelectionBar = {
  Root: SelectionBarRoot,
  Group: Toolbar.Group,
  Separator: Toolbar.Separator,
  Button: Toolbar.Button,
  Action: ActionButton,
  MenuAction,
  Actions,
  Params,
};

/** The selection's parameters as they ask to be laid out: the primary ones on their own,
 *  the rest by group. */
export function useParamLayout(): ParamLayout<ShownParam> {
  const { params } = useSelectionSource();
  return useMemo(() => layoutParams(params), [params]);
}

/** The selection's actions split between the bar and its menu. */
export function useActionLayout(): ActionLayout {
  const { actions } = useSelectionSource();
  return useMemo(() => layoutActions(actions), [actions]);
}

export function useGroupLabel(key: string): string {
  const { labels } = useAbilities();
  return labels.group ? labels.group(key) : groupLabel(key);
}

/** A parameter with its name and its setter, for a page drawing its own control. */
export function useParam<P extends ShownParam>(param: P): P & { label: string; set: (value: ParamValue) => void } {
  const { labels } = useAbilities();
  const source = useSelectionSource();
  return {
    ...param,
    label: labels.param ? labels.param(param) : paramLabel(param.decl),
    set: (value) => source.setParam(param.decl.key, value),
  };
}

export interface ParamProps {
  param: ShownParam;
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

export {
  HoldPopover,
  type HoldPopoverProps,
  hitData,
  holdSelection,
  isVerticalSide,
  nearestData,
  PICK_INERT_ATTR,
  PICK_SHAPE_ATTR,
  PICK_ZONE_ATTR,
  pickZoneAt,
  POPOVER_SPINE_ATTR,
  SLIDE_SKIP_ATTR,
  useDragSelection,
  useWheel,
} from './hold-popover.tsx';
export { hueAt, pickColorInZone, type PickOptions, scrollPick, stepPresetTone } from './pick-color.ts';
export {
  browserClipboard,
  browserSampleColor,
  type ChromeClipboard,
  type KeptColors,
  type KeptGradients,
  KEPT_LIMIT,
  keptForm,
  localKeptColors,
  localKeptGradients,
  type SampleColor,
} from './host.ts';
