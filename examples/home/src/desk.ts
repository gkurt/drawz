// A made-up desktop the screen demo draws over: a blank canvas in front, a few quiet windows
// round it, painted into one picture the user drags by their title bars, raises and closes. The picture is the drawing's backdrop, so
// a mosaic follows a window as it moves; the page also knows where every window, button and
// line of writing is, for the attachment ladder and the Highlighter.
import { type AttachRung, type Controller, type FrameRect, type Point, type SourcePixels, targetFramePose, type TextRun } from 'drawzee';
import { mediaBackdrop } from 'drawzee/backdrop';

/** The desk's size in page units; the page is `LOGICAL_WIDTH` wide. */
export const DESK = { w: 1000, h: 620 };
/** Picture pixels per page unit: the desk is painted as a 2x capture would be. */
const DENSITY = 2;
/** A window's title bar, which it is dragged by. */
const TITLE = 30;

const INK = '#3a3f4a';
const MUTED = '#8a8f99';
const LINE = '#e6e7ea';
const ACCENT = '#8f9bb0';
const BODY = '12px system-ui, -apple-system, Segoe UI, sans-serif';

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
/** A block of writing, in its window's body. */
interface Paragraph {
  id: string;
  rect: FrameRect;
  lines: Line[];
}

interface Win {
  id: string;
  name: string;
  rect: FrameRect;
  open: boolean;
  /** Painted in colour, where the eye should go; the rest stay grey. */
  lead?: boolean;
  /** A control in its body, relative to the body: a rung below the window's own. */
  button?: { name: string; rect: FrameRect };
  /** Paints the body at its origin, `w` by `h`, and says where its writing is. */
  body: (ctx: CanvasRenderingContext2D, w: number, h: number) => Paragraph[];
}

const COPY = ['Revenue grew in every region this quarter, led by the northern stores. Margins held steady despite higher freight costs.'];

function wrap(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, lineHeight: number): Line[] {
  const space = ctx.measureText(' ').width;
  const lines: Line[] = [];
  let words: Word[] = [];
  let cx = x;
  const flush = () => {
    const last = words.at(-1);
    if (!last) return;
    const top = y + lines.length * lineHeight;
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

/** The report, with the writing a Highlighter lands on. */
function report(ctx: CanvasRenderingContext2D, w: number): Paragraph[] {
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  ctx.font = '600 15px system-ui, sans-serif';
  ctx.fillText('Quarterly report', 18, 30);
  ctx.font = BODY;
  const paragraphs: Paragraph[] = [];
  let top = 44;
  for (const [i, text] of COPY.entries()) {
    const lines = wrap(ctx, text, 18, top, w - 36, 19);
    ctx.fillStyle = INK;
    ctx.textBaseline = 'middle';
    for (const line of lines) for (const word of line.words) ctx.fillText(word.text, word.x0, line.rect.y + line.rect.h / 2);
    const bottom = lines.at(-1)?.rect ?? { y: top, h: 0 };
    paragraphs.push({ id: `p${i}`, rect: { x: 18, y: top, w: w - 36, h: bottom.y + bottom.h - top }, lines });
    top = bottom.y + bottom.h + 14;
  }
  return paragraphs;
}

/** The chart, with fine print worth a lens. */
function revenue(ctx: CanvasRenderingContext2D): Paragraph[] {
  ctx.fillStyle = INK;
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Revenue', 16, 26);
  const bars = [42, 55, 66, 84, 78];
  for (const [i, v] of bars.entries()) {
    const x = 20 + i * 32;
    const bh = v * 1.1;
    ctx.fillStyle = i === bars.length - 2 ? ACCENT : '#d3d7df';
    ctx.beginPath();
    ctx.roundRect(x, 132 - bh, 20, bh, 3);
    ctx.fill();
    ctx.fillStyle = MUTED;
    ctx.font = '6px system-ui, sans-serif';
    ctx.fillText(`${v}k`, x + 3, 127 - bh);
  }
  ctx.fillStyle = LINE;
  ctx.fillRect(16, 133, 168, 1);
  ctx.fillStyle = MUTED;
  ctx.font = '5px system-ui, sans-serif';
  ctx.fillText('Figures unaudited.', 16, 144);
  return [];
}

const BILLING_BUTTON: FrameRect = { x: 146, y: 66, w: 80, h: 26 };

/** An empty sheet with a faint grid: the place to draw. */
function sheet(ctx: CanvasRenderingContext2D, w: number, h: number): Paragraph[] {
  ctx.fillStyle = '#d9dbe0';
  for (let y = 20; y < h; y += 20) for (let x = 20; x < w; x += 20) ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
  return [];
}

/** Billing details: what a mosaic is for. */
function billing(ctx: CanvasRenderingContext2D): Paragraph[] {
  ctx.textBaseline = 'alphabetic';
  const rows: [string, string][] = [
    ['Email', 'ada@example.com'],
    ['Card', '4929 1204 5521 9012'],
  ];
  for (const [i, [label, value]] of rows.entries()) {
    const y = 28 + i * 22;
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = MUTED;
    ctx.fillText(label, 16, y);
    ctx.fillStyle = INK;
    ctx.font = '11px ui-monospace, Menlo, monospace';
    ctx.fillText(value, 60, y);
  }
  const b = BILLING_BUTTON;
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.roundRect(b.x, b.y, b.w, b.h, 7);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Pay now', b.x + b.w / 2, b.y + 17);
  ctx.textAlign = 'start';
  return [];
}

/** The desk and its windows, drawn into one picture the drawing lies over. */
export class Desk {
  readonly canvas: HTMLCanvasElement;
  /** The picture, for a mosaic or a lens to read: it fills the drawing, as the stage keeps the desk's proportions. */
  readonly backdrop;
  private wins: Win[] = [
    { id: 'report', name: 'Report', rect: { x: 30, y: 262, w: 220, h: 170 }, open: true, body: report },
    { id: 'revenue', name: 'Revenue', rect: { x: 770, y: 110, w: 200, h: 180 }, open: true, body: revenue },
    {
      id: 'billing',
      name: 'Billing',
      rect: { x: 30, y: 96, w: 236, h: 128 },
      open: true,
      button: { name: 'Pay now', rect: BILLING_BUTTON },
      body: billing,
    },
    { id: 'canvas', name: 'Canvas', rect: { x: 290, y: 80, w: 450, h: 370 }, open: true, lead: true, body: sheet },
  ];
  /** Each window's writing, in its body, from when it was painted. */
  private writing = new Map<string, Paragraph[]>();
  private readonly listeners = new Set<() => void>();
  /** The window being dragged by its title bar, and where the pointer last was. */
  private held: { id: string; last: Point } | null = null;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = DESK.w * DENSITY;
    this.canvas.height = DESK.h * DENSITY;
    this.backdrop = mediaBackdrop(this.canvas);
    this.draw();
  }

  windows = () => this.wins;

  /** Hear every change to the desk: a window moved, raised, opened or closed. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Tell a drawing where every window or button its ink hangs off is now, and which are gone. */
  follow(controller: Controller): void {
    const poses = [];
    const gone = [];
    for (const { frameId, target } of controller.boundTargets()) {
      const rect = this.rectOf(target.id);
      const frame = controller.scene.getFrame(frameId);
      if (!frame) continue;
      if (rect) poses.push({ frameId, pose: targetFramePose(frame.size, rect) });
      else gone.push(frameId);
    }
    controller.previewFramePoses(poses);
    controller.previewFrameOrphans(gone);
  }

  /** What a ruler over the picture measures in: its own pixels. */
  sourcePixels(): SourcePixels {
    return { perUnit: DENSITY, scale: DENSITY };
  }

  /** The window or control a target id names, where it is now; `null` for one that is gone. */
  rectOf(id: string): FrameRect | null {
    const [winId, part] = id.split('#');
    const win = this.wins.find((w) => w.id === winId);
    if (!win?.open) return null;
    if (!part) return win.rect;
    if (!win.button) return null;
    const b = win.button.rect;
    return { x: win.rect.x + b.x, y: win.rect.y + TITLE + b.y, w: b.w, h: b.h };
  }

  /** The topmost open window under a point. */
  at(p: Point): Win | null {
    return this.wins.findLast((w) => w.open && inside(w.rect, p)) ?? null;
  }

  /** What a stroke here could belong to, outermost first: the desk, the window, the control. */
  ladderAt(p: Point): AttachRung[] {
    const rungs: AttachRung[] = [{ target: null, kind: 'screen', name: 'Desk', rect: { x: 0, y: 0, ...DESK } }];
    const win = this.at(p);
    if (!win) return rungs;
    rungs.push({ target: { kind: 'window', id: win.id }, kind: 'window', name: win.name, rect: win.rect });
    const button = this.rectOf(`${win.id}#button`);
    if (!button || !win.button || !inside(button, p)) return rungs;
    rungs.push({
      target: { kind: 'element', id: `${win.id}#button` },
      kind: 'element',
      role: 'AXButton',
      name: win.button.name,
      rect: button,
    });
    return rungs;
  }

  /** The writing under the Highlighter: the line under `from`, and the words up to `to`. */
  readTextRun(from: Point, to: Point): TextRun | null {
    const win = this.at(from);
    if (!win) return null;
    const dx = win.rect.x;
    const dy = win.rect.y + TITLE;
    const moved = (r: FrameRect): FrameRect => ({ x: r.x + dx, y: r.y + dy, w: r.w, h: r.h });
    for (const para of this.writing.get(win.id) ?? []) {
      const lines = para.lines.map((l) => moved(l.rect));
      const index = lines.findIndex((r) => inside(r, from));
      const line = para.lines[index];
      const rect = lines[index];
      if (line === undefined || rect === undefined) continue;
      const run = { axis: 'x' as const, line: true, owner: `${win.id}/${para.id}`, ownerRect: moved(para.rect), lines, lineIndex: index };
      if (from.x === to.x && from.y === to.y) return { ...run, rect, text: line.text };
      const lo = Math.min(from.x, to.x) - dx;
      const hi = Math.max(from.x, to.x) - dx;
      const words = line.words.filter((w) => w.x1 > lo && w.x0 < hi);
      if (words.length === 0) return { ...run, rect, text: null };
      const x0 = Math.min(...words.map((w) => w.x0)) + dx;
      const x1 = Math.max(...words.map((w) => w.x1)) + dx;
      return { ...run, rect: { x: x0, y: rect.y, w: x1 - x0, h: rect.h }, text: words.map((w) => w.text).join(' ') };
    }
    return null;
  }

  /** Take hold of the window whose title bar is under `at`, answering whether there was one.
   *  A press anywhere on a window raises it. */
  grab(at: Point): boolean {
    const win = this.at(at);
    if (!win) return false;
    if (this.wins.at(-1) !== win) this.update(() => [...this.wins.filter((w) => w !== win), win]);
    if (at.y - win.rect.y >= TITLE) return false;
    this.held = { id: win.id, last: at };
    return true;
  }

  /** Move the window in hand with the pointer, answering whether one is in hand. */
  dragTo(at: Point): boolean {
    const held = this.held;
    if (!held) return false;
    const dx = at.x - held.last.x;
    const dy = at.y - held.last.y;
    held.last = at;
    this.update((wins) => wins.map((w) => (w.id === held.id ? { ...w, rect: { ...w.rect, x: w.rect.x + dx, y: w.rect.y + dy } } : w)));
    return true;
  }

  /** Let go of the window in hand, answering whether one was. */
  release(): boolean {
    const had = this.held !== null;
    this.held = null;
    return had;
  }

  toggle(id: string): void {
    this.update((wins) => wins.map((w) => (w.id === id ? { ...w, open: !w.open } : w)));
  }

  private update(change: (wins: Win[]) => Win[]): void {
    this.wins = change(this.wins);
    this.draw();
    this.backdrop.changed();
    for (const listener of this.listeners) listener();
  }

  private draw(): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(DENSITY, 0, 0, DENSITY, 0, 0);
    const wallpaper = ctx.createLinearGradient(0, 0, DESK.w, DESK.h);
    wallpaper.addColorStop(0, '#9aa1ad');
    wallpaper.addColorStop(1, '#a29daa');
    ctx.fillStyle = wallpaper;
    ctx.fillRect(0, 0, DESK.w, DESK.h);
    for (const win of this.wins) if (win.open) this.window(ctx, win);
  }

  private window(ctx: CanvasRenderingContext2D, win: Win): void {
    const { x, y, w, h } = win.rect;
    ctx.save();
    ctx.shadowColor = `rgba(0, 0, 0, ${win.lead ? 0.3 : 0.12})`;
    ctx.shadowBlur = win.lead ? 24 : 10;
    ctx.shadowOffsetY = win.lead ? 8 : 3;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.clip();
    ctx.fillStyle = '#f3f4f8';
    ctx.fillRect(x, y, w, TITLE);
    ctx.fillStyle = LINE;
    ctx.fillRect(x, y + TITLE, w, 1);
    const lights = win.lead ? ['#ff5f57', '#febc2e', '#28c840'] : ['#d5d7dc', '#d5d7dc', '#d5d7dc'];
    for (const [i, light] of lights.entries()) {
      ctx.fillStyle = light;
      ctx.beginPath();
      ctx.arc(x + 16 + i * 18, y + TITLE / 2, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = win.lead ? '#1d2433' : MUTED;
    ctx.font = `600 ${win.lead ? 13 : 11}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(win.name, x + w / 2, y + TITLE / 2);
    ctx.textAlign = 'start';
    ctx.translate(x, y + TITLE);
    this.writing.set(win.id, win.body(ctx, w, h - TITLE));
    ctx.restore();
  }
}

function inside(r: FrameRect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}
