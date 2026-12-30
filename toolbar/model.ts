import {
  alphaOf,
  type BrushChange,
  brushControls,
  brushPresets,
  colorChange,
  type ColorRole,
  type Controller,
  type Ground,
  type GroundFields,
  opaqueOf,
  type ParamState,
  type ParamValue,
  type SelectionAction,
  type SelectionStyle,
  sizeChange,
  type SizeMeaning,
  type Style,
  type ToolId,
  withOpacity,
} from '#src/index.ts';

/** A view a toolbar can zoom. A `drawz/dom` `Camera` is one. */
export interface ZoomSource {
  readonly view: { readonly zoom: number };
  readonly min: number;
  readonly max: number;
  zoomBy(factor: number): void;
  actualSize(): void;
  fit(): void;
  subscribe(listener: () => void): () => void;
}

/** A drawing a toolbar can drive: its controller, and word of every change to it. A
 *  `drawz/dom` `Drawing` is one. */
export interface DrawingSource {
  readonly controller: Controller;
  /** The view the drawing is shown through, where it can be zoomed. */
  readonly camera?: ZoomSource | null;
  subscribe(listener: () => void): () => void;
}

/** The zoom, as a toolbar shows it. */
export interface ToolbarZoom {
  /** Pixels a page unit: 1 is actual size. */
  level: number;
  /** Whether it can go no further out, or in. */
  atMin: boolean;
  atMax: boolean;
}

/** Where a toolbar's zoom keys take the view: a step in or out, a page unit to a pixel, or
 *  the whole drawing in it. */
export type ZoomTo = 'in' | 'out' | 'actual' | 'fit';

/** How much a step in or out zooms by. */
export const ZOOM_STEP = 1.6;

/** Zoom `camera` as a toolbar's key asks. */
export function zoomTo(camera: ZoomSource, to: ZoomTo): void {
  if (to === 'in') camera.zoomBy(ZOOM_STEP);
  else if (to === 'out') camera.zoomBy(1 / ZOOM_STEP);
  else if (to === 'actual') camera.actualSize();
  else camera.fit();
}

/** Everything a toolbar shows, read once per change. The same object until something in it
 *  changes, so a reader can compare by identity. */
export interface ToolbarState {
  tool: ToolId;
  /** The pointer being shown in place of a tool, or `null`. */
  pointer: string | null;
  /** Whether something is selected: the style controls then show and change it. */
  held: boolean;
  colorRole: ColorRole;
  /** Opacity included: a marker's, or a mosaic's scrim. */
  color: string;
  /** The selection disagrees about its colour; `color` is one of them. */
  colorMixed: boolean;
  /** The colours the palette offers for {@link colorRole}. */
  swatches: readonly string[];
  /** What the size control stands for: a mosaic's strength while one is in hand or all
   *  that is held, and {@link size} and {@link sizeRange} on its scale. */
  sizeMeaning: SizeMeaning;
  size: number;
  /** The number to print beside the size: a glyph's size where it sizes text. */
  sizeShown: number;
  sizeMixed: boolean;
  sizeRange: { min: number; max: number };
  canUndo: boolean;
  canRedo: boolean;
  empty: boolean;
  /** What can be done to the selection, in the order to offer it. None while a thread is
   *  open: its card offers them, and a bar beside it would say the same twice. */
  actions: readonly SelectionAction[];
  /** What the selection lets the user change, declared by its shapes. */
  params: readonly ParamState[];
  /** What the drawing is made on. */
  ground: Ground;
  /** The next mark's whole style, every role's colour and every tool's own fields, for a
   *  palette that shows more than {@link color} and {@link size}. */
  style: Style;
  /** The selection's style, each field with whether the selection disagrees on it; `null`
   *  with nothing selected. */
  selection: SelectionStyle | null;
  /** The number the Counter tool stamps next. */
  nextCounter: number;
  /** The view's zoom; `null` where the drawing has no camera. */
  zoom: ToolbarZoom | null;
}

/** Whether two answers say the same: the state is rebuilt per change but kept when equal. */
function same(a: ToolbarState, b: ToolbarState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The zoom as shown. A zoom within a thousandth of an end is at it: a pinch never lands exactly. */
function zoomOf(camera: ZoomSource | null): ToolbarZoom | null {
  if (!camera) return null;
  const level = camera.view.zoom;
  return { level, atMin: level <= camera.min * 1.001, atMax: level >= camera.max * 0.999 };
}

function read(c: Controller, camera: ZoomSource | null): ToolbarState {
  const style = c.getStyle();
  const sel = c.selectionStyle();
  const brush = brushControls(c.getTool(), style, sel);
  return {
    tool: c.getTool(),
    pointer: c.getPointer(),
    held: brush.held,
    colorRole: brush.colorRole,
    color: brush.color,
    colorMixed: brush.colorMixed,
    swatches: brushPresets(brush, c.palette()),
    sizeMeaning: brush.sizeMeaning,
    size: brush.size,
    sizeShown: brush.sizeShown,
    sizeMixed: brush.sizeMixed,
    sizeRange: brush.sizeRange,
    canUndo: c.canUndo(),
    canRedo: c.canRedo(),
    empty: c.isEmpty(),
    actions: c.openThread() ? [] : c.selectionActions(),
    params: c.selectionParams(),
    ground: c.ground(),
    style,
    selection: sel,
    nextCounter: c.nextCounterN(),
    zoom: zoomOf(camera),
  };
}

/** Whether `swatch` is the colour shown, opacity aside: a marker's swatch is its opaque ink. */
export function showsColor(swatch: string, color: string): boolean {
  return opaqueOf(swatch).toLowerCase() === opaqueOf(color).toLowerCase();
}

/**
 * A toolbar's state and commands over one drawing, for any UI to draw. Its commands are
 * heard like the drawing's own changes: a controller says nothing about a tool or a colour
 * set on it directly, so a page that does that calls {@link refresh}. It hears the drawing
 * only while something listens, so it needs no disposing.
 */
export class ToolbarModel {
  readonly controller: Controller;
  private readonly source: DrawingSource;
  private current: ToolbarState;
  private readonly listeners = new Set<() => void>();
  private readonly changeListeners = new Set<() => void>();
  private stop: (() => void) | null = null;
  /** The camera being heard, which is another one once the drawing is mounted elsewhere. */
  private heard: { camera: ZoomSource; stop: () => void } | null = null;

  constructor(source: DrawingSource) {
    this.source = source;
    this.controller = source.controller;
    this.current = read(this.controller, this.camera);
  }

  private get camera(): ZoomSource | null {
    return this.source.camera ?? null;
  }

  get state(): ToolbarState {
    if (!this.stop) this.reread();
    return this.current;
  }

  /** Hear every change to {@link state}; the answer stops. */
  subscribe(listener: () => void): () => void {
    return this.listen(this.listeners, listener);
  }

  /** Hear every change to the drawing, shown here or not: a selection moving, which only
   *  something placed beside it cares about. */
  subscribeChanges(listener: () => void): () => void {
    return this.listen(this.changeListeners, listener);
  }

  /** Read the controller again, after the page changed it itself. */
  refresh(): void {
    this.hearCamera();
    for (const listener of this.changeListeners) listener();
    if (!this.reread()) return;
    for (const listener of this.listeners) listener();
  }

  private reread(): boolean {
    const next = read(this.controller, this.camera);
    if (same(next, this.current)) return false;
    this.current = next;
    return true;
  }

  /** Follow the camera there is now, while anything listens. */
  private hearCamera(): void {
    const camera = this.stop ? this.camera : null;
    if (camera === (this.heard?.camera ?? null)) return;
    this.heard?.stop();
    this.heard = camera && { camera, stop: camera.subscribe(() => this.zoomed()) };
  }

  /** The view moved: a pan shows nothing here, and only a zoom is read, as a pinch sends many. */
  private zoomed(): void {
    const zoom = zoomOf(this.camera);
    if (zoom?.level === this.current.zoom?.level) return;
    this.current = { ...this.current, zoom };
    for (const listener of this.listeners) listener();
  }

  private listen(set: Set<() => void>, listener: () => void): () => void {
    set.add(listener);
    if (!this.stop) {
      this.reread();
      this.stop = this.source.subscribe(() => this.refresh());
      this.hearCamera();
    }
    return () => {
      set.delete(listener);
      if (this.listeners.size + this.changeListeners.size > 0) return;
      this.stop?.();
      this.stop = null;
      this.hearCamera();
    };
  }

  setTool(tool: ToolId): void {
    this.controller.setTool(tool);
    this.refresh();
  }

  /** Show a pointer in place of a tool, or `null` to put it away. */
  setPointer(kind: string | null): void {
    this.controller.setPointer(kind);
    this.refresh();
  }

  /** Set the colour the colour control shows: the selection's, or the next mark's in the
   *  role the tool in hand inks with. A marker and a mosaic's wash keep their own opacity,
   *  since a swatch has none. */
  setColor(color: string): void {
    const c = this.controller;
    const brush = c.brush();
    const keepsOpacity = brush.colorRole !== 'color';
    const picked = keepsOpacity ? withOpacity(opaqueOf(color), alphaOf(brush.color)) : color;
    c.applyBrushChange(colorChange(brush, c.getStyle(), picked));
    this.refresh();
  }

  /** Make a colour or size pick as it is ({@link colorChange}, {@link sizeChange}): a picker's
   *  colour carries its own opacity. */
  applyBrush(change: BrushChange): void {
    this.controller.applyBrushChange(change);
    this.refresh();
  }

  /** Set the size control, on whatever it stands for ({@link ToolbarState.sizeMeaning}). */
  setSize(size: number): void {
    const c = this.controller;
    c.applyBrushChange(sizeChange(c.brush(), c.getStyle(), size));
    this.refresh();
  }

  /** Change one of the selection's {@link ToolbarState.params}. */
  setParam(key: string, value: ParamValue): void {
    this.controller.setParam(key, value);
    this.refresh();
  }

  /** Change what the drawing is made on: its colour, pattern, spacing or sheet. */
  setGround(change: GroundFields): void {
    this.controller.setGround(change);
    this.refresh();
  }

  act(action: SelectionAction): void {
    this.controller.selectionAction(action);
    this.refresh();
  }

  /** Zoom the view the drawing is shown through; nothing where it has no camera. */
  zoom(to: ZoomTo): void {
    if (this.camera) zoomTo(this.camera, to);
    this.refresh();
  }

  undo(): void {
    this.controller.undo();
    this.refresh();
  }

  redo(): void {
    this.controller.redo();
    this.refresh();
  }

  clear(): void {
    this.controller.clear();
    this.refresh();
  }
}
