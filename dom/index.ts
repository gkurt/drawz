/**
 * `drawzee/dom`: a drawing shown in a page with no UI of its own. {@link createDrawing} makes
 * the controller a toolbar drives (and `subscribe`s to); `mount` shows it in a container,
 * taking the pointer, the keys, the text box and the picture picker. Everything a page would
 * rather do itself is an option.
 *
 * A page that owns its controller mounts with {@link mountSurface}; one whose canvases are
 * its own still takes the press handling ({@link PointerInput}) and the text box
 * ({@link TextBox}).
 */
export { type Arrival, arrivalOf, type ArrivalOptions, DROP_ATTR, land, type PlaceImage, type ReadSvg } from './arrive.ts';
export { svgMarks } from './svg-marks.ts';
export { DRAWZEE_ATTR } from './attr.ts';
export { type Camera, type CameraOptions, fitted, type View, viewportOf } from './camera.ts';
export { browserCursor, type CursorGlyph, cursorKit, LUCIDE_CURSOR_GLYPHS, toolCursor } from './cursor.ts';
export { createDrawing, type Drawing, type DrawingHooks, type MountOptions } from './drawing.ts';
export { memoryMedia, type ThreadMedia } from './media.ts';
export { mapCentredOn, mapCut, mapFrame, type MapRegion, mapWindow, paintMap } from './map.ts';
export { backdropEdges, type BackdropEdges, type EdgeSnapOptions, type EdgeSource } from './edges.ts';
export { embedPicture, pickPicture, placePicture, type EmbeddedPicture, type EmbedOptions } from './pick.ts';
export { grabScreenPicture, offersScreenPicture, type ScreenPictureOptions } from './screen.ts';
export {
  cameraSource,
  fileSource,
  offeredSources,
  type PictureSource,
  type PictureSourceKind,
  screenSource,
  touchDevice,
  webPictureSources,
} from './sources.ts';
export { PointerInput, type PointerInputOptions, type TextEntry } from './pointer.ts';
export { mountSurface, paintClipped, type PointerHooks, type Surface, type SurfaceOptions } from './surface.ts';
export { TextBox, type TextBoxOptions } from './text-box.ts';
export {
  browserRecorder,
  type BrowserRecorderOptions,
  VOICE_BARS,
  type VoiceClip,
  type VoiceLive,
  voicePeaks,
  type VoiceRecorder,
  type VoiceRecording,
} from './voice.ts';
