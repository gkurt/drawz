/**
 * The colour arithmetic this package needs: hex with an optional alpha, its own so the engine
 * needs no UI library.
 */

/** A colour's digits, lower-cased and expanded to six or eight, or null for anything that
 *  is not a hex colour. */
export function hexDigits(color: string): string | null {
  const raw = color.trim().replace(/^#/, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(raw)) return null;
  if (raw.length === 3 || raw.length === 4) {
    return raw
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return raw.length === 6 || raw.length === 8 ? raw : null;
}

/**
 * How opaque a colour is, `0..1`. Six digits is opaque, and so is anything unparseable: a
 * colour nobody can read must not read as invisible.
 */
export function alphaOf(color: string): number {
  const digits = hexDigits(color);
  if (!digits || digits.length < 8) return 1;
  return parseInt(digits.slice(6, 8), 16) / 255;
}

/** A colour's `#rrggbb` without its opacity. Unparseable colours are returned untouched. */
export function opaqueOf(color: string): string {
  const digits = hexDigits(color);
  return digits ? `#${digits.slice(0, 6)}` : color;
}

/**
 * `#rrggbbaa`, or plain `#rrggbb` when fully opaque, so folding an opacity of 1 into a
 * colour leaves it byte for byte what it was.
 */
export function withOpacity(color: string, alpha: number): string {
  const digits = hexDigits(color);
  if (!digits) return color;
  const a = Math.max(0, Math.min(1, alpha));
  const rgb = digits.slice(0, 6);
  if (a >= 1) return `#${rgb}`;
  return `#${rgb}${Math.round(a * 255)
    .toString(16)
    .padStart(2, '0')}`;
}

/** Whether a colour is visually light, by perceived luminance. Only `#rgb` and `#rrggbb` are
 *  read; anything else, an alpha-carrying colour included, counts as light. */
export function isLight(color: string): boolean {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return true;
  let hex = m[1]!;
  if (hex.length === 3) hex = hex[0]! + hex[0]! + hex[1]! + hex[1]! + hex[2]! + hex[2]!;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}
