/**
 * `drawzee/react/threads`: a drawing's comment threads as chrome reads and acts on them, wherever
 * they are held. Under a `ToolbarProvider` they are its drawing's. An app whose threads are held
 * elsewhere (a drawing in another window, a store with no drawing open) hands its own
 * {@link ThreadsSource} to a {@link ThreadsProvider}.
 */
import { createContext, type ReactNode, use, useMemo, useSyncExternalStore } from 'react';
import { DRAWZEE_ATTR } from '#dom/attr.ts';
import { browserRecorder, memoryMedia, type ThreadMedia, type VoiceRecorder } from '#dom/index.ts';
import {
  type Author,
  type MessagePart,
  type NewReply,
  type NewThread,
  type Point,
  type Thread,
  type ThreadPlace,
  toScreen,
  type Viewport,
} from '#src/index.ts';
import { type DrawingSource, THREAD_WORDS, type ThreadWords } from '#toolbar/index.ts';

/** A drawing's threads, read once per change. */
export interface ThreadsState {
  threads: Thread[];
  /** The thread whose note is the one thing held: its card is open. */
  open: string | null;
  /** The threads whose notes are held, and those the pointer is over. */
  held: readonly string[];
  hovered: readonly string[];
  /** Where the Comment tool asked for a new thread. */
  draft: ThreadPlace | null;
  /** Who writes here; nothing can be written until it is known. */
  author: Author | null;
}

/**
 * Where a drawing's threads are held: what they are now, and every act on them. A controller
 * acts this way already ({@link drawingThreads}); an app holding them elsewhere sends each act
 * there.
 */
export interface ThreadsSource {
  /** Hear every change to what {@link read} answers; the answer stops. */
  subscribe(listener: () => void): () => void;
  read(): ThreadsState;
  addThread(input: NewThread): unknown;
  reply(thread: string, input: NewReply): unknown;
  editMessage(id: string, parts: MessagePart[]): unknown;
  deleteMessage(id: string): unknown;
  deleteThread(id: string): unknown;
  resolveThread(id: string, by: Author | null): unknown;
  /** Name a thread; an empty title takes its name away. */
  retitleThread(id: string, title: string): unknown;
  /** Hold a thread's note, which opens its card; `null` lets it go. */
  selectThread(id: string | null): unknown;
  /** Let go of the box the Comment tool asked for. */
  dropCommentDraft(): unknown;
}

/** A drawing's own threads, acted on through its controller. */
export function drawingThreads(drawing: DrawingSource): ThreadsSource {
  const c = drawing.controller;
  return {
    subscribe: (listener) => drawing.subscribe(listener),
    read: () => ({
      threads: c.threads(),
      open: c.openThread(),
      held: c.heldThreads(),
      hovered: c.hoveredThreads(),
      draft: c.commentDraft(),
      author: c.threadAuthor(),
    }),
    addThread: (input) => c.addThread(input),
    reply: (thread, input) => c.reply(thread, input),
    editMessage: (id, parts) => c.editMessage(id, parts),
    deleteMessage: (id) => c.deleteMessage(id),
    deleteThread: (id) => c.deleteThread(id),
    resolveThread: (id, by) => c.resolveThread(id, by),
    retitleThread: (id, title) => c.retitleThread(id, title),
    selectThread: (id) => c.selectThread(id),
    dropCommentDraft: () => c.dropCommentDraft(),
  };
}

/**
 * What threads are shown over: a `Surface`, or anything that says as much. `viewport` takes a
 * page point to px over `element`, and `onPaint` tells when it moved.
 */
export interface ThreadsSurface {
  readonly viewport: Viewport;
  readonly element: HTMLElement;
  onPaint(listener: (viewport: Viewport) => void): () => void;
}

/** What a thread layer over a surface shows. */
export interface ThreadsView extends ThreadsState {
  /** A page point as px over the surface. */
  place(at: Point): { x: number; y: number };
  /** The surface's size, for keeping a card inside it. */
  size: { width: number; height: number };
}

const IDENTITY: Viewport = [1, 0, 0, 1, 0, 0];

/** Follows the threads as they change, and where they are as the surface paints. */
class ThreadsFollower {
  private snapshot: ThreadsView | null = null;
  private state: ThreadsState | null = null;
  private viewport: Viewport | null = null;
  private readonly surface: ThreadsSurface | null;
  private readonly source: ThreadsSource;
  constructor(surface: ThreadsSurface | null, source: ThreadsSource) {
    this.surface = surface;
    this.source = source;
  }
  readonly subscribe = (listener: () => void): (() => void) => {
    const surface = this.surface;
    const refresh = (changed: boolean) => {
      if (changed || !this.state) this.state = this.source.read();
      const v = surface?.viewport ?? IDENTITY;
      const moved = !this.viewport || v.some((n, i) => n !== this.viewport?.[i]);
      this.viewport = v;
      const next: ThreadsView = {
        ...this.state,
        place: (at) => toScreen(v, at.x, at.y),
        size: { width: surface?.element.clientWidth ?? 0, height: surface?.element.clientHeight ?? 0 },
      };
      if (!changed && !moved && this.snapshot && sameView(this.snapshot, next)) return;
      this.snapshot = next;
      listener();
    };
    const stops = [this.source.subscribe(() => refresh(true))];
    if (surface) stops.push(surface.onPaint(() => refresh(false)));
    const resized = surface && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => refresh(false)) : null;
    if (surface) resized?.observe(surface.element);
    refresh(true);
    return () => {
      for (const stop of stops) stop();
      resized?.disconnect();
    };
  };
  readonly read = (): ThreadsView | null => this.snapshot;
}

function sameView(a: ThreadsView, b: ThreadsView): boolean {
  return (
    a.open === b.open &&
    a.draft === b.draft &&
    a.author === b.author &&
    a.size.width === b.size.width &&
    a.size.height === b.size.height &&
    sameIds(a.held, b.held) &&
    sameIds(a.hovered, b.hovered)
  );
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** The page's own keeper, one for every drawing on it, so what one keeps another can show. */
let pageMedia: ThreadMedia | null = null;
function defaultMedia(): ThreadMedia {
  pageMedia ??= memoryMedia();
  return pageMedia;
}

/** The browser's recorder, asked for once. */
let pageRecorder: VoiceRecorder | null | undefined;
function defaultRecorder(): VoiceRecorder | null {
  if (pageRecorder === undefined) pageRecorder = browserRecorder();
  return pageRecorder;
}

/** Every layer is drawzee's, so a backdrop taken from the page leaves the chrome out. */
const DRAWZEE_LAYER: Readonly<Record<string, string>> = { [DRAWZEE_ATTR]: '' };

interface ThreadsChrome {
  source: ThreadsSource;
  words: ThreadWords;
  media: ThreadMedia | null;
  recorder: VoiceRecorder | null;
  layer: Readonly<Record<string, string>>;
}

const ThreadsContext = createContext<ThreadsChrome | null>(null);

function useThreadsChrome(): ThreadsChrome {
  const chrome = use(ThreadsContext);
  if (!chrome) throw new Error('drawzee/react/threads: render this inside a <ThreadsProvider> or a <ToolbarProvider>.');
  return chrome;
}

export interface ThreadsProviderProps {
  /** Where the threads are held. */
  source: ThreadsSource;
  /** The app's words for threads, English otherwise. */
  words?: Partial<ThreadWords>;
  /** Where the files a comment carries are kept. The page's memory by default, shared by every
   *  drawing on the page and gone with it; `null` takes no files, and a message is words. */
  media?: ThreadMedia | null;
  /** What records a voice note. The browser's by default, transcribing on the device where it
   *  can; `null` offers none. */
  recorder?: VoiceRecorder | null;
  /** Attributes put on every layer of the chrome, those floated over the page in a portal
   *  included, beside `data-drawzee`: for a host that tells its interface apart from what is
   *  under it, as a click-through window does. */
  layer?: Readonly<Record<string, string>>;
  children: ReactNode;
}

/** Gives every thread part under it where the threads are held, and the app's words and abilities. */
export function ThreadsProvider({ source, words, media, recorder, layer, children }: ThreadsProviderProps) {
  const chrome = useMemo<ThreadsChrome>(
    () => ({
      source,
      words: { ...THREAD_WORDS, ...words },
      media: media === undefined ? defaultMedia() : media,
      recorder: recorder === undefined ? defaultRecorder() : recorder,
      layer: layer ? { ...DRAWZEE_LAYER, ...layer } : DRAWZEE_LAYER,
    }),
    [source, words, media, recorder, layer],
  );
  return <ThreadsContext value={chrome}>{children}</ThreadsContext>;
}

/** The threads, and where they stand on `surface`; with no surface, a page point is placed as it is. */
export function useThreads(surface: ThreadsSurface | null): ThreadsView | null {
  const { source } = useThreadsChrome();
  const follower = useMemo(() => new ThreadsFollower(surface, source), [surface, source]);
  return useSyncExternalStore(follower.subscribe, follower.read, follower.read);
}

/** Where the threads are held, to act on them. */
export function useThreadsSource(): ThreadsSource {
  return useThreadsChrome().source;
}

/** The words of comment threads, the app's where it gave them. */
export function useThreadWords(): ThreadWords {
  return useThreadsChrome().words;
}

/** Where the files a comment carries are kept, or `null` where a message is words only. */
export function useThreadMedia(): ThreadMedia | null {
  return useThreadsChrome().media;
}

/** What records a voice note, or `null` where there is nothing to record with. */
export function useVoiceRecorder(): VoiceRecorder | null {
  return useThreadsChrome().recorder;
}

/** The attributes a thread layer wears, `data-drawzee` and the app's: its provider's, for the
 *  chrome's own `useLayerProps` to fall back on outside a `ToolbarProvider`. */
export function useThreadsLayer(): Readonly<Record<string, string>> {
  return use(ThreadsContext)?.layer ?? DRAWZEE_LAYER;
}
