'use client';

import { VOICE_BARS, voicePeaks } from 'drawzee/dom';
import { useThreadWords } from 'drawzee/react/toolbar';
import { Pause, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** How far an arrow key moves the playhead (s). */
const STEP = 5;

/**
 * A voice note to listen to: the width of the message, its waveform drawn from the recording
 * itself, played up to where it has got, and scrubbed by pressing or dragging anywhere on it,
 * or with the arrow keys. Until the waveform is worked out, or where the recording cannot be
 * decoded here, the bars stand level.
 */
export function VoicePlayer({ src, secs, className }: { src: string; secs?: number; className?: string }) {
  const words = useThreadWords();
  const audio = useRef<HTMLAudioElement | null>(null);
  const wave = useRef<HTMLDivElement | null>(null);
  const scrubbing = useRef(false);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(secs ?? 0);

  useEffect(
    function readTheWaveform() {
      let live = true;
      void voicePeaks(src).then((p) => live && setPeaks(p));
      return () => {
        live = false;
      };
    },
    [src],
  );

  // `timeupdate` ticks four times a second; the playhead moves every frame while playing.
  useEffect(
    function followThePlayhead() {
      if (!playing) return undefined;
      let frame = 0;
      const tick = () => {
        if (audio.current && !scrubbing.current) setAt(audio.current.currentTime);
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(frame);
    },
    [playing],
  );

  const seek = (to: number) => {
    const a = audio.current;
    const end = length > 0 ? length : (a?.duration ?? 0);
    const clamped = Math.max(0, Math.min(Number.isFinite(end) ? end : 0, to));
    if (a) a.currentTime = clamped;
    setAt(clamped);
  };
  const seekTo = (clientX: number) => {
    const box = wave.current?.getBoundingClientRect();
    if (!box || !(length > 0)) return;
    seek(((clientX - box.left) / box.width) * length);
  };
  const toggle = () => {
    if (playing) audio.current?.pause();
    else void audio.current?.play().catch(() => {});
  };

  const shown = peaks ?? Array.from({ length: VOICE_BARS }, () => 0.35);
  const done = length > 0 ? at / length : 0;
  return (
    <div className={cn('bg-muted flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5', className)}>
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setLength(d);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setAt(0);
        }}
      />
      <Button
        size="icon-sm"
        className="shrink-0 rounded-full"
        aria-label={playing ? words.pause : words.play}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
      >
        {playing ? <Pause /> : <Play />}
      </Button>
      <div
        ref={wave}
        role="slider"
        tabIndex={0}
        aria-label={words.position}
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(at)}
        aria-valuetext={`${clock(at)} / ${clock(length)}`}
        className="focus-visible:ring-ring flex h-7 min-w-0 flex-1 cursor-pointer touch-none items-center gap-px rounded outline-none focus-visible:ring-2"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          scrubbing.current = true;
          seekTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (scrubbing.current) seekTo(e.clientX);
        }}
        onPointerUp={() => {
          scrubbing.current = false;
        }}
        onPointerCancel={() => {
          scrubbing.current = false;
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            e.stopPropagation();
            seek(at + (e.key === 'ArrowRight' ? STEP : -STEP));
          } else if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            toggle();
          }
        }}
      >
        {shown.map((p, i) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- a bar is its place in the waveform
            key={i}
            style={{ height: `${Math.max(12, p * 100)}%` }}
            className={cn(
              'min-w-px flex-1 rounded-full transition-colors',
              (i + 0.5) / shown.length <= done ? 'bg-primary' : 'bg-foreground/40',
            )}
          />
        ))}
      </div>
      <span className="text-muted-foreground shrink-0 text-[0.6875rem] tabular-nums">{clock(playing || at > 0 ? at : length)}</span>
    </div>
  );
}

/** Seconds as `m:ss`. */
export function clock(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
