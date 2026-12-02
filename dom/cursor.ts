import type { CursorIntent } from '#src/index.ts';

/**
 * A tool's mark in a cursor: SVG markup in a `box`-unit square, drawn as strokes (an outline
 * icon set) or `filled` (a solid one).
 */
export interface CursorGlyph {
  body: string;
  box: number;
  filled?: boolean;
}

/**
 * The glyphs a placing tool's crosshair carries, and the rotate grip's arrow: Lucide's (ISC,
 * lucide.dev), the set the registry's toolbar wears, so a cursor matches its button.
 */
export const LUCIDE_CURSOR_GLYPHS: Readonly<Record<string, CursorGlyph>> = Object.fromEntries(
  Object.entries({
    line: '<path d="M5 12h14"/>',
    arrow: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
    rect: '<rect width="18" height="18" x="3" y="3" rx="2"/>',
    ellipse: '<circle cx="12" cy="12" r="10"/>',
    image:
      '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    counter:
      '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
    mosaic:
      '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/>',
    ruler:
      '<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2"/><path d="m11.5 9.5 2-2"/><path d="m8.5 6.5 2-2"/><path d="m17.5 15.5 2-2"/>',
    spotlight:
      '<path d="M12 13v1"/><path d="M17 2a1 1 0 0 1 1 1v4a3 3 0 0 1-.6 1.8l-.6.8A4 4 0 0 0 16 12v8a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2v-8a4 4 0 0 0-.8-2.4l-.6-.8A3 3 0 0 1 6 7V3a1 1 0 0 1 1-1z"/><path d="M6 6h12"/>',
    magnifier:
      '<circle cx="11" cy="11" r="8"/><line x1="21" x2="16.65" y1="21" y2="16.65"/><line x1="11" x2="11" y1="8" y2="14"/><line x1="8" x2="14" y1="11" y2="11"/>',
    stamp:
      '<path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"/><path d="M20 15.5a2.5 2.5 0 0 0-2.5-2.5h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1z"/><path d="M5 22h14"/>',
    comment:
      '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/>',
    rotate: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  }).map(([tool, body]) => [tool, { body, box: 24 }]),
);

/** White over a dark outline: a cursor stands on pixels it cannot predict. */
const INK = '#ffffff';
const EDGE = 'rgba(0,0,0,0.85)';
/** The largest cursor a browser will show (px); past it the cursor is dropped for the fallback. */
const MAX_CURSOR = 128;
/** Below this a brush's tip is too small to read as a ring, so it is a crosshair. */
const MIN_RING = 7;

/**
 * The CSS `cursor` for each intent, drawn as SVG so it is the same on every platform and reads
 * over any picture: a placing tool's crosshair carries its glyph (from `glyphs`, by tool id,
 * `rotate` for the rotate grip), a brush is a ring the size of its tip in its ink, the eraser a
 * small ring. Each falls back to the browser's own cursor where an image cursor is refused.
 * Cached, since a surface asks every frame.
 */
export function cursorKit(glyphs: Readonly<Record<string, CursorGlyph>> = LUCIDE_CURSOR_GLYPHS): (intent: CursorIntent) => string {
  const cache = new Map<string, string>();
  return (intent) => {
    const key = JSON.stringify(intent);
    let css = cache.get(key);
    if (css === undefined) {
      css = build(intent, glyphs);
      if (cache.size > 256) cache.clear();
      cache.set(key, css);
    }
    return css;
  };
}

/** The surface's cursors by default: {@link cursorKit} with Lucide's glyphs. */
export const toolCursor = cursorKit();

/** The browser's own cursor for each intent, for a page that wants the platform's. */
export function browserCursor(intent: CursorIntent): string {
  switch (intent.kind) {
    case 'arrow':
      return 'default';
    case 'hand':
      return intent.held ? 'grabbing' : 'grab';
    case 'place':
    case 'brush':
      return 'crosshair';
    case 'erase':
      return 'cell';
    case 'text':
      return 'text';
    case 'resize':
      return resizeCursor(intent.angle);
    case 'rotate':
      return 'grab';
    case 'move':
      return 'move';
    case 'press':
      return 'pointer';
  }
}

/** The double arrow nearest the way a grip pulls, of the four the browser has. A cursor's two
 *  arrows point both ways, so a half turn is the same cursor. */
function resizeCursor(angle: number): string {
  const half = ((angle % Math.PI) + Math.PI) % Math.PI;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round(half / (Math.PI / 4)) % 4] ?? 'ew-resize';
}

function build(intent: CursorIntent, glyphs: Readonly<Record<string, CursorGlyph>>): string {
  switch (intent.kind) {
    case 'rotate': {
      const g = glyphs.rotate;
      return g ? image(24, 12, 12, glyph(g, 3, 3, 18), 'grab') : 'grab';
    }
    case 'erase':
      return image(16, 8, 8, ring(8, 8, 4), 'crosshair');
    case 'place': {
      const g = glyphs[intent.tool];
      return image(32, 11, 11, cross(11, 11, 8) + (g ? glyph(g, 16, 16, 14) : ''), 'crosshair');
    }
    case 'brush':
      return brush(intent.diameter, intent.color, intent.marker);
    case 'arrow':
    case 'hand':
    case 'text':
    case 'resize':
    case 'move':
    case 'press':
      return browserCursor(intent);
  }
}

function brush(diameter: number, color: string, marker: boolean): string {
  const tint = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color) ? color.slice(0, 7) : null;
  if (!(diameter >= MIN_RING) || diameter + 4 > MAX_CURSOR)
    return image(24, 12, 12, cross(12, 12, 8) + (tint ? dot(12, 12, 2.5, tint) : ''), 'crosshair');

  const size = Math.ceil(diameter + 4);
  const c = size / 2;
  const r = diameter / 2;
  // The tip in its ink, faint for a marker's see-through ink, so the colour is where the
  // pointer is as well as on the palette.
  const fill = tint ? `<circle cx="${c}" cy="${c}" r="${r}" fill="${tint}" fill-opacity="${marker ? 0.35 : 0.25}"/>` : '';
  return image(size, c, c, fill + ring(c, c, r) + cross(c, c, Math.min(4, r - 2)), 'crosshair');
}

/** A circle drawn two-tone: dark outside the white so it reads over light and dark alike. */
function ring(cx: number, cy: number, r: number): string {
  return (
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${EDGE}" stroke-width="3"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${INK}" stroke-width="1.25"/>`
  );
}

function dot(cx: number, cy: number, r: number, fill: string): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r + 1}" fill="${EDGE}"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
}

/** A crosshair of arm `arm` with a gap at its middle, so the point under it stays in view. */
function cross(cx: number, cy: number, arm: number): string {
  if (!(arm > 0)) return '';
  const gap = Math.min(2.5, arm / 3);
  const d = [
    `M${cx - arm} ${cy}H${cx - gap}`,
    `M${cx + gap} ${cy}H${cx + arm}`,
    `M${cx} ${cy - arm}V${cy - gap}`,
    `M${cx} ${cy + gap}V${cy + arm}`,
  ].join('');
  return (
    `<path d="${d}" stroke="${EDGE}" stroke-width="3.5" stroke-linecap="round"/>` +
    `<path d="${d}" stroke="${INK}" stroke-width="1.5" stroke-linecap="round"/>`
  );
}

/** A glyph at `(x, y)`, `size` px, outlined dark: an outline glyph's strokes are widened in
 *  the dark under the white, a solid one's shape is. */
function glyph(g: CursorGlyph, x: number, y: number, size: number): string {
  const s = size / g.box;
  const at = `transform="translate(${x} ${y}) scale(${s})"`;
  const edge = 2.5 / s;
  if (g.filled) {
    return (
      `<g ${at} fill="${EDGE}" stroke="${EDGE}" stroke-width="${edge.toFixed(2)}" stroke-linejoin="round">${g.body}</g>` +
      `<g ${at} fill="${INK}">${g.body}</g>`
    );
  }
  // An outline set draws in strokes two units wide in its own box.
  const line = 2;
  const round = 'fill="none" stroke-linecap="round" stroke-linejoin="round"';
  return (
    `<g ${at} ${round} stroke="${EDGE}" stroke-width="${(line + edge).toFixed(2)}">${g.body}</g>` +
    `<g ${at} ${round} stroke="${INK}" stroke-width="${line}">${g.body}</g>`
  );
}

function image(size: number, hx: number, hy: number, body: string, fallback: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.round(hx)} ${Math.round(hy)}, ${fallback}`;
}
