/**
 * What only the app hosting the chrome can do, each with a web default: sample a colour off the
 * screen, keep the user's colours, reach the clipboard, and mark the chrome's floating layers.
 * Given to {@link ToolbarProvider}; the defaults are what a plain page can do on its own.
 */
import { type Gradient, hexDigits, normalizeGradient } from '#src/index.ts';

/** Where the colours the user kept live, newest first. Every picker under one provider shares
 *  them; an app with its own list hands it in so its other pickers share it too. */
export interface KeptColors {
  read(): readonly string[];
  write(list: readonly string[]): void;
  /** Calls `onChange` when the list changes from anywhere; returns the unsubscribe. */
  subscribe(onChange: () => void): () => void;
}

/** Where the gradients the user kept live, newest first, as {@link KeptColors} keeps colours. */
export interface KeptGradients {
  read(): readonly Gradient[];
  write(list: readonly Gradient[]): void;
  /** Calls `onChange` when the list changes from anywhere; returns the unsubscribe. */
  subscribe(onChange: () => void): () => void;
}

/** The clipboard a picker copies a colour to and, where the page gets no `paste` event, reads
 *  one from: a webview delivers none unless something editable has the focus, which an open
 *  picker rarely does, so an app that can read its own clipboard passes `read`. */
export interface ChromeClipboard {
  write(text: string): Promise<void>;
  read?: () => Promise<string | null>;
}

/** A colour picked from the screen as hex, or null when the user called it off. */
export type SampleColor = () => Promise<string | null>;

/** A kept colour's one spelling: six digits when opaque, so the same colour from a picker with
 *  an opacity bar and one without is one entry. Null for anything that is no colour. */
export function keptForm(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = hexDigits(raw);
  if (!digits) return null;
  return `#${digits.length === 8 && digits.endsWith('ff') ? digits.slice(0, 6) : digits}`;
}

const KEPT_KEY = 'drawzee.kept-colors';
const KEPT_CHANGED = 'drawzee:kept-colors';
/** How many kept colours a list holds; the oldest fall off. */
export const KEPT_LIMIT = 16;

/** The browser's own list: in `localStorage`, so every window of the page sees it, a `storage`
 *  event carrying changes between them. Private mode or a full quota keeps nothing, quietly:
 *  the list is a convenience, not the work. */
export const localKeptColors: KeptColors = {
  read() {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(KEPT_KEY) ?? '[]');
      if (!Array.isArray(parsed)) return [];
      const out: string[] = [];
      for (const entry of parsed) {
        const c = keptForm(entry);
        if (c && !out.includes(c)) out.push(c);
      }
      return out.slice(0, KEPT_LIMIT);
    } catch {
      return [];
    }
  },
  write(list) {
    try {
      window.localStorage.setItem(KEPT_KEY, JSON.stringify(list.slice(0, KEPT_LIMIT)));
      window.dispatchEvent(new Event(KEPT_CHANGED));
    } catch {
      // Nothing to keep it in.
    }
  },
  subscribe(onChange) {
    window.addEventListener(KEPT_CHANGED, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(KEPT_CHANGED, onChange);
      window.removeEventListener('storage', onChange);
    };
  },
};

const KEPT_GRADIENTS_KEY = 'drawzee.kept-gradients';
const KEPT_GRADIENTS_CHANGED = 'drawzee:kept-gradients';

/** The browser's own list of kept gradients, beside {@link localKeptColors} and kept as it is. */
export const localKeptGradients: KeptGradients = {
  read() {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(KEPT_GRADIENTS_KEY) ?? '[]');
      if (!Array.isArray(parsed)) return [];
      const out: Gradient[] = [];
      for (const entry of parsed) {
        const g = normalizeGradient(entry);
        if (g) out.push(g);
      }
      return out.slice(0, KEPT_LIMIT);
    } catch {
      return [];
    }
  },
  write(list) {
    try {
      window.localStorage.setItem(KEPT_GRADIENTS_KEY, JSON.stringify(list.slice(0, KEPT_LIMIT)));
      window.dispatchEvent(new Event(KEPT_GRADIENTS_CHANGED));
    } catch {
      // Nothing to keep it in.
    }
  },
  subscribe(onChange) {
    window.addEventListener(KEPT_GRADIENTS_CHANGED, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(KEPT_GRADIENTS_CHANGED, onChange);
      window.removeEventListener('storage', onChange);
    };
  },
};

/** The browser's eyedropper, where it has one, else null: there is no picking off the screen
 *  for a page without it. */
export function browserSampleColor(): SampleColor | null {
  if (typeof window === 'undefined') return null;
  const Ctor: unknown = Reflect.get(window, 'EyeDropper');
  if (typeof Ctor !== 'function') return null;
  return async () => {
    const dropper: unknown = Reflect.construct(Ctor, []);
    const open: unknown = typeof dropper === 'object' && dropper !== null ? Reflect.get(dropper, 'open') : null;
    if (typeof open !== 'function') return null;
    try {
      const picked: unknown = await Reflect.apply(open, dropper, []);
      const hex: unknown = typeof picked === 'object' && picked !== null ? Reflect.get(picked, 'sRGBHex') : null;
      return typeof hex === 'string' ? hex : null;
    } catch {
      // Escape, or a click away: the user called it off.
      return null;
    }
  };
}

/** The page's clipboard, write only: a page may read it only from a `paste` event. */
export const browserClipboard: ChromeClipboard = {
  write: async (text) => navigator.clipboard.writeText(text),
};
