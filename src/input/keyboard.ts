import type { Controller } from '#src/controller.ts';
import { swatchChange } from '#src/controller/brush.ts';
import type { OrderMove } from '#src/controller/order.ts';
import { NUDGE_STEP, NUDGE_STRIDE } from '#src/controller/transform.ts';
import { ToneCycler } from '#src/model/palette.ts';
import type { ToolId } from '#src/tools/tools.ts';
import { defaultAction, type DrawingAction } from './bindings.ts';
import type { Platform } from './chord.ts';

const TOOL_ACTIONS: Partial<Record<string, ToolId>> = {
  'tool.select': 'select',
  'tool.pen': 'pen',
  'tool.brush': 'brush',
  'tool.highlighter': 'highlighter',
  'tool.arrow': 'arrow',
  'tool.line': 'line',
  'tool.rect': 'rect',
  'tool.ellipse': 'ellipse',
  'tool.mosaic': 'mosaic',
  'tool.text': 'text',
  'tool.image': 'image',
  'tool.counter': 'counter',
  'tool.spotlight': 'spotlight',
  'tool.callout': 'callout',
  'tool.magnifier': 'magnifier',
  'tool.stamp': 'stamp',
  'tool.comment': 'comment',
  'tool.eraser': 'eraser',
  'tool.deleter': 'deleter',
  'tool.ruler': 'ruler',
} satisfies Partial<Record<DrawingAction, ToolId>>;

/** The key a press was on, which its release is on too whatever the modifiers made it print. */
function keyOf(e: KeyboardEvent): string {
  return e.code || e.key;
}

/** Whether the focused element answers Return itself, so `edit.editText` must not take it. */
function answersReturn(el: HTMLElement | null): boolean {
  if (!el) return false;
  return el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT' || el.isContentEditable;
}

/** Whether the page holds a run of selected writing, which Copy then means: a page that lays
 *  a picture's words out as text makes them a real selection, and a surface can hold marks at
 *  the same time. */
function textIsSelected(): boolean {
  if (typeof document === 'undefined') return false;
  const selection = document.getSelection();
  return selection !== null && !selection.isCollapsed;
}

/** How far each nudge chord moves the selection, in logical units. Exported so a toolbar in
 *  another window that answers the same action ids moves by the same steps. */
export const NUDGE_BY_ACTION: Partial<Record<string, [number, number]>> = {
  'edit.nudgeUp': [0, -NUDGE_STEP],
  'edit.nudgeDown': [0, NUDGE_STEP],
  'edit.nudgeLeft': [-NUDGE_STEP, 0],
  'edit.nudgeRight': [NUDGE_STEP, 0],
  'edit.nudgeUpFar': [0, -NUDGE_STRIDE],
  'edit.nudgeDownFar': [0, NUDGE_STRIDE],
  'edit.nudgeLeftFar': [-NUDGE_STRIDE, 0],
  'edit.nudgeRightFar': [NUDGE_STRIDE, 0],
} satisfies Partial<Record<DrawingAction, [number, number]>>;

/** Which way each stacking chord moves the selection. Shared, as {@link NUDGE_BY_ACTION} is. */
export const ORDER_BY_ACTION: Partial<Record<string, OrderMove>> = {
  'edit.bringForward': 'forward',
  'edit.sendBackward': 'backward',
  'edit.bringToFront': 'front',
  'edit.sendToBack': 'back',
} satisfies Partial<Record<DrawingAction, OrderMove>>;

/** How long a color key must be held before its tones cycle, and the interval; mirrors the pointer tone-picker. */
const TONE_HOLD_MS = 250;
const TONE_STEP_MS = 250;

export interface DrawingKeysOptions {
  controller: Controller;
  platform?: Platform;
  /** Suppress handling while a text node is being edited (the field owns keys). */
  isEditing?: () => boolean;
  /** The color palette slots (`color.1`…). Defaults to the drawing's ({@link Controller.palette}). */
  colorSlots?: readonly string[];
  /**
   * What a color key colours. `ink`, the default: the next mark's ink, whatever is held.
   * `selection`: what the toolbar's colour control stands for, so the selection while there is
   * one, else the next mark in the colour its tool inks with (a highlighter's own, a mosaic's
   * wash from the palette's backgrounds).
   */
  colors?: 'ink' | 'selection';
  /**
   * What Escape (`tool.none`) leaves in hand once no gesture and no crop is there to end.
   * `none`, the default: nothing. `select`: the Select tool, with what was held let go; with
   * that tool in hand and nothing held the key is the surface's own.
   */
  escape?: 'none' | 'select';
  /** Called after any tool/style change so the surface can sync its UI. */
  onChange?: () => void;
  /** The action a keydown is, from the surface's own key map, or null. Without it the
   *  {@link DEFAULT_BINDINGS} are read. An id that is not a {@link DrawingAction} goes to
   *  {@link onAction}. */
  resolve?: (e: KeyboardEvent) => string | null;
  /** An action the surface resolved that is not one of these keys' own: whether it took it. */
  onAction?: (action: string) => boolean;
  /** A paste with nothing of the drawing's own to put down: whether the surface took it
   *  from outside. Not taken, the key goes on to the page, which sends its `paste` event. */
  pasteOutside?: () => boolean;
}

/**
 * Framework-agnostic keyboard handling for a drawing surface, shared by every surface so
 * their priority ordering and tone cycling can't drift. Priority (a consumed
 * event returns `true` for `preventDefault`): text-edit passthrough → transform-cancel (Escape) → crop end (Escape, Return) → delete selection → the `drawing`-scope action. Escape puts the tool down only when not mid-transform.
 */
export class DrawingKeys {
  private readonly opts: DrawingKeysOptions;
  private readonly cycler: ToneCycler;
  /** The color action being held, and the key it was pressed on. */
  private held: { action: string; code: string } | null = null;

  constructor(opts: DrawingKeysOptions) {
    this.opts = opts;
    this.cycler = new ToneCycler(
      (color) => {
        const { controller } = opts;
        if (opts.colors === 'selection') controller.applyBrushChange(swatchChange(controller.brush(), controller.getStyle(), color));
        else controller.setStyle({ color });
        opts.onChange?.();
      },
      TONE_HOLD_MS,
      TONE_STEP_MS,
    );
  }

  keydown(e: KeyboardEvent): boolean {
    const { controller, isEditing } = this.opts;
    if (isEditing?.()) return false;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return false;

    // Transform-cancel outranks everything, including a rebound Escape → deselect.
    if (e.key === 'Escape' && controller.isTransforming()) {
      controller.cancelStroke();
      return true;
    }
    // Crop mode ends on the keys that end an edit, before either means anything else.
    const ends = e.key === 'Escape' || (e.key === 'Enter' && !answersReturn(target));
    if (ends && controller.endCrop()) {
      this.opts.onChange?.();
      return true;
    }

    const action = this.opts.resolve ? this.opts.resolve(e) : defaultAction(e, this.opts.platform);
    if (!action) return false;

    if (action.startsWith('color.')) return this.pressColor(action, keyOf(e));
    this.clearHold();

    const tool = TOOL_ACTIONS[action];
    if (tool) {
      controller.setTool(tool);
      this.opts.onChange?.();
      return true;
    }
    const axis = NUDGE_BY_ACTION[action];
    if (axis) {
      // The arrows are the surface's only while it holds something, so a list or a scroll
      // behind an armed surface still answers to them.
      if (!controller.nudgeSelection(axis[0], axis[1])) return false;
      this.opts.onChange?.();
      return true;
    }
    const move = ORDER_BY_ACTION[action];
    if (move) {
      if (!controller.restack(move)) return false;
      this.opts.onChange?.();
      return true;
    }
    switch (action) {
      case 'tool.none': {
        if (this.opts.escape === 'select') {
          const held = controller.getSelectedIds().length > 0;
          if (!held && controller.getTool() === 'select') return false;
          controller.deselect();
          controller.setTool('select');
          this.opts.onChange?.();
          return true;
        }
        // The Select tool is a tool like any other, so Escape puts it down too, as an app's
        // global chord for the same action would.
        if (controller.getTool() === 'none') return false;
        controller.setTool('none');
        this.opts.onChange?.();
        return true;
      }
      case 'edit.undo':
        controller.undo();
        this.opts.onChange?.();
        return true;
      case 'edit.redo':
        controller.redo();
        this.opts.onChange?.();
        return true;
      case 'edit.clear':
        controller.clear();
        this.opts.onChange?.();
        return true;
      case 'edit.editText':
        // A control Return activates keeps it; otherwise the box opens over held text, and
        // with nothing held Return is the surface's own.
        if (answersReturn(target)) return false;
        return controller.editSelectedText();
      case 'edit.selectAll':
        if (!controller.selectAll()) return false;
        this.opts.onChange?.();
        return true;
      case 'edit.copy':
        // Consumed only with marks held and no writing selected, so the same chord stays
        // the words' and then whatever the page around the surface does with it.
        if (textIsSelected()) return false;
        return controller.copySelection() > 0;
      case 'edit.paste':
        if (!controller.canPaste()) return this.opts.pasteOutside?.() ?? false;
        controller.paste();
        this.opts.onChange?.();
        return true;
      case 'edit.duplicate':
        if (controller.duplicateSelection().length === 0) return false;
        this.opts.onChange?.();
        return true;
      case 'edit.pasteInPlace':
        if (!controller.canPaste()) return false;
        controller.pasteInPlace();
        this.opts.onChange?.();
        return true;
      case 'edit.copyStyle':
        return controller.copyStyle();
      case 'edit.pasteStyle':
        if (!controller.pasteStyle()) return false;
        this.opts.onChange?.();
        return true;
      case 'edit.group':
        if (!controller.groupSelection()) return false;
        this.opts.onChange?.();
        return true;
      case 'edit.ungroup':
        if (!controller.ungroupSelection()) return false;
        this.opts.onChange?.();
        return true;
      case 'style.sizeDown':
      case 'style.sizeUp':
        if (!controller.stepSize(action === 'style.sizeUp' ? 1 : -1)) return false;
        this.opts.onChange?.();
        return true;
      case 'edit.delete':
        if (!controller.deleteSelection()) return false;
        this.opts.onChange?.();
        return true;
      default:
        return this.opts.onAction?.(action) ?? false;
    }
  }

  keyup(e: KeyboardEvent): boolean {
    // The color key that was cycling is released: settle on the current tone.
    if (!this.held || this.held.code !== keyOf(e)) return false;
    this.clearHold();
    return true;
  }

  /** Clear any pending timers (call on unmount / when drawing stops). */
  dispose(): void {
    this.clearHold();
  }

  /** The colours the keys pick now, in the order a toolbar shows them. */
  private colorSlots(): readonly string[] {
    const { controller, colorSlots, colors } = this.opts;
    if (colorSlots) return colorSlots;
    const palette = controller.palette();
    return colors === 'selection' && controller.brush().colorRole === 'background' ? palette.backgrounds : palette.colors;
  }

  private pressColor(action: string, code: string): boolean {
    // A key-repeat of the held color key is a no-op: the ToneCycler's own timer drives the cycling.
    if (this.held?.action === action) return true;
    this.clearHold();

    const slot = Number(action.slice('color.'.length)) - 1;
    const base = this.colorSlots()[slot];
    if (base === undefined) return false;

    this.held = { action, code };
    this.cycler.start(base);
    return true;
  }

  private clearHold(): void {
    this.cycler.stop();
    this.held = null;
  }
}
