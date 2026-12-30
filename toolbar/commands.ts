import type {
  Author,
  Controller,
  MessagePart,
  OrderMove,
  ParamState,
  ParamValue,
  Point,
  SceneDocument,
  SelectionAction,
  Style,
  ThreadArea,
  ToolId,
} from '#src/index.ts';
import { type ZoomSource, type ZoomTo, zoomTo } from './model.ts';
import type { ShownParam } from './params.ts';

/**
 * What a toolbar asks of a drawing, as data: for a toolbar in another window (or process) than
 * the drawing, which sends these and has the drawing's side run them with {@link applyCommand}.
 * Each is one `Controller` call but the zoom, which is the camera's; the names are what crosses, so they stay put.
 */
export type ToolbarCommand =
  | { kind: 'tool'; tool: ToolId }
  | { kind: 'style'; style: Partial<Style> }
  | { kind: 'styleSelection'; style: Partial<Style> }
  | { kind: 'setParam'; key: string; value: ParamValue }
  | { kind: 'selectionAction'; action: SelectionAction }
  /** Of the view the drawing is shown through, where it has a camera. */
  | { kind: 'zoom'; to: ZoomTo }
  | { kind: 'undo' }
  | { kind: 'redo' }
  /** `keepOpenThreads` leaves the threads not yet resolved, as a drawing handed on for an answer does. */
  | { kind: 'clear'; keepOpenThreads?: boolean }
  /** Escape: a transform in flight is undone, else cropping ends, else the stroke is dropped. */
  | { kind: 'cancelStroke' }
  | { kind: 'selectAll' }
  | { kind: 'deselect' }
  | { kind: 'eraseSelection' }
  | { kind: 'copySelection' }
  | { kind: 'pasteClipboard' }
  | { kind: 'pasteInPlace' }
  | { kind: 'duplicateSelection' }
  | { kind: 'copyStyle' }
  | { kind: 'pasteStyle' }
  /** In logical units. */
  | { kind: 'nudgeSelection'; dx: number; dy: number }
  | { kind: 'restack'; move: OrderMove }
  | { kind: 'groupSelection' }
  | { kind: 'ungroupSelection' }
  /** Replaces the scene, which reaches every peer as ordinary edits. */
  | { kind: 'loadDocument'; doc: SceneDocument }
  | { kind: 'showOrphans'; on: boolean }
  | { kind: 'flattenOrphans' }
  | { kind: 'removeOrphans' }
  | {
      kind: 'threadAdd';
      at: Point | null;
      area?: ThreadArea | null;
      frame?: string | null;
      parts: MessagePart[];
      author: Author;
    }
  | { kind: 'threadTitle'; id: string; title: string }
  /** `messageId` when the message was minted elsewhere, as another copy of the drawing has it. */
  | { kind: 'threadReply'; id: string; parts: MessagePart[]; author: Author; replyTo?: string | null; messageId?: string }
  | { kind: 'messageEdit'; id: string; parts: MessagePart[] }
  | { kind: 'messageDelete'; id: string }
  | { kind: 'threadDelete'; id: string }
  /** `by` null reopens it. */
  | { kind: 'threadResolve'; id: string; by?: Author | null };

/** Runs `command` on the drawing, shown through `camera` where it can be zoomed. */
export function applyCommand(controller: Controller, command: ToolbarCommand, camera?: ZoomSource | null): void {
  const c = command;
  switch (c.kind) {
    case 'tool':
      controller.setTool(c.tool);
      return;
    case 'style':
      controller.setStyle(c.style);
      return;
    case 'styleSelection':
      controller.styleSelection(c.style);
      return;
    case 'setParam':
      controller.setParam(c.key, c.value);
      return;
    case 'selectionAction':
      controller.selectionAction(c.action);
      return;
    case 'zoom':
      if (camera) zoomTo(camera, c.to);
      return;
    case 'undo':
      controller.undo();
      return;
    case 'redo':
      controller.redo();
      return;
    case 'clear':
      controller.clear({ keepOpenThreads: c.keepOpenThreads ?? false });
      return;
    case 'cancelStroke':
      if (controller.isTransforming() || !controller.endCrop()) controller.cancelStroke();
      return;
    case 'selectAll':
      controller.selectAll();
      return;
    case 'deselect':
      controller.deselect();
      return;
    case 'eraseSelection': {
      const ids = controller.getSelectedIds();
      if (ids.length > 0) controller.erase(ids);
      return;
    }
    case 'copySelection':
      controller.copySelection();
      return;
    case 'pasteClipboard':
      controller.paste();
      return;
    case 'pasteInPlace':
      controller.pasteInPlace();
      return;
    case 'duplicateSelection':
      controller.duplicateSelection();
      return;
    case 'copyStyle':
      controller.copyStyle();
      return;
    case 'pasteStyle':
      controller.pasteStyle();
      return;
    case 'nudgeSelection':
      controller.nudgeSelection(c.dx, c.dy);
      return;
    case 'restack':
      controller.restack(c.move);
      return;
    case 'groupSelection':
      controller.groupSelection();
      return;
    case 'ungroupSelection':
      controller.ungroupSelection();
      return;
    case 'loadDocument':
      controller.loadDocument(c.doc);
      return;
    case 'showOrphans':
      controller.showOrphans(c.on);
      return;
    case 'flattenOrphans':
      controller.flattenOrphans();
      return;
    case 'removeOrphans':
      controller.removeOrphans();
      return;
    case 'threadAdd':
      controller.addThread({ at: c.at, area: c.area ?? null, frame: c.frame ?? null, parts: c.parts, author: c.author });
      return;
    case 'threadTitle':
      controller.retitleThread(c.id, c.title);
      return;
    case 'threadReply':
      controller.reply(c.id, {
        parts: c.parts,
        author: c.author,
        replyTo: c.replyTo ?? null,
        ...(c.messageId === undefined ? {} : { messageId: c.messageId }),
      });
      return;
    case 'messageEdit':
      controller.editMessage(c.id, c.parts);
      return;
    case 'messageDelete':
      controller.deleteMessage(c.id);
      return;
    case 'threadDelete':
      controller.deleteThread(c.id);
      return;
    case 'threadResolve':
      controller.resolveThread(c.id, c.by ?? null);
      return;
  }
}

/** The selection's parameters as they cross to another window: what of each serializes. */
export function shownParams(params: readonly ParamState[]): ShownParam[] {
  return params.map(({ decl, value, mixed, disabled }) => ({
    decl: {
      key: decl.key,
      group: decl.group,
      control: decl.control,
      ...(decl.primary ? { primary: true } : {}),
      ...(decl.label ? { label: decl.label } : {}),
      ...(decl.alias ? { alias: decl.alias } : {}),
    },
    value,
    mixed,
    ...(disabled ? { disabled: true } : {}),
  }));
}
