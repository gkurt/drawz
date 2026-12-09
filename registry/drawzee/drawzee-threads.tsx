'use client';

import {
  type Author,
  type Message,
  type MessagePart,
  messageText,
  NOTE_PIN_PX,
  type Thread,
  type ThreadArea,
  type ThreadPlace,
} from 'drawzee';
import { type ThreadsSurface, type ThreadsView, useThreadMedia, useThreads, useThreadsSource, useThreadWords } from 'drawzee/react/threads';
import { useLayerProps } from 'drawzee/react/toolbar';
import { Check, CornerUpLeft, FileText, MapPin, MessageSquareText, Pencil, RotateCcw, Send, Sparkles, Trash2, X } from 'lucide-react';
import { type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ThreadComposer, type ThreadComposerHandle } from '@/components/drawzee/drawzee-thread-composer';
import { Hint } from '@/components/drawzee/drawzee-toolbar';
import { VoicePlayer } from '@/components/drawzee/drawzee-voice';
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import { Message as MessageRow, MessageAvatar, MessageContent, MessageHeader } from '@/components/ui/message';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { cn } from '@/lib/utils';

const CARD_WIDTH = 320;
/** The height a card is kept room for when it is put under or over its note (px). */
const CARD_ROOM = 360;
/** A pin's side (px): a marker on the screen, the same size at every zoom. */
const PIN = NOTE_PIN_PX;
/** Marks the thread layer's own cards, which a press outside spends. */
const CARD_ATTR = 'data-drawzee-thread-card';

type Px = { x: number; y: number };
type Box = { left: number; top: number; width: number; height: number };

/** Room the page's own bars take from the canvas's edges, in px. */
type Inset = { top?: number; bottom?: number; left?: number; right?: number };

export interface DrawzeeThreadsProps {
  surface: ThreadsSurface | null;
  /** Room the page's own bars take from the canvas's edges, which a card keeps clear of. */
  inset?: Inset;
  /** Make this window the one typed into before a new thread's box takes the keys: for
   *  threads shown over a drawing in another window, which the press asking for the box went to. */
  takeFocus?: () => Promise<void>;
  className?: string;
}

/**
 * Comment threads over a drawing: each one's pin, the area it is about while it is looked at,
 * the card a pressed pin opens, and the box the Comment tool asks for. A note is a shape on
 * the drawing, held, moved and deleted by its selection; what this layer adds is how it looks,
 * which is chrome, never ink, and none of it but a card takes a press.
 *
 * It writes as the source's author (a controller's `setThreadAuthor`). A new thread's box is
 * spent by the first press anywhere else: what it says is posted, an empty one is let go, and
 * a press on the drawing goes no further. An open card posts what is written in it when a
 * press lands elsewhere, and the press goes on to the drawing, which lets the note go or takes
 * another.
 */
export function DrawzeeThreads({ surface, inset, takeFocus, className }: DrawzeeThreadsProps) {
  const view = useThreads(surface);
  const threads = useThreadsSource();
  const words = useThreadWords();
  const layerProps = useLayerProps();
  /** The place the new thread's box is open for: the draft it opened on, kept while a later
   *  one is turned away. */
  const [composing, setComposing] = useState<ThreadPlace | null>(null);
  const [posting, setPosting] = useState<ThreadPlace | null>(null);
  const [failed, setFailed] = useState(false);
  const composer = useRef<ThreadComposerHandle>(null);
  const openThread = view?.open ? view.threads.find((t) => t.id === view.open) : undefined;
  const carded = openThread !== undefined && !composing;
  const busy = composing !== null || carded;

  /** Spend the new thread's box: post what it says, or let it go. */
  const dismiss = useCallback(() => {
    if (composer.current) composer.current.flush();
    else threads.dropCommentDraft();
  }, [threads]);

  // A draft arriving opens its box, unless one is open already: then the press that made it is
  // the one that spends that box, as where the drawing is in another window, and the new
  // draft goes with it. Compared by place, as a report from elsewhere is a new object each time.
  const draft = view?.draft ?? null;
  const draftKey = draft ? placeKey(draft) : '';
  const [seenKey, setSeenKey] = useState('');
  if (draftKey !== seenKey) {
    setSeenKey(draftKey);
    if (!draft) setComposing(null);
    else if (!composing) setComposing(draft);
  }
  const turnedAway = composing !== null && draft !== null && placeKey(composing) !== draftKey;
  useEffect(
    function spendTheBoxThePressTurnedAway() {
      if (turnedAway) dismiss();
    },
    [turnedAway, dismiss],
  );

  // A new thread's box takes the keys, first making this window the one typed into where it
  // may not be. A thread opened to be read does not: its box waits to be clicked into.
  useEffect(
    function takeTheKeysForANewBox() {
      if (!composing || !takeFocus) return;
      void takeFocus()
        .catch(() => {})
        .finally(() => composer.current?.focus());
    },
    [composing, takeFocus],
  );

  // The first press outside the open box spends it: a new thread's goes no further on the
  // drawing, an open card's goes on to the drawing.
  useEffect(
    function spendTheBoxOnAPressElsewhere() {
      if (!busy) return undefined;
      const element = surface?.element ?? null;
      const down = (e: PointerEvent) => {
        const target = e.target instanceof Element ? e.target : null;
        if (!target || target.closest(`[${CARD_ATTR}]`)) return;
        if (!composing) {
          composer.current?.flush();
          return;
        }
        dismiss();
        if (element?.contains(target)) {
          e.preventDefault();
          e.stopPropagation();
        }
      };
      const key = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !composing) return;
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest(`[${CARD_ATTR}]`)) return;
        e.preventDefault();
        e.stopPropagation();
        threads.dropCommentDraft();
      };
      window.addEventListener('pointerdown', down, true);
      window.addEventListener('keydown', key, true);
      return () => {
        window.removeEventListener('pointerdown', down, true);
        window.removeEventListener('keydown', key, true);
      };
    },
    [busy, composing, threads, dismiss, surface],
  );

  if (!view) return null;
  const author = view.author;

  const startThread = (at: ThreadPlace, parts: Promise<MessagePart[]>) => {
    if (!author) return;
    setPosting(at);
    setFailed(false);
    threads.dropCommentDraft();
    parts
      .then((written) => {
        if (written.length > 0) threads.addThread({ ...at, author, parts: written });
      })
      .catch(() => setFailed(true))
      .finally(() => setPosting(null));
  };

  const placeArea = (area: ThreadArea | null): Box | null => (area ? boxOf(view, area) : null);
  const shown = composing ?? posting;
  const shownAt = shown ? view.place(shown.at) : null;
  const shownArea = shown ? placeArea(shown.area) : null;
  const openAt = openThread?.at ? view.place(openThread.at) : null;
  const ringed = new Set(view.held);
  // An area shows while it is looked at, hovered, held or open, and otherwise only its pin: a
  // screen full of dashed boxes would bury what they are about.
  const outlined = new Set([...view.held, ...view.hovered, ...(view.open ? [view.open] : [])]);
  return (
    <div {...layerProps} className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}>
      {view.threads.map((thread) => {
        const box = outlined.has(thread.id) ? placeArea(thread.area) : null;
        return box ? <AreaOutline key={`area:${thread.id}`} box={box} resolved={thread.resolved !== null} /> : null;
      })}
      {shownArea ? <AreaOutline box={shownArea} resolved={false} /> : null}
      {view.threads.map((thread) => {
        const at = thread.at ? view.place(thread.at) : null;
        return at ? <ThreadPin key={thread.id} thread={thread} at={at} held={ringed.has(thread.id) || view.open === thread.id} /> : null;
      })}
      {carded && openAt && author ? (
        <CardFrame at={openAt} around={placeArea(openThread.area)} size={view.size} inset={inset}>
          <ThreadCard
            key={openThread.id}
            thread={openThread}
            author={author}
            handle={composer}
            onClose={() => threads.selectThread(null)}
            scroll
          />
        </CardFrame>
      ) : null}
      {composing && shownAt && author ? (
        <>
          <DraftPin at={shownAt} />
          <CardFrame at={shownAt} around={shownArea} size={view.size} inset={inset}>
            <ThreadComposer
              key={placeKey(composing)}
              handle={composer}
              className="w-full"
              placeholder={words.newPlaceholder}
              submitLabel={words.post}
              submitIcon={<Send />}
              onSubmit={(parts) => startThread(composing, parts)}
              onCancel={() => threads.dropCommentDraft()}
            />
          </CardFrame>
        </>
      ) : null}
      {!composing && posting && shownAt ? (
        <>
          <DraftPin at={shownAt} />
          <CardFrame at={shownAt} around={shownArea} size={view.size} inset={inset}>
            <Marker className="shimmer px-2 py-1.5 text-xs">{words.posting}</Marker>
          </CardFrame>
        </>
      ) : null}
      {failed ? (
        <button
          type="button"
          {...{ [CARD_ATTR]: '' }}
          className="bg-popover text-destructive pointer-events-auto absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg border px-3 py-1.5 text-xs shadow-lg"
          onClick={() => setFailed(false)}
        >
          {words.failed}
        </button>
      ) : null}
    </div>
  );
}

function boxOf(view: ThreadsView, area: ThreadArea): Box {
  const a = view.place({ x: area.x, y: area.y });
  const b = view.place({ x: area.x + area.w, y: area.y + area.h });
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

function placeKey(p: ThreadPlace): string {
  const a = p.area;
  return `${p.at.x},${p.at.y}|${a ? `${a.x},${a.y},${a.w},${a.h}` : ''}|${p.frame ?? ''}`;
}

function AreaOutline({ box, resolved }: { box: Box; resolved: boolean }) {
  return (
    <div
      style={box}
      className={cn(
        'absolute rounded-sm border-2 border-dashed',
        resolved ? 'border-muted-foreground/50' : 'border-primary/70 bg-primary/5',
      )}
    />
  );
}

/** A thread's pin: its corner on the point, the first author's initial, a count once answered,
 *  and a ring while its note is held. Only a look: the drawing under it takes the press. */
function ThreadPin({ thread, at, held }: { thread: Thread; at: Px; held: boolean }) {
  const words = useThreadWords();
  const first = thread.messages[0];
  const resolved = thread.resolved !== null;
  const name = nameOf(first?.author, words.someone);
  return (
    <div
      role="img"
      aria-label={words.pin(name, thread.messages.length)}
      style={{ left: at.x, top: at.y - PIN, width: PIN, height: PIN }}
      className={cn(
        'ring-background absolute flex items-center justify-center rounded-full rounded-bl-none text-xs font-semibold shadow-md ring-2',
        resolved ? 'bg-muted text-muted-foreground' : 'bg-primary text-primary-foreground',
        held && 'ring-primary ring-offset-background ring-offset-2',
      )}
    >
      {resolved ? <Check className="size-3.5" /> : initialOf(name)}
      {thread.messages.length > 1 ? (
        <span className="bg-foreground text-background absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[0.625rem] leading-none">
          {thread.messages.length}
        </span>
      ) : null}
    </div>
  );
}

function DraftPin({ at }: { at: Px }) {
  return (
    <div
      style={{ left: at.x, top: at.y - PIN, width: PIN, height: PIN }}
      className="bg-primary/70 ring-background absolute rounded-full rounded-bl-none shadow-md ring-2"
    />
  );
}

type Placed = { left: number; top: number } | { left: number; bottom: number };

/** Where a card fits beside a pin: to its right, else its left, else under the note or over it,
 *  never on it, nor on the area it is about, and inside the room the page's bars leave. */
function CardFrame({
  at,
  around,
  size,
  inset,
  children,
}: {
  at: Px;
  around: Box | null;
  size: { width: number; height: number };
  inset: Inset | undefined;
  children: ReactNode;
}) {
  const gap = 8;
  const room = {
    left: (inset?.left ?? 0) + gap,
    top: (inset?.top ?? 0) + gap,
    right: size.width - (inset?.right ?? 0) - gap,
    bottom: size.height - (inset?.bottom ?? 0) - gap,
  };
  const note = {
    left: Math.min(at.x, around?.left ?? at.x),
    top: at.y - PIN,
    right: at.x + PIN,
    bottom: Math.max(at.y, around ? around.top + around.height : at.y),
  };
  // Beside the pin, level with its top while the card has room to grow down, else with its
  // foot, growing up: a card pushed up by the room it might need ends far from a short thread.
  const beside = (left: number): Placed =>
    room.bottom - note.top >= CARD_ROOM
      ? { left, top: Math.max(room.top, note.top) }
      : { left, bottom: size.height - Math.min(at.y, room.bottom) };
  const place: Placed =
    note.right + gap + CARD_WIDTH <= room.right
      ? beside(note.right + gap)
      : note.left - gap - CARD_WIDTH >= room.left
        ? beside(note.left - gap - CARD_WIDTH)
        : {
            left: Math.max(room.left, Math.min(at.x + PIN - CARD_WIDTH, room.right - CARD_WIDTH)),
            ...(room.bottom - note.bottom >= CARD_ROOM
              ? { top: note.bottom + gap }
              : { bottom: Math.max(size.height - room.bottom, size.height - note.top + gap) }),
          };
  // Never past the bars: the card scrolls its messages rather than run under them.
  const tallest = 'top' in place ? room.bottom - place.top : size.height - place.bottom - room.top;
  return (
    <div
      {...{ [CARD_ATTR]: '' }}
      style={{ ...place, width: CARD_WIDTH, maxHeight: Math.max(120, Math.min(480, tallest)) }}
      onPointerDown={(e) => e.stopPropagation()}
      className="bg-popover text-popover-foreground pointer-events-auto absolute flex flex-col rounded-xl border p-1.5 text-sm shadow-lg"
    >
      {children}
    </div>
  );
}

type Composing = { mode: 'reply'; to: Message | null } | { mode: 'edit'; message: Message };

function slotOf(c: Composing): string {
  return c.mode === 'edit' ? `edit:${c.message.id}` : `reply:${c.to?.id ?? ''}`;
}

export interface ThreadCardProps {
  thread: Thread;
  /** Who writes here. */
  author: Author;
  handle?: Ref<ThreadComposerHandle>;
  /** Opened from a pin, it closes; in a list it stays, and a box opens when asked for. */
  onClose?: () => void;
  /** Scroll the messages within the card, from the newest; a list scrolls as a whole. */
  scroll?: boolean;
}

/**
 * One thread: its name, its messages nested under what they answer, and the box to write in.
 * The box opens where the writing goes: under the message answered, in place of the one
 * rewritten, at the end for the thread itself; only one is open at a time.
 */
export function ThreadCard({ thread, author, handle, onClose, scroll = false }: ThreadCardProps) {
  const threads = useThreadsSource();
  const words = useThreadWords();
  /** What the box goes back to after a post: open on the thread under a pin, shut in a list. */
  const rest: Composing | null = onClose ? { mode: 'reply', to: null } : null;
  const [composing, setComposing] = useState<Composing | null>(rest);
  /** Bumped on every post, so the box starts empty again. */
  const [round, setRound] = useState(0);
  const [posting, setPosting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(function forgetTheConfirmTimer() {
    return () => {
      if (confirmTimer.current !== null) clearTimeout(confirmTimer.current);
    };
  }, []);

  const box = useRef<ThreadComposerHandle>(null);
  /** Set while the box is posted from outside: one that says nothing lets go of an answer or an
   *  edit, but never closes the card, which is the drawing's to close. */
  const flushing = useRef(false);
  useImperativeHandle(handle, () => ({
    flush: () => {
      flushing.current = true;
      try {
        box.current?.flush();
      } finally {
        flushing.current = false;
      }
    },
    focus: () => box.current?.focus(),
  }));

  const children = useMemo(() => {
    const by = new Map<string | null, Message[]>();
    for (const m of thread.messages) {
      const list = by.get(m.replyTo) ?? [];
      list.push(m);
      by.set(m.replyTo, list);
    }
    return by;
  }, [thread.messages]);

  const submit = (written: Promise<MessagePart[]>) => {
    const now = composing;
    if (!now) return;
    setPosting(true);
    setFailed(false);
    setComposing(rest);
    setRound((n) => n + 1);
    written
      .then((parts) => {
        if (now.mode === 'edit') {
          // New words replace the old; what was attached stays, and what was added joins it.
          const text = parts.filter((p) => p.type === 'text');
          const kept = now.message.parts.filter((p) => p.type !== 'text');
          const added = parts.filter((p) => p.type !== 'text');
          const next = [...text, ...kept, ...added];
          if (next.length > 0) threads.editMessage(now.message.id, next);
        } else if (parts.length > 0) {
          threads.reply(thread.id, { author, parts, replyTo: now.to?.id ?? null });
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setPosting(false));
  };

  const askDelete = (m: Message) => {
    if (confirming === m.id) {
      setConfirming(null);
      threads.deleteMessage(m.id);
      return;
    }
    setConfirming(m.id);
    if (confirmTimer.current !== null) clearTimeout(confirmTimer.current);
    confirmTimer.current = setTimeout(() => setConfirming(null), 3000);
  };

  const composer = (at: Composing) => {
    const editing = at.mode === 'edit';
    // The box a card opens with waits to be clicked into: a thread opened to be read leaves
    // the keys to the drawing. One opened to answer, or already written in, takes them.
    const resting = onClose !== undefined && !editing && !at.to && round === 0;
    return (
      <ThreadComposer
        key={`${slotOf(at)}:${round}`}
        handle={box}
        className="w-full"
        autoFocus={!resting}
        initialText={editing ? messageText(at.message.parts.filter((p) => p.type === 'text')) : ''}
        heading={
          editing || at.to ? (
            <>
              <span className="min-w-0 flex-1 truncate">
                {editing ? words.editing : words.replyingTo(nameOf(at.to?.author, words.someone))}
              </span>
              <IconButton small label={words.cancel} onClick={() => setComposing(rest)}>
                <X />
              </IconButton>
            </>
          ) : undefined
        }
        placeholder={words.replyPlaceholder}
        submitLabel={editing ? words.save : words.post}
        submitIcon={editing ? <Check /> : <Send />}
        onSubmit={submit}
        onCancel={() => {
          if (editing || at.to) setComposing(rest);
          else if (!onClose) setComposing(null);
          else if (!flushing.current) onClose();
        }}
      />
    );
  };

  const rows = (parent: string | null, depth: number): ReactNode =>
    (children.get(parent) ?? []).map((m) => {
      const editing = composing?.mode === 'edit' && composing.message.id === m.id;
      const answering = composing?.mode === 'reply' && composing.to?.id === m.id;
      const row = (
        <div key={m.id} className={cn('flex flex-col gap-2', depth > 0 && 'border-border ml-3 border-l pl-2.5')}>
          <ThreadMessage
            message={m}
            confirming={confirming === m.id}
            editing={editing ? composer({ mode: 'edit', message: m }) : null}
            onReply={() => setComposing({ mode: 'reply', to: m })}
            onEdit={() => setComposing({ mode: 'edit', message: m })}
            onDelete={() => askDelete(m)}
          />
          {children.has(m.id) ? <div className="flex flex-col gap-2">{rows(m.id, Math.min(depth + 1, 4))}</div> : null}
          {answering ? <div className="ml-3 pl-2.5">{composer({ mode: 'reply', to: m })}</div> : null}
        </div>
      );
      // Only the thread's own messages are rows of the scroller; answers ride inside them.
      return depth === 0 && scroll ? (
        <MessageScrollerItem key={m.id} messageId={m.id}>
          {row}
        </MessageScrollerItem>
      ) : (
        row
      );
    });

  const resolved = thread.resolved;
  const atEnd = composing?.mode === 'reply' && composing.to === null;
  return (
    <div
      className="flex min-h-0 flex-col gap-2"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (onClose) onClose();
        else setComposing(null);
      }}
    >
      <div className="flex min-w-0 shrink-0 items-center gap-0.5">
        <TitleField value={thread.title ?? ''} onCommit={(title) => threads.retitleThread(thread.id, title)} />
        {!onClose || !atEnd ? (
          <IconButton label={words.reply} onClick={() => setComposing({ mode: 'reply', to: null })}>
            <CornerUpLeft />
          </IconButton>
        ) : null}
        <IconButton
          label={resolved ? words.reopen : words.resolve}
          onClick={() => threads.resolveThread(thread.id, resolved ? null : author)}
        >
          {resolved ? <RotateCcw /> : <Check />}
        </IconButton>
        <IconButton label={words.deleteThread} onClick={() => threads.deleteThread(thread.id)}>
          <Trash2 />
        </IconButton>
        {onClose ? (
          <IconButton label={words.close} onClick={onClose}>
            <X />
          </IconButton>
        ) : null}
      </div>
      {resolved !== null ? (
        <Marker className="px-1 text-xs">
          <MarkerIcon>
            <Check className="size-3" />
          </MarkerIcon>
          <MarkerContent>{words.resolvedBy(nameOf(resolved.by, words.someone))}</MarkerContent>
        </Marker>
      ) : null}
      {scroll ? (
        <MessageScrollerProvider defaultScrollPosition="end" autoScroll>
          <MessageScroller className="max-h-72 min-h-0 shrink">
            <MessageScrollerViewport>
              <MessageScrollerContent className="gap-3 px-1">{rows(null, 0)}</MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>
      ) : (
        <div className="flex flex-col gap-3 px-1">{rows(null, 0)}</div>
      )}
      {posting ? <Marker className="shimmer px-1 text-xs">{words.posting}</Marker> : null}
      {failed ? <Marker className="text-destructive px-1 text-xs">{words.failed}</Marker> : null}
      {/* Never squeezed: in a long thread the messages give way to the box, not the box to them. */}
      {atEnd ? <div className="shrink-0 pt-1">{composer({ mode: 'reply', to: null })}</div> : null}
    </div>
  );
}

function ThreadMessage({
  message,
  confirming,
  editing,
  onReply,
  onEdit,
  onDelete,
}: {
  message: Message;
  confirming: boolean;
  /** The box rewriting this message, in place of what it says. */
  editing: ReactNode;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const words = useThreadWords();
  const when = [
    words.when(new Date(message.created)),
    message.edited ? words.edited : null,
    message.sentTo ? words.sentTo(message.sentTo.name) : null,
  ]
    .filter((s) => s !== null)
    .join(' · ');
  return (
    <MessageRow className="group/msg gap-2">
      <MessageAvatar className="size-6 min-w-6 self-start bg-transparent">
        <AuthorAvatar author={message.author} />
      </MessageAvatar>
      <MessageContent className="relative gap-0.5">
        <MessageHeader className="gap-1.5 px-0 font-normal">
          {/* The name keeps its room; when it was written gives way. */}
          <span className="text-foreground max-w-[50%] shrink-0 truncate font-medium">{nameOf(message.author, words.someone)}</span>
          <span className="min-w-0 truncate">{when}</span>
        </MessageHeader>
        {/* Over the header's end rather than in its row, so showing them moves nothing. */}
        <span
          className={cn(
            'bg-popover absolute -top-1 right-0 flex items-center gap-0.5 rounded-md shadow-sm',
            confirming ? 'visible' : 'invisible group-focus-within/msg:visible group-hover/msg:visible pointer-coarse:visible',
          )}
        >
          <IconButton small label={words.reply} onClick={onReply}>
            <CornerUpLeft />
          </IconButton>
          <IconButton small label={words.edit} onClick={onEdit}>
            <Pencil />
          </IconButton>
          <IconButton small danger={confirming} label={confirming ? words.deleteMessageConfirm : words.deleteMessage} onClick={onDelete}>
            <Trash2 />
          </IconButton>
        </span>
        {editing ?? (
          // The whole line: a bubble fits its words, and a voice note's player is the width of the message.
          <Bubble variant="ghost" className="w-full">
            <BubbleContent className="w-full text-[0.8125rem] leading-snug">
              <MessageParts parts={message.parts} />
            </BubbleContent>
          </Bubble>
        )}
      </MessageContent>
    </MessageRow>
  );
}

/** One message's parts, each as itself: words, a picture, a voice note with what was said in it, a file. */
export function MessageParts({ parts }: { parts: readonly MessagePart[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      {parts.map((part, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- a part is its place in the message
        <Part key={i} part={part} />
      ))}
    </div>
  );
}

function Part({ part }: { part: MessagePart }) {
  const media = useThreadMedia();
  const words = useThreadWords();
  switch (part.type) {
    case 'text':
      return <p className="break-words whitespace-pre-wrap">{part.text}</p>;
    case 'image': {
      const src = media.url(part.blob) ?? part.preview ?? null;
      return src ? (
        <img src={src} alt={part.name ?? ''} className="max-h-40 w-full rounded-md border object-contain" />
      ) : (
        <FileRow name={part.name ?? words.picture} href={null} />
      );
    }
    case 'video': {
      const src = media.url(part.blob);
      return src ? (
        <video src={src} controls className="max-h-40 w-full rounded-md" />
      ) : (
        <FileRow name={part.name ?? words.video} href={null} />
      );
    }
    case 'audio': {
      const src = media.url(part.blob);
      return (
        <div className="flex flex-col gap-1">
          {src ? (
            <VoicePlayer src={src} {...(part.secs === undefined ? {} : { secs: part.secs })} />
          ) : (
            <FileRow name={words.voice} href={null} />
          )}
          {part.transcript?.text ? <p className="break-words whitespace-pre-wrap">{part.transcript.text}</p> : null}
        </div>
      );
    }
    case 'file':
      return <FileRow name={part.name} href={media.url(part.blob)} />;
  }
}

function FileRow({ name, href }: { name: string; href: string | null }) {
  const body = (
    <>
      <AttachmentMedia>
        <FileText />
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle>{name}</AttachmentTitle>
      </AttachmentContent>
    </>
  );
  return (
    <Attachment size="xs">
      {href ? (
        <a href={href} download={name} className="contents">
          {body}
        </a>
      ) : (
        body
      )}
    </Attachment>
  );
}

/** Who wrote a message: their initial on a colour of their own, an agent's sparkle on the primary. */
export function AuthorAvatar({ author, className }: { author: Author; className?: string }) {
  const words = useThreadWords();
  const agent = author.kind === 'agent';
  return (
    <Avatar className={cn('size-6', className)}>
      <AvatarFallback
        className={cn('text-[0.625rem] text-white', agent && 'bg-primary text-primary-foreground')}
        style={agent ? undefined : { backgroundColor: `oklch(0.6 0.12 ${hueOf(author.id)})` }}
      >
        {agent ? <Sparkles className="size-3" /> : initialOf(nameOf(author, words.someone))}
      </AvatarFallback>
    </Avatar>
  );
}

/** A thread's name, written in place: committed on Enter or on leaving it, Escape puts it back. */
function TitleField({ value, onCommit }: { value: string; onCommit: (title: string) => void }) {
  const words = useThreadWords();
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  const shown = editing ? draft : value;
  return (
    <label className="text-muted-foreground flex min-w-0 flex-1 items-center gap-1.5 px-1">
      <MessageSquareText className="size-4 shrink-0" />
      <input
        aria-label={words.title}
        placeholder={words.titlePlaceholder}
        value={shown}
        className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 truncate bg-transparent text-sm font-medium outline-none"
        onFocus={() => {
          setDraft(value);
          setEditing(true);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (draft.trim() !== value) onCommit(draft.trim());
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            setDraft(value);
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

function IconButton({
  label,
  onClick,
  children,
  small,
  danger,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  small?: boolean;
  danger?: boolean;
}) {
  return (
    <Hint label={label} side="top">
      <Button
        variant={danger ? 'destructive' : 'ghost'}
        size={small ? 'icon-xs' : 'icon-sm'}
        aria-label={label}
        className={cn(!danger && 'text-muted-foreground')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
      >
        {children}
      </Button>
    </Hint>
  );
}

export interface DrawzeeThreadListProps {
  className?: string;
}

/**
 * A drawing's threads as a list rather than pins: each one open and answered as on its pin, and
 * a box at the end for a new one about the whole drawing. Beside a drawing, or where it is shown
 * without its pins.
 */
export function DrawzeeThreadList({ className }: DrawzeeThreadListProps) {
  const view = useThreads(null);
  const threads = useThreadsSource();
  const words = useThreadWords();
  /** Bumped on every post, so the box starts empty again. */
  const [round, setRound] = useState(0);
  const [posting, setPosting] = useState(false);
  const [failed, setFailed] = useState(false);
  const author = view?.author ?? null;
  if (!view || !author) return null;
  const add = (written: Promise<MessagePart[]>) => {
    setRound((n) => n + 1);
    setPosting(true);
    setFailed(false);
    written
      .then((parts) => {
        if (parts.length > 0) threads.addThread({ at: null, author, parts });
      })
      .catch(() => setFailed(true))
      .finally(() => setPosting(false));
  };
  return (
    <div aria-label={words.threads} role="list" className={cn('flex flex-col gap-2', className)}>
      {view.threads.map((thread) => (
        <div key={thread.id} role="listitem" className={cn('flex flex-col gap-1 rounded-lg border p-1.5', thread.resolved && 'opacity-75')}>
          <Marker className="px-1 text-[0.6875rem]">
            <MarkerIcon>
              <MapPin className="size-3" />
            </MarkerIcon>
            <MarkerContent>{thread.at ? (thread.area ? words.onArea : words.onPoint) : words.onDrawing}</MarkerContent>
          </Marker>
          <ThreadCard thread={thread} author={author} />
        </div>
      ))}
      {posting ? <Marker className="shimmer px-1 text-xs">{words.posting}</Marker> : null}
      {failed ? <Marker className="text-destructive px-1 text-xs">{words.failed}</Marker> : null}
      <ThreadComposer
        key={round}
        autoFocus={false}
        className="w-full"
        placeholder={words.newPlaceholder}
        submitLabel={words.post}
        submitIcon={<Send />}
        onSubmit={add}
        onCancel={() => setRound((n) => n + 1)}
      />
    </div>
  );
}

function nameOf(author: Author | undefined, someone: string): string {
  const name = author?.name?.trim() ?? '';
  return name === '' ? someone : name;
}

function initialOf(name: string): string {
  return (/\p{L}|\p{N}/u.exec(name)?.[0] ?? '?').toUpperCase();
}

/** A hue of an author's own, the same on every device. */
function hueOf(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  return h;
}
