'use client';

import type { MessagePart } from 'drawzee';
import type { VoiceClip, VoiceRecording } from 'drawzee/dom';
import { useThreadMedia, useThreadWords, useVoiceRecorder } from 'drawzee/react/threads';
import { FileText, Mic, Paperclip, Square, X } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Hint } from '@/components/drawzee/drawzee-toolbar';
import { clock } from '@/components/drawzee/drawzee-voice';
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from '@/components/ui/attachment';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { cn } from '@/lib/utils';

/** What an owner closing the box from outside asks of it. */
export interface ThreadComposerHandle {
  /** Post what it holds, or let it go when it holds nothing. */
  flush(): void;
  focus(): void;
}

export interface ThreadComposerProps {
  placeholder: string;
  submitLabel: string;
  submitIcon: ReactNode;
  /** A line over the box: what is being answered or rewritten. */
  heading?: ReactNode;
  /** The words of a message being rewritten. */
  initialText?: string;
  rows?: number;
  className?: string;
  /** The message's parts, as a promise where they take time: a voice note still being
   *  transcribed. Handed over at once, so the box can close. */
  onSubmit: (parts: Promise<MessagePart[]>) => void;
  onCancel: () => void;
  handle?: Ref<ThreadComposerHandle>;
  /** Take the caret on opening; off for a box that sits open in a list. */
  autoFocus?: boolean;
}

/** A file being added, or a voice note being recorded, in the order they came. */
type Piece =
  | { key: string; kind: 'file'; file: File; preview: string | null; blob: string | null }
  | {
      key: string;
      kind: 'voice';
      state: 'recording' | 'transcribing' | 'done';
      /** Whether anything turns this one's speech into words. */
      listening: boolean;
      secs: number;
      level: number;
      hint: string | null;
      blob: string | null;
      mediaType: string;
      transcript: string | null;
    };

let keys = 0;

/**
 * The box a message is written in: words, files pasted, dropped or attached, and voice notes
 * recorded here, each kept ({@link useThreadMedia}) as it arrives so a post carries names
 * rather than bytes; where the keeper takes none, a message is words and voice notes the
 * recorder keeps itself. A voice note shows what it seems to say while it records and its
 * transcript once known; posting never waits for one, the parts it hands over do.
 *
 * Keys stop here, since the drawing's shortcuts read bare letters. Buttons keep the caret
 * where it was, so typing carries on after a click.
 */
export function ThreadComposer({
  placeholder,
  submitLabel,
  submitIcon,
  heading,
  initialText = '',
  rows = 2,
  className,
  onSubmit,
  onCancel,
  handle,
  autoFocus = true,
}: ThreadComposerProps) {
  const words = useThreadWords();
  const media = useThreadMedia();
  const recorder = useVoiceRecorder();
  const [text, setText] = useState(initialText);
  const [pieces, setPieces] = useState<Piece[]>([]);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const live = useRef(pieces);
  useLayoutEffect(
    function followThePieces() {
      live.current = pieces;
    },
    [pieces],
  );
  /** What each piece still waits on, its keeping or its recording's end, and the voice note's words. */
  const pending = useRef(new Map<string, Promise<string | null>>());
  const recordings = useRef(new Map<string, VoiceRecording>());
  const clips = useRef(new Map<string, VoiceClip>());
  const posted = useRef(false);

  const update = (key: string, patch: Partial<Piece>) =>
    setPieces((all) => all.map((p) => (p.key === key ? ({ ...p, ...patch } as Piece) : p)));

  useEffect(
    function takeTheCaret() {
      if (!autoFocus) return undefined;
      const frame = requestAnimationFrame(() => field.current?.focus());
      return () => cancelAnimationFrame(frame);
    },
    [autoFocus],
  );

  // Let go of without posting: nothing kept for it may stay behind.
  useEffect(
    function letGoOfWhatWasNotPosted() {
      const kept = pending.current;
      const recording = recordings.current;
      return () => {
        for (const piece of live.current) if (piece.kind === 'file' && piece.preview) URL.revokeObjectURL(piece.preview);
        if (posted.current) return;
        for (const r of recording.values()) r.cancel();
        for (const landing of kept.values()) void landing.then((blob) => blob && media.forget?.(blob));
      };
    },
    [media],
  );

  const addFiles = (files: File[]) => {
    const keep = media.keep?.bind(media);
    if (!keep) return;
    setError(null);
    for (const file of files) {
      const key = `p${++keys}`;
      const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
      setPieces((all) => [...all, { key, kind: 'file', file, preview, blob: null }]);
      const keeping = keep(file).then(
        (blob) => {
          update(key, { blob });
          return blob;
        },
        () => {
          setError(words.addFailed(file.name || words.picture));
          setPieces((all) => all.filter((p) => p.key !== key));
          return null;
        },
      );
      pending.current.set(key, keeping);
    }
  };

  const recording = pieces.find((p): p is Extract<Piece, { kind: 'voice' }> => p.kind === 'voice' && p.state === 'recording');

  const stopRecording = (key: string): Promise<string | null> => {
    const r = recordings.current.get(key);
    if (!r) return pending.current.get(key) ?? Promise.resolve(null);
    recordings.current.delete(key);
    const stopping = r
      .stop()
      .then(async (clip) => {
        clips.current.set(key, clip);
        update(key, { state: r.listening ? 'transcribing' : 'done', secs: clip.secs, mediaType: mediaTypeOf(clip) });
        void clip.transcript.then((t) => update(key, { state: 'done', transcript: t?.text ?? null }));
        // A recorder that keeps its clips itself has named it already.
        if (!('file' in clip)) return clip.blob;
        if (!media.keep) throw new Error('nowhere to keep a voice note');
        const blob = await media.keep(clip.file);
        update(key, { blob });
        return blob;
      })
      .catch(() => {
        setError(words.micFailed);
        setPieces((all) => all.filter((p) => p.key !== key));
        return null;
      });
    pending.current.set(key, stopping);
    return stopping;
  };

  const toggleVoice = () => {
    setError(null);
    if (recording) {
      void stopRecording(recording.key);
      return;
    }
    if (!recorder) return;
    const key = `p${++keys}`;
    recorder
      .start((now) => update(key, { secs: now.secs, level: now.level, hint: now.hint }))
      .then((r) => {
        recordings.current.set(key, r);
        setPieces((all) => [
          ...all,
          {
            key,
            kind: 'voice',
            state: 'recording',
            listening: r.listening,
            secs: 0,
            level: 0,
            hint: null,
            blob: null,
            mediaType: '',
            transcript: null,
          },
        ]);
      })
      .catch(() => setError(words.micFailed));
  };

  const remove = (piece: Piece) => {
    setPieces((all) => all.filter((p) => p.key !== piece.key));
    if (piece.kind === 'file' && piece.preview) URL.revokeObjectURL(piece.preview);
    const r = recordings.current.get(piece.key);
    if (r) {
      r.cancel();
      recordings.current.delete(piece.key);
      return;
    }
    const landing = pending.current.get(piece.key);
    pending.current.delete(piece.key);
    void landing?.then((blob) => blob && media.forget?.(blob));
  };

  // Marked posted before anything is awaited: an owner may close the box at once, and what is
  // on its way in must not be thrown away on the unmount. What landed is read off the
  // promises, as a closed box's state no longer moves.
  const submit = () => {
    const said = text.trim();
    const now = live.current;
    if (said === '' && now.length === 0) return;
    posted.current = true;
    if (recording) void stopRecording(recording.key);
    const kept = new Map(pending.current);
    const clipOf = clips.current;
    onSubmit(
      (async () => {
        const parts: MessagePart[] = said === '' ? [] : [{ type: 'text', text: said }];
        for (const piece of now) {
          const blob = await kept.get(piece.key);
          if (!blob) continue;
          if (piece.kind === 'file') {
            parts.push(partOf(piece.file, blob));
            continue;
          }
          const clip = clipOf.get(piece.key);
          const transcript = clip ? await clip.transcript.catch(() => null) : null;
          parts.push({
            type: 'audio',
            blob,
            mediaType: clip ? mediaTypeOf(clip) : piece.mediaType,
            secs: clip?.secs ?? piece.secs,
            ...(transcript ? { transcript } : {}),
          });
        }
        return parts;
      })(),
    );
  };

  useImperativeHandle(handle, () => ({
    flush: () => (text.trim() !== '' || live.current.length > 0 ? submit() : onCancel()),
    focus: () => field.current?.focus(),
  }));

  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  const takesFiles = media.keep !== undefined;
  return (
    <div
      className={cn('flex w-80 flex-col gap-1.5', className)}
      onKeyDown={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        if (takesFiles && e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer.files);
        if (!takesFiles || files.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        addFiles(files);
      }}
    >
      {heading !== undefined ? <div className="text-muted-foreground flex min-w-0 items-center gap-2 px-1 text-xs">{heading}</div> : null}
      <InputGroup>
        {pieces.length > 0 ? (
          <InputGroupAddon align="block-start" className="flex-wrap">
            {pieces.map((piece) => (
              <PieceView key={piece.key} piece={piece} onRemove={() => remove(piece)} />
            ))}
          </InputGroupAddon>
        ) : null}
        <InputGroupTextarea
          ref={field}
          rows={rows}
          value={text}
          placeholder={placeholder}
          className="min-h-0 px-3 py-2"
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (!takesFiles || files.length === 0) return;
            e.preventDefault();
            addFiles(files);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <InputGroupAddon align="block-end">
          {takesFiles ? (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => {
                  addFiles(Array.from(e.currentTarget.files ?? []));
                  e.currentTarget.value = '';
                }}
              />
              <Hint label={words.attach} side="top">
                <InputGroupButton size="icon-xs" aria-label={words.attach} onMouseDown={keep} onClick={() => picker.current?.click()}>
                  <Paperclip />
                </InputGroupButton>
              </Hint>
            </>
          ) : null}
          {recorder ? (
            <Hint label={recording ? words.stopRecording : words.record} side="top">
              <InputGroupButton
                size="icon-xs"
                variant={recording ? 'destructive' : 'ghost'}
                aria-label={recording ? words.stopRecording : words.record}
                aria-pressed={recording !== undefined}
                onMouseDown={keep}
                onClick={toggleVoice}
              >
                {recording ? <Square /> : <Mic />}
              </InputGroupButton>
            </Hint>
          ) : null}
          <Hint label={submitLabel} side="top">
            <InputGroupButton
              size="icon-xs"
              variant="default"
              className="ml-auto rounded-full"
              aria-label={submitLabel}
              disabled={text.trim() === '' && pieces.length === 0}
              onMouseDown={keep}
              onClick={submit}
            >
              {submitIcon}
            </InputGroupButton>
          </Hint>
        </InputGroupAddon>
      </InputGroup>
      {error ? <div className="text-destructive px-1 text-xs">{error}</div> : null}
    </div>
  );
}

function mediaTypeOf(clip: VoiceClip): string {
  return 'file' in clip ? clip.file.type : clip.mediaType;
}

/** A file as the part a message carries it in. */
function partOf(file: File, blob: string): MessagePart {
  const mediaType = file.type || 'application/octet-stream';
  const name = file.name || undefined;
  if (mediaType.startsWith('image/')) return { type: 'image', blob, mediaType, ...(name ? { name } : {}) };
  if (mediaType.startsWith('video/')) return { type: 'video', blob, mediaType, ...(name ? { name } : {}) };
  return { type: 'file', blob, mediaType, name: file.name || 'file', bytes: file.size };
}

function PieceView({ piece, onRemove }: { piece: Piece; onRemove: () => void }) {
  const words = useThreadWords();
  const name = piece.kind === 'file' ? piece.file.name || words.picture : words.voice;
  const remove = (
    <AttachmentActions>
      <AttachmentAction aria-label={words.remove(name)} onMouseDown={(e) => e.preventDefault()} onClick={onRemove}>
        <X />
      </AttachmentAction>
    </AttachmentActions>
  );
  if (piece.kind === 'file') {
    return (
      <Attachment size="sm" state={piece.blob ? 'done' : 'uploading'}>
        <AttachmentMedia variant={piece.preview ? 'image' : 'icon'}>
          {piece.preview ? <img src={piece.preview} alt="" /> : <FileText />}
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle>{name}</AttachmentTitle>
        </AttachmentContent>
        {remove}
      </Attachment>
    );
  }
  const said = !piece.listening
    ? null
    : piece.state === 'done'
      ? piece.transcript
      : piece.state === 'transcribing'
        ? words.transcribing
        : (piece.hint ?? words.listening);
  return (
    <Attachment size="sm" state={piece.state === 'recording' ? 'idle' : piece.blob ? 'done' : 'processing'} className="w-full">
      <AttachmentMedia className={cn(piece.state === 'recording' && 'text-destructive animate-pulse')}>
        <Mic />
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle className="flex items-center gap-2">
          {words.voice}
          <span className="text-muted-foreground font-normal tabular-nums">{clock(piece.secs)}</span>
          {piece.state === 'recording' ? (
            <span className="bg-muted h-1 flex-1 overflow-hidden rounded-full">
              <span
                className="bg-destructive block h-full rounded-full transition-[width] duration-100"
                style={{ width: `${Math.round(piece.level * 100)}%` }}
              />
            </span>
          ) : null}
        </AttachmentTitle>
        {said !== null && said !== '' ? (
          <AttachmentDescription className={cn(piece.state === 'done' ? 'text-foreground' : 'italic')}>{said}</AttachmentDescription>
        ) : null}
      </AttachmentContent>
      {remove}
    </Attachment>
  );
}
