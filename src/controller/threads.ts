/**
 * Comment threads: placing one with its first message, replying, editing, deleting and
 * resolving. Anyone may do any of it, whoever wrote the message: this is a shared drawing.
 *
 * Where a thread stands is its note, a shape on the drawing ({@link NoteGeometry}): held,
 * moved, sized, attached and deleted the way every node is, and undone with it. What is said
 * in a thread is a chat's (written, edited and deleted on its own, never by Undo).
 */
import { compareStamp, type Stamp } from '#src/model/clock.ts';
import type { SceneDocument } from '#src/model/document.ts';
import { ANCHOR_INHERITANCE, GROUP_INHERITANCE, toFrameLocal } from '#src/model/frames.ts';
import { translation } from '#src/model/matrix.ts';
import type { NoteGeometry, Point, Shape } from '#src/model/shapes.ts';
import {
  type Author,
  hasContent,
  type MessageFields,
  type MessagePart,
  mintId,
  type ThreadArea,
  type ThreadFields,
} from '#src/model/threads.ts';
import type { OpBatch, PutOp } from '#src/sync/ops.ts';
import { frameAsShown } from './attach.ts';
import { commit, deletePut, nextId, nextZ, putOf } from './commit.ts';
import { record } from './history.ts';
import type { ControllerState } from './state.ts';

/** What a thread is started with. */
export interface NewThread {
  /** Its pin's corner, in page space; `null` for a thread about the whole drawing, which
   *  gets no note. */
  at: Point | null;
  /** The rectangle it is about, in page space; its pin then stands on its top-right corner. */
  area?: ThreadArea | null;
  /** The frame its note goes on, as a counter put down there would. */
  frame?: string | null;
  author: Author;
  parts: MessagePart[];
  /** Ids to use instead of fresh ones: a thread started headlessly already has its ids. */
  threadId?: string;
  messageId?: string;
}

/** What a reply carries. */
export interface NewReply {
  author: Author;
  parts: MessagePart[];
  /** The message answered; absent answers the thread itself. */
  replyTo?: string | null;
  messageId?: string;
}

const now = () => new Date().toISOString();

/** What the Comment tool's drag from `start` to `cur` marked out: the area, or `null` while it
 *  is still within `slop` of a tap. */
export function markedOut(start: Point, cur: Point, slop: number): ThreadArea | null {
  const w = Math.abs(cur.x - start.x);
  const h = Math.abs(cur.y - start.y);
  if (w < slop && h < slop) return null;
  return { x: Math.min(start.x, cur.x), y: Math.min(start.y, cur.y), w, h };
}

/** Start a thread, and put its note down where asked, as one undoable action. `null` when
 *  the message would say nothing. */
export function addThread(ctl: ControllerState, input: NewThread): { thread: string; message: string } | null {
  if (!hasContent(input.parts)) return null;
  const thread = input.threadId ?? mintId('t');
  const message = input.messageId ?? mintId('m');
  const created = now();
  const note = input.at ? noteShape(ctl, thread, input.at, input.area ?? null, input.frame ?? null) : null;
  ctl.redoStack = [];
  commit(ctl, [
    {
      kind: 'thread',
      id: thread,
      stamp: ctl.clock.tick(),
      fields: { author: input.author, created, resolved: false, deleted: false },
    },
    messagePut(ctl, message, {
      thread,
      replyTo: null,
      author: input.author,
      created,
      edited: null,
      parts: input.parts,
      deleted: false,
    }),
    ...(note ? [putOf(ctl, note, false)] : []),
  ]);
  record(ctl, [
    { kind: 'thread', id: thread, prev: { deleted: true }, next: { deleted: false } },
    ...(note ? [{ id: note.id, prev: { deleted: true }, next: { deleted: false } }] : []),
  ]);
  return { thread, message };
}

/**
 * A thread's note: the point its pin stands on, or the area. On a frame, it is kept in the frame's space the way an attached counter is, so it
 * follows the window it was put on.
 */
function noteShape(ctl: ControllerState, thread: string, at: Point, area: ThreadArea | null, frame: string | null): Shape {
  const geometry: NoteGeometry = area ? { w: area.w, h: area.h, thread, area: true } : { w: 0, h: 0, thread, area: false };
  const transform = area ? translation(area.x, area.y) : translation(at.x, at.y);
  const shape: Shape = {
    id: nextId(ctl),
    type: 'note',
    transform,
    geometry,
    style: { ...ctl.palette },
    z: nextZ(ctl),
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
  if (!frame || !ctl.scene.getFrame(frame)) return shape;
  return {
    ...shape,
    transform: toFrameLocal(frameAsShown(ctl, frame), ANCHOR_INHERITANCE, transform),
    parentId: frame,
    transformInheritance: { ...ANCHOR_INHERITANCE },
  };
}

/** Add a message to a thread. `null` when the thread is gone or the message says nothing. */
export function reply(ctl: ControllerState, threadId: string, input: NewReply): string | null {
  if (!hasContent(input.parts) || !ctl.scene.getThread(threadId)) return null;
  const replyTo = input.replyTo && ctl.scene.messageFields(input.replyTo)?.thread === threadId ? input.replyTo : null;
  const id = input.messageId ?? mintId('m');
  commit(ctl, [
    messagePut(ctl, id, {
      thread: threadId,
      replyTo,
      author: input.author,
      created: now(),
      edited: null,
      parts: input.parts,
      deleted: false,
    }),
  ]);
  return id;
}

/** Rewrite what a message says. False for an unknown or deleted message, or an empty rewrite. */
export function editMessage(ctl: ControllerState, id: string, parts: MessagePart[]): boolean {
  const fields = ctl.scene.messageFields(id);
  if (!fields || fields.deleted || !hasContent(parts)) return false;
  commit(ctl, [messagePut(ctl, id, { parts, edited: now() })]);
  return true;
}

/** Delete one message; its replies hang where it did. A thread left with no messages is gone. */
export function deleteMessage(ctl: ControllerState, id: string): boolean {
  const fields = ctl.scene.messageFields(id);
  if (!fields || fields.deleted) return false;
  commit(ctl, [messagePut(ctl, id, { deleted: true })]);
  return true;
}

/** Delete a whole thread, its note with it, as one undoable action. */
export function deleteThread(ctl: ControllerState, id: string): boolean {
  return patchThreads(ctl, [id], { deleted: true });
}

/** Delete several threads, their notes with them, as one undoable action. */
export function deleteThreads(ctl: ControllerState, ids: string[]): boolean {
  return patchThreads(ctl, ids, { deleted: true });
}

/** Mark threads done, or open them again with `by` null, as one undoable action. */
export function resolveThreads(ctl: ControllerState, ids: string[], by: Author | null): boolean {
  const resolved = by ? { by, at: now() } : false;
  return patchThreads(ctl, ids, { resolved });
}

/** Mark a thread done, or open it again with `by` null, as one undoable action. */
export function resolveThread(ctl: ControllerState, id: string, by: Author | null): boolean {
  return resolveThreads(ctl, [id], by);
}

/** Name a thread, or take its name away with an empty one. Said in the thread rather than
 *  done to the drawing, so like a message it is not undone. */
export function retitleThread(ctl: ControllerState, id: string, title: string): boolean {
  const fields = ctl.scene.threadFields(id);
  if (!fields || fields.deleted) return false;
  const next = title.trim() || null;
  if ((fields.title ?? null) === next) return false;
  commit(ctl, [{ kind: 'thread', id, stamp: ctl.clock.tick(), fields: { title: next } }]);
  return true;
}

/** Write `next` to every live thread of `ids` as one batch and one undo entry. A thread
 *  deleted takes its note with it. */
function patchThreads(ctl: ControllerState, ids: string[], next: ThreadFields): boolean {
  const batch: OpBatch = [];
  const patches: (
    | { kind: 'thread'; id: string; prev: ThreadFields; next: ThreadFields }
    | {
        id: string;
        prev: { deleted: boolean };
        next: { deleted: boolean };
      }
  )[] = [];
  for (const id of ids) {
    const fields = ctl.scene.threadFields(id);
    if (!fields || fields.deleted) continue;
    const prev: ThreadFields = {};
    for (const key of Object.keys(next) as (keyof ThreadFields)[]) (prev as Record<string, unknown>)[key] = fields[key] ?? defaultOf(key);

    batch.push({ kind: 'thread', id, stamp: ctl.clock.tick(), fields: next });
    patches.push({ kind: 'thread', id, prev, next });
    const note = next.deleted ? ctl.scene.noteOf(id) : null;
    if (note) {
      batch.push(deletePut(ctl, note.id, true));
      patches.push({ id: note.id, prev: { deleted: false }, next: { deleted: true } });
    }
  }
  if (batch.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, batch);
  record(ctl, patches);
  return true;
}

function defaultOf(key: keyof ThreadFields): unknown {
  switch (key) {
    case 'resolved':
    case 'deleted':
      return false;
    case 'title':
    case 'author':
    case 'created':
    default:
      return null;
  }
}

function messagePut(ctl: ControllerState, id: string, fields: MessageFields): PutOp {
  return { kind: 'message', id, stamp: ctl.clock.tick(), fields };
}

/**
 * A document's threads and messages as fresh authored writes, for {@link loadDocument}:
 * every field group re-stamped, and every live thread here that the document does not hold
 * deleted. Ids are kept, so a thread named from a CLI is the same thread after a reload.
 */
export function loadThreadOps(ctl: ControllerState, doc: SceneDocument): OpBatch {
  const batch: OpBatch = [];
  const kept = new Set<string>();
  for (const record of inCreationOrder(doc.threads ?? [])) {
    kept.add(record.id);
    batch.push({ kind: 'thread', id: record.id, stamp: ctl.clock.tick(), fields: { resolved: false, deleted: false, ...record.fields } });
  }
  for (const record of inCreationOrder(doc.messages ?? [])) {
    batch.push({
      kind: 'message',
      id: record.id,
      stamp: ctl.clock.tick(),
      fields: { replyTo: null, edited: null, deleted: false, ...record.fields },
    });
  }
  for (const thread of ctl.scene.threads())
    if (!kept.has(thread.id)) batch.push({ kind: 'thread', id: thread.id, stamp: ctl.clock.tick(), fields: { deleted: true } });
  return batch;
}

/** Records oldest first by the stamp `created` was written with, so fresh stamps handed out
 *  in this order keep the thread's order ({@link liveThreads} sorts by them). */
function inCreationOrder<R extends { id: string; stamps: { created?: Stamp } }>(records: R[]): R[] {
  const never: Stamp = { c: Number.MAX_SAFE_INTEGER, a: '' };
  return [...records].sort((p, q) => compareStamp(p.stamps.created ?? never, q.stamps.created ?? never));
}
