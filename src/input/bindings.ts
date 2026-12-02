import { matchChord, type Platform } from "./chord.ts";

/** Every action {@link DrawingKeys} carries out itself. */
export type DrawingAction =
  | "tool.select"
  | "tool.pen"
  | "tool.brush"
  | "tool.highlighter"
  | "tool.arrow"
  | "tool.line"
  | "tool.rect"
  | "tool.ellipse"
  | "tool.mosaic"
  | "tool.text"
  | "tool.counter"
  | "tool.spotlight"
  | "tool.callout"
  | "tool.magnifier"
  | "tool.comment"
  | "tool.stamp"
  | "tool.eraser"
  | "tool.deleter"
  | "tool.ruler"
  | "tool.image"
  | "tool.none"
  | "edit.undo"
  | "edit.redo"
  | "edit.clear"
  | "edit.delete"
  | "edit.selectAll"
  | "edit.copy"
  | "edit.paste"
  | "edit.pasteInPlace"
  | "edit.duplicate"
  | "edit.copyStyle"
  | "edit.pasteStyle"
  | "edit.nudgeUp"
  | "edit.nudgeDown"
  | "edit.nudgeLeft"
  | "edit.nudgeRight"
  | "edit.nudgeUpFar"
  | "edit.nudgeDownFar"
  | "edit.nudgeLeftFar"
  | "edit.nudgeRightFar"
  | "edit.bringForward"
  | "edit.sendBackward"
  | "edit.bringToFront"
  | "edit.sendToBack"
  | "edit.group"
  | "edit.ungroup"
  | "edit.editText"
  | "style.sizeDown"
  | "style.sizeUp"
  | "color.1"
  | "color.2"
  | "color.3"
  | "color.4"
  | "color.5"
  | "color.6"
  | "color.7";

/** The chords each action answers to when a surface brings no key map of its own, in priority order. */
export const DEFAULT_BINDINGS: Readonly<Record<DrawingAction, readonly string[]>> = {
  "tool.select": ["V"],
  "tool.pen": ["P"],
  "tool.brush": ["B"],
  "tool.highlighter": ["H"],
  "tool.arrow": ["A"],
  "tool.line": ["Shift+A"],
  "tool.rect": ["R"],
  "tool.ellipse": ["O"],
  "tool.mosaic": ["M"],
  "tool.text": ["T"],
  "tool.counter": ["C"],
  "tool.spotlight": ["Shift+R"],
  "tool.callout": ["Shift+T"],
  "tool.magnifier": ["Shift+K"],
  "tool.comment": ["N"],
  "tool.stamp": ["Shift+C"],
  "tool.eraser": ["E"],
  "tool.deleter": ["D"],
  "tool.ruler": ["U"],
  "tool.image": ["K"],
  "tool.none": ["Escape"],
  "edit.undo": ["CmdOrCtrl+Z"],
  "edit.redo": ["CmdOrCtrl+Y", "CmdOrCtrl+Shift+Z"],
  "edit.clear": ["CmdOrCtrl+Shift+Backspace"],
  "edit.delete": ["Delete", "Backspace"],
  "edit.selectAll": ["CmdOrCtrl+A"],
  "edit.copy": ["CmdOrCtrl+C"],
  "edit.paste": ["CmdOrCtrl+V"],
  "edit.pasteInPlace": ["CmdOrCtrl+Shift+V"],
  "edit.duplicate": ["CmdOrCtrl+D"],
  "edit.copyStyle": ["CmdOrCtrl+Alt+C"],
  "edit.pasteStyle": ["CmdOrCtrl+Alt+V"],
  "edit.nudgeUp": ["ArrowUp"],
  "edit.nudgeDown": ["ArrowDown"],
  "edit.nudgeLeft": ["ArrowLeft"],
  "edit.nudgeRight": ["ArrowRight"],
  "edit.nudgeUpFar": ["Shift+ArrowUp"],
  "edit.nudgeDownFar": ["Shift+ArrowDown"],
  "edit.nudgeLeftFar": ["Shift+ArrowLeft"],
  "edit.nudgeRightFar": ["Shift+ArrowRight"],
  "edit.bringForward": ["CmdOrCtrl+]"],
  "edit.sendBackward": ["CmdOrCtrl+["],
  "edit.bringToFront": ["CmdOrCtrl+Shift+]"],
  "edit.sendToBack": ["CmdOrCtrl+Shift+["],
  "edit.group": ["CmdOrCtrl+G"],
  "edit.ungroup": ["CmdOrCtrl+Shift+G"],
  "edit.editText": ["Enter"],
  "style.sizeDown": ["["],
  "style.sizeUp": ["]"],
  "color.1": ["1"],
  "color.2": ["2"],
  "color.3": ["3"],
  "color.4": ["4"],
  "color.5": ["5"],
  "color.6": ["6"],
  "color.7": ["7"],
};

/** The first action whose chord a keydown is, or null. */
export function defaultAction(e: KeyboardEvent, platform?: Platform): DrawingAction | null {
  for (const [action, chords] of Object.entries(DEFAULT_BINDINGS)) {
    if (chords.some((chord) => matchChord(e, chord, platform))) return action as DrawingAction;
  }
  return null;
}
