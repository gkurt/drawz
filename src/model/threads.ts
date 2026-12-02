/**
 * Comment threads on a drawing: a pin somewhere on the page, and the messages people leave
 * on it, replies nested under what they answer. Two keyspaces of their own beside shapes and
 * frames, merged per field by stamp like everything else, so a thread is never ink: nothing
 * that paints, hit-tests, exports or bakes a picture reads them.
 *
 * Ids are random (`t_…`, `m_…`) rather than `<author>:<n>`: they are what a CLI or an agent
 * names a thread by, so they must not change when a document's actors are renamed, and
 * they are short enough to type.
 *
 * Who wrote a message is {@link Author}, a person, not the stamp's actor: the actor is the
 * surface that wrote the op (a live surface, an editor), and the same person writes from
 * several.
 */
import { compareStamp, isNewer, type Stamp } from './clock.ts';
import { apply } from './matrix.ts';
import type { NoteGeometry, Point, Shape } from './shapes.ts';

/** Who a message is from. `id` is stable for the author across sessions; `name` is for showing. */
export interface Author {
  id: string;
  /** The person at the machine the drawing is on (`operator`), someone watching from another
   *  device (`device`), or a coding agent (`agent`). */
  kind: AuthorKind;
  name?: string;
}

export type AuthorKind = 'operator' | 'device' | 'agent';

/** A thread marked done, by whom and when (ISO-8601 UTC). */
export interface Resolution {
  by: Author;
  at: string;
}

/** The coding session a message went to with the pictures it was sent with. `client` names
 *  the agent's program. */
export interface SentTo {
  client: string;
  sessionId: string;
  name: string;
}

/** One phrase of a voice clip, timed from the clip's start. */
export interface SaidPhrase {
  atSecs: number;
  secs: number;
  text: string;
}

/** What was said in a voice clip, by the engine named. */
export interface Transcript {
  engine: string;
  text: string;
  said: SaidPhrase[];
}

/**
 * One piece of a message. Media live in the app's blob store under `blob` (sha-256 hex, as
 * a drawing's pictures do), so the op log carries only their names; an image adds a small
 * `preview` data URL so it shows on a peer that cannot resolve the hash.
 */
export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'image'; blob: string; mediaType: string; w?: number; h?: number; preview?: string; name?: string }
  | { type: 'video'; blob: string; mediaType: string; secs?: number; name?: string }
  | { type: 'audio'; blob: string; mediaType: string; secs?: number; transcript?: Transcript }
  | { type: 'file'; blob: string; mediaType: string; name: string; bytes?: number };

/** A rectangle a thread is about, `x`/`y` its top-left corner. */
export interface ThreadArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where a thread is being put: its pin and the area it is about, in page space, and the
 * frame it belongs to, as a counter put down there would ({@link ThreadFields.frame}).
 */
export interface ThreadPlace {
  at: Point;
  area: ThreadArea | null;
  frame: string | null;
}

/** A thread's field groups, each last-write-wins on its own stamp. Where it stands is not
 *  here: that is its note, a shape on the drawing ({@link NoteGeometry}). */
export interface ThreadFields {
  /** What the thread is about in a few words, as anyone named it; `null` for none. */
  title?: string | null;
  author?: Author;
  /** ISO-8601 UTC. */
  created?: string;
  /** `false` while open. */
  resolved?: Resolution | false;
  deleted?: boolean;
}

/** A message's field groups. */
export interface MessageFields {
  thread?: string;
  /** The message this answers; `null` for one at the thread's top level. */
  replyTo?: string | null;
  author?: Author;
  created?: string;
  /** When its parts were last rewritten; `null` if never. */
  edited?: string | null;
  parts?: MessagePart[];
  /** Where it was sent with its pictures, once delivered; written by the app that sent it. */
  sentTo?: SentTo | null;
  deleted?: boolean;
}

export const THREAD_FIELD_KEYS: (keyof ThreadFields)[] = ['title', 'author', 'created', 'resolved', 'deleted'];

export const MESSAGE_FIELD_KEYS: (keyof MessageFields)[] = [
  'thread',
  'replyTo',
  'author',
  'created',
  'edited',
  'parts',
  'sentTo',
  'deleted',
];

/** A live thread, its live messages oldest first, placed where its note stands now
 *  ({@link notePlace}); a thread with no note is about the whole drawing. */
export interface Thread {
  id: string;
  /** The note it stands at, or `null`. */
  note: string | null;
  /** Its pin's corner on the page: a point note's point, an area's top-right corner. */
  at: Point | null;
  /** The area it is about on the page, or `null` for a point. */
  area: ThreadArea | null;
  /** The frame its note is on, or `null` for the page. */
  frame: string | null;
  title: string | null;
  author: Author;
  created: string;
  resolved: Resolution | null;
  messages: Message[];
}

/** A live message. `replyTo` names the nearest live message it answers, so a reply to a
 *  deleted message hangs where that one did. */
export interface Message {
  id: string;
  thread: string;
  replyTo: string | null;
  author: Author;
  created: string;
  edited: string | null;
  parts: MessagePart[];
  sentTo: SentTo | null;
}

/** One record with the stamp each field group carries. */
export interface CommentRecordSnapshot<F> {
  id: string;
  fields: { [K in keyof F]?: NonNullable<F[K]> };
  stamps: { [K in keyof F]?: Stamp };
}

export type ThreadRecordSnapshot = CommentRecordSnapshot<ThreadFields>;
export type MessageRecordSnapshot = CommentRecordSnapshot<MessageFields>;

/** Create-or-patch one record of a keyspace, merged per field by stamp. */
export class RecordMap<F extends object> {
  private records = new Map<string, CommentRecordSnapshot<F>>();
  private readonly keys: (keyof F)[];

  constructor(keys: (keyof F)[]) {
    this.keys = keys;
  }

  apply(id: string, stamp: Stamp, fields: F): boolean {
    let record = this.records.get(id);
    if (!record) {
      record = { id, fields: {}, stamps: {} };
      this.records.set(id, record);
    }
    let changed = false;
    for (const key of this.keys) {
      const value = fields[key];
      if (value === undefined) continue;
      const prev = record.stamps[key];
      if (prev && !isNewer(stamp, prev)) continue;
      record.fields[key] = value as never;
      record.stamps[key] = stamp;
      changed = true;
    }
    return changed;
  }

  get(id: string): CommentRecordSnapshot<F> | undefined {
    return this.records.get(id);
  }

  values(): IterableIterator<CommentRecordSnapshot<F>> {
    return this.records.values();
  }

  stampOf(id: string, key: keyof F): Stamp | undefined {
    return this.records.get(id)?.stamps[key];
  }

  /** Every record, copied, ordered by id. */
  snapshot(): CommentRecordSnapshot<F>[] {
    return [...this.records.values()]
      .map((r) => ({ id: r.id, fields: { ...r.fields }, stamps: { ...r.stamps } }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  restore(records: CommentRecordSnapshot<F>[]): void {
    this.records.clear();
    for (const r of records) this.records.set(r.id, { id: r.id, fields: { ...r.fields }, stamps: { ...r.stamps } });
  }

  /** One `[id, stamp, fields]` per field, keeping each stamp, for seeding a peer. */
  fieldPuts(): [string, Stamp, F][] {
    const out: [string, Stamp, F][] = [];
    for (const record of this.records.values()) {
      for (const key of this.keys) {
        const stamp = record.stamps[key];
        const value = record.fields[key];
        if (!stamp || value === undefined) continue;
        out.push([record.id, stamp, { [key]: value } as F]);
      }
    }
    return out;
  }

  clear(): void {
    this.records.clear();
  }
}

const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** A fresh random id with `prefix`: 10 characters of Crockford base-32, 50 bits. */
export function mintId(prefix: 't' | 'm'): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let out = `${prefix}_`;
  for (const b of bytes) out += ID_ALPHABET[b & 31];
  return out;
}

/** The live threads, oldest first: not deleted, and still holding a live message. */
export function liveThreads(threads: RecordMap<ThreadFields>, messages: RecordMap<MessageFields>): Thread[] {
  const byThread = new Map<string, CommentRecordSnapshot<MessageFields>[]>();
  for (const m of messages.values()) {
    const thread = m.fields.thread;
    if (!thread || !isCompleteMessage(m)) continue;
    let list = byThread.get(thread);
    if (!list) byThread.set(thread, (list = []));
    list.push(m);
  }
  const out: Thread[] = [];
  const order = new Map<string, Stamp>();
  for (const t of threads.values()) {
    const f = t.fields;
    if (f.deleted || !f.author || !f.created) continue;
    const records = byThread.get(t.id) ?? [];
    const live = liveMessages(records);
    if (live.length === 0) continue;
    order.set(t.id, t.stamps.created!);
    out.push({
      id: t.id,
      note: null,
      at: null,
      area: null,
      frame: null,
      title: f.title || null,
      author: f.author,
      created: f.created,
      resolved: f.resolved === undefined || f.resolved === false ? null : f.resolved,
      messages: live,
    });
  }
  return out.sort(byStamp(order));
}

function isCompleteMessage(m: CommentRecordSnapshot<MessageFields>): boolean {
  const f = m.fields;
  return !!f.author && !!f.created && Array.isArray(f.parts);
}

/** A thread's messages that are not deleted, oldest first, each reply re-hung on its
 *  nearest live ancestor. */
function liveMessages(records: CommentRecordSnapshot<MessageFields>[]): Message[] {
  const all = new Map(records.map((r) => [r.id, r]));
  const liveAncestor = (id: string | null | undefined): string | null => {
    const seen = new Set<string>();
    let at = id ?? null;
    while (at && !seen.has(at)) {
      seen.add(at);
      const r = all.get(at);
      if (!r) return null;
      if (!r.fields.deleted) return at;
      at = r.fields.replyTo ?? null;
    }
    return null;
  };
  const out: Message[] = [];
  const order = new Map<string, Stamp>();
  for (const r of records) {
    const f = r.fields;
    if (f.deleted) continue;
    order.set(r.id, r.stamps.created!);
    out.push({
      id: r.id,
      thread: f.thread!,
      replyTo: liveAncestor(f.replyTo),
      author: f.author!,
      created: f.created!,
      edited: f.edited ?? null,
      parts: f.parts!,
      sentTo: f.sentTo ?? null,
    });
  }
  return out.sort(byStamp(order));
}

/** Oldest first by the stamp `created` was written with: a reply's stamp is always past
 *  what its author had seen, where two clocks' wall times need not agree. */
function byStamp(order: Map<string, Stamp>) {
  return (a: { id: string }, b: { id: string }) => compareStamp(order.get(a.id)!, order.get(b.id)!);
}

/** Where a note puts its thread on the page, from the note resolved to page space: a point
 *  note's pin has its corner on the point; an area's stands on the area's top-right corner. */
export function notePlace(note: Shape): Pick<Thread, 'note' | 'at' | 'area' | 'frame'> {
  const g = note.geometry as NoteGeometry;
  const base = { note: note.id, frame: note.parentId ?? null };
  if (!g.area) return { ...base, at: apply(note.transform, 0, 0), area: null };
  const corners = [
    apply(note.transform, 0, 0),
    apply(note.transform, g.w, 0),
    apply(note.transform, g.w, g.h),
    apply(note.transform, 0, g.h),
  ];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return { ...base, at: { x: maxX, y: minY }, area: { x: minX, y: minY, w: maxX - minX, h: maxY - minY } };
}

/** A message's words: its text parts, then what was said in its voice clips. */
export function messageText(parts: MessagePart[]): string {
  return parts
    .map((p) => (p.type === 'text' ? p.text : p.type === 'audio' ? (p.transcript?.text ?? '') : ''))
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n');
}

/** Whether a message would say anything at all. */
export function hasContent(parts: MessagePart[]): boolean {
  return parts.some((p) => p.type !== 'text' || p.text.trim().length > 0);
}
