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
import { DRAWZEE_ATTR } from '#dom/attr.ts';
import {
  browserRecorder,
  mapCentredOn,
  mapCut,
  mapFrame,
  type MapRegion,
  mapWindow,
  memoryMedia,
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
  type Author,
  type Controller,
  type Ground,
  type GroundFields,
  type Look,
  look,
  opaqueOf,
  type Palette,
  type ParamState,
  type ParamValue,
  type PicturePlace,
  type Point,
  type SelectionAction,
  subscribeLook,
  type Thread,
  type ThreadPlace,
  type ToolId,
  toScreen,
  type Viewport,
  withOpacity,
} from '#src/index.ts';
import {
  ACTION_LABELS,
  type ActionLayout,
  actionOf,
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
  placeSelectionBar,
  type PopoverSide,
  popoverSide,
  sameLadder,
  selectionActionOf,
  shortcutOf,
  showsColor,
  THREAD_WORDS,
  type ThreadWords,
  TOOL_LABELS,
  ToolbarModel,
  type ToolbarState,
} from '#toolbar/index.ts';
import type { PictureRegion } from '#web/index.ts';
import {
  browserClipboard,
  browserSampleColor,
  type ChromeClipboard,
  type KeptColors,
  keptForm,
  localKeptColors,
  type SampleColor,
} from './host.ts';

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
  labels: ToolbarLabels;
  words: ChromeWords;
  threadWords: ThreadWords;
  media: ThreadMedia;
  recorder: VoiceRecorder | null;
  sampleColor: SampleColor | null;
  keptColors: KeptColors;
  clipboard: ChromeClipboard;
  layer: Readonly<Record<string, string>>;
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

/** A selection action's name and the shortcut it already has, `''` for none. */
export function useActionHint(action: SelectionAction): { label: string; shortcut: string } {
  const { labels } = useChrome();
  const label = useActionLabel(action);
  if (labels.shortcut) return { label, shortcut: labels.shortcut(action) };
  const key = selectionActionOf(action);
  return { label, shortcut: key ? shortcutOf(key) : '' };
}

/** How the app names a parameter's options, and a value shapes disagree on. */
export function useOptionLabels(): { option: (paramKey: string, option: string) => string; mixed: string } {
  const { labels } = useChrome();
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
  /** Where the files a comment carries are kept. The page's memory by default, shared by every
   *  drawing on the page and gone with it. */
  media?: ThreadMedia;
  /** What records a voice note. The browser's by default, transcribing on the device where it
   *  can; `null` offers none. */
  recorder?: VoiceRecorder | null;
  children: ReactNode;
}

/** The page's own keeper, one for every drawing on it, so what one keeps another can show. */
let pageMedia: ThreadMedia | null = null;
function defaultMedia(): ThreadMedia {
  pageMedia ??= memoryMedia();
  return pageMedia;
}

/** The browser's recorder, asked for once. */
let pageRecorder: VoiceRecorder | null | undefined;
function defaultRecorder(): VoiceRecorder | null {
  if (pageRecorder === undefined) pageRecorder = browserRecorder();
  return pageRecorder;
}

/** Every layer is drawzee's, so a backdrop taken from the page leaves the chrome out. */
const DRAWZEE_LAYER: Readonly<Record<string, string>> = { [DRAWZEE_ATTR]: '' };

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
  const chrome = useMemo<Chrome>(
    () => ({
      model,
      labels: labels ?? {},
      words: { ...CHROME_WORDS, ...labels?.words },
      threadWords: { ...THREAD_WORDS, ...labels?.threadWords },
      media: media ?? defaultMedia(),
      recorder: recorder === undefined ? defaultRecorder() : recorder,
      sampleColor: sampleColor === undefined ? browserSampleColor() : sampleColor,
      keptColors: keptColors ?? localKeptColors,
      clipboard: clipboard ?? browserClipboard,
      layer: layer ? { ...DRAWZEE_LAYER, ...layer } : DRAWZEE_LAYER,
    }),
    [model, labels, sampleColor, keptColors, clipboard, layer, media, recorder],
  );
  return <ChromeContext value={chrome}>{children}</ChromeContext>;
}

/** What the drawing is made on, and the way to change it. */
export function useGround(): [Ground, (change: GroundFields) => void] {
  const model = useToolbar();
  const ground = useToolbarState(model).ground;
  return [ground, useCallback((change: GroundFields) => model.setGround(change), [model])];
}

/** A camera surface's map and the ways to move its view: what `DrawzeeMinimap` and
 *  `DrawzeeViewMenu` read. */
export interface SurfaceMap {
  /** What is mapped, in page units. */
  frame: PictureRegion;
  /** The part of it on screen now. */
  window: MapRegion;
  /** Whether some of it is out of view, the only time a map is worth showing. */
  cut: boolean;
  zoom: number;
  atMin: boolean;
  atMax: boolean;
  /** Changes whenever the drawing or the view did, for a map that must paint again. */
  painted: number;
  /** Put a point of the frame (fractions of it) in the middle of the view. */
  centreOn(at: { x: number; y: number }): void;
  fit(): void;
  zoomBy(factor: number): void;
  actualSize(): void;
  /** Paint the drawing into `ctx`, the frame filling its canvas. */
  paint(ctx: CanvasRenderingContext2D): void;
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

/** What a thread layer over a surface shows. */
export interface ThreadsView {
  threads: Thread[];
  /** The thread whose note is the one thing held: its card is open. */
  open: string | null;
  /** The threads whose notes are held, and those the pointer is over. */
  held: readonly string[];
  hovered: readonly string[];
  /** Where the Comment tool asked for a new thread. */
  draft: ThreadPlace | null;
  /** Who writes here; nothing can be written until it is known. */
  author: Author | null;
  /** A page point as px over the surface. */
  place(at: Point): { x: number; y: number };
  /** The surface's size, for keeping a card inside it. */
  size: { width: number; height: number };
}

/** Follows the threads as the drawing changes, and where they are as the surface paints. */
class ThreadsFollower {
  private snapshot: ThreadsView | null = null;
  private threads: Thread[] = [];
  private viewport: Viewport | null = null;
  private readonly surface: Surface | null;
  private readonly model: ToolbarModel;
  constructor(surface: Surface | null, model: ToolbarModel) {
    this.surface = surface;
    this.model = model;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    const surface = this.surface;
    const controller = this.model.controller;
    const refresh = (changed: boolean) => {
      if (changed) this.threads = controller.threads();
      const v = surface?.viewport ?? IDENTITY;
      const moved = !this.viewport || v.some((n, i) => n !== this.viewport?.[i]);
      this.viewport = v;
      const next = this.viewOf(surface, controller, v);
      if (!changed && !moved && this.snapshot && sameView(this.snapshot, next)) return;
      this.snapshot = next;
      listener();
    };
    const stops = [this.model.subscribeChanges(() => refresh(true))];
    if (surface) stops.push(surface.onPaint(() => refresh(false)));
    const resized = surface && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => refresh(false)) : null;
    if (surface) resized?.observe(surface.element);
    refresh(true);
    return () => {
      for (const stop of stops) stop();
      resized?.disconnect();
    };
  };
  readonly read = (): ThreadsView | null => this.snapshot;
  private viewOf(surface: Surface | null, controller: Controller, v: Viewport): ThreadsView {
    return {
      threads: this.threads,
      open: controller.openThread(),
      held: controller.heldThreads(),
      hovered: controller.hoveredThreads(),
      draft: controller.commentDraft(),
      author: controller.threadAuthor(),
      place: (at) => toScreen(v, at.x, at.y),
      size: { width: surface?.element.clientWidth ?? 0, height: surface?.element.clientHeight ?? 0 },
    };
  }
}

function sameView(a: ThreadsView, b: ThreadsView): boolean {
  return (
    a.open === b.open &&
    a.draft === b.draft &&
    a.author === b.author &&
    a.size.width === b.size.width &&
    a.size.height === b.size.height &&
    sameIds(a.held, b.held) &&
    sameIds(a.hovered, b.hovered)
  );
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

const IDENTITY: Viewport = [1, 0, 0, 1, 0, 0];

/** The comment threads of the provider's drawing, and where they stand on `surface`; with no
 *  surface, a page point is placed as it is. */
export function useThreads(surface: Surface | null): ThreadsView | null {
  const model = useToolbar();
  const follower = useMemo(() => new ThreadsFollower(surface, model), [surface, model]);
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
export function useSurfaceMap(surface: Surface | null): SurfaceMap | null {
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
    frame,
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
  return useToolbar().controller.palette();
}

/** The words of comment threads, the app's where it gave them. */
export function useThreadWords(): ThreadWords {
  return useChrome().threadWords;
}

/** Where the files a comment carries are kept. */
export function useThreadMedia(): ThreadMedia {
  return useChrome().media;
}

/** What records a voice note, or `null` where there is nothing to record with. */
export function useVoiceRecorder(): VoiceRecorder | null {
  return useChrome().recorder;
}

/** The chrome's own words, the app's where it gave them. */
export function useChromeWords(): ChromeWords {
  return useChrome().words;
}

/** How to pick a colour off the screen, or null where there is none. */
export function useSampleColor(): SampleColor | null {
  return useChrome().sampleColor;
}

/** The app's clipboard. */
export function useChromeClipboard(): ChromeClipboard {
  return useChrome().clipboard;
}

/** The attributes for a layer the chrome floats in a portal. */
export function useLayerProps(): Readonly<Record<string, string>> {
  return useChrome().layer;
}

/** The user's kept colours, newest first, followed live wherever they change. */
export function useKeptColors(): {
  items: readonly string[];
  has: (color: string | null) => boolean;
  keep: (color: string) => void;
  forget: (color: string) => void;
} {
  const { keptColors: store } = useChrome();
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

interface BarAt {
  /** The bar's top-left corner in the viewport. */
  left: number;
  top: number;
  side: 'above' | 'below';
  /** The selection's box in the viewport. */
  selection: Box;
}

function useSelectionPlace(surface: Surface | null, measured: { width: number; height: number }, options: PlaceOptions): BarAt | null {
  const { model } = useChrome();
  // The same object until the answer changes, as `useSyncExternalStore` asks.
  const kept = useRef<{ key: string; at: BarAt | null }>({ key: '', at: null });
  return useSyncExternalStore(
    useCallback(
      (listener) => {
        // The bar stands in the viewport, which a scroll or a resize moves under the stage.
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
      const place = surface ? model.controller.selectionBarPlace(surface.viewport) : null;
      let at: BarAt | null = null;
      if (surface && place) {
        const stage = surface.element.getBoundingClientRect();
        const bar = placeSelectionBar(
          place,
          measured,
          { width: surface.element.clientWidth, height: surface.element.clientHeight },
          options,
        );
        at = {
          left: stage.left + bar.left,
          top: stage.top + bar.top,
          side: bar.side,
          selection: {
            left: stage.left + place.left,
            top: stage.top + place.top,
            right: stage.left + place.right,
            bottom: stage.top + place.bottom,
          },
        };
      }
      const key = JSON.stringify(at);
      if (key !== kept.current.key) kept.current = { key, at };
      return kept.current.at;
    },
  );
}

export interface SelectionBarRootProps extends Omit<ComponentProps<typeof Toolbar.Root>, 'style'>, PlaceOptions {
  style?: CSSProperties;
  /** The surface the selection is on. The bar stands beside the selection, fixed in the
   *  viewport through a portal, so nothing that clips or transforms the surface cuts it. */
  surface: Surface | null;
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
 *  dismisses, so it does not also draw or drop the selection. Presses elsewhere go on. */
export function useSwallowSurfacePress(): (e: PointerEvent) => void {
  const element = use(BarContext)?.surface?.element ?? null;
  return useCallback(
    (e: PointerEvent) => {
      if (!element || e.target !== element) return;
      e.stopPropagation();
      e.preventDefault();
    },
    [element],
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
function SelectionBarRoot({ surface, gap, inset, margin, style, ...props }: SelectionBarRootProps) {
  const { layer } = useChrome();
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
  const at = useSelectionPlace(surface, size, { gap, inset, margin });
  const context = useMemo<BarContext | null>(
    () =>
      at && {
        surface,
        side: at.side,
        bar: { left: at.left, top: at.top, right: at.left + size.width, bottom: at.top + size.height },
        selection: at.selection,
      },
    [at, surface, size],
  );
  if (!at || !context || state.actions.length === 0 || typeof document === 'undefined') return null;
  return createPortal(
    <BarContext value={context}>
      <Toolbar.Root
        ref={measure}
        data-side={at.side}
        // Placed once measured, so it never flashes at the corner.
        data-placed={size.width > 0 || undefined}
        style={{ position: 'fixed', left: at.left, top: at.top, visibility: size.width > 0 ? undefined : 'hidden', ...style }}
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
    </BarContext>,
    document.body,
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

export interface MenuActionProps extends Omit<ComponentProps<typeof Menu.Item>, 'onClick'> {
  action: SelectionAction;
}

/** A selection action as an item of a Base UI menu. Its children are the item, its name absent. */
function MenuAction({ action, children, ...props }: MenuActionProps) {
  const { model } = useChrome();
  const label = useActionLabel(action);
  return (
    <Menu.Item data-action={action} onClick={() => model.act(action)} {...props}>
      {children ?? label}
    </Menu.Item>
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
  MenuAction,
  Actions,
  Params,
};

/** The selection's parameters as they ask to be laid out: the primary ones on their own,
 *  the rest by group. */
export function useParamLayout(): ParamLayout {
  const { params } = useToolbarState();
  return useMemo(() => layoutParams(params), [params]);
}

/** The selection's actions split between the bar and its menu. */
export function useActionLayout(): ActionLayout {
  const { actions } = useToolbarState();
  return useMemo(() => layoutActions(actions), [actions]);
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

export {
  HoldPopover,
  type HoldPopoverProps,
  hitData,
  isVerticalSide,
  nearestData,
  PICK_INERT_ATTR,
  PICK_SHAPE_ATTR,
  PICK_ZONE_ATTR,
  pickZoneAt,
  useDragSelection,
  useWheel,
} from './hold-popover.tsx';
export {
  browserClipboard,
  browserSampleColor,
  type ChromeClipboard,
  type KeptColors,
  KEPT_LIMIT,
  keptForm,
  localKeptColors,
  type SampleColor,
} from './host.ts';
