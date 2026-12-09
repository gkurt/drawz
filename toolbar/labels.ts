import {
  type ColorRole,
  DEFAULT_BINDINGS,
  detectPlatform,
  type DrawingAction,
  type ParamDecl,
  type Platform,
  type SelectionAction,
  type SizeMeaning,
  type ToolId,
} from '#src/index.ts';

/** English names for the tools: the fallback an app's own words replace. */
export const TOOL_LABELS: Readonly<Record<ToolId, string>> = {
  none: 'No tool',
  select: 'Select',
  pen: 'Pen',
  brush: 'Brush',
  highlighter: 'Highlighter',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  text: 'Text',
  callout: 'Callout',
  counter: 'Counter',
  stamp: 'Stamp',
  mosaic: 'Mosaic',
  spotlight: 'Spotlight',
  magnifier: 'Magnifier',
  ruler: 'Ruler',
  eraser: 'Eraser',
  deleter: 'Deleter',
  image: 'Image',
  comment: 'Comment',
};

/** English names for what can be done to a selection. */
export const ACTION_LABELS: Readonly<Record<SelectionAction, string>> = {
  duplicate: 'Duplicate',
  crop: 'Crop',
  'crop-done': 'Finish cropping',
  group: 'Group',
  ungroup: 'Ungroup',
  delete: 'Delete',
  front: 'Bring to front',
  forward: 'Bring forward',
  backward: 'Send backward',
  back: 'Send to back',
  'align-left': 'Align left',
  'align-center': 'Align centers',
  'align-right': 'Align right',
  'align-top': 'Align top',
  'align-middle': 'Align middles',
  'align-bottom': 'Align bottom',
  'distribute-x': 'Space evenly across',
  'distribute-y': 'Space evenly down',
  'flip-x': 'Flip horizontally',
  'flip-y': 'Flip vertically',
  'copy-style': 'Copy style',
  'paste-style': 'Paste style',
  lock: 'Lock',
  unlock: 'Unlock',
  resolve: 'Resolve',
  reopen: 'Reopen',
};

/** The history buttons a toolbar offers beside the tools. */
export type HistoryAction = 'undo' | 'redo' | 'clear';

export const HISTORY_LABELS: Readonly<Record<HistoryAction, string>> = {
  undo: 'Undo',
  redo: 'Redo',
  clear: 'Clear',
};

/** A key spelled out as a sentence: `cornerRadius` or `corner-radius` → "Corner radius". */
function spell(key: string): string {
  const words = key
    .replace(/([A-Z])/g, ' $1')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** English names for the built-in parameters, by key, a name they share across shapes. */
const PARAM_LABELS: Readonly<Record<string, string>> = {
  color: 'Color',
  fill: 'Fill',
  secondary: 'Secondary',
  width: 'Width',
  start: 'Start',
  end: 'End',
  middle: 'Middle',
  'text-size': 'Size',
  effect: 'Effect',
  strength: 'Strength',
  scrim: 'Wash',
  background: 'Background',
  dash: 'Dashes',
  radius: 'Corners',
  path: 'Path',
  smoothing: 'Smoothing',
  taper: 'Taper',
  pressure: 'Pressure',
  band: 'Style',
  number: 'Number',
  look: 'Fill',
  'badge-shape': 'Shape',
  count: 'Count',
  font: 'Font',
  bold: 'Bold',
  align: 'Align',
  plate: 'Background',
  border: 'Frame',
  finish: 'Effect',
  sizing: 'Sizing',
  'finish-color': 'Color',
  'finish-size': 'Size',
  dim: 'Dim',
  spot: 'Shape',
  zoom: 'Zoom',
  'lens-shape': 'Lens',
  lens: 'Lens',
  stamp: 'Mark',
};

/** A parameter's name: the built-in one for its key (or the key it stands in for), else its
 *  declared label, else its key spelled out. */
export function paramLabel(decl: Pick<ParamDecl, 'key' | 'label' | 'alias'>): string {
  const key = decl.alias ?? decl.key;
  return PARAM_LABELS[key] ?? decl.label ?? spell(key);
}

/** English names for the built-in parameter groups; another is its key spelled out. */
const GROUP_LABELS: Readonly<Record<string, string>> = {
  stroke: 'Line',
  ends: 'Arrow',
  text: 'Text',
  effect: 'Redaction',
  ink: 'Pen',
  band: 'Highlight',
  badge: 'Badge',
  frame: 'Frame',
  finish: 'Effect',
  spot: 'Spotlight',
  lens: 'Lens',
  stamp: 'Stamp',
};

/** A parameter group's name, for the control that opens it. */
export function groupLabel(group: string): string {
  return GROUP_LABELS[group] ?? spell(group);
}

/** English names for the built-in options, by `param.option`: one word can mean two things on
 *  two parameters. */
const OPTION_LABELS: Readonly<Record<string, string>> = {
  'dash.solid': 'Solid',
  'dash.dashed': 'Dashed',
  'dash.dotted': 'Dotted',
  'path.straight': 'Straight',
  'path.curved': 'Curved',
  'path.elbow': 'Elbow',
  'band.marker': 'Marker',
  'band.underline': 'Underline',
  'band.strike': 'Strikethrough',
  'band.box': 'Box',
  'look.filled': 'Filled',
  'look.outline': 'Outline',
  'badge-shape.circle': 'Circle',
  'badge-shape.square': 'Square',
  'count.numbers': 'Numbers',
  'count.letters': 'Letters',
  'font.hand': 'Handwriting',
  'font.sans': 'Sans',
  'font.mono': 'Mono',
  'align.left': 'Left',
  'align.center': 'Center',
  'align.right': 'Right',
  'plate.none': 'None',
  'plate.pill': 'Pill',
  'plate.outline': 'Outline',
  'plate.bubble': 'Bubble',
  'finish.none': 'None',
  'finish.outline': 'Outline',
  'finish.sticker': 'Sticker',
  'finish.shadow': 'Shadow',
  'finish.soft': 'Soft shadow',
  'sizing.flexible': 'Flexible',
  'sizing.fixed': 'Fixed',
  'spot.rect': 'Box',
  'spot.ellipse': 'Ellipse',
  'lens-shape.ellipse': 'Ellipse',
  'lens-shape.rect': 'Rectangle',
  'stamp.check': 'Check',
  'stamp.cross': 'Cross',
  'stamp.warning': 'Warning',
  'stamp.question': 'Question',
};

/** Options named the same on every parameter that offers them: an arrow's ends, a redaction. */
const SHARED_OPTION_LABELS: Readonly<Record<string, string>> = {
  none: 'None',
  arrow: 'Arrow',
  triangle: 'Triangle',
  dot: 'Dot',
  circle: 'Circle',
  bar: 'Bar',
  mosaic: 'Blocks',
  blur: 'Blur',
  honeycomb: 'Honeycomb',
};

/** What one of a parameter's options is called; another is the option spelled out. */
export function optionLabel(paramKey: string, option: string): string {
  return OPTION_LABELS[`${paramKey}.${option}`] ?? SHARED_OPTION_LABELS[option] ?? spell(option);
}

/** What a value reads as across a selection whose shapes disagree. */
export const MIXED_LABEL = 'Mixed';

/** The chrome's own words, beyond the names of tools, actions and parameters. */
export interface ChromeWords {
  /** The size control's name for what it stands for. */
  sizeLabel: Record<SizeMeaning, string>;
  /** A line under the size control's name, for a meaning its name alone does not explain. */
  sizeDetail: Partial<Record<SizeMeaning, string>>;
  /** The colour control's name for what it edits. */
  colorLabel: Record<ColorRole, string>;
  toolBar: string;
  styleBar: string;
  selectionBar: string;
  more: string;
  align: string;
  opacity: string;
  presets: string;
  /** The cross that forgets one option a user added to a row of choices. */
  forgetOption: (label: string) => string;
  keepColor: string;
  forgetColor: string;
  /** The hint on the swatch that copies the colour, in the format the fields show. */
  copyColor: (format: string) => string;
  copied: string;
  pickFromScreen: string;
  colorFormat: string;
  /** The typed fields, as a group, in the format they show. */
  colorFields: (format: string) => string;
  hex: string;
  red: string;
  green: string;
  blue: string;
  hue: string;
  saturation: string;
  lightness: string;
  brightness: string;
  /** The control for what the drawing is made on. */
  canvas: string;
  background: string;
  pattern: string;
  /** A ground pattern's name, by its id (`GROUND_PATTERNS`, or an app's own). */
  patternName: (pattern: string) => string;
  spacing: string;
  /** A spacing's name, by its key in `GROUND_SPACINGS`. */
  spacingName: (spacing: string) => string;
  /** The map of a canvas, as a screen reader names it. */
  map: string;
  moveMap: string;
  /** The zoom, as a whole percentage. */
  zoomLevel: (percent: number) => string;
  zoomIn: string;
  zoomOut: string;
  actualSize: string;
  zoomToCrop: string;
  /** Show the whole drawing: its sheet, else its marks. */
  fit: string;
  /** A gradient control, and the strip its stops are edited on. */
  gradient: string;
  gradientStrip: string;
  gradientStart: string;
  gradientEnd: string;
  gradientStop: string;
  /** A middle stop, by where it sits (`0..1`). */
  gradientStopAt: (at: number) => string;
  removeStop: string;
  endNotRemovable: string;
  reverseGradient: string;
  gradientShapes: string;
  /** A ramp's shape by its id: `linear`, `radial`, `conic`. */
  gradientShapeName: (shape: string) => string;
  /** A kept or preset ramp, as a screen reader names its swatch. */
  gradientChip: (shape: string, from: string, to: string) => string;
  keepGradient: string;
  forgetGradient: string;
  angle: string;
  /** A dial's name and its heading, in degrees. */
  angleReadout: (label: string, degrees: number) => string;
  position: string;
  /** A dial's name and where its point is, in percent across and down. */
  positionReadout: (label: string, x: number, y: number) => string;
  /** The attachment ladder's panel: what the next shape will belong to. */
  ladder: string;
  /** An arrow's first end, on a rung the second is not. */
  ladderFrom: (name: string) => string;
  /** The Image tool's choice of where its picture comes from. */
  pictureFrom: string;
  /** A picture source, by its kind (`file`, `camera`, `screen`, or an app's own); `camera`
   *  says whether the camera is on offer beside it, where a file is the photo library. */
  pictureSource: (kind: string, camera: boolean) => string;
}

const PATTERN_NAMES: Record<string, string> = {
  none: 'Plain',
  dots: 'Dots',
  grid: 'Grid',
  graph: 'Graph',
  lines: 'Lined',
  isometric: 'Isometric',
};

const GRADIENT_SHAPE_NAMES: Record<string, string> = { linear: 'Linear', radial: 'Radial', conic: 'Conic' };

const SPACING_NAMES: Record<string, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

const SOURCE_NAMES: Record<string, string> = { camera: 'Camera', screen: 'Screen' };

/** The chrome's own words in English: the fallback an app's own replace. */
export const CHROME_WORDS: ChromeWords = {
  sizeLabel: { size: 'Size', font: 'Font size', eraser: 'Eraser size', strength: 'Strength' },
  sizeDetail: { strength: 'How coarse the blocks are' },
  colorLabel: { color: 'Colour', highlight: 'Marker', background: 'Background' },
  toolBar: 'Tools',
  styleBar: 'Style',
  selectionBar: 'Selected drawings',
  more: 'More',
  align: 'Align',
  opacity: 'Opacity',
  presets: 'Presets',
  forgetOption: (label) => `Forget ${label}`,
  keepColor: 'Keep this colour',
  forgetColor: 'Forget this colour',
  copyColor: (format) => `Copy as ${format}`,
  copied: 'Copied',
  pickFromScreen: 'Pick a colour from the screen',
  colorFormat: 'Colour format',
  colorFields: (format) => `${format} values`,
  hex: 'Hex',
  red: 'Red',
  green: 'Green',
  blue: 'Blue',
  hue: 'Hue',
  saturation: 'Saturation',
  lightness: 'Lightness',
  brightness: 'Brightness',
  canvas: 'Canvas',
  background: 'Background',
  pattern: 'Pattern',
  patternName: (pattern) => PATTERN_NAMES[pattern] ?? pattern,
  spacing: 'Spacing',
  spacingName: (spacing) => SPACING_NAMES[spacing] ?? spacing,
  map: 'Map of the drawing',
  moveMap: 'Move the map',
  zoomLevel: (percent) => `Zoom ${percent}%`,
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  actualSize: 'Actual size',
  zoomToCrop: 'Zoom to crop',
  fit: 'Fit the drawing',
  gradient: 'Gradient',
  gradientStrip: 'Gradient stops',
  gradientStart: 'Gradient start',
  gradientEnd: 'Gradient end',
  gradientStop: 'Gradient stop',
  gradientStopAt: (at) => `Colour stop at ${Math.round(at * 100)}%`,
  removeStop: 'Remove this stop',
  endNotRemovable: "The ends can't be removed",
  reverseGradient: 'Reverse the gradient',
  gradientShapes: 'How the ramp runs',
  gradientShapeName: (shape) => GRADIENT_SHAPE_NAMES[shape] ?? shape,
  gradientChip: (shape, from, to) => `${shape} gradient, ${from} to ${to}`,
  keepGradient: 'Keep this gradient',
  forgetGradient: 'Forget this gradient',
  angle: 'Angle',
  angleReadout: (label, degrees) => `${label}, ${degrees}°`,
  position: 'Position',
  positionReadout: (label, x, y) => `${label}, ${x}% across and ${y}% down`,
  ladder: 'What this belongs to',
  ladderFrom: (name) => `From ${name}`,
  pictureFrom: 'Add a picture from',
  pictureSource: (kind, camera) => (kind === 'file' ? (camera ? 'Photos' : 'File') : (SOURCE_NAMES[kind] ?? kind)),
};

/** The words of comment threads: their cards, the box written in, and voice notes. */
export interface ThreadWords {
  /** A list of a drawing's threads, by name. */
  threads: string;
  newPlaceholder: string;
  replyPlaceholder: string;
  post: string;
  save: string;
  posting: string;
  failed: string;
  cancel: string;
  editing: string;
  replyingTo: (name: string) => string;
  reply: string;
  edit: string;
  deleteMessage: string;
  /** The same button, asking for a second press before it deletes. */
  deleteMessageConfirm: string;
  deleteThread: string;
  resolve: string;
  reopen: string;
  close: string;
  resolvedBy: (name: string) => string;
  title: string;
  titlePlaceholder: string;
  /** When a message was written. */
  when: (date: Date) => string;
  edited: string;
  sentTo: (name: string) => string;
  /** An author with no name. */
  someone: string;
  /** A pin, as a screen reader names it. */
  pin: (name: string, messages: number) => string;
  onArea: string;
  onPoint: string;
  /** About the whole drawing, in a list. */
  onDrawing: string;
  picture: string;
  video: string;
  attach: string;
  remove: (name: string) => string;
  addFailed: (name: string) => string;
  voice: string;
  record: string;
  stopRecording: string;
  listening: string;
  transcribing: string;
  micFailed: string;
  play: string;
  pause: string;
  position: string;
}

/** The words of comment threads in English: the fallback an app's own replace. */
export const THREAD_WORDS: ThreadWords = {
  threads: 'Comments',
  newPlaceholder: 'Add a comment',
  replyPlaceholder: 'Reply',
  post: 'Post',
  save: 'Save',
  posting: 'Posting…',
  failed: 'That comment could not be posted.',
  cancel: 'Cancel',
  editing: 'Editing',
  replyingTo: (name) => `Replying to ${name}`,
  reply: 'Reply',
  edit: 'Edit',
  deleteMessage: 'Delete message',
  deleteMessageConfirm: 'Press again to delete',
  deleteThread: 'Delete thread',
  resolve: 'Resolve',
  reopen: 'Reopen',
  close: 'Close',
  resolvedBy: (name) => `Resolved by ${name}`,
  title: 'Thread name',
  titlePlaceholder: 'Name this thread',
  when: (date) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date),
  edited: 'edited',
  sentTo: (name) => `sent to ${name}`,
  someone: 'Someone',
  pin: (name, messages) => `${name}'s comment, ${messages} ${messages === 1 ? 'message' : 'messages'}`,
  onArea: 'About an area',
  onPoint: 'About a point',
  onDrawing: 'About the whole drawing',
  picture: 'Picture',
  video: 'Video',
  attach: 'Attach files',
  remove: (name) => `Remove ${name}`,
  addFailed: (name) => `${name} could not be added.`,
  voice: 'Voice note',
  record: 'Record a voice note',
  stopRecording: 'Stop recording',
  listening: 'Listening…',
  transcribing: 'Transcribing…',
  micFailed: 'The microphone could not be used.',
  play: 'Play',
  pause: 'Pause',
  position: 'Position',
};

/** The keyboard action a tool or a history button answers to, for its shortcut. */
export function actionOf(item: ToolId | HistoryAction): DrawingAction {
  if (item === 'undo' || item === 'redo' || item === 'clear') return `edit.${item}`;
  return `tool.${item}`;
}

/** The keyboard action a selection action already has, for its shortcut; null for one no key
 *  reaches. */
export function selectionActionOf(action: SelectionAction): DrawingAction | null {
  return SELECTION_KEYS[action] ?? null;
}

const SELECTION_KEYS: Partial<Record<SelectionAction, DrawingAction>> = {
  duplicate: 'edit.duplicate',
  group: 'edit.group',
  ungroup: 'edit.ungroup',
  delete: 'edit.delete',
  front: 'edit.bringToFront',
  forward: 'edit.bringForward',
  backward: 'edit.sendBackward',
  back: 'edit.sendToBack',
  'copy-style': 'edit.copyStyle',
  'paste-style': 'edit.pasteStyle',
};

const MAC_KEYS: [string, string][] = [
  ['CmdOrCtrl+', '⌘'],
  ['Shift+', '⇧'],
  ['Alt+', '⌥'],
];
const OTHER_KEYS: [string, string][] = [['CmdOrCtrl+', 'Ctrl+']];

/** The first chord bound to `action` by default, spelled as this platform prints it, or
 *  `''` for an action no key reaches. An app with its own bindings spells its own. */
export function shortcutOf(action: DrawingAction, platform: Platform = detectPlatform()): string {
  const chord = DEFAULT_BINDINGS[action][0];
  if (chord === undefined) return '';
  let out = chord;
  for (const [from, to] of platform === 'mac' ? MAC_KEYS : OTHER_KEYS) out = out.replace(from, to);
  return out.replace('Arrow', '').replace('Backspace', '⌫').replace('Escape', 'Esc');
}
