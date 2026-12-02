// A made-up app screen the playground draws over: the picture a mosaic hides, a lens enlarges
// and a spotlight dims round, laid out here so the page also knows where its writing is.
import type { Backdrop, FrameRect, Point, SourcePixels, TextRun } from 'drawzee';

/** The screen's size in page units; the page is `LOGICAL_WIDTH` wide. */
export const SCREEN = { w: 1000, h: 620 };
/** Picture pixels per page unit: the screen is painted as a 2x capture would be. */
const DENSITY = 2;

interface Word {
  text: string;
  x0: number;
  x1: number;
}
interface Line {
  rect: FrameRect;
  text: string;
  words: Word[];
}
interface Paragraph {
  id: string;
  rect: FrameRect;
  lines: Line[];
}

const INK = '#1d2433';
const MUTED = '#6b7385';
const LINE = '#e6e8ee';
const ACCENT = '#2E7DEE';
const BODY = '15px system-ui, -apple-system, Segoe UI, sans-serif';

const COPY = [
  'Revenue grew in every region this quarter, led by the northern stores, where the new loyalty programme brought back lapsed customers. Margins held steady despite higher freight costs.',
  'Next quarter we expect slower growth as the holiday season ends. The team will focus on retention, on cutting delivery times and on the self-checkout pilot.',
];

function wrap(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, lineHeight: number): Line[] {
  const space = ctx.measureText(' ').width;
  const lines: Line[] = [];
  let words: Word[] = [];
  let cx = x;
  const flush = () => {
    if (words.length === 0) return;
    const top = y + lines.length * lineHeight;
    const last = words.at(-1)!;
    lines.push({ rect: { x, y: top, w: last.x1 - x, h: lineHeight }, text: words.map((w) => w.text).join(' '), words });
    words = [];
    cx = x;
  };
  for (const word of text.split(' ')) {
    const w = ctx.measureText(word).width;
    if (cx + w > x + width && words.length > 0) flush();
    words.push({ text: word, x0: cx, x1: cx + w });
    cx += w + space;
  }
  flush();
  return lines;
}

function paint(ctx: CanvasRenderingContext2D): Paragraph[] {
  const { w, h } = SCREEN;
  ctx.fillStyle = '#f3f4f8';
  ctx.fillRect(0, 0, w, h);

  // Title bar.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, 56);
  ctx.fillStyle = LINE;
  ctx.fillRect(0, 56, w, 1);
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.roundRect(24, 16, 24, 24, 6);
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.font = '600 17px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('Northwind Retail', 60, 29);
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillStyle = MUTED;
  for (const [i, tab] of ['Overview', 'Stores', 'Customers', 'Billing'].entries()) ctx.fillText(tab, 520 + i * 100, 29);
  ctx.fillStyle = '#f2b8a2';
  ctx.beginPath();
  ctx.arc(w - 40, 28, 15, 0, Math.PI * 2);
  ctx.fill();

  // The report card, with the writing a highlighter lands on.
  card(ctx, 24, 80, 560, 330);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  ctx.font = '700 24px system-ui, sans-serif';
  ctx.fillText('Quarterly report', 48, 126);
  ctx.font = '13px system-ui, sans-serif';
  ctx.fillStyle = MUTED;
  ctx.fillText('Q3 · prepared for the board', 48, 148);
  ctx.font = BODY;
  const paragraphs: Paragraph[] = [];
  let top = 172;
  for (const [i, text] of COPY.entries()) {
    const lines = wrap(ctx, text, 48, top, 510, 24);
    ctx.fillStyle = INK;
    ctx.textBaseline = 'middle';
    for (const line of lines) for (const word of line.words) ctx.fillText(word.text, word.x0, line.rect.y + line.rect.h / 2);
    const bottom = lines.at(-1)!.rect;
    paragraphs.push({ id: `p${i}`, rect: { x: 48, y: top, w: 510, h: bottom.y + bottom.h - top }, lines });
    top = bottom.y + bottom.h + 16;
  }

  // The chart, with fine print worth a lens.
  card(ctx, 604, 80, 372, 330);
  ctx.fillStyle = INK;
  ctx.font = '600 16px system-ui, sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Revenue by month', 628, 116);
  const bars = [42, 55, 48, 66, 72, 61, 84, 90, 78];
  for (const [i, v] of bars.entries()) {
    const x = 632 + i * 37;
    const bh = v * 2.4;
    ctx.fillStyle = i === bars.length - 2 ? ACCENT : '#b9cdf3';
    ctx.beginPath();
    ctx.roundRect(x, 370 - bh, 24, bh, 4);
    ctx.fill();
    ctx.fillStyle = MUTED;
    ctx.font = '7px system-ui, sans-serif';
    ctx.fillText(`${v}k`, x + 4, 364 - bh);
  }
  ctx.fillStyle = LINE;
  ctx.fillRect(628, 371, 324, 1);
  ctx.fillStyle = MUTED;
  ctx.font = '6px system-ui, sans-serif';
  ctx.fillText('Figures unaudited. Excludes the two stores that opened in September.', 628, 390);

  // Billing details: what a mosaic is for.
  card(ctx, 24, 430, 952, 166);
  ctx.fillStyle = INK;
  ctx.font = '600 16px system-ui, sans-serif';
  ctx.fillText('Billing contact', 48, 466);
  const rows: [string, string][] = [
    ['Name', 'Ada Thornbury'],
    ['Email', 'ada.thornbury@example.com'],
    ['Card', '4929 1204 5521 9012   exp 08/29'],
    ['Phone', '+1 (555) 014 2283'],
  ];
  for (const [i, [label, value]] of rows.entries()) {
    const y = 500 + i * 26;
    ctx.font = '14px system-ui, sans-serif';
    ctx.fillStyle = MUTED;
    ctx.fillText(label, 48, y);
    ctx.fillStyle = INK;
    ctx.font = '15px ui-monospace, Menlo, monospace';
    ctx.fillText(value, 140, y);
  }
  ctx.fillStyle = '#e8f6ee';
  ctx.beginPath();
  ctx.roundRect(800, 480, 150, 36, 18);
  ctx.fill();
  ctx.fillStyle = '#1b8a4c';
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillText('Paid in full', 836, 503);
  return paragraphs;
}

function card(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 12);
  ctx.fill();
  ctx.stroke();
}

/** The screen painted once, at capture density, and where its writing is. */
export class Screen implements Backdrop {
  readonly canvas: HTMLCanvasElement;
  private readonly paragraphs: Paragraph[];

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = SCREEN.w * DENSITY;
    this.canvas.height = SCREEN.h * DENSITY;
    const ctx = this.canvas.getContext('2d')!;
    ctx.scale(DENSITY, DENSITY);
    this.paragraphs = paint(ctx);
  }

  /**
   * The pixels behind a mosaic or a lens: the picture, where the surface's default viewport
   * puts the page, its width across the canvas from the top-left corner. The context is in
   * the container's px at the backing store's scale.
   */
  paint(ctx: CanvasRenderingContext2D): boolean {
    const width = ctx.canvas.width / ctx.getTransform().a;
    ctx.drawImage(this.canvas, 0, 0, width, (width * SCREEN.h) / SCREEN.w);
    return true;
  }

  /** What a ruler over the picture measures in: its own pixels. */
  sourcePixels(): SourcePixels {
    return { perUnit: DENSITY, scale: DENSITY };
  }

  /** The writing under the Highlighter: the line under `from`, and the words up to `to`. */
  readTextRun(from: Point, to: Point): TextRun | null {
    for (const para of this.paragraphs) {
      const index = para.lines.findIndex((l) => inside(l.rect, from));
      const line = para.lines[index];
      if (line === undefined) continue;
      const run = {
        axis: 'x' as const,
        line: true,
        owner: para.id,
        ownerRect: para.rect,
        lines: para.lines.map((l) => l.rect),
        lineIndex: index,
      };
      if (from.x === to.x && from.y === to.y) return { ...run, rect: line.rect, text: line.text };
      const lo = Math.min(from.x, to.x);
      const hi = Math.max(from.x, to.x);
      const words = line.words.filter((w) => w.x1 > lo && w.x0 < hi);
      if (words.length === 0) return { ...run, rect: line.rect, text: null };
      const x0 = Math.min(...words.map((w) => w.x0));
      const x1 = Math.max(...words.map((w) => w.x1));
      return { ...run, rect: { x: x0, y: line.rect.y, w: x1 - x0, h: line.rect.h }, text: words.map((w) => w.text).join(' ') };
    }
    return null;
  }
}

function inside(r: FrameRect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}
