/**
 * Voice notes: recording one from the microphone, with how loud it is and what it seems to say
 * while it records, and its waveform for playing it back. An app with a recorder of its own (a
 * desktop app's microphone and transcriber) passes that; a page uses the browser's.
 */
import type { SaidPhrase, Transcript } from '#src/index.ts';

/** A recording as it goes. */
export interface VoiceLive {
  secs: number;
  /** The loudest moment since the last report, 0–1. */
  level: number;
  /** What it seems to say so far, trailing the speaker; `null` where nothing listens. */
  hint: string | null;
}

/** A finished recording: the file for the page to keep, or, from a recorder that keeps its
 *  clips itself (a desktop app writing to its own store), the name it kept it under. */
export type VoiceClip = {
  secs: number;
  /** What was said, once it is known: `null` where nothing transcribes. Never waited on to
   *  show the clip, only to post it. */
  transcript: Promise<Transcript | null>;
} & ({ file: Blob } | { blob: string; mediaType: string });

export interface VoiceRecording {
  /** Whether anything is turning the speech into words: a hint while it records, a transcript after. */
  readonly listening: boolean;
  stop(): Promise<VoiceClip>;
  /** Let it go, keeping nothing. */
  cancel(): void;
}

/** What records a voice note. `start` rejects where the microphone is refused. */
export interface VoiceRecorder {
  start(onLive: (live: VoiceLive) => void): Promise<VoiceRecording>;
}

export interface BrowserRecorderOptions {
  /** The language spoken, for the transcript. The page's by default. */
  lang?: string;
  /**
   * Where speech may be turned into words: `on-device` only (the default), where the browser
   * can do it without sending the voice anywhere; `any`, which in some browsers sends it to a
   * speech service; or not at all.
   */
  transcribe?: 'on-device' | 'any' | false;
}

/** How often a recording reports how it goes (ms). */
const REPORT_MS = 100;
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/**
 * The browser's recorder: the microphone through `MediaRecorder`, its level read as it records,
 * and the Web Speech API listening alongside where `transcribe` allows. `null` where the
 * browser cannot record at all.
 */
export function browserRecorder(options: BrowserRecorderOptions = {}): VoiceRecorder | null {
  if (typeof MediaRecorder === 'undefined' || typeof navigator === 'undefined' || !('mediaDevices' in navigator)) return null;
  return {
    async start(onLive) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = new MediaRecorder(stream, type === undefined ? undefined : { mimeType: type });
      const chunks: Blob[] = [];
      recorder.addEventListener('dataavailable', (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      });
      const level = meter(stream);
      const began = performance.now();
      const secs = () => (performance.now() - began) / 1000;
      const speech = await listener(options, began);
      const report = window.setInterval(() => onLive({ secs: secs(), level: level.read(), hint: speech?.hint() ?? null }), REPORT_MS);
      const release = () => {
        window.clearInterval(report);
        level.close();
        for (const track of stream.getTracks()) track.stop();
      };
      recorder.start(250);
      return {
        listening: speech !== null,
        stop: () =>
          new Promise<VoiceClip>((resolve, reject) => {
            const length = secs();
            recorder.addEventListener('stop', () => {
              release();
              const file = new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' });
              resolve({ file, secs: length, transcript: speech?.finish() ?? Promise.resolve(null) });
            });
            recorder.addEventListener('error', () => {
              release();
              reject(new Error('The recording failed.'));
            });
            recorder.stop();
          }),
        cancel() {
          speech?.abort();
          if (recorder.state !== 'inactive') recorder.stop();
          release();
        },
      };
    },
  };
}

/** How loud the microphone is, as the loudest sample since it was last read. */
function meter(stream: MediaStream): { read: () => number; close: () => void } {
  const audio = new AudioContext();
  const analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  audio.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return {
    read() {
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const s of samples) peak = Math.max(peak, Math.abs(s));
      return Math.min(1, peak);
    },
    close: () => void audio.close(),
  };
}

/** The parts of the Web Speech API used here, which the DOM types do not all carry. */
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  start(): void;
  stop(): void;
  abort(): void;
}
interface RecognitionResults {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}
interface RecognitionClass {
  new (): Recognition;
  available?(options: { langs: string[]; processLocally: boolean }): Promise<string>;
}

function recognitionClass(): RecognitionClass | null {
  const found: unknown = Reflect.get(globalThis, 'SpeechRecognition') ?? Reflect.get(globalThis, 'webkitSpeechRecognition');
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a browser API the DOM types do not describe
  return typeof found === 'function' ? (found as RecognitionClass) : null;
}

/**
 * What the microphone seems to say, where `transcribe` allows a listener: on-device only by
 * default, which a browser answers through `available`; a browser that cannot say is taken as
 * one that would send the voice away.
 */
async function listener(
  options: BrowserRecorderOptions,
  began: number,
): Promise<{ hint: () => string | null; finish: () => Promise<Transcript | null>; abort: () => void } | null> {
  const transcribe = options.transcribe ?? 'on-device';
  const Speech = recognitionClass();
  if (transcribe === false || !Speech) return null;
  const lang = options.lang ?? (document.documentElement.lang || navigator.language);
  const local = transcribe === 'on-device';
  if (local) {
    const answer = await Speech.available?.({ langs: [lang], processLocally: true }).catch(() => 'unavailable');
    if (answer !== 'available') return null;
  }
  const recognition = new Speech();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  if (local) recognition.processLocally = true;
  const said: SaidPhrase[] = [];
  let heard = 0;
  let pending = '';
  let ended = false;
  let done: (() => void) | null = null;
  recognition.addEventListener('result', (e) => {
    const { results, resultIndex } = e as unknown as RecognitionResults;
    pending = '';
    for (let i = resultIndex; i < results.length; i++) {
      const result = results[i];
      const text = result?.[0]?.transcript.trim() ?? '';
      if (!result || text === '') continue;
      if (!result.isFinal) {
        pending += `${text} `;
        continue;
      }
      const at = (performance.now() - began) / 1000;
      said.push({ atSecs: heard, secs: Math.max(0, at - heard), text });
      heard = at;
    }
  });
  recognition.addEventListener('end', () => {
    ended = true;
    done?.();
  });
  recognition.addEventListener('error', () => {
    ended = true;
    done?.();
  });
  recognition.start();
  const words = () => said.map((p) => p.text).join(' ');
  return {
    hint: () => `${words()} ${pending}`.trim() || null,
    finish: () =>
      new Promise((resolve) => {
        const answer = () => {
          const text = words();
          resolve(text === '' ? null : { engine: local ? 'web-speech-local' : 'web-speech', text, said });
        };
        if (ended) {
          answer();
          return;
        }
        done = answer;
        recognition.stop();
      }),
    abort: () => recognition.abort(),
  };
}

/** How many bars a voice note's waveform has. */
export const VOICE_BARS = 48;

const peaks = new Map<string, Promise<number[] | null>>();

/**
 * A recording's loudness in {@link VOICE_BARS} buckets, 0–1, loudest at 1; worked out once per
 * recording. `null` where it cannot be decoded here.
 */
export function voicePeaks(src: string): Promise<number[] | null> {
  let found = peaks.get(src);
  if (!found) {
    found = (async () => {
      try {
        const bytes = await (await fetch(src)).arrayBuffer();
        const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);
        const samples = audio.getChannelData(0);
        const per = Math.max(1, Math.floor(samples.length / VOICE_BARS));
        const out: number[] = [];
        for (let b = 0; b < VOICE_BARS; b++) {
          let sum = 0;
          const end = Math.min(samples.length, (b + 1) * per);
          for (let i = b * per; i < end; i++) sum += (samples[i] ?? 0) ** 2;
          out.push(Math.sqrt(sum / per));
        }
        const loudest = Math.max(...out, 1e-6);
        return out.map((v) => v / loudest);
      } catch {
        return null;
      }
    })();
    peaks.set(src, found);
  }
  return found;
}
