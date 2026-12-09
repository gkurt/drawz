import type { OpBatch } from '#src/sync/ops.ts';
/**
 * `drawzee/scene@1`: the portable document form of a {@link Scene}. The op stream is how
 * a drawing travels between peers; this is how one is saved, loaded and merged. Every
 * record carries its per-field stamps, so a load is lossless and a merge is still
 * last-write-wins, plus what an op stream leaves implicit: `actors` (on the wire an author
 * is a bare string compared within one session; in a file it has to survive meeting
 * another file's `"local"`, so {@link remapActors} rewrites one side), `page` (the logical
 * width), and `assets` (images as `asset:<sha256>` rather than inline). Tombstones stay:
 * they hold their slot in creation order, which exported annotation ids count. Comment
 * threads and their messages ride along (`threads.ts`); their ids name no actor, so a
 * rename leaves them alone.
 *
 * A document also travels inside an SVG of the drawing ({@link embedDocument}): the picture
 * for every other reader, the document in its `<metadata>` for drawzee, which reads it back
 * and ignores the picture. An edit made to the picture elsewhere is not read.
 *
 * Not the annotation export (`../export.ts`), the lossy semantic view handed to a reader
 * such as an agent.
 */
import type { Stamp } from './clock.ts';
import { GROUP_INHERITANCE, type ReferenceFrameFields } from './frames.ts';
import { GROUND_ID, type GroundFields } from './ground.ts';
import type { FrameRecordSnapshot, GroundRecordSnapshot, SceneSnapshot, ShapeRecordSnapshot } from './scene.ts';
import { IDENTITY_TRANSFORM, LOGICAL_WIDTH, type ShapeFields } from './shapes.ts';
import type { MessageFields, MessageRecordSnapshot, ThreadFields, ThreadRecordSnapshot } from './threads.ts';

/** The only format tag this module reads or writes. */
export const SCENE_FORMAT = 'drawzee/scene@1';

/** The XML namespace a document is kept under inside an SVG. */
export const SCENE_NAMESPACE = 'urn:drawzee:scene';

/** The `src` prefix marking an image as a reference into {@link SceneDocument.assets}: `asset:<sha256>`. */
export const ASSET_SCHEME = 'asset:';

/** One author in the document, named for a human. `id` is what the stamps and ids use. */
export interface ActorEntry {
  id: string;
  /** Display name; absent when unknown. */
  label?: string;
}

/** One out-of-line image, keyed by the sha-256 of its bytes. */
export interface AssetEntry {
  mime: string;
  bytes?: number;
}

/** A saved drawing. */
export interface SceneDocument {
  format: typeof SCENE_FORMAT;
  /** The logical width the coordinates span (see `LOGICAL_WIDTH`). */
  page: { width: number };
  /** ISO-8601 UTC instant the document was written, when the writer knew it. */
  savedAt?: string;
  actors: ActorEntry[];
  shapes: ShapeRecordSnapshot[];
  frames: FrameRecordSnapshot[];
  /** Comment threads, and the messages in them. Absent in a document without any. */
  threads?: ThreadRecordSnapshot[];
  messages?: MessageRecordSnapshot[];
  /** What the drawing is made on (`ground.ts`). Absent where nobody chose one. */
  ground?: GroundRecordSnapshot;
  /** `sha256 -> entry` for every `asset:` reference in `shapes`. */
  assets: Record<string, AssetEntry>;
}

/** A file that isn't a readable `drawzee/scene@1` document, with a reason fit for the user. */
export class SceneFormatError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SceneFormatError';
  }
}

/** Build a document from a scene snapshot. Actors default to whoever the stamps say touched it. */
export function toDocument(
  snapshot: SceneSnapshot,
  options: { actors?: ActorEntry[]; savedAt?: string; assets?: Record<string, AssetEntry> } = {},
): SceneDocument {
  const named = new Map((options.actors ?? []).map((a) => [a.id, a]));
  const actors: ActorEntry[] = [];
  for (const id of snapshotActors(snapshot)) actors.push(named.get(id) ?? { id });
  return {
    format: SCENE_FORMAT,
    page: { width: LOGICAL_WIDTH },
    ...(options.savedAt ? { savedAt: options.savedAt } : {}),
    actors,
    shapes: snapshot.shapes,
    frames: snapshot.frames,
    ...((snapshot.threads?.length ?? 0) > 0 ? { threads: snapshot.threads } : {}),
    ...((snapshot.messages?.length ?? 0) > 0 ? { messages: snapshot.messages } : {}),
    ...(snapshot.ground ? { ground: snapshot.ground } : {}),
    assets: options.assets ?? {},
  };
}

/** What a shape's field holds unless it says otherwise: written only where it differs. */
const SHAPE_DEFAULTS: Readonly<Record<string, unknown>> = {
  transform: IDENTITY_TRANSFORM,
  parentId: null,
  transformInheritance: GROUP_INHERITANCE,
  pivot: null,
  anchors: null,
  deleted: false,
};

/**
 * `doc` as the text of a file. Most of a record's fields share one stamp and many hold
 * their default, so each record is written with one `stamp`, a `stamps` entry only for a
 * field stamped otherwise, and no shape field that holds its default under that stamp;
 * a stamp names its author by place in `actors`. {@link parseDocument} reads it back whole.
 */
export function serializeDocument(doc: SceneDocument, space?: number): string {
  const actors = [...doc.actors];
  const places = new Map(actors.map((actor, i) => [actor.id, i]));
  const place = (id: string): number => {
    let at = places.get(id);
    if (at === undefined) {
      at = actors.push({ id }) - 1;
      places.set(id, at);
    }
    return at;
  };
  const write = (record: AnyRecord, defaults?: Readonly<Record<string, unknown>>) => savedRecord(record, place, defaults);
  const shapes = doc.shapes.map((record) => write(record, SHAPE_DEFAULTS));
  const frames = doc.frames.map((record) => write(record));
  const threads = doc.threads?.map((record) => write(record));
  const messages = doc.messages?.map((record) => write(record));
  const ground = doc.ground && write({ ...doc.ground, fields: { ...doc.ground.fields } });
  const saved = {
    ...doc,
    actors,
    shapes,
    frames,
    ...(threads ? { threads } : {}),
    ...(messages ? { messages } : {}),
    ...(ground ? { ground } : {}),
  };
  return JSON.stringify(saved, null, space);
}

/** One record as a file keeps it (see {@link serializeDocument}). `absent` names a default
 *  field the record never had, so reading it back does not invent one. */
/** A record of any kind, as {@link savedRecord} reads it. */
interface AnyRecord {
  id: string;
  fields: Readonly<Record<string, unknown>>;
  stamps: Readonly<Record<string, Stamp | undefined>>;
}

function savedRecord(
  { id, fields, stamps }: AnyRecord,
  place: (actor: string) => number,
  defaults: Readonly<Record<string, unknown>> = {},
): object {
  const counts = new Map<string, { stamp: Stamp; n: number }>();
  for (const stamp of Object.values(stamps)) {
    if (!stamp) continue;
    const key = `${stamp.c} ${stamp.a}`;
    const seen = counts.get(key) ?? { stamp, n: 0 };
    seen.n += 1;
    counts.set(key, seen);
  }
  const common = [...counts.values()].sort((x, y) => y.n - x.n)[0]?.stamp;
  if (!common) return { id, fields: {} };
  const tuple = (stamp: Stamp) => [stamp.c, place(stamp.a)];
  const same = (stamp: Stamp) => stamp.c === common.c && stamp.a === common.a;
  const typed = fields.type !== undefined && stamps.type !== undefined;
  const out: Record<string, unknown> = {};
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    const stamp = stamps[key];
    if (!stamp) continue;
    if (typed && same(stamp) && key in defaults && JSON.stringify(value) === JSON.stringify(defaults[key])) continue;
    out[key] = value;
    if (!same(stamp)) own[key] = tuple(stamp);
  }
  const absent = typed ? Object.keys(defaults).filter((key) => !stamps[key]) : [];
  return {
    id,
    stamp: tuple(common),
    fields: out,
    ...(Object.keys(own).length > 0 ? { stamps: own } : {}),
    ...(absent.length > 0 ? { absent } : {}),
  };
}

/** Every author id the snapshot's stamps mention, sorted. */
export function snapshotActors(snapshot: SceneSnapshot): string[] {
  const seen = new Set<string>();
  const records = [
    ...snapshot.shapes,
    ...snapshot.frames,
    ...(snapshot.threads ?? []),
    ...(snapshot.messages ?? []),
    ...(snapshot.ground ? [snapshot.ground] : []),
  ];
  for (const record of records) for (const stamp of Object.values<Stamp | undefined>(record.stamps)) if (stamp) seen.add(stamp.a);
  return [...seen].sort();
}

/** The document as a merge-ready op batch, one put per field group with its own stamp, so
 *  applying it is an idempotent last-write-wins merge. Frames lead, so parents land first.
 *  These are the original stamps: right for merging a document with unique actors, wrong
 *  for loading into a live session, where the loader mints fresh ones or peers discard them as stale. */
export function documentOps(doc: SceneDocument): OpBatch {
  const ops: OpBatch = [];
  for (const record of doc.frames) {
    for (const [key, value] of Object.entries(record.fields)) {
      const stamp = record.stamps[key as keyof ReferenceFrameFields];
      if (!stamp) continue;
      ops.push({
        kind: 'frame',
        id: record.id,
        stamp,
        fields: { [key]: value },
      });
    }
  }
  for (const record of doc.shapes) {
    for (const [key, value] of Object.entries(record.fields)) {
      const stamp = record.stamps[key as keyof ShapeFields];
      if (!stamp) continue;
      ops.push({ id: record.id, stamp, fields: { [key]: value } });
    }
  }
  for (const record of doc.threads ?? []) {
    for (const [key, value] of Object.entries(record.fields)) {
      const stamp = record.stamps[key as keyof ThreadFields];
      if (stamp) ops.push({ kind: 'thread', id: record.id, stamp, fields: { [key]: value } });
    }
  }
  for (const record of doc.messages ?? []) {
    for (const [key, value] of Object.entries(record.fields)) {
      const stamp = record.stamps[key as keyof MessageFields];
      if (stamp) ops.push({ kind: 'message', id: record.id, stamp, fields: { [key]: value } });
    }
  }
  for (const [key, value] of Object.entries(doc.ground?.fields ?? {})) {
    const stamp = doc.ground?.stamps[key as keyof GroundFields];
    if (stamp) ops.push({ kind: 'ground', id: GROUND_ID, stamp, fields: { [key]: value } });
  }
  return ops;
}

/**
 * The same document with its actors renamed: every stamp, every id derived from an actor
 * (`<actor>:<n>`, `<actor>:frame:<n>`), and every reference to one. Two documents that
 * both used `"local"` have colliding ids; remapping one side makes them disjoint, and
 * concatenating their ops is then a well-defined merge. Unmapped actors and ids that never encoded an author are left alone.
 */
export function remapActors(doc: SceneDocument, mapping: Record<string, string>): SceneDocument {
  const rename = (actor: string) => mapping[actor] ?? actor;
  const renameId = (id: string) => {
    const cut = id.indexOf(':');
    if (cut <= 0) return id;
    const actor = id.slice(0, cut);
    const mapped = mapping[actor];
    return mapped === undefined ? id : `${mapped}${id.slice(cut)}`;
  };
  const renameStamps = <K extends string>(stamps: { [k in K]?: Stamp }) => {
    const out: { [k in K]?: Stamp } = {};
    for (const [key, stamp] of Object.entries(stamps) as [K, Stamp | undefined][]) if (stamp) out[key] = { c: stamp.c, a: rename(stamp.a) };

    return out;
  };
  const shapes = doc.shapes.map((record): ShapeRecordSnapshot => {
    const fields = { ...record.fields };
    if (typeof fields.parentId === 'string') fields.parentId = renameId(fields.parentId);
    if (fields.anchors) {
      const { a, b } = fields.anchors;
      fields.anchors = {
        a: a ? { ...a, frameId: renameId(a.frameId) } : null,
        b: b ? { ...b, frameId: renameId(b.frameId) } : null,
      };
    }
    return { id: renameId(record.id), fields, stamps: renameStamps(record.stamps) };
  });
  const frames = doc.frames.map((record): FrameRecordSnapshot => {
    const fields = { ...record.fields };
    if (typeof fields.parentId === 'string') fields.parentId = renameId(fields.parentId);
    return { id: renameId(record.id), fields, stamps: renameStamps(record.stamps) };
  });
  const restamp = <R extends { stamps: object }>(record: R): R => ({
    ...record,
    stamps: renameStamps(record.stamps as { [k: string]: Stamp | undefined }),
  });
  return {
    ...doc,
    actors: doc.actors.map((actor) => ({ ...actor, id: rename(actor.id) })),
    shapes,
    frames,
    ...(doc.threads ? { threads: doc.threads.map(restamp) } : {}),
    ...(doc.messages ? { messages: doc.messages.map(restamp) } : {}),
    ...(doc.ground ? { ground: restamp(doc.ground) } : {}),
  };
}

/** A mapping that renames every actor in `doc` that `taken` already uses, by suffixing
 *  it. Actors that don't collide keep their id, so a re-import doesn't churn ids. */
export function importMapping(doc: SceneDocument, taken: Iterable<string>, suffix: string): Record<string, string> {
  const used = new Set(taken);
  const mapping: Record<string, string> = {};
  for (const actor of doc.actors) if (used.has(actor.id)) mapping[actor.id] = `${actor.id}~${suffix}`;

  return mapping;
}

/**
 * `svg` with `doc` kept in its `<metadata>`, so the file opens in drawzee whole. The namespace
 * is declared on the element itself, so it needs nothing of the root, and a tool that moves
 * the declaration up or renames its prefix leaves it readable.
 */
export function embedDocument(svg: string, doc: SceneDocument): string {
  const open = /<svg\b[^>]*>/.exec(svg);
  if (!open) throw new SceneFormatError('not an SVG');
  const at = open.index + open[0].length;
  const kept = `<metadata><drawzee:scene xmlns:drawzee="${SCENE_NAMESPACE}">${escapeXml(serializeDocument(doc))}</drawzee:scene></metadata>`;
  return svg.slice(0, at) + kept + svg.slice(at);
}

/** Parse and validate a saved drawing: the JSON, or an SVG with it kept inside
 *  ({@link embedDocument}). Throws {@link SceneFormatError} with a reason fit for the user:
 *  "not a drawing" has to be an answer, never a crash. */
export function parseDocument(text: string): SceneDocument {
  const json = text.trimStart().startsWith('<') ? keptDocument(text) : text;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new SceneFormatError('not valid JSON');
  }
  if (!isObject(raw)) throw new SceneFormatError('not a JSON object');
  if (raw.format !== SCENE_FORMAT) {
    throw new SceneFormatError(
      typeof raw.format === 'string' ? `unsupported format ${raw.format} (expected ${SCENE_FORMAT})` : 'not a drawing',
    );
  }
  const page = raw.page;
  if (!isObject(page) || typeof page.width !== 'number' || !(page.width > 0)) throw new SceneFormatError('missing or invalid page width');

  const actors = parseActors(raw.actors);
  return {
    format: SCENE_FORMAT,
    page: { width: page.width },
    ...(typeof raw.savedAt === 'string' ? { savedAt: raw.savedAt } : {}),
    actors,
    shapes: parseRecords(raw.shapes, 'shapes', actors, SHAPE_DEFAULTS),
    frames: parseRecords(raw.frames, 'frames', actors),
    ...(raw.threads !== undefined ? { threads: parseRecords(raw.threads, 'threads', actors) } : {}),
    ...(raw.messages !== undefined ? { messages: parseRecords(raw.messages, 'messages', actors) } : {}),
    ...(raw.ground !== undefined ? { ground: parseGround(raw.ground, actors) } : {}),
    assets: parseAssets(raw.assets),
  };
}

function parseGround(raw: unknown, actors: ActorEntry[]): GroundRecordSnapshot {
  const [record] = parseRecords([isObject(raw) ? { id: GROUND_ID, ...raw } : raw], 'ground', actors);
  return { id: GROUND_ID, fields: record?.fields ?? {}, stamps: record?.stamps ?? {} };
}

function parseActors(raw: unknown): ActorEntry[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new SceneFormatError('actors is not a list');
  // An actor's place in the list is what a stamp names it by, so none can be skipped.
  return raw.map((entry) => {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id.length === 0) throw new SceneFormatError('an actor has no id');
    return { id: entry.id, ...(typeof entry.label === 'string' ? { label: entry.label } : {}) };
  });
}

function parseAssets(raw: unknown): Record<string, AssetEntry> {
  if (raw === undefined) return {};
  if (!isObject(raw)) throw new SceneFormatError('assets is not an object');
  const out: Record<string, AssetEntry> = {};
  for (const [hash, entry] of Object.entries(raw)) {
    if (!isObject(entry) || typeof entry.mime !== 'string') continue;
    out[hash] = {
      mime: entry.mime,
      ...(typeof entry.bytes === 'number' ? { bytes: entry.bytes } : {}),
    };
  }
  return out;
}

/** Validate a record list. A field with no usable stamp is dropped (it contributes nothing
 *  to a merge); anything structurally wrong is an error, since the file is not what it claims.
 *  A field left out for its default comes back under the record's stamp ({@link savedRecord}). */
function parseRecords(
  raw: unknown,
  what: string,
  actors: readonly ActorEntry[],
  defaults: Readonly<Record<string, unknown>> = {},
): { id: string; fields: object; stamps: object }[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new SceneFormatError(`${what} is not a list`);
  return raw.map((entry) => {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id.length === 0)
      throw new SceneFormatError(`a record in ${what} has no id`);

    if (!isObject(entry.fields) || (entry.stamps !== undefined && !isObject(entry.stamps)))
      throw new SceneFormatError(`record ${entry.id} has no fields`);

    const common = readStamp(entry.stamp, actors);
    const own = entry.stamps ?? {};
    const stamps: Record<string, Stamp> = {};
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry.fields)) {
      const stamp = readStamp(own[key], actors) ?? common;
      if (stamp === undefined) continue;
      fields[key] = value;
      stamps[key] = stamp;
    }
    if (common && fields.type !== undefined) {
      const absent = new Set(Array.isArray(entry.absent) ? entry.absent : []);
      for (const [key, value] of Object.entries(defaults)) {
        if (key in fields || absent.has(key)) continue;
        fields[key] = structuredClone(value);
        stamps[key] = common;
      }
    }
    return { id: entry.id, fields, stamps };
  });
}

/** A stamp as a document writes it, `[counter, actor's place in actors]`, or as a
 *  {@link Stamp}; `undefined` for anything else. */
function readStamp(value: unknown, actors: readonly ActorEntry[]): Stamp | undefined {
  if (Array.isArray(value)) {
    const [c, at] = value as unknown[];
    const actor = typeof at === 'number' ? actors[at] : undefined;
    return typeof c === 'number' && Number.isFinite(c) && actor ? { c, a: actor.id } : undefined;
  }
  if (isObject(value) && typeof value.c === 'number' && Number.isFinite(value.c) && typeof value.a === 'string' && value.a.length > 0)
    return { c: value.c, a: value.a };
  return undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The document text an SVG keeps, under whatever prefix the file binds the namespace to,
 *  or as that namespace's default. */
function keptDocument(svg: string): string {
  const namespace = literal(SCENE_NAMESPACE);
  for (const bound of svg.matchAll(new RegExp(String.raw`xmlns:([\w.-]+)\s*=\s*["']${namespace}["']`, 'g'))) {
    const name = literal(bound[1] ?? '');
    const found = new RegExp(String.raw`<${name}:scene\b[^>]*>([\s\S]*?)</${name}:scene\s*>`).exec(svg);
    if (found) return unescapeXml(found[1] ?? '');
  }
  const bare = new RegExp(String.raw`<scene\b[^>]*\bxmlns\s*=\s*["']${namespace}["'][^>]*>([\s\S]*?)</scene\s*>`).exec(svg);
  if (bare) return unescapeXml(bare[1] ?? '');
  throw new SceneFormatError(/<svg\b/.test(svg) ? 'an SVG with no drawing in it' : 'not a drawing');
}

/** `text` matched as it is inside a pattern. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Element text as XML reads it: character data sections as they are, entities resolved. */
function unescapeXml(text: string): string {
  return text
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) =>
      part.startsWith('<![CDATA[')
        ? part.slice(9, -3)
        : part.replace(/&(#x[0-9a-f]+|#[0-9]+|lt|gt|amp|quot|apos);/gi, (_, name: string) => {
            const lower = name.toLowerCase();
            if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
            if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
            return XML_ENTITIES[lower] ?? '';
          }),
    )
    .join('');
}
