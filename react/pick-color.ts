/**
 * Picking a colour by pointer in a picker laid out as {@link PICK_ZONE_ATTR} zones: a hue ring
 * (`hue`), a shade triangle (`shade`), an opacity row (`opacity`), presets (`presets`, each
 * swatch `data-preset`) and kept colours (`kept`, each `data-kept`). The zones are the page's,
 * styled as it likes; these read a point in them. The ring and triangle publish the hue they
 * were drawn from as `data-hue`, since white, black and grey have none to recover.
 */
import { alphaOf, hexDigits, withOpacity } from '#src/index.ts';
import {
  clamp,
  hexToHsv,
  type Hsv,
  hsvToHex,
  HUE_NUDGE,
  nudgeBrightness,
  nudgeOpacity,
  nudgeSaturation,
  rgbOf,
  shadeAt,
  workingHue,
} from '#toolbar/index.ts';
import { nearestData, pickZoneAt } from './hold-popover.tsx';

export interface PickOptions {
  /** Emit `#rrggbbaa`; the opacity row is shown. */
  alpha?: boolean;
  /** Shades of a preset, darkest to lightest. A preset reads as chosen for any of them. */
  presetTones?: (base: string) => readonly string[];
  /** The hue the wheel is turned to, held by the picker: a near-grey colour has none. */
  hue?: number | null;
  /** The hue a press on the ring means, to hand back as {@link PickOptions.hue}. */
  onHue?: (hue: number) => void;
  /** The zone a press is dragging in while the wheel turns. */
  held?: HTMLElement | null;
}

/** Degrees clockwise from straight up: the ring's gradient start and HSV's hue alike. */
export function hueAt(zone: HTMLElement, x: number, y: number): number {
  const r = zone.getBoundingClientRect();
  return ((Math.atan2(y - (r.top + r.height / 2), x - (r.left + r.width / 2)) * 180) / Math.PI + 90 + 360) % 360;
}

function hueFor(zone: HTMLElement, colour: Hsv, held: number | null | undefined): number {
  return workingHue(held ?? Number(zone.dataset.hue), colour);
}

/** The colour a point in one of the picker's zones means, or null. Pass the same zone for a
 *  whole drag, so a drag that began on the ring stays on it. */
export function pickColorInZone(
  zone: HTMLElement | null,
  x: number,
  y: number,
  value: string | null,
  { alpha = false, presetTones, hue, onHue }: PickOptions = {},
): string | null {
  if (!zone) return null;
  const cur = hexToHsv(value ?? '#ffffff');
  switch (zone.dataset.pickZone ?? '') {
    case 'presets': {
      const base = nearestData(zone, 'preset', x, y);
      if (!base) return null;
      // A value already among this preset's tones keeps that tone; a preset is picked whole,
      // opacity included, so choosing one clears a fade rather than repainting it.
      const tone = (presetTones ? presetTones(base) : [base]).find((t) => rgbOf(t) === rgbOf(value)) ?? base;
      return withOpacity(tone, alpha ? alphaOf(tone) : 1);
    }
    case 'kept': {
      const kept = nearestData(zone, 'kept', x, y);
      const digits = kept && hexDigits(kept);
      if (!digits) return null;
      return alpha ? `#${digits}` : `#${digits.slice(0, 6)}`;
    }
    case 'hue': {
      // The ring sets the hue alone, reported as well as applied: the colour it makes may not
      // carry it. The opacity stays, none included: a colour picked while clear is being got ready.
      const h = hueAt(zone, x, y);
      onHue?.(h);
      return hsvToHex(h, cur.s, cur.v, cur.a);
    }
    case 'shade': {
      const r = zone.getBoundingClientRect();
      const h = hueFor(zone, cur, hue);
      const { s, v } = shadeAt(h, (x - r.left) / Math.max(1, r.width), (y - r.top) / Math.max(1, r.height));
      return hsvToHex(h, s, v, cur.a);
    }
    case 'opacity': {
      const r = zone.getBoundingClientRect();
      return hsvToHex(hueFor(zone, cur, hue), cur.s, cur.v, clamp((x - r.left) / Math.max(1, r.width), 0, 1));
    }
    default:
      return null;
  }
}

/** The next or previous of the tones of the preset nearest a point, at the opacity in force;
 *  null where the preset has none. */
export function stepPresetTone(
  zone: HTMLElement,
  x: number,
  y: number,
  value: string | null,
  dir: 1 | -1,
  presetTones: (base: string) => readonly string[],
): string | null {
  const base = nearestData(zone, 'preset', x, y);
  const tones = base ? [...presetTones(base)] : [];
  if (tones.length === 0) return null;
  let idx = tones.findIndex((t) => rgbOf(t) === rgbOf(value));
  if (idx < 0 && base) idx = tones.findIndex((t) => rgbOf(t) === rgbOf(base));
  if (idx < 0) idx = Math.floor(tones.length / 2);
  const tone = tones[clamp(idx + dir, 0, tones.length - 1)];
  return tone === undefined ? null : withOpacity(tone, hexToHsv(value ?? '#ffffff').a);
}

/**
 * What a notch means, by the zone under the pointer: the ring turns, the triangle brightens,
 * the opacity row fades, a preset steps its shades, and anywhere else fades where there is an
 * opacity row and brightens otherwise. With a press held on a surface the wheel is the other
 * hand on the colour, moving what that surface cannot: on the ring, saturation; on the
 * triangle, opacity.
 */
export function scrollPick(
  popover: HTMLElement,
  x: number,
  y: number,
  dir: 1 | -1,
  value: string | null,
  opts: PickOptions = {},
): string | null {
  const { alpha = false, presetTones, hue, onHue, held } = opts;
  const grip = held?.dataset.pickZone;
  if (held && grip === 'hue') return nudgeSaturation(value, dir, hueFor(held, hexToHsv(value ?? '#ffffff'), hue));
  if (grip === 'shade') return alpha ? nudgeOpacity(value, dir) : null;
  const zone = pickZoneAt(popover, x, y);
  if (!zone) return null;
  const kind = zone.dataset.pickZone;
  if (kind === 'presets' && presetTones) {
    const stepped = stepPresetTone(zone, x, y, value, dir, presetTones);
    if (stepped) return stepped;
  }
  if (kind === 'hue') {
    const cur = hexToHsv(value ?? '#ffffff');
    const next = (hueFor(zone, cur, hue) + dir * HUE_NUDGE + 360) % 360;
    onHue?.(next);
    return hsvToHex(next, cur.s, cur.v, cur.a);
  }
  if (kind === 'shade') return nudgeBrightness(value, dir);
  if (kind === 'opacity') return nudgeOpacity(value, dir);
  return alpha ? nudgeOpacity(value, dir) : nudgeBrightness(value, dir);
}
