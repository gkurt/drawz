/**
 * Any SVG read into marks: the page's own SVG engine lays it out, off screen, and each thing
 * it draws becomes the mark that draws the same: a rectangle a `rect`, a circle an `ellipse`,
 * a line an `arrow`, an open path `stroke` ink, words `text`, an embedded picture an `image`.
 * What no mark can draw is a picture of only that: the fill of a filled path or of a box
 * painted with a gradient, under the outline still drawn as a mark; and a part with a filter,
 * a mask or a clip, which acts on everything in it at once. Pictures that touch, one after
 * the other, are one. A group is a group, and so is a part that lands as more than one mark.
 */
import {
  DEFAULT_STYLE,
  draftFromMark,
  EMBEDDED_PX,
  isFault,
  type MarkDraft,
  type MarkInput,
  type MarkItem,
  PLACED_IMAGE_LOGICAL,
  type Style,
} from '#src/index.ts';
import type { TextFont } from '#src/model/shapes.ts';
import { embedPicture, svgSize } from './pick.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TYPE = 'image/svg+xml';

/** More than this many parts is a picture, not a drawing to take apart. */
const MOST_MARKS = 2000;
/** How finely a curved path is followed, in page units. */
const STEP = 1.5;
/** The most straight pieces a run is drawn as lines; past it, it is ink. */
const MOST_PIECES = 24;

/** An affine matrix as the DOM gives one. */
export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** What is never laid out: a definition is drawn where it is used, and the rest draws nothing. */
const UNDRAWN = new Set([
  'defs',
  'clipPath',
  'mask',
  'pattern',
  'marker',
  'symbol',
  'linearGradient',
  'radialGradient',
  'filter',
  'style',
  'title',
  'desc',
  'metadata',
]);

/** Containers walked into. */
const GROUPS = new Set(['g', 'svg', 'a', 'switch']);

/** Properties a part takes from where it sits, written onto a picture of it taken out of there. */
const INHERITED = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'color',
  'paint-order',
];

/**
 * `svg` as marks in paint order, with every length in page units at the file's own size (a
 * small one, an icon, grown to the size a placed picture is). `null` for a file that is no
 * SVG, has nothing a mark draws, or so many parts it is a picture.
 */
export async function svgMarks(svg: string): Promise<MarkItem[] | null> {
  const doc = new DOMParser().parseFromString(svg, SVG_TYPE);
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS || doc.getElementsByTagName('parsererror').length > 0) return null;
  sanitize(doc);
  const [w, h] = svgSize(root.getAttribute('width'), root.getAttribute('height'), root.getAttribute('viewBox'));
  const grow = Math.max(1, PLACED_IMAGE_LOGICAL / Math.max(w, h));
  root.setAttribute('width', String(w * grow));
  root.setAttribute('height', String(h * grow));

  // Laid out for real, where the page's own engine resolves its CSS and its transforms; in
  // a shadow root, so its stylesheets reach nothing of the page's, and off screen.
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none;contain:strict;width:0;height:0';
  const shadow = host.attachShadow({ mode: 'closed' });
  const laid = document.importNode(root, true) as unknown as SVGSVGElement;
  laid.style.display = 'block';
  shadow.append(laid);
  document.body.append(host);
  try {
    const parts = new Reader(laid).walk(laid, 1);
    const marks = count(parts, 'mark');
    if (marks === 0 || marks + count(parts, 'picture') > MOST_MARKS) return null;
    return await itemsOf(parts, resources(laid));
  } finally {
    host.remove();
  }
}

type Box = [number, number, number, number];

/** What a part of the file lands as: a mark, a picture of what no mark draws (its drawing,
 *  ready to be laid in a file of its own), or a group of them. */
type Part = { kind: 'mark'; draft: MarkDraft } | { kind: 'picture'; content: string; box: Box } | { kind: 'group'; parts: Part[] };

class Reader {
  private readonly origin: DOMMatrix;
  private readonly root: SVGSVGElement;

  constructor(root: SVGSVGElement) {
    this.root = root;
    const r = root.getBoundingClientRect();
    this.origin = new DOMMatrix().translate(-r.left, -r.top);
  }

  /** `el` and what is in it, `opacity` the product of every group's round it. */
  walk(el: Element, opacity: number): Part[] {
    if (!(el instanceof SVGElement) || UNDRAWN.has(el.localName)) return [];
    const css = getComputedStyle(el);
    if (css.display === 'none') return [];
    const own = opacity * num(css.opacity, 1);
    if (own <= 0) return [];
    if (needsPixels(el, css)) return this.picture(el, css, opacity);
    if (GROUPS.has(el.localName)) {
      const parts = Array.from(el.children).flatMap((child) => this.walk(child, el === this.root ? 1 : own));
      return el === this.root ? parts : together(parts);
    }
    if (css.visibility !== 'visible' || !(el instanceof SVGGraphicsElement)) return [];
    const m = this.matrixOf(el);
    if (!m) return [];
    const read = marksOf(el, css, m, own);
    if (read === null) return this.picture(el, css, opacity);
    // The fill under the outline, and what is left of the outline over both.
    return together([
      ...(read.fillLeft ? this.picture(el, css, opacity, 'stroke:none;') : []),
      ...read.drafts.map((draft): Part => ({ kind: 'mark', draft })),
      ...(read.strokeLeft ? this.picture(el, css, opacity, 'fill:none;') : []),
    ]);
  }

  /** Where `el`'s own units land on the page. */
  private matrixOf(el: SVGGraphicsElement): Matrix | null {
    const screen = el.getScreenCTM();
    return screen ? this.origin.multiply(screen) : null;
  }

  /** `el` as a picture of itself alone, in its place, `only` the declarations that leave out
   *  what is drawn as marks. */
  private picture(el: SVGElement, css: CSSStyleDeclaration, opacity: number, only = ''): Part[] {
    if (!(el instanceof SVGGraphicsElement)) return [];
    const m = this.matrixOf(el);
    if (!m) return [];
    let bb: DOMRect;
    try {
      bb = el.getBBox();
    } catch {
      return [];
    }
    if (!(bb.width > 0 || bb.height > 0)) return [];
    // What the box leaves out: the line's width, a marker, a filter's reach.
    const reach = num(css.strokeWidth, 0) + (css.filter !== 'none' ? 0.2 * Math.max(bb.width, bb.height) : 0) + 1;
    const box = cover(m, bb.x - reach, bb.y - reach, bb.width + reach * 2, bb.height + reach * 2);
    const parent = el.parentElement ? getComputedStyle(el.parentElement) : null;
    const clone = el.cloneNode(true) as SVGElement;
    // Its own look comes with it, rules that matched it where it stood included.
    clone.setAttribute('style', `${declarations(css)}opacity:${css.opacity};${clone.getAttribute('style') ?? ''}${only}`);
    const content =
      `<g transform="matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})" opacity="${opacity}" style="${parent ? attrEscape(declarations(parent)) : ''}">` +
      `${new XMLSerializer().serializeToString(clone)}</g>`;
    return [{ kind: 'picture', content, box }];
  }
}

/** `parts` as one thing where there is more than one. */
function together(parts: Part[]): Part[] {
  return parts.length > 1 ? [{ kind: 'group', parts }] : parts;
}

function count(parts: Part[], kind: 'mark' | 'picture'): number {
  return parts.reduce((n, p) => n + (p.kind === 'group' ? count(p.parts, kind) : p.kind === kind ? 1 : 0), 0);
}

/** `parts` as what lands: pictures drawn, and each run of pictures that touch drawn as one. */
async function itemsOf(parts: Part[], defs: string): Promise<MarkItem[]> {
  const merged: Part[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (part.kind === 'picture' && last?.kind === 'picture' && touch(last.box, part.box))
      merged[merged.length - 1] = { kind: 'picture', content: last.content + part.content, box: union(last.box, part.box) };
    else merged.push(part);
  }
  const items: MarkItem[] = [];
  for (const part of merged) {
    if (part.kind === 'mark') {
      items.push(part.draft);
      continue;
    }
    if (part.kind === 'group') {
      const group = await itemsOf(part.parts, defs);
      if (group.length > 0) items.push(group.length === 1 ? group[0]! : { group });
      continue;
    }
    const [x, y, w, h] = part.box;
    const svg = `<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">${defs}${part.content}</svg>`;
    const picture = await picturePart(svg, part.box);
    if (picture) items.push(picture);
  }
  return items;
}

/** Whether two boxes overlap or meet. */
export function touch([ax, ay, aw, ah]: Box, [bx, by, bw, bh]: Box): boolean {
  return ax <= bx + bw && bx <= ax + aw && ay <= by + bh && by <= ay + ah;
}

function union([ax, ay, aw, ah]: Box, [bx, by, bw, bh]: Box): Box {
  const x = Math.min(ax, bx);
  const y = Math.min(ay, by);
  return [x, y, Math.max(ax + aw, bx + bw) - x, Math.max(ay + ah, by + bh) - y];
}

/** What no mark can draw, on `el` itself: it is a picture, and what is in it with it. */
function needsPixels(el: SVGElement, css: CSSStyleDeclaration): boolean {
  if (css.filter !== 'none' || css.mask !== 'none' || css.clipPath !== 'none' || css.mixBlendMode !== 'normal') return true;
  return ['use', 'foreignObject'].includes(el.localName);
}

function isPaintServer(paint: string): boolean {
  return paint.includes('url(');
}

/** What of a part marks draw, and whether its fill or its outline is left for a picture. */
interface Read {
  drafts: MarkDraft[];
  fillLeft: boolean;
  strokeLeft: boolean;
}

/** `el` as marks, and what of it they leave; `null` where no mark draws any of it. */
function marksOf(el: SVGGraphicsElement, css: CSSStyleDeclaration, m: Matrix, opacity: number): Read | null {
  const fillServer = isPaintServer(css.fill);
  const strokeServer = isPaintServer(css.stroke);
  const fill = fillServer ? null : paintOf(css.fill, num(css.fillOpacity, 1) * opacity);
  const stroke = strokeServer ? null : paintOf(css.stroke, num(css.strokeOpacity, 1) * opacity);
  const read = (drafts: MarkDraft[] | null, fillLeft = fillServer): Read | null =>
    drafts === null ? null : { drafts, fillLeft, strokeLeft: strokeServer };
  const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  const size = num(css.strokeWidth, 1) * scale;
  const line = stroke && size > 0 ? { color: stroke, size } : null;
  const dashed = css.strokeDasharray !== 'none' && css.strokeDasharray !== '';
  const look = (draft: MarkDraft | null): MarkDraft[] | null => {
    if (!draft) return null;
    if (dashed) draft.style.dash = 'dashed';
    return [draft];
  };
  switch (el.localName) {
    case 'rect': {
      const r = el as SVGRectElement;
      const box = boxOf(m, r.x.baseVal.value, r.y.baseVal.value, r.width.baseVal.value, r.height.baseVal.value);
      if (!box) return null;
      const rx = r.rx.baseVal.value > 0 ? r.rx.baseVal.value : r.ry.baseVal.value;
      return read(look(boxMark('rect', box, fill, line, rx > 0 ? rx * scale : undefined)) ?? []);
    }
    case 'circle':
    case 'ellipse': {
      const e = el as SVGCircleElement & SVGEllipseElement;
      const cx = e.cx.baseVal.value;
      const cy = e.cy.baseVal.value;
      const rx = el.localName === 'circle' ? e.r.baseVal.value : e.rx.baseVal.value;
      const ry = el.localName === 'circle' ? e.r.baseVal.value : e.ry.baseVal.value;
      const box = boxOf(m, cx - rx, cy - ry, rx * 2, ry * 2);
      return box ? read(look(boxMark('ellipse', box, fill, line)) ?? []) : null;
    }
    case 'line': {
      if (strokeServer) return null;
      if (!line) return read([]);
      const l = el as SVGLineElement;
      const from = at(m, l.x1.baseVal.value, l.y1.baseVal.value);
      const to = at(m, l.x2.baseVal.value, l.y2.baseVal.value);
      const ends = (marker: string) => (marker === 'none' || marker === '' ? 'none' : 'arrow');
      return read(look(draft({ kind: 'arrow', from, to, tail: ends(css.markerStart), head: ends(css.markerEnd), mid: 'none', ...line })));
    }
    case 'polyline':
    case 'polygon':
    case 'path': {
      // Ink is a line: a filled outline has no mark that draws it, so its fill is a picture
      // under the line. A marker is drawn with the line, and no ink wears one.
      if (css.markerStart !== 'none' || css.markerMid !== 'none' || css.markerEnd !== 'none') return null;
      const filled = fillServer || fill !== null;
      if (!line) return filled ? null : read([]);
      const runs = el.localName === 'path' ? pathRuns(el as SVGPathElement, m) : [pointsOf(el as SVGPolylineElement, m)];
      const drafts: MarkDraft[] = [];
      for (const run of runs) {
        const made = runMarks(run, line, dashed);
        if (!made) return null;
        drafts.push(...made);
      }
      return read(drafts, filled);
    }
    case 'text':
      // Words are one thing: a fill or outline no mark draws makes all of them a picture.
      if (fillServer || strokeServer || stroke !== null) return null;
      return read(textMark(el as SVGTextElement, css, m, fill));
    case 'image':
      return read(imageMark(el as SVGImageElement, m, opacity));
    default:
      return read([]);
  }
}

/** A box mark from its placement, filled and outlined as the part is. */
function boxMark(
  kind: 'rect' | 'ellipse',
  box: Placed,
  fill: string | null,
  line: { color: string; size: number } | null,
  radius?: number,
): MarkDraft | null {
  if (!fill && !line) return null;
  const mark = draft({
    kind,
    box: box.box,
    angle: box.angle === 0 ? undefined : box.angle,
    fill,
    // A shape with no outline still has a line to draw; it is drawn in nothing.
    color: line?.color ?? '#00000000',
    size: line?.size ?? 1,
  });
  if (mark && radius !== undefined) mark.style.radius = radius;
  return mark;
}

function textMark(el: SVGTextElement, css: CSSStyleDeclaration, m: Matrix, fill: string | null): MarkDraft[] | null {
  if (el.querySelector('textPath')) return null;
  const text = linesOf(el);
  if (text.trim() === '' || !fill) return [];
  const bb = el.getBBox();
  const box = boxOf(m, bb.x, bb.y, bb.width, bb.height);
  if (!box) return null;
  const mark = draft({
    kind: 'text',
    box: box.box,
    angle: box.angle === 0 ? undefined : box.angle,
    text,
    color: fill,
    fontSize: num(css.fontSize, 16) * box.sy,
  });
  if (!mark) return null;
  mark.style.font = faceOf(css.fontFamily);
  return [mark];
}

function imageMark(el: SVGImageElement, m: Matrix, opacity: number): MarkDraft[] | null {
  const src = el.href.baseVal;
  if (!src.startsWith('data:image/') || opacity < 1) return src.startsWith('data:') ? null : [];
  const box = boxOf(m, el.x.baseVal.value, el.y.baseVal.value, el.width.baseVal.value, el.height.baseVal.value);
  if (!box) return null;
  const [x, y, w, h] = box.box;
  const t = new DOMMatrix()
    .translate(x + w / 2, y + h / 2)
    .rotate(box.angle)
    .translate(-w / 2, -h / 2);
  return [{ type: 'image', transform: [t.a, t.b, t.c, t.d, t.e, t.f], geometry: { w, h, src }, style: { ...DEFAULT_STYLE } }];
}

/** A picture of a part, as an image mark over `box`. */
async function picturePart(svg: string, [x, y, w, h]: [number, number, number, number]): Promise<MarkDraft | null> {
  if (!(w > 0 && h > 0)) return null;
  const longest = Math.min(EMBEDDED_PX, Math.max(64, Math.ceil(Math.max(w, h) * 2)));
  const picture = await embedPicture(new Blob([svg], { type: SVG_TYPE }), { longest });
  if (!picture) return null;
  return {
    type: 'image',
    transform: [1, 0, 0, 1, x, y],
    geometry: { w, h, src: picture.src, blob: picture.blob },
    style: { ...DEFAULT_STYLE },
  };
}

function draft(input: MarkInput): MarkDraft | null {
  const made = draftFromMark(input, { ...DEFAULT_STYLE } satisfies Style);
  return isFault(made) ? null : made;
}

/** A box placed on the page: its box before it is turned, the turn in degrees, and how much
 *  it was grown upright. */
export interface Placed {
  box: [number, number, number, number];
  angle: number;
  sy: number;
}

/**
 * The box `[x, y, w, h]` in a part's own units, placed on the page by `m`, as a mark's box
 * and turn; `null` where `m` slants it, which no box mark can draw.
 */
export function boxOf(m: Matrix, x: number, y: number, w: number, h: number): Placed | null {
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  if (!(sx > 0 && sy > 0) || !(w > 0 && h > 0)) return null;
  // Its axes must stay square to each other, and not be mirrored.
  if (Math.abs(m.a * m.c + m.b * m.d) > 1e-6 * sx * sy || m.a * m.d - m.b * m.c < 0) return null;
  const [cx, cy] = at(m, x + w / 2, y + h / 2);
  const bw = w * sx;
  const bh = h * sy;
  const angle = (Math.atan2(m.b, m.a) * 180) / Math.PI;
  return { box: [cx - bw / 2, cy - bh / 2, bw, bh], angle: Math.abs(angle) < 1e-9 ? 0 : angle, sy };
}

/** The upright box that covers `[x, y, w, h]` placed by `m`. */
function cover(m: Matrix, x: number, y: number, w: number, h: number): [number, number, number, number] {
  const pts = [at(m, x, y), at(m, x + w, y), at(m, x + w, y + h), at(m, x, y + h)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x0 = Math.floor(Math.min(...xs));
  const y0 = Math.floor(Math.min(...ys));
  return [x0, y0, Math.ceil(Math.max(...xs)) - x0, Math.ceil(Math.max(...ys)) - y0];
}

function at(m: Matrix, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

function pointsOf(el: SVGPolylineElement, m: Matrix): [number, number][] {
  const run = Array.from(el.points, (p) => at(m, p.x, p.y));
  if (el.localName === 'polygon' && run.length > 2) run.push(run[0]!);
  return run;
}

/**
 * A run of points as marks: a few straight pieces as that many lines, which draw exactly and
 * take a dash; anything curved as ink, followed closely, since ink is laid from a hand's dense
 * points and spreads thin between far ones.
 */
function runMarks(run: [number, number][], line: { color: string; size: number }, dashed: boolean): MarkDraft[] | null {
  if (run.length < 2) return [];
  const corners = straightened(run);
  if (corners.length - 1 <= MOST_PIECES) {
    const pieces: MarkDraft[] = [];
    for (let i = 1; i < corners.length; i++) {
      const piece = draft({ kind: 'arrow', from: corners[i - 1], to: corners[i], tail: 'none', head: 'none', mid: 'none', ...line });
      if (!piece) return null;
      if (dashed) piece.style.dash = 'dashed';
      pieces.push(piece);
    }
    return pieces;
  }
  const ink = draft({ kind: 'stroke', points: dense(run), ...line });
  if (!ink) return null;
  ink.style.ink = { smoothing: 0, taper: 0, pressure: 0 };
  return [ink];
}

/** `run` with points put in along every stretch longer than {@link STEP}. */
function dense(run: [number, number][]): [number, number][] {
  const out: [number, number][] = [run[0]!];
  for (let i = 1; i < run.length; i++) {
    const [ax, ay] = run[i - 1]!;
    const [bx, by] = run[i]!;
    const n = Math.ceil(Math.hypot(bx - ax, by - ay) / STEP);
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}

/**
 * The subpaths of path data drawn only in straight lines (`M`, `L`, `H`, `V`, `Z`, either
 * case), as their corners in the path's own units; `null` for one with a curve or an arc,
 * whose corners are not in its words.
 */
export function straightPath(d: string): [number, number][][] | null {
  const tokens = d.match(/[a-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  let [x, y, sx, sy] = [0, 0, 0, 0];
  let command = '';
  let i = 0;
  const number = (): number | null => {
    const t = tokens[i];
    if (t === undefined || /[a-z]/i.test(t)) return null;
    i += 1;
    return Number(t);
  };
  while (i < tokens.length) {
    if (/[a-z]/i.test(tokens[i]!)) command = tokens[i++]!;
    const rel = command === command.toLowerCase();
    switch (command.toUpperCase()) {
      case 'M':
      case 'L': {
        const nx = number();
        const ny = number();
        if (nx === null || ny === null) return null;
        [x, y] = rel ? [x + nx, y + ny] : [nx, ny];
        if (command.toUpperCase() === 'M') {
          if (run.length > 1) runs.push(run);
          run = [[x, y]];
          [sx, sy] = [x, y];
          // Pairs after a move are lines.
          command = rel ? 'l' : 'L';
        } else {
          run.push([x, y]);
        }
        break;
      }
      case 'H':
      case 'V': {
        const n = number();
        if (n === null) return null;
        if (command.toUpperCase() === 'H') x = rel ? x + n : n;
        else y = rel ? y + n : n;
        run.push([x, y]);
        break;
      }
      case 'Z':
        run.push([sx, sy]);
        [x, y] = [sx, sy];
        if (run.length > 1) runs.push(run);
        run = [[x, y]];
        command = '';
        break;
      default:
        return null;
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/** A path's subpaths as runs of points on the page: its corners where it is drawn in straight
 *  lines, else followed closely enough that a curve stays one, a jump along it where it lifted. */
function pathRuns(el: SVGPathElement, m: Matrix): [number, number][][] {
  const straight = straightPath(el.getAttribute('d') ?? '');
  if (straight) return straight.map((run) => run.map(([x, y]) => at(m, x, y)));
  const total = el.getTotalLength();
  if (!(total > 0)) return [];
  const scale = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
  const steps = Math.min(4000, Math.max(2, Math.ceil((total * scale) / STEP)));
  const step = total / steps;
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  let last: DOMPoint | null = null;
  for (let i = 0; i <= steps; i++) {
    const p = el.getPointAtLength(i * step);
    if (last && Math.hypot(p.x - last.x, p.y - last.y) > step * 1.5) {
      runs.push(run);
      run = [];
    }
    run.push(at(m, p.x, p.y));
    last = p;
  }
  runs.push(run);
  return runs;
}

/** A run with the points that sit on the line through their neighbours dropped: a straight
 *  stretch is two points, as one drawn would be. */
export function straightened(run: [number, number][]): [number, number][] {
  if (run.length < 3) return run;
  const out = [run[0]!];
  for (let i = 1; i < run.length - 1; i++) {
    const [ax, ay] = out.at(-1)!;
    const [bx, by] = run[i]!;
    const [cx, cy] = run[i + 1]!;
    const off = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / Math.max(Math.hypot(cx - ax, cy - ay), 1e-9);
    if (off > 0.05) out.push(run[i]!);
  }
  out.push(run.at(-1)!);
  return out;
}

/** A `<text>`'s words, a line for each `tspan` placed on a line of its own. */
function linesOf(el: SVGTextElement): string {
  const lines: string[] = [''];
  for (const node of el.childNodes) {
    if (
      node instanceof Element &&
      node.localName === 'tspan' &&
      (node.hasAttribute('y') || node.hasAttribute('dy')) &&
      lines.at(-1)!.trim() !== ''
    )
      lines.push('');
    lines[lines.length - 1] += node.textContent ?? '';
  }
  return lines.map((l) => l.replace(/\s+/g, ' ').trim()).join('\n');
}

/** The face a font family reads as. */
export function faceOf(family: string): TextFont {
  const f = family.toLowerCase();
  if (/mono|courier|consolas|menlo/.test(f)) return 'mono';
  if (/cursive|hand|comic|marker|patrick/.test(f)) return 'hand';
  return 'sans';
}

/**
 * A computed paint as `#rrggbbaa`, `opacity` folded in; `null` for none. The page computes
 * every colour to `rgb()`, `rgba()` or `color(srgb …)`.
 */
export function paintOf(paint: string, opacity: number): string | null {
  const m = paint.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/) ?? null;
  const srgb = m ? null : paint.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/);
  const parts = m ?? srgb;
  if (!parts) return null;
  const unit = srgb ? 255 : 1;
  const channel = (v: string) => Math.max(0, Math.min(255, Math.round(Number(v) * unit)));
  const own = parts[4] === undefined ? 1 : parts[4].endsWith('%') ? Number(parts[4].slice(0, -1)) / 100 : Number(parts[4]);
  const alpha = Math.max(0, Math.min(1, own * opacity));
  if (alpha === 0) return null;
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  const rgb = `#${hex(channel(parts[1]!))}${hex(channel(parts[2]!))}${hex(channel(parts[3]!))}`;
  return alpha >= 1 ? rgb : `${rgb}${hex(Math.round(alpha * 255))}`;
}

function num(value: string, otherwise: number): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : otherwise;
}

function declarations(css: CSSStyleDeclaration): string {
  return INHERITED.map((p) => `${p}:${css.getPropertyValue(p)};`).join('');
}

function attrEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Every definition and stylesheet in the file, for a picture of one part to draw with. */
function resources(root: SVGSVGElement): string {
  const kept = [...root.querySelectorAll('defs, style, linearGradient, radialGradient, pattern, filter, clipPath, mask, marker, symbol')];
  const top = kept.filter((el) => !kept.some((other) => other !== el && other.contains(el)));
  const serializer = new XMLSerializer();
  return top.map((el) => serializer.serializeToString(el)).join('');
}

/**
 * Take out of a file whatever would run or fetch once it is laid out on the page: scripts,
 * embedded pages, handlers, animation, and every link and stylesheet address pointing out of
 * the file. What is left can only draw.
 */
export function sanitize(doc: Document): void {
  for (const el of doc.querySelectorAll(
    'script, foreignObject, iframe, object, embed, animate, set, animateMotion, animateTransform, discard',
  ))
    el.remove();
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.localName.toLowerCase();
      if (name.startsWith('on')) el.removeAttributeNode(attr);
      else if (name === 'href' && !/^(#|data:)/i.test(attr.value.trim())) el.removeAttributeNode(attr);
      else if (name === 'style') attr.value = inert(attr.value);
    }
    if (el.localName === 'style') el.textContent = inert(el.textContent ?? '');
  }
}

/** CSS with nothing left to fetch: no `@import`, and no address but the file's own. */
export function inert(css: string): string {
  return css.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*(['"]?)(?!#|data:)[^)]*\1\s*\)/gi, 'none');
}
