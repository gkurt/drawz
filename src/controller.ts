import {
  type AlignEdge,
  alignSelection,
  arrangeOf,
  type Axis,
  distributeSelection,
  flipSelection,
  setLocked,
} from './controller/arrange.ts';
import {
  attachState,
  correctAttachLadder,
  heldIds,
  keepAttachLadder,
  resetAttachRung,
  setAttachAuto,
  setAttachLadder,
  stepAttachRung,
} from './controller/attach.ts';
/**
 * The imperative drawing controller: the single API a UI drives, in any window (a toolbar in
 * the same page, or one in another process over whatever channel the app has). Owns the local
 * {@link Scene}, tool/palette, undo/redo, and turns pointer gestures in logical coordinates
 * into ops applied locally and handed to the transport.
 *
 * Freehand strokes stream live as {@link Provisional} frames and commit on release; other
 * shapes commit on release only. Remote ops/frames come back via `applyRemote*`.
 */
import { aimBandAt, clearBandAim } from './controller/band.ts';
import { applyBrushChange, type BrushChange, type BrushControls, brushOf, type SelectionStylePatch, stepSize } from './controller/brush.ts';
import {
  canPaste,
  canPasteStyle,
  copySelection,
  copyStyle,
  duplicateSelection,
  insertDocument,
  insertMarks,
  type MarkItem,
  paste,
  pasteInPlace,
  pasteStyle,
} from './controller/clipboard.ts';
import { loadDocument } from './controller/commit.ts';
import { beginCrop, canCrop, endCrop } from './controller/crop.ts';
import { type CursorIntent, cursorIntent } from './controller/cursor.ts';
import {
  addReferenceFrame,
  anchorEndpoint,
  attachToReferenceFrame,
  deleteReferenceFrame,
  detachEndpoint,
  detachFromReferenceFrame,
  flattenOrphans,
  groupSelection,
  orphanedShapeIds,
  previewFrameOrphans,
  previewFramePoses,
  removeOrphans,
  settleFramePoses,
  showOrphans,
  ungroupSelection,
  updateReferenceFrame,
} from './controller/frames.ts';
import { groundNow, setGround } from './controller/ground.ts';
import { bakeInk, clear, erase, recordEdit, redo, threadsOfNotes, undo } from './controller/history.ts';
import {
  advanceTransient,
  applyRemoteCursor,
  applyRemoteOps,
  applyRemoteProvisional,
  applyRemoteTransform,
  liveLayer,
  resetScene,
  shapesForRender,
} from './controller/live.ts';
import { type OrderMove, restack } from './controller/order.ts';
import { groupingOf, selectionBarPlace, selectionParams, setParam } from './controller/params.ts';
import { addCounter, addImage, addMark, addText, type DragMods, nextCounterN, patchMark, setText } from './controller/place.ts';
import { cancelStroke, pointerDown, pointerMove, pointerUp, setPointer, setTool } from './controller/pointer.ts';
import {
  deselect,
  editSelectedText,
  getSelectedId,
  getSelectedIds,
  hoverAt,
  hoverControl,
  select,
  selectAll,
  selectedShapes,
  selectionStyle,
  selectPlaced,
  setTextEditing,
  styleSelection,
  takesSelectionAt,
  textAt,
} from './controller/select.ts';
import type { SnapSettings } from './controller/snapping.ts';
import { type ControllerState, createState } from './controller/state.ts';
import {
  addThread,
  deleteMessage,
  deleteThread,
  editMessage,
  type NewReply,
  type NewThread,
  reply,
  resolveThread,
  resolveThreads,
  retitleThread,
} from './controller/threads.ts';
import { nudgeSelection } from './controller/transform.ts';
import type { AttachRung, AttachState, ControllerHooks, Instrument, PicturePlace, SelectionStyle } from './controller/types.ts';
import type { MarkFault, MarkInput } from './mark.ts';
import type { Stamp } from './model/clock.ts';
import { type ActorEntry, type AssetEntry, type SceneDocument, toDocument } from './model/document.ts';
import type { FramePose, FrameRect, FrameSize, FrameTarget, NormalizedPivot, TransformInheritance } from './model/frames.ts';
import type { Ground, GroundFields } from './model/ground.ts';
import type { Palette } from './model/palette.ts';
import type { ParamState, ParamValue } from './model/params.ts';
import type { FrameLink, Scene } from './model/scene.ts';
import { type ImageBlob, NOTE_PIN_PX, type Point, type Shape, type Style } from './model/shapes.ts';
import type { SnapTargets } from './model/snap.ts';
import type { Author, MessagePart, Thread, ThreadPlace } from './model/threads.ts';
import { bounds } from './render/geometry.ts';
import type { LiveLayer } from './render/live.ts';
import type { Viewport } from './render/viewport.ts';
import type { OpBatch, Provisional, TransformPreview } from './sync/ops.ts';
import type { ToolId } from './tools/tools.ts';

export { fontSizeFor, type DragMods } from './controller/place.ts';
export {
  instrumentFor,
  type AttachPhase,
  type AttachRung,
  type AttachState,
  type ControllerHooks,
  type FieldSummary,
  type Instrument,
  type MosaicSummary,
  type PictureKeeper,
  type PicturePlace,
  type SelectionStyle,
} from './controller/types.ts';
export { SNAP_DEFAULTS, type SnapSettings } from './controller/snapping.ts';

/** A verb on the selection, as a surface offers it ({@link Controller.selectionActions}). */
export type SelectionAction =
  | 'duplicate'
  | 'crop'
  | 'crop-done'
  | 'group'
  | 'ungroup'
  | 'delete'
  | 'front'
  | 'forward'
  | 'backward'
  | 'back'
  | `align-${AlignEdge}`
  | 'distribute-x'
  | 'distribute-y'
  | 'flip-x'
  | 'flip-y'
  | 'copy-style'
  | 'paste-style'
  | 'lock'
  | 'unlock'
  | 'resolve'
  | 'reopen';

/** What a selection holding a note does not answer to: a note is where a conversation
 *  stands, so there is no second of it to make, no look to take or give, no angle to mirror
 *  and nothing to cut out, and it stands over the drawing rather than in its stack. */
const NOT_FOR_NOTES: ReadonlySet<SelectionAction> = new Set<SelectionAction>([
  'duplicate',
  'crop',
  'group',
  'ungroup',
  'front',
  'forward',
  'backward',
  'back',
  'flip-x',
  'flip-y',
  'copy-style',
  'paste-style',
]);

export class Controller {
  readonly scene: Scene;
  private readonly ctl: ControllerState;

  constructor(hooks: ControllerHooks) {
    this.ctl = createState(hooks);
    this.scene = this.ctl.scene;
  }

  /** The colours this drawing offers: every toolbar, key and bar reads this one. */
  palette(): Palette {
    return this.ctl.offered;
  }

  setTool(tool: ToolId): void {
    setTool(this.ctl, tool);
  }

  getTool(): ToolId {
    return this.ctl.tool;
  }

  /**
   * Be a pointer, or `null` to stop being one. A pointer is held like a tool: picking one
   * up puts the tool down, and picking a tool up puts the pointer away.
   */
  setPointer(kind: string | null): void {
    setPointer(this.ctl, kind);
  }

  getPointer(): string | null {
    return this.ctl.pointer;
  }

  /**
   * Drop the selection and everything hanging off it: frame, handles, gesture, marker
   * picker. Leaving the surface does this too, or a surface that lets clicks through to what
   * is under it would still paint a frame nobody can touch.
   */
  deselect(): void {
    deselect(this.ctl);
  }

  /** Take hold of every shape on the surface. Returns whether it took anything: with no
   *  tool in hand, or nothing drawn, there is nothing to hold. */
  selectAll(): boolean {
    return selectAll(this.ctl);
  }

  /** Select a single shape by id (or clear with `null`), replacing any selection. */
  select(id: string | null): void {
    select(this.ctl, id);
  }

  /** Select what was just placed: the one shape, so its frame adjusts what was added. */
  selectPlaced(id: string): void {
    selectPlaced(this.ctl, id);
  }

  /** Whether a press at a logical point would take hold of the selection, its handles or the
   *  held ink, rather than put it away: a press chrome over the drawing may let through. */
  takesSelectionAt(pt: Point): boolean {
    return takesSelectionAt(this.ctl, pt);
  }

  /** The topmost text node at a logical point, or null: what a surface opens its editor
   *  on when the Select tool is double-pressed. */
  textAt(pt: Point): string | null {
    return textAt(this.ctl, pt);
  }

  /**
   * Ask this surface to open its editor on the selected text node, and say whether it did:
   * what Enter means with a text box held. One node only, and never over a box already open.
   */
  editSelectedText(): boolean {
    return editSelectedText(this.ctl);
  }

  /** Say which text node this surface has an editor open on, `null` when it closed one. The
   *  editor is the surface's own DOM element; told this, the controller puts the selection
   *  frame away while the box is up and asks for the box back when the tool changes. */
  setTextEditing(id: string | null): void {
    if (setTextEditing(this.ctl, id)) this.ctl.hooks.onChange();
  }

  /**
   * How large the surface draws the page: screen px per logical unit, `viewportScale` of
   * the viewport its pointers map through. A view narrower than the page grows the frame's
   * controls and the hand's reach back to their size on a page-wide one, so a phone's
   * handles take a fingertip ({@link controlGrowth}).
   */
  setViewScale(scale: number): void {
    if (!(scale > 0) || scale === this.ctl.viewScale) return;
    this.ctl.viewScale = scale;
    // A pin is the same size on screen at every zoom.
    this.ctl.scene.setNotePin(NOTE_PIN_PX / scale);
    // The frame's delete handle and turning arc stand off the box by a grown distance.
    if (this.ctl.selectedIds.length > 0) this.ctl.hooks.onChange();
  }

  /** Forget what the pointer was over, for a surface whose pointer left it: the ink it
   *  offered and the frame control it lit. */
  clearHover(): void {
    const changed = hoverAt(this.ctl, null);
    if (hoverControl(this.ctl, null) || changed) this.ctl.hooks.onChange();
  }

  /** The sole selected shape id, or null when nothing or more than one is selected. */
  getSelectedId(): string | null {
    return getSelectedId(this.ctl);
  }

  /** The selected shape ids, pruned of any that no longer exist. */
  getSelectedIds(): string[] {
    return getSelectedIds(this.ctl);
  }

  /** Take the selection onto the drawing's clipboard, and say how many shapes it holds.
   *  Zero means nothing was selected and the clipboard is as it was. */
  copySelection(): number {
    return copySelection(this.ctl);
  }

  /** Whether a paste would put anything down: what a surface asks before taking the
   *  paste chord off whatever else answers for it. */
  canPaste(): boolean {
    return canPaste(this.ctl);
  }

  /** Put another drawing's marks down in this one, centred on `at`, and select what landed:
   *  a drawing read from a file ({@link parseDocument}) added rather than loaded over this
   *  one. Returns the new ids, empty when it has no marks. */
  insertDocument(doc: SceneDocument, at: Point): string[] {
    return insertDocument(this.ctl, doc, at);
  }

  /** Put marks drafted with {@link draftFromMark} down, in the order given, centred on `at`,
   *  each `{ group }` a group, nested as given, as one undo, and select what landed: a
   *  picture read into marks. Returns the new ids. */
  insertMarks(items: MarkItem[], at: Point): string[] {
    return insertMarks(this.ctl, items, at);
  }

  /** Put the clipboard down, offset from where it was copied, and select what landed.
   *  Returns the new ids, empty when the clipboard is. */
  paste(): string[] {
    return paste(this.ctl);
  }

  /** Copy the selection and put it down in one act, leaving the clipboard alone. Returns
   *  the new ids, empty when nothing was selected. */
  duplicateSelection(): string[] {
    return duplicateSelection(this.ctl);
  }

  /** Put the clipboard down where it was copied from, with no offset. */
  pasteInPlace(): string[] {
    return pasteInPlace(this.ctl);
  }

  /** Take the look of what is held — colour, ground, size, a redaction's options — onto
   *  its own clipboard. Returns whether it took one. */
  copyStyle(): boolean {
    return copyStyle(this.ctl);
  }

  /** Whether a style paste has both a look to give and something to give it to. */
  canPasteStyle(): boolean {
    return canPasteStyle(this.ctl);
  }

  /** Wear the copied look, as one undoable action. */
  pasteStyle(): boolean {
    return pasteStyle(this.ctl);
  }

  /** Move the selection by a page-space delta, as an arrow key does: a run of presses on
   *  one selection is one action to take back. Returns whether anything moved. */
  nudgeSelection(dx: number, dy: number): boolean {
    return nudgeSelection(this.ctl, dx, dy);
  }

  /** Move the selection through the paint order, within its own band. Returns whether
   *  anything moved. */
  restack(move: OrderMove): boolean {
    return restack(this.ctl, move);
  }

  /** Make the held shapes one group, and return its frame id (`null` with fewer than two
   *  things to group). A press on any member then takes the whole group. The group hangs
   *  where its pieces do, a window included, and groups held whole nest in it. */
  groupSelection(): string | null {
    return groupSelection(this.ctl);
  }

  /** Take apart the groups held whole, one level, leaving every shape where it is: what was
   *  in a group goes where the group hung. Ink on a window is left alone: that is an
   *  attachment, not a group. */
  ungroupSelection(): boolean {
    return ungroupSelection(this.ctl);
  }

  /** Which of {@link groupSelection} and {@link ungroupSelection} the selection answers to. */
  grouping(): { group: boolean; ungroup: boolean } {
    return groupingOf(this.ctl);
  }

  /** What the selection can change together ({@link ParamDecl}), with its values. */
  selectionParams(): ParamState[] {
    return selectionParams(this.ctl);
  }

  /** Set one of {@link selectionParams} on everything selected that has it. Repeated sets
   *  of one parameter fold into one undo. Returns whether anything changed. */
  setParam(key: string, value: ParamValue): boolean {
    return setParam(this.ctl, key, value);
  }

  /** Where a surface drawing through `v` stands the selection's bar, or null for none now
   *  ({@link ControllerHooks.selectionBar}). */
  selectionBarPlace(v: Viewport): ReturnType<typeof selectionBarPlace> {
    return selectionBarPlace(this.ctl, v);
  }

  /** Delete what is selected, as one undoable action; a locked shape stays. Returns
   *  whether anything went. */
  deleteSelection(): boolean {
    const ids = this.getSelectedIds().filter((id) => !this.ctl.scene.get(id)?.locked);
    if (ids.length === 0) return false;
    erase(this.ctl, ids);
    return true;
  }

  /** Line the held things up on one edge or centre line of their box ({@link alignSelection}). */
  alignSelection(edge: AlignEdge): boolean {
    return alignSelection(this.ctl, edge);
  }

  /** Space three or more held things evenly along an axis. */
  distributeSelection(axis: Axis): boolean {
    return distributeSelection(this.ctl, axis);
  }

  /** Mirror the held shapes across the middle of their box. */
  flipSelection(axis: Axis): boolean {
    return flipSelection(this.ctl, axis);
  }

  /** Lock or unlock what is held ({@link Shape.locked}). */
  setLocked(locked: boolean): boolean {
    return setLocked(this.ctl, locked);
  }

  /** The verbs the selection answers to now, in the order a bar offers them. */
  selectionActions(): SelectionAction[] {
    if (this.ctl.selectedIds.length === 0) return [];
    // A picture being cropped answers to finishing that and nothing else until it is done.
    if (this.ctl.cropId !== null) return ['crop-done'];
    const { group, ungroup } = groupingOf(this.ctl);
    const { movers, locked, unlocked } = arrangeOf(this.ctl);
    const out: SelectionAction[] = ['duplicate'];
    const sel = selectedShapes(this.ctl);
    if (sel.length === 1 && canCrop(sel[0])) out.push('crop');
    if (group) out.push('group');
    if (ungroup) out.push('ungroup');
    out.push('front', 'forward', 'backward', 'back');
    if (movers >= 2) out.push('align-left', 'align-center', 'align-right', 'align-top', 'align-middle', 'align-bottom');
    if (movers >= 3) out.push('distribute-x', 'distribute-y');
    if (movers >= 1) out.push('flip-x', 'flip-y');
    out.push('copy-style');
    if (canPasteStyle(this.ctl)) out.push('paste-style');
    if (unlocked) out.push('lock');
    if (locked) out.push('unlock');
    if (unlocked) out.push('delete');
    const threads = this.heldThreads();
    if (threads.length === 0) return out;
    // Held notes are resolved or opened again together: open ones first, as a sweep over a
    // mix is most likely tidying up.
    const open = threads.some((id) => this.ctl.scene.getThread(id)?.resolved === null);
    const rest = out.filter((a) => !NOT_FOR_NOTES.has(a));
    // Resolving says who did it, and a surface that has not said who it is cannot.
    if (open) return this.ctl.threadAuthor ? ['resolve', ...rest] : rest;
    return ['reopen', ...rest];
  }

  /** The live threads whose notes the pointer is over, as a press would take them. */
  hoveredThreads(): string[] {
    return threadsOfNotes(this.ctl, this.ctl.hoverIds).filter((id) => this.ctl.scene.getThread(id));
  }

  /** The live threads whose notes are held, which a surface rings as held. */
  heldThreads(): string[] {
    return threadsOfNotes(this.ctl, this.getSelectedIds()).filter((id) => this.ctl.scene.getThread(id));
  }

  /** Do one of {@link selectionActions}. Returns whether anything changed. */
  selectionAction(action: SelectionAction): boolean {
    const c = this.ctl;
    switch (action) {
      case 'duplicate':
        return this.duplicateSelection().length > 0;
      case 'crop': {
        const id = getSelectedId(c);
        return id !== null && beginCrop(c, id);
      }
      case 'crop-done':
        return endCrop(c);
      case 'group':
        return this.groupSelection() !== null;
      case 'ungroup':
        return this.ungroupSelection();
      case 'delete':
        return this.deleteSelection();
      case 'front':
      case 'forward':
      case 'backward':
      case 'back':
        return restack(c, action);
      case 'copy-style':
        return copyStyle(c);
      case 'paste-style':
        return pasteStyle(c);
      case 'lock':
        return setLocked(c, true);
      case 'unlock':
        return setLocked(c, false);
      case 'flip-x':
        return flipSelection(c, 'x');
      case 'flip-y':
        return flipSelection(c, 'y');
      case 'distribute-x':
        return distributeSelection(c, 'x');
      case 'distribute-y':
        return distributeSelection(c, 'y');
      case 'resolve':
      case 'reopen': {
        if (action === 'resolve' && !c.threadAuthor) return false;
        return resolveThreads(c, this.heldThreads(), action === 'resolve' ? c.threadAuthor : null);
      }
      case 'align-left':
      case 'align-center':
      case 'align-right':
      case 'align-top':
      case 'align-middle':
      case 'align-bottom':
      default:
        return alignSelection(c, action.slice('align-'.length) as AlignEdge);
    }
  }

  /** Step the size the palette's slider is pointed at — the selection's, the brush's, or a
   *  redaction's coarseness. Returns whether anything changed. */
  stepSize(delta: number): boolean {
    return stepSize(this.ctl, delta);
  }

  /** What the palette's colour and size controls show for the tool in hand and the
   *  selection: see `brushControls`. */
  brush(): BrushControls {
    return brushOf(this.ctl);
  }

  /** Make what `colorChange` or `sizeChange` answered: the selection restyled as one undo,
   *  or the next mark's style. */
  applyBrushChange(change: BrushChange): void {
    applyBrushChange(this.ctl, change);
  }

  /** Whether the Select tool has hold of something Escape should back out of: a reshaping
   *  gesture. A surface that never takes keyboard focus asks this of an Escape the app
   *  hears globally. */
  isTransforming(): boolean {
    return (
      this.ctl.xform !== null ||
      this.ctl.spanDrag !== null ||
      this.ctl.cropDrag !== null ||
      // A sweep in flight is a gesture Escape backs out of, not a tool it puts down.
      this.ctl.marquee !== null
    );
  }

  /** Whether an image is held in crop mode: what Enter and Escape end before anything else. */
  isCropping(): boolean {
    return this.ctl.cropId !== null;
  }

  /** Leave crop mode, keeping every crop it made. Returns whether it was on. */
  endCrop(): boolean {
    return endCrop(this.ctl);
  }

  /** The selection's style for the palette inspector, or null. Size reads a text node's
   *  font size (the glyph the slider scales), stroke/outline width otherwise. */
  selectionStyle(): SelectionStyle | null {
    return selectionStyle(this.ctl);
  }

  /** Restyle the selection as one undoable action, the palette inspector's edit path. A
   *  text node's `fontSize` tracks the size; mosaic options reach mosaics only. Leaves the
   *  global palette untouched. */
  styleSelection(patch: SelectionStylePatch): void {
    styleSelection(this.ctl, patch);
  }

  setStyle(patch: Partial<Style>): void {
    this.ctl.palette = { ...this.ctl.palette, ...patch };
  }

  getStyle(): Style {
    return { ...this.ctl.palette };
  }

  /** `by` says what pressed ({@link instrumentFor} maps a DOM `pointerType`). It decides
   *  only whether the attachment ladder is on screen for this gesture. `taps` is the press
   *  count (a DOM `detail`): a second press drills into the mark under it. */
  pointerDown(
    pt: Point,
    opts?: {
      additive?: boolean;
      secondary?: boolean;
      by?: Instrument;
      taps?: number;
      /** Alt at the press: a move drags copies and leaves the originals behind. */
      duplicate?: boolean;
      /** The press is the Select tool's whatever is in hand, for somewhere nothing may be
       *  drawn: it takes hold of ink, starts a marquee, and a tap there deselects. */
      selecting?: boolean;
    },
  ): void {
    pointerDown(this.ctl, pt, opts);
  }

  /** `aspect` is Shift, `snap` ⌘ or Ctrl (`gestureMods`) and `fromPivot` Alt: keep the
   *  ratio, hold a move to an axis or step an angle; snap an edge onto a line; or hold the
   *  pivot instead of the opposite corner. They constrain a shape being drawn as well as one being reshaped, so the
   *  release reads them too. */
  /** `before`: the samples a browser merged into this move, oldest first, `pt` not among
   *  them (`getCoalescedEvents`). A stroke takes them all; everything else answers `pt`. */
  pointerMove(pt: Point, opts?: DragMods & { fromPivot?: boolean }, before?: readonly Point[]): void {
    pointerMove(this.ctl, pt, opts, before);
  }

  pointerUp(pt: Point, opts?: DragMods): void {
    pointerUp(this.ctl, pt, opts);
  }

  /** Abort the in-flight gesture without committing, e.g. when a second finger turns the
   *  interaction into a pan/zoom. An eraser drag keeps what it erased (undoable); a draft
   *  is discarded and any streamed provisional retracted. */
  cancelStroke(): void {
    cancelStroke(this.ctl);
  }

  /** Add a text shape at a logical point and return its id; the app drives entry then
   *  calls {@link setText}. The font size follows the pen size unless overridden. */
  addText(x: number, y: number, fontSize?: number): string {
    return addText(this.ctl, x, y, fontSize);
  }

  /** Update a text shape's content. */
  setText(id: string, text: string): void {
    setText(this.ctl, id, text);
  }

  /** Place an auto-incrementing numbered badge at a logical point. The radius follows the
   *  pen size; the number resets on {@link clear}. */
  addCounter(x: number, y: number): string {
    return addCounter(this.ctl, x, y);
  }

  /** The next counter number, one past the highest live counter. Derived so it stays
   *  correct across delete/renumber, undo/redo and remote ops. Public for toolbar previews. */
  nextCounterN(): number {
    return nextCounterN(this.ctl);
  }

  /**
   * Add an image centred on a logical point: `src` is what every peer paints from the
   * moment the op lands, `blob` is what a peer holding the full pixels paints instead.
   *
   * `w`x`h` is the picture's own size, unless `constrained` says the user drew the box
   * ({@link ControllerHooks.pickImage}) — then it is the area, freely reshaped, with the
   * picture centred inside it at its own proportions.
   */
  addImage(src: string, w: number, h: number, cx: number, cy: number, blob?: ImageBlob, constrained = false): string {
    return addImage(this.ctl, src, w, h, cx, cy, blob, constrained);
  }

  /**
   * Place a mark described in final absolute coordinates (see `./mark.ts`): the one
   * authoring door that is not a gesture. The id, paint order and stamp are still minted
   * here, since a caller cannot invent them without colliding with the document.
   */
  addMark(input: MarkInput): { id: string } | MarkFault {
    return addMark(this.ctl, input);
  }

  /**
   * Change an existing mark, touching only the field groups the input names, so a peer
   * moving the same shape at the same time loses nothing.
   */
  patchMark(id: string, input: MarkInput): { id: string } | MarkFault {
    return patchMark(this.ctl, id, input);
  }

  undo(): void {
    undo(this.ctl);
  }

  redo(): void {
    redo(this.ctl);
  }

  /** Erase specific shapes as one undoable action. Deleting a counter renumbers the
   *  survivors. Unknown ids are ignored. */
  erase(ids: string[]): void {
    erase(this.ctl, ids);
  }

  /** Erase every visible shape, and every comment thread, as one undoable action. With
   *  `keepOpenThreads` the threads not yet resolved stay. */
  clear(opts: { keepOpenThreads?: boolean } = {}): void {
    clear(this.ctl, opts);
  }

  /** The live comment threads, oldest first. */
  threads(): Thread[] {
    return this.ctl.scene.threads();
  }

  /** A live comment thread, or `null`. */
  thread(id: string): Thread | null {
    return this.ctl.scene.getThread(id);
  }

  /** Start a comment thread with its first message, as one undoable action. Answers the
   *  new ids, or `null` when the message says nothing. */
  addThread(input: NewThread): { thread: string; message: string } | null {
    const made = addThread(this.ctl, input);
    // A note is selected the moment it is placed, as every placed shape is, and the thread
    // just written in stays open on it.
    const note = made ? this.ctl.scene.noteOf(made.thread) : null;
    if (note) this.openNote(note.id);
    return made;
  }

  /** Add a message to a thread, nested under `replyTo` when given. Answers its id. */
  reply(threadId: string, input: NewReply): string | null {
    return reply(this.ctl, threadId, input);
  }

  /** Rewrite what a message says. Anyone may, whoever wrote it. */
  editMessage(id: string, parts: MessagePart[]): boolean {
    return editMessage(this.ctl, id, parts);
  }

  /** Delete one message. Anyone may. */
  deleteMessage(id: string): boolean {
    return deleteMessage(this.ctl, id);
  }

  /** Delete a whole thread, as one undoable action. */
  deleteThread(id: string): boolean {
    return deleteThread(this.ctl, id);
  }

  /** Mark a thread done by `by`, or open it again with `null`, as one undoable action. */
  resolveThread(id: string, by: Author | null): boolean {
    return resolveThread(this.ctl, id, by);
  }

  /** The thread that is open: the one whose pin was clicked, while its note is the one thing
   *  held. Holding a note any other way — a sweep, Select All, its area's edge — opens
   *  nothing. */
  openThread(): string | null {
    const id = getSelectedId(this.ctl);
    if (!id || id !== this.ctl.openNote) return null;
    const [thread] = threadsOfNotes(this.ctl, [id]);
    return thread && this.ctl.scene.getThread(thread) ? thread : null;
  }

  /** Open a thread on its note, as a click on its pin does; `null` lets go of what is held. */
  selectThread(id: string | null): void {
    const note = id ? this.ctl.scene.noteOf(id) : null;
    if (note) this.openNote(note.id);
    else select(this.ctl, null);
  }

  /** Close the open thread's card and keep its note held, as one chosen with the Select tool. */
  closeThread(): void {
    if (this.ctl.openNote === null) return;
    this.ctl.openNote = null;
    this.ctl.hooks.onChange();
  }

  /** Hold a note alone and open its thread. */
  private openNote(id: string): void {
    select(this.ctl, id);
    this.ctl.openNote = id;
    this.ctl.hooks.onChange();
  }

  /** Who resolving a held note's thread from the selection's verbs is done as, and who a
   *  thread layer writes as. */
  setThreadAuthor(author: Author | null): void {
    this.ctl.threadAuthor = author;
    this.ctl.hooks.onChange();
  }

  /** Who this surface writes and resolves threads as, or `null` before it has said. */
  threadAuthor(): Author | null {
    return this.ctl.threadAuthor;
  }

  /** Where the Comment tool asked for a new thread, when the app took no
   *  {@link ControllerHooks.placeComment} of its own: a thread layer opens its composer here. */
  commentDraft(): ThreadPlace | null {
    return this.ctl.commentDraft;
  }

  /** The composer the Comment tool asked for was posted or let go of. */
  dropCommentDraft(): void {
    if (!this.ctl.commentDraft) return;
    this.ctl.commentDraft = null;
    this.ctl.hooks.onChange();
  }

  /** Where the Image tool asked for a picture, when the app took no
   *  {@link ControllerHooks.pickImage} of its own: a chooser of the page's offers where the
   *  picture may come from, here. */
  pictureAsk(): PicturePlace | null {
    return this.ctl.pictureAsk;
  }

  /** Hold a place for a picture for the page's chooser, as the Image tool does without a
   *  {@link ControllerHooks.pickImage}: for a `pickImage` that decides only sometimes to ask. */
  askPicture(place: PicturePlace): void {
    this.ctl.pictureAsk = place;
    this.ctl.hooks.onChange();
  }

  /** The picture asked for was placed, or the asking let go of. */
  dropPictureAsk(): void {
    if (!this.ctl.pictureAsk) return;
    this.ctl.pictureAsk = null;
    this.ctl.hooks.onChange();
  }

  /** When and onto what a moved, resized or drawn mark snaps; see {@link SnapSettings}. */
  setSnapping(change: Partial<SnapSettings>): void {
    this.ctl.snapping = { ...this.ctl.snapping, ...change };
    this.ctl.hooks.onChange();
  }

  snapping(): Readonly<SnapSettings> {
    return this.ctl.snapping;
  }

  /**
   * The lines a surface found in the picture under the drawing, in page units, read each
   * time a gesture snaps; `null` for none. A surface over a backdrop sets this itself (its
   * `edges` option); the app's own lines stay {@link ControllerHooks.snapLines}.
   */
  setPictureLines(read: (() => SnapTargets | null) | null): void {
    this.ctl.pictureLines = read;
  }

  /** Name a thread; an empty title takes its name away. Not undone, like a message. */
  retitleThread(id: string, title: string): boolean {
    return retitleThread(this.ctl, id, title);
  }

  /** What the drawing is made on: its ground over the app's default (`ground.ts`). */
  ground(): Ground {
    return groundNow(this.ctl);
  }

  /** Change the ground's colour, pattern, spacing or sheet, as one undoable action that
   *  reaches every peer. False when it was already so. */
  setGround(change: GroundFields): boolean {
    return setGround(this.ctl, change);
  }

  /**
   * The part of the page that is the drawing, in page units: the sheet where there is one,
   * else the box round every mark, or `null` with none. What a view fits and an export takes.
   */
  extent(): { x: number; y: number; w: number; h: number } | null {
    const sheet = groundNow(this.ctl).sheet;
    if (sheet) return { x: 0, y: 0, w: sheet.w, h: sheet.h };
    let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const shape of this.ctl.scene.resolvedShapes()) {
      const b = bounds(shape);
      box = box
        ? {
            minX: Math.min(box.minX, b.minX),
            minY: Math.min(box.minY, b.minY),
            maxX: Math.max(box.maxX, b.maxX),
            maxY: Math.max(box.maxY, b.maxY),
          }
        : b;
    }
    return box ? { x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY } : null;
  }

  /** The drawing as a portable `drawz/scene@1` document. Tombstones travel with it, so
   *  exported annotation ids survive a round trip. */
  toDocument(options: { savedAt?: string; actors?: ActorEntry[]; assets?: Record<string, AssetEntry> } = {}): SceneDocument {
    return toDocument(this.ctl.scene.snapshot(), options);
  }

  /**
   * Replace the drawing with `doc`, as a fresh authored write. Not a merge: the
   * document's stamps come from another clock and a peer would discard half of them, so
   * every record is re-stamped here and streamed as ordinary edits. Re-stamping walks the
   * records in original creation order, tombstones included, so exported annotation ids
   * mean the same after a round trip.
   *
   * Records that never completed into a shape are dropped: a replace has no partner op in
   * flight. Reference frames are replaced too but are not part of the undo entry. Undo
   * history is dropped. Confirming a replace of a non-empty drawing is the caller's job.
   */
  loadDocument(doc: SceneDocument): void {
    loadDocument(this.ctl, doc);
  }

  hasShapes(): boolean {
    return this.ctl.scene.shapes().length > 0;
  }

  /**
   * Keep an edit the app made beside the drawing in the drawing's history, so Undo and Redo
   * walk through both in the order they were made: the app has made it, and `undo` and
   * `redo` take it back and make it again. Edits under the same `fold` within a moment of
   * each other are one action, as a colour wheel turned is one choice.
   */
  recordEdit(edit: { undo: () => void; redo: () => void }, fold?: string): void {
    recordEdit(this.ctl, edit, fold);
  }

  /**
   * Take every mark away as part of an edit the app has made, as one action with it: the
   * marks are in the app's picture now, and Undo gives them back as they were. A comment
   * thread stays, moved to where `place` puts the box it is about (page units).
   */
  bakeInk(edit: { undo: () => void; redo: () => void }, place?: (box: FrameRect) => FrameRect): void {
    bakeInk(this.ctl, edit, place);
  }

  /** End what the hand is in the middle of, before the app acts on the drawing as it stands:
   *  an open text box is submitted, a gesture is dropped and the selection let go. */
  settle(): void {
    if (this.ctl.textEditing) this.ctl.hooks.closeTextEditor?.();
    cancelStroke(this.ctl);
    deselect(this.ctl);
  }

  /** Whether there's an action to undo. */
  canUndo(): boolean {
    return this.ctl.undoStack.length > 0;
  }

  /** Whether there's an undone action to redo. */
  canRedo(): boolean {
    return this.ctl.redoStack.length > 0;
  }

  /** Whether the scene has no ink and no comment thread. Aids do not count
   *  ({@link isTransientType}): this is what asks before work is discarded, and a ruler is not
   *  work, where a thread is. {@link clear} still takes them. */
  isEmpty(): boolean {
    return this.ctl.scene.shapes().length === 0 && this.ctl.scene.threads().length === 0;
  }

  /** Create a non-rendering {@link ReferenceFrame} and return its id. `size` is the base
   *  box child transforms are expressed against, `pivot` the point `pose.x/y` pins in the
   *  space the frame lives in: the page, or `parent`'s. Frames don't render, take paint
   *  order, consume an annotation id, or enter undo. */
  addReferenceFrame(size: FrameSize, pivot: NormalizedPivot, pose: FramePose, parent: FrameLink | null = null): string {
    return addReferenceFrame(this.ctl, size, pivot, pose, parent);
  }

  /** Re-pose a frame, moving every attached shape per its policy. Not undoable. Throws
   *  `RangeError` for an unknown frame. */
  updateReferenceFrame(id: string, pose: FramePose): void {
    updateReferenceFrame(this.ctl, id, pose);
  }

  /** Attach shapes to a frame under one inheritance policy, preserving visible geometry:
   *  page-space transforms become frame-local, written with `parentId` and
   *  `transformInheritance` under one stamp. One undo entry. Throws `RangeError` before
   *  mutating if the frame or any shape is unknown. */
  attachToReferenceFrame(shapeIds: string[], frameId: string, inheritance: TransformInheritance): void {
    attachToReferenceFrame(this.ctl, shapeIds, frameId, inheritance);
  }

  /** Detach shapes from their frame, baking the resolved page-space transform into the
   *  stored one. One undo entry. Top-level shapes are skipped; throws `RangeError` for an
   *  unknown shape. */
  detachFromReferenceFrame(shapeIds: string[]): void {
    detachFromReferenceFrame(this.ctl, shapeIds);
  }

  /** Tombstone a frame. Everything bound to it, frames included, is released first, geometry
   *  preserved, in the same batch, so nothing dangles off a dead frame. Throws `RangeError` for an
   *  unknown frame. Not undoable; clears the redo stack so nothing can re-bind to the tombstone. */
  deleteReferenceFrame(id: string): void {
    deleteReferenceFrame(this.ctl, id);
  }

  /** Pin one end of a segment to a reference frame, so an arrow spans two elements that
   *  move independently. `at` is a point in the frame's base box; omit it to pin where the
   *  end is now. Any whole-shape attachment is baked away in the same op. One undo entry.
   *  Throws `RangeError` for an unknown shape or frame, or a non-segment. */
  anchorEndpoint(shapeId: string, end: 'a' | 'b', frameId: string, at?: Point): void {
    anchorEndpoint(this.ctl, shapeId, end, frameId, at);
  }

  /** Unpin one end, leaving it where it was drawn. Throws `RangeError` for an unknown shape. */
  detachEndpoint(shapeId: string, end: 'a' | 'b'): void {
    detachEndpoint(this.ctl, shapeId, end);
  }

  /**
   * Whether a rung nobody chose is guessed, or is simply the source. Choosing is unchanged
   * either way; this turns off the two rules that answer when the user has not: the
   * tool's default ({@link defaultRungIndex}) and the mark's fit ({@link fitAttachToMark}).
   * Both guess which of the things under a mark was meant, and a wrong guess quietly moves
   * ink somewhere nobody drew it. Off, the answer is the source ({@link SOURCE_RUNG}).
   * Also moves the rung that keeps quiet ({@link quietRung}).
   */
  setAttachAuto(on: boolean): void {
    setAttachAuto(this.ctl, on);
  }

  /**
   * What the pointer is over now, outermost rung first, or `null`. The app sets it before
   * every `pointerDown` and `pointerMove`; what a live gesture does with it is decided here:
   * a shape belongs to where it started, so a live gesture keeps its origin's ladder, except
   * an arrow's second end, which is a second answer and follows the pointer.
   *
   * A chosen rung survives by identity, so a re-resolved ladder can't pull the answer back
   * to the default under a still pointer; off it, its depth survives ({@link carriedRungIndex}).
   *
   * Before any gesture this opens a hovering session (placing tools only), so the wheel and
   * the panel work before the first stroke and the press inherits the choice.
   *
   * `at` is the pointer's page position, for {@link ATTACH_LEAVE_SLOP}. `by` rides this call
   * because it opens the hovering session, and a hovering pen needs its offer on screen
   * before anything is pressed.
   */
  setAttachLadder(rungs: AttachRung[] | null, at?: Point, opts?: { by?: Instrument }): void {
    setAttachLadder(this.ctl, rungs, at, opts);
    // The Highlighter asks what writing the pointer is over, so the element a band would
    // land on is outlined before anything is drawn ({@link aimBandAt}).
    if (at) aimBandAt(this.ctl, at);
  }

  /**
   * Ask what writing a hovering Highlighter is over, for a surface with no attachment
   * ladder to hang the answer on. A live screen asks through {@link setAttachLadder}, and
   * the ladder's own outline is what says which element a band would land on; a still has
   * no elements, so an editor over one asks here and hands {@link bandAim} to the live
   * layer. `null` when the pointer leaves.
   */
  aimBand(at: Point | null): void {
    if (at) aimBandAt(this.ctl, at);
    else clearBandAim(this.ctl);
  }

  /** The line of the picture's writing a band would be laid on if the pointer pressed now,
   *  in page units, or `null` for a pointer that is not over it ({@link aimBand}). A text
   *  node in the drawing is outlined on the live layer instead ({@link LiveLayer.bandAim}). */
  bandAim(): FrameRect | null {
    const aim = this.ctl.bandAim;
    return aim && !aim.node ? aim.run.rect : null;
  }

  /** The shapes a gesture has hold of: what a drag is moving, written into the scene on every
   *  step and committed on release. A painter that lags the hand leaves these to one that
   *  keeps up. */
  heldIds(): readonly string[] {
    return heldIds(this.ctl);
  }

  /**
   * Replace the ladder under a placement already begun, when the surface learns a moment
   * after the press that its tree named the wrong window there. The same press, answered
   * correctly; outside a placement the same as {@link setAttachLadder}.
   */
  correctAttachLadder(rungs: AttachRung[] | null, at?: Point): void {
    correctAttachLadder(this.ctl, rungs, at);
  }

  /**
   * Walk the ladder: `delta` positive inward, negative outward. Clamped at both ends
   * rather than wrapping. During a placement this only chooses; the attachment happens on
   * commit and the session ends there ({@link AttachPhase}). For a selection the release
   * applies it as one undoable action.
   */
  stepAttachRung(delta: number): void {
    stepAttachRung(this.ctl, delta);
  }

  /**
   * Take back the standing answer and let the guessing have the ladder again: the wheel's
   * undo. A chosen rung is deliberately hard to shake off ({@link attachChoice}), so this
   * is the only way short of picking a tool that places nothing. Applied to the session in
   * hand too, since the ladder on screen is the one the user means; for held ink that
   * re-homes on release if the rung moved.
   */
  resetAttachRung(): void {
    resetAttachRung(this.ctl);
  }

  /** What the outline and the rung panel draw, or `null`. Live even while
   *  {@link AttachState.shown} is false: that flag is about the chrome, and the wheel must
   *  still be able to bring it back. */
  attachState(): AttachState | null {
    return attachState(this.ctl);
  }

  /**
   * The user is working the panel: keep it on screen. A slow swipe must not have the
   * panel vanish from under the hand. Rides the same linger a step does.
   */
  keepAttachLadder(): void {
    keepAttachLadder(this.ctl);
  }

  /** Where the world says the targets are now, applied as a live override on every bound
   *  frame, committing nothing ({@link Scene.previewFramePoses}). `clip` is how much of
   *  each target shows ({@link Scene.previewFrameClips}); it rides the same call because
   *  a window's position and what covers it are one read, and a frame apart would show
   *  ink clipped to where its window used to be. */
  previewFramePoses(poses: { frameId: string; pose: FramePose; clip?: FrameRect[] | null }[]): void {
    previewFramePoses(this.ctl, poses);
  }

  /** Where a shape may be painted on a live screen: the visible parts of what it is
   *  attached to, or `null` for anywhere. See {@link Scene.clipOf} for why an export never clips. */
  clipOf(shape: Shape): FrameRect[] | null {
    return this.ctl.scene.clipOf(shape);
  }

  /** Commit the live poses in effect as ordinary frame ops. Called only by the surface
   *  whose app tracks the targets, once motion stops, so live overrides and committed poses can't race. */
  settleFramePoses(): void {
    settleFramePoses(this.ctl);
  }

  /** Which targets this drawing hangs off, so the app can ask whatever tracks them to report
   *  only those. */
  boundTargets(): { frameId: string; target: FrameTarget }[] {
    return this.ctl.scene.boundTargets();
  }

  /** Which frames follow something that no longer exists, so their ink stops being
   *  painted ({@link Scene.previewFrameOrphans}). Applied like a pose, committing nothing.
   *  Orphans are dropped from the selection: handles around invisible ink control nothing. */
  previewFrameOrphans(frameIds: Iterable<string>): void {
    previewFrameOrphans(this.ctl, frameIds);
  }

  /** Paint orphaned ink anyway. A view choice this surface makes for itself. */
  showOrphans(on: boolean): void {
    showOrphans(this.ctl, on);
  }

  /** Whether orphaned ink is being shown anyway. */
  orphansShown(): boolean {
    return this.ctl.scene.orphansAreShown();
  }

  /** Every shape whose target is gone. */
  orphanedShapeIds(): string[] {
    return orphanedShapeIds(this.ctl);
  }

  /** Every shape hidden because its window is covered outright, which nothing here acts on
   *  ({@link Scene.coveredShapeIds}). */
  coveredShapeIds(): string[] {
    return this.ctl.scene.coveredShapeIds();
  }

  /** Leave orphaned ink on the page where it last was, as top-level ink. Undoable. */
  flattenOrphans(): void {
    flattenOrphans(this.ctl);
  }

  /** Throw orphaned ink away. Undoable. */
  removeOrphans(): void {
    removeOrphans(this.ctl);
  }

  /**
   * Drop the whole scene without authoring anything: the sync protocol's epoch reset. No
   * ops, no tombstones; the replacement arrives as remote ops. The id counters and clock
   * survive: old ids may exist in other sources' logs, and a stamp never moves backwards.
   */
  resetScene(): void {
    resetScene(this.ctl);
  }

  applyRemoteOps(batch: OpBatch): void {
    applyRemoteOps(this.ctl, batch);
  }

  applyRemoteProvisional(p: Provisional): void {
    applyRemoteProvisional(this.ctl, p);
  }

  /**
   * A peer's pointer moved or changed kind. The press edge is derived from a stream that
   * only states the level, so a dropped sample costs one frame rather than a trail that
   * never starts or ends. `opts.color` absent takes the kind's.
   */
  applyRemoteCursor(
    author: string,
    x: number,
    y: number,
    opts?: { kind?: string | null; down?: boolean; color?: string | null; pressure?: number },
  ): void {
    applyRemoteCursor(this.ctl, author, x, y, opts);
  }

  /** A peer's live placement preview. Each frame replaces that author's whole set; `done`
   *  drops it. Substituted by {@link shapesForRender} so the drag animates. */
  applyRemoteTransform(frame: TransformPreview): void {
    applyRemoteTransform(this.ctl, frame);
  }

  /** The committed shapes to paint on the base layer, in page space, with any peer's
   *  in-flight preview substituted for the resolved transform (and span). A preview is
   *  already page-space, so it replaces rather than composes through the frame.
   *
   *  In-flight mosaic and spotlight drafts come along in paint position: they paint under the
   *  ink, and left on the live layer above it would hide or dim the marks for the length of
   *  the drag. */
  shapesForRender(): Shape[] {
    return shapesForRender(this.ctl);
  }

  /** The transient layer for this frame: local draft, peers' drafts and provisional
   *  strokes, pointers, and unexpired remote cursors. */
  liveLayer(): LiveLayer {
    return liveLayer(this.ctl);
  }

  /** What the pointer should look like over the surface now ({@link CursorIntent}), for a
   *  surface drawing the page at `scale` screen px per logical unit. */
  cursor(scale: number, at?: Point): CursorIntent {
    return cursorIntent(this.ctl, scale, at);
  }

  /** Whether more frames are needed for time-based transient animation (a trail draining,
   *  a ladder's linger). The app keeps its redraw loop alive while this returns true. */
  advanceTransient(): boolean {
    return advanceTransient(this.ctl);
  }

  /** Stamp helper exposed for tests. */
  tick(): Stamp {
    return this.ctl.clock.tick();
  }
}
