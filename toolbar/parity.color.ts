/**
 * What `crates/draw/src/toolbar/color.rs` and the tones in `model/palette.rs` must answer, read
 * off this side for `parity.fixtures.json`, as {@link ./parity.tools.ts} does for the tools.
 */
import { shade, tonesOf } from '#src/model/palette.ts';
import {
  channelsOf,
  contrastOn,
  formatColor,
  hexToHsv,
  hsvToHex,
  hsvToHsl,
  HUE_NUDGE,
  nudgeBrightness,
  nudgeOpacity,
  nudgeSaturation,
  parseColor,
  shadeAt,
  shadeCorners,
  shadePoint,
  workingHue,
} from './color.ts';

/** Each sixth of the wheel, the greys, what is see-through, and what nobody can read. */
const COLORS = [
  '#C8102E',
  '#FFD400',
  '#22B573',
  '#2ec4c4',
  '#2E7DEE',
  '#EC008C',
  '#000000',
  '#ffffff',
  '#808080',
  '#7f8080',
  '#abc',
  '2e7dee',
  '#2e7dee80',
  '#c8102e00',
  'rebeccapurple',
];

/** Every model, the separators, percents, what is out of range, and what is refused. */
const TEXTS = [
  '#2E7DEE',
  '2e7dee',
  '  #f80 ',
  '#2e7dee80',
  'rgb(46 125 238)',
  'RGBA(46, 125, 238, 0.5)',
  'rgb(100% 0% 50%)',
  'rgb(300 -20 12.5)',
  'rgb(46 125 238 / 50%)',
  'rgb(46 125 238 / .5)',
  'rgb(46 125 238 / 40)',
  'rgb(1e2 % 0)',
  'hsl(216 84% 56%)',
  'hsla(-30, 50, 50, 25%)',
  'hsb(400, 100%, 0.5)',
  'hsv(120 1 1)',
  '',
  '   ',
  '#12345',
  'rebeccapurple',
  'rgb(1 2)',
  'rgb(1 2 x)',
  'rgb(Infinity 0 0)',
  'rgb(1 2 3) ',
  'rgb(1 2 3))',
  'rgb (1 2 3)',
  '(1 2 3)',
  'lab(50% 40 59)',
  `rgb(1 2 3${' '.repeat(64)})`,
];

const HUES = [0, 47, 120, 216.5, 359];
/** Inside the triangle, on its edge, and off each side of it. */
const POINTS = [
  [0.5, 0.5],
  [0.5, 0],
  [0.4, 0.35],
  [0.62, 0.7],
  [0, 0],
  [1, 0.9],
  [-0.5, 1.4],
] as const;

/** Sines differ in their last bits between machines. */
const near = (v: number) => Math.round(v * 1e9) / 1e9;
const each = (of: object): Record<string, number> => Object.fromEntries(Object.entries(of).map(([k, v]) => [k, near(Number(v))]));

export function colorFacts() {
  return {
    HUE_NUDGE,
    colors: COLORS.map((hex) => {
      const hsv = hexToHsv(hex);
      return {
        hex,
        channels: each(channelsOf(hex)),
        hsv: each(hsv),
        hsl: each(hsvToHsl(hsv)),
        back: hsvToHex(hsv.h, hsv.s, hsv.v, hsv.a),
        contrast: contrastOn(hex),
        written: (['hex', 'rgb', 'hsl', 'hsb'] as const).map((format) => formatColor(format, hex)),
        tones: tonesOf(hex),
        shades: [-1, -0.1, 0, 1].map((amount) => ({ amount, shade: shade(hex, amount) })),
      };
    }),
    nudges: [null, '#C8102E', '#80808080', '#0a0a0a'].flatMap((value) =>
      ([1, -1] as const).map((dir) => ({
        value,
        dir,
        brightness: nudgeBrightness(value, dir),
        opacity: nudgeOpacity(value, dir),
        saturation: nudgeSaturation(value, dir, 216.5),
      })),
    ),
    parsed: TEXTS.map((text) => ({ text, color: parseColor(text) })),
    workingHue: [null, 0, 210, 217, 359.5].flatMap((held) =>
      ['#2E7DEE', '#7f8080', '#808080', '#ff0000'].map((hex) => ({ held, hex, hue: near(workingHue(held, hexToHsv(hex))) })),
    ),
    triangle: HUES.map((hue) => ({
      hue,
      corners: shadeCorners(hue).map(each),
      at: POINTS.map(([x, y]) => {
        const shown = shadeAt(hue, x, y);
        return { x, y, ...each(shown), thumb: each(shadePoint(hue, shown.s, shown.v)) };
      }),
    })),
  };
}
