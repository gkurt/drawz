/**
 * `drawz`: the collaborative annotation engine. Framework-agnostic pure TS, so every
 * surface that draws, in a page or natively, shares one implementation. The
 * {@link Controller} is the only API a UI needs.
 */
export { Clock, type Stamp } from './model/clock.ts';
// A style's colour carries its own opacity, so every surface needs the model's arithmetic.
export { alphaOf, hexDigits, opaqueOf, withOpacity } from './model/color.ts';
export type { OutlineCut } from './model/cuts.ts';
export type { ErasedTrail } from './model/erased.ts';
// A surface answers `readTextRun` in these terms; the band's geometry stays in here.
export { lineAt, linesOf, sameLine, type TextRun } from './model/highlight.ts';
export { Scene, type SceneSnapshot } from './model/scene.ts';
export {
  hasContent,
  messageText,
  type Author,
  type AuthorKind,
  type Message,
  type MessagePart,
  type Resolution,
  type SaidPhrase,
  type SentTo,
  type Thread,
  type ThreadArea,
  type ThreadPlace,
  type Transcript,
} from './model/threads.ts';
export type { NewReply, NewThread } from './controller/threads.ts';
export {
  type ActorEntry,
  ASSET_SCHEME,
  type AssetEntry,
  embedDocument,
  parseDocument,
  SCENE_NAMESPACE,
  SceneFormatError,
  serializeDocument,
  toDocument,
  type SceneDocument,
} from './model/document.ts';
export {
  DEFAULT_MARKERS,
  HIGHLIGHT_ALPHA,
  highlightOf,
  DEFAULT_MOSAIC,
  DEFAULT_STYLE,
  IDENTITY_TRANSFORM,
  LOGICAL_WIDTH,
  MARKERS,
  MOSAIC_EFFECTS,
  MOSAIC_STRENGTH_MAX,
  backgroundOf,
  MOSAIC_SCRIM_MAX,
  MOSAIC_SCRIM_MIN,
  MOSAIC_STRENGTH_MIN,
  RULER_UNIT_LABEL,
  RULER_UNITS,
  SIZE_MAX,
  SIZE_MIN,
  comparePaint,
  mosaicOf,
  multiplies,
  paintBand,
  type Bounds,
  type Geometry,
  type ImageBlob,
  type ImageGeometry,
  type Marker,
  type InkBlend,
  type MosaicEffect,
  type MosaicStyle,
  type Point,
  type SegmentCurve,
  type RulerUnit,
  type SegmentMarkers,
  type Shape,
  type ShapeType,
  type Style,
  type TextAlign,
  type TextFace,
  type TextGeometry,
  type Transform,
  NOTE_PIN_PX,
  fromStrokePoints,
  toStrokePoints,
  type StrokeGeometry,
  type StrokePoints,
} from './model/shapes.ts';
export {
  ANCHOR_INHERITANCE,
  ENDPOINT_INHERITANCE,
  GROUP_INHERITANCE,
  targetFramePose,
  type EndpointAnchor,
  type EndpointAnchors,
  type FramePose,
  type FrameRect,
  type FrameSize,
  type FrameTarget,
  type NormalizedPivot,
  type ReferenceFrame,
  type TransformInheritance,
} from './model/frames.ts';
export type { OpBatch, Provisional, PutOp, StrokeProvisional, TransformPreview } from './sync/ops.ts';
export { isShapePut } from './sync/ops.ts';
export { DocSync, type DocSyncAction, type DrawSyncEnvelope } from './sync/docsync.ts';
export { LogFollower, type LogFollowerOptions } from './sync/follow.ts';
export {
  mergeTargets,
  rectTargets,
  snapRect,
  type EdgeMark,
  type MovingEdges,
  type NormRect,
  type SnapOptions,
  type SnapResult,
  type SnapTargets,
} from './model/snap.ts';
export { apply, fromTRS, invert, multiply, scaleTranslate, translation } from './model/matrix.ts';
export { applyTransform, bounds, hitTest, toLocal } from './render/geometry.ts';
export { ImageCache, type BlobPictures, type PictureDecoder } from './render/images.ts';
export { PointerHistory, type MouseActor, type MouseButton, type PointerEvent, type Press } from './pointer/history.ts';
export { REMOTE_BEHIND_SECS, plainPointer, type PointerStyle } from './pointer/style.ts';
export { ARROW_CLEARANCE_PT, builtinPointerAtRest, clearanceFor, NOMINAL_GLYPH_PT, type PointerAtRest } from './pointer/rest.ts';
export {
  BUILTIN_POINTERS,
  type BuiltinPointer,
  builtinPointerStyle,
  isBuiltinPointer,
  marksLive,
  pointerStyles,
  type PointerStylesOptions,
} from './pointer/styles.ts';
export { setCanvasFactory, type CanvasFactory, type ScratchCanvas } from './render/canvas.ts';
export {
  type LiveLayer,
  type LivePointer,
  type PointerPicture,
  type SegmentEnds,
  type Selection,
  type SpinRing,
  type ShapeClip,
} from './render/live.ts';
export {
  hasMosaic,
  NEUTRAL as MOSAIC_NEUTRAL,
  PUNCH as MOSAIC_PUNCH,
  type Backdrop,
  type MosaicSource,
  type PageBox,
} from './render/mosaic.ts';
export { GridReveal, type GridScope } from './render/grid.ts';
export { LiveHandoff, SceneHandoff, type Handoff, type LiveFrame, type PointerPatch, type ShapePatch } from './render/handoff.ts';
export {
  GROUND_PATTERNS,
  GROUND_SPACINGS,
  type Ground,
  type GroundFields,
  type GroundPattern,
  groundIsOpaque,
  groundOf,
  NO_GROUND,
  type SheetSize,
} from './model/ground.ts';
export {
  BACKGROUNDS,
  BONE,
  COLORS,
  DEFAULT_PALETTE,
  hexToRgb,
  markerPresets,
  type Palette,
  paletteOf,
  shade,
  ToneCycler,
  tonesOf,
} from './model/palette.ts';
export { DrawingKeys, NUDGE_BY_ACTION, ORDER_BY_ACTION, type DrawingKeysOptions } from './input/keyboard.ts';
export { DEFAULT_BINDINGS, defaultAction, type DrawingAction } from './input/bindings.ts';
export { cmdOrCtrlHeld, detectPlatform, matchChord, type Platform } from './input/chord.ts';
export { gestureMods } from './input/mods.ts';
export { mergedBefore, type PointerSample } from './input/coalesced.ts';
export { TapCounter } from './input/taps.ts';
export { typeTab } from './input/tab.ts';
export { loadTextFont } from './render/fonts.ts';
export { DEFAULT_LOOK, type Look, look, type LookChange, resetLook, setLook, subscribeLook } from './render/look.ts';
export { TEXT_DEFAULT_SIZE, TEXT_LINE_HEIGHT, textEditorBox, textEntryStyle } from './render/measure.ts';
export {
  toLogical,
  toLogicalRect,
  toScreen,
  viewportForRect,
  viewportForSource,
  viewportScale,
  WINDOW_CANVAS_WIDTH,
  type SourceKind,
  type Viewport,
} from './render/viewport.ts';
export type { SourcePixels } from './render/ruler.ts';
export { EMBEDDED_PX, PLACED_IMAGE_LOGICAL, PREVIEW_PX, placedImageSize } from './render/raster.ts';
export { erases, isDragShape, isToolId, type ToolId } from './tools/tools.ts';
export {
  addStop,
  centred,
  cloneStop,
  colorAt,
  colorStop,
  type Gradient,
  GRADIENT_CENTRE,
  GRADIENT_DEFAULT,
  GRADIENT_PRESETS,
  type GradientChoice,
  gradientCss,
  type GradientOrigin,
  gradientRampCss,
  type GradientShape,
  type GradientStop,
  gradientStops,
  moveOrigin,
  moveStop,
  normalizeGradient,
  originOf,
  removeStop,
  reverseGradient,
  sameGradient,
  settleStop,
  splitEnd,
  turns,
} from './model/gradient.ts';
export type { OrderMove } from './controller/order.ts';
export {
  type BrushChange,
  type BrushControls,
  brushControls,
  brushDefaults,
  brushPresets,
  colorChange,
  type ColorRole,
  type SelectionStylePatch,
  sizeChange,
  type SizeMeaning,
  swatchChange,
} from './controller/brush.ts';
export {
  Controller,
  fontSizeFor,
  instrumentFor,
  type AttachRung,
  type AttachState,
  type ControllerHooks,
  type Instrument,
  type PicturePlace,
  type SelectionStyle,
  type SelectionAction,
  SNAP_DEFAULTS,
  type SnapSettings,
} from './controller.ts';
export { type MarkGroup, type MarkItem } from './controller/clipboard.ts';
export type { Axis } from './controller/arrange.ts';
export { isCarvePreview } from './controller/carve.ts';
export type { CursorIntent } from './controller/cursor.ts';
export { type ParamControl, type ParamDecl, type ParamState, type ParamValue, paramsOf } from './model/params.ts';
export { exportAnnotations, mosaicRegionOf, type CaptureAnnotation, type CaptureMosaic } from './export.ts';
export { draftFromMark, isFault, type Mark, type MarkDraft, type MarkFault, type MarkInput, marksOf, nextCounterN } from './mark.ts';
