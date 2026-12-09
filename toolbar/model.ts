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

/** A drawing a toolbar can drive: its controller, and word of every change to it. A
 *  `drawzee/dom` `Drawing` is one. */
export interface DrawingSource {
  readonly controller: Controller;
  subscribe(listener: () => void): () => void;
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
}

/** Whether two answers say the same: the state is rebuilt per change but kept when equal. */
function same(a: ToolbarState, b: ToolbarState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function read(c: Controller): ToolbarState {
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

  constructor(source: DrawingSource) {
    this.source = source;
    this.controller = source.controller;
    this.current = read(this.controller);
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
    for (const listener of this.changeListeners) listener();
    if (!this.reread()) return;
    for (const listener of this.listeners) listener();
  }

  private reread(): boolean {
    const next = read(this.controller);
    if (same(next, this.current)) return false;
    this.current = next;
    return true;
  }

  private listen(set: Set<() => void>, listener: () => void): () => void {
    set.add(listener);
    if (!this.stop) {
      this.reread();
      this.stop = this.source.subscribe(() => this.refresh());
    }
    return () => {
      set.delete(listener);
      if (this.listeners.size + this.changeListeners.size > 0) return;
      this.stop?.();
      this.stop = null;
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
