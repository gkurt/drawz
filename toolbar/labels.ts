import {
  DEFAULT_BINDINGS,
  detectPlatform,
  type DrawingAction,
  type ParamDecl,
  type Platform,
  type SelectionAction,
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
  'crop-done': 'Done',
  group: 'Group',
  ungroup: 'Ungroup',
  delete: 'Delete',
  front: 'Bring to front',
  forward: 'Bring forward',
  backward: 'Send backward',
  back: 'Send to back',
  'align-left': 'Align left',
  'align-center': 'Align centre',
  'align-right': 'Align right',
  'align-top': 'Align top',
  'align-middle': 'Align middle',
  'align-bottom': 'Align bottom',
  'distribute-x': 'Distribute horizontally',
  'distribute-y': 'Distribute vertically',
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

/** A parameter's name: its declared label, else its key spelled out. */
export function paramLabel(decl: ParamDecl): string {
  return decl.label ?? spell(decl.alias ?? decl.key);
}

/** English names for the built-in parameter groups; another is its key spelled out. */
const GROUP_LABELS: Readonly<Record<string, string>> = {
  secondary: 'Fill',
  ends: 'Ends',
  badge: 'Badge',
  spot: 'Spotlight',
  lens: 'Lens',
};

/** A parameter group's name, for the control that opens it. */
export function groupLabel(group: string): string {
  return GROUP_LABELS[group] ?? spell(group);
}

/** The keyboard action a tool or a history button answers to, for its shortcut. */
export function actionOf(item: ToolId | HistoryAction): DrawingAction {
  if (item === 'undo' || item === 'redo' || item === 'clear') return `edit.${item}`;
  return `tool.${item}`;
}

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
