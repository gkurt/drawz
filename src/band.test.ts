import { describe, it } from 'bun:test';
// The Highlighter over writing: what the gesture makes when a surface can say where a
// line of text is. The geometry itself is `model/highlight.test.ts`.
import assert from 'node:assert/strict';
import { type AttachRung, Controller, type ControllerHooks } from './controller.ts';
import { bandPad, type TextRun } from './model/highlight.ts';
import type { BoxGeometry, HighlightGeometry, Point, Shape } from './model/shapes.ts';
import { isRedaction, markedText } from './model/shapes.ts';
import type { Provisional } from './sync/ops.ts';

/** Two lines of one paragraph, 20 units tall, 26 apart, running x=100..400. A reader hands
 *  over every line of the writing it found, which is what a sweep changes line over. */
const PARAGRAPH = [
  { x: 100, y: 100, w: 300, h: 20 },
  { x: 100, y: 126, w: 300, h: 20 },
];
/** The element the two lines are in, as the reader measured it live. */
const PARA_BOX = { x: 100, y: 100, w: 300, h: 46 };
const FIRST: TextRun = {
  rect: PARAGRAPH[0]!,
  axis: 'x',
  line: true,
  owner: 'p1',
  ownerRect: PARA_BOX,
  lines: PARAGRAPH,
  lineIndex: 0,
};
const SECOND: TextRun = {
  rect: PARAGRAPH[1]!,
  axis: 'x',
  line: true,
  owner: 'p1',
  ownerRect: PARA_BOX,
  lines: PARAGRAPH,
  lineIndex: 1,
};
/** A line of a different control, below both, and no line of the paragraph. */
const ELSEWHERE: TextRun = {
  rect: { x: 100, y: 200, w: 300, h: 20 },
  axis: 'x',
  line: true,
  owner: 'p2',
  lines: [{ x: 100, y: 200, w: 300, h: 20 }],
  lineIndex: 0,
};

/** How far a default-brush band reaches past its line, per side. */
const PAD = bandPad(Math.max(4 * 4, 18), 20);

/** Which line, if any, is under a point. The stand-in for a surface's reader. */
function pageOfText(from: Point): TextRun | null {
  for (const run of [FIRST, SECOND, ELSEWHERE]) {
    const { y, h } = run.rect;
    if (from.y >= y && from.y <= y + h) return run;
  }
  return null;
}

/** A controller whose surface reads writing, and the asks it answered. */
function reading(read: (from: Point, to: Point) => TextRun | null = pageOfText, hooks: Partial<ControllerHooks> = {}) {
  const asked: [Point, Point][] = [];
  const frames: Provisional[] = [];
  const c = new Controller({
    author: 'a',
    emitOps: () => {},
    onChange: () => {},
    emitProvisional: (p) => frames.push(p),
    readTextRun: async (from, to) => {
      asked.push([from, to]);
      const run = read(from, to);
      // A span ask carries the words; a point ask only places the line.
      if (!run || (from.x === to.x && from.y === to.y)) return run;
      return { ...run, text: 'the quick brown fox' };
    },
    ...hooks,
  });
  c.setTool('highlighter');
  return { c, asked, frames };
}

/** Let every settled promise run: the reads answer on the microtask queue. */
const settle = () => new Promise<void>((done) => setTimeout(done, 0));

/** Drag from `a` to `b` with a sample every `step` units, settling after each. */
async function sweep(c: Controller, a: Point, b: Point, step = 25): Promise<void> {
  c.pointerDown(a);
  await settle();
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
  for (let i = 1; i <= steps; i++) {
    c.pointerMove({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps });
    await settle();
  }
  c.pointerUp(b);
  await settle();
}

const bands = (c: Controller): Shape[] => c.scene.shapes().filter((s) => s.type === 'highlight');
const boxOf = (s: Shape) => {
  const g = s.geometry as BoxGeometry;
  return { x: s.transform[4], y: s.transform[5], w: g.w, h: g.h };
};

describe('the Highlighter over writing', () => {
  it('lays a band on the line, however crooked the hand', async () => {
    const { c } = reading();
    // Drifting three units down across the sweep, and starting above the line's middle.
    await sweep(c, { x: 150, y: 106 }, { x: 320, y: 116 });
    const [band, ...rest] = bands(c);
    assert.equal(rest.length, 0);
    assert(band, 'a highlight over writing is a band');
    // The line's own thickness plus the marker's overshoot, and none of the hand's wobble.
    assert.deepEqual(boxOf(band), { x: 150, y: 100 - PAD, w: 170, h: 20 + PAD * 2 });
  });

  it('does not reach past the end of the line', async () => {
    const { c } = reading();
    await sweep(c, { x: 150, y: 110 }, { x: 900, y: 110 });
    const box = boxOf(bands(c)[0]!);
    assert.equal(box.x, 150);
    assert.equal(box.w, 250);
  });

  it('lays one band on a row the reader handed over twice', async () => {
    // What a real reader does when a line is laid out in pieces: the paragraph's first row
    // arrives whole and again as its tail. Two bands on one row is a see-through marker
    // drawn twice, which the user sees as an opaque one — and they see it while the
    // sweep is in hand, so the count that matters is what the frame paints, not what the
    // lift commits (bands that grew into each other are merged on the way down).
    const doubled: TextRun = {
      ...FIRST,
      lines: [PARAGRAPH[0]!, { x: 260, y: 100, w: 140, h: 20 }, PARAGRAPH[1]!],
      lineIndex: 0,
    };
    const { c, frames } = reading(() => doubled);
    c.pointerDown({ x: 150, y: 110 });
    await settle();
    // Onto the second line: the first is now a whole line the sweep laid behind it.
    c.pointerMove({ x: 300, y: 136 });
    await settle();
    const laid = [...c.shapesForRender(), c.liveLayer().draft].filter((s): s is Shape => !!s && s.type === 'highlight');
    assert.equal(laid.length, 2, 'one band per row, whatever the reader said');
    // And no peer is shown the extra either.
    const shown = new Set(frames.filter((f) => 'shape' in f && !f.done).map((f) => ('shape' in f ? f.shape.id : '')));
    assert.equal(shown.size, 2);
    c.pointerUp({ x: 300, y: 136 });
    await settle();
    assert.deepEqual(
      bands(c).map((b) => boxOf(b).y),
      [100 - PAD, 126 - PAD],
    );
  });

  it('records what it covered', async () => {
    const { c } = reading();
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    assert.equal(markedText(bands(c)[0]!), 'the quick brown fox');
  });

  it('finishes the line before it wraps to the next', async () => {
    const { c } = reading();
    // One sweep: along the first line, down onto the second, back along that.
    c.pointerDown({ x: 150, y: 110 });
    await settle();
    for (const pt of [
      { x: 250, y: 110 },
      { x: 300, y: 136 },
      { x: 200, y: 136 },
    ]) {
      c.pointerMove(pt);
      await settle();
    }
    c.pointerUp({ x: 200, y: 136 });
    await settle();
    const made = bands(c).sort((a, b) => a.transform[5] - b.transform[5]);
    assert.equal(made.length, 2, 'one band per line');
    // The first runs from where the pen went down out to the end of its line, the way
    // selecting text does — not to where the pen happened to leave it.
    assert.deepEqual(boxOf(made[0]!), { x: 150, y: 100 - PAD, w: 250, h: 20 + PAD * 2 });
    // The second starts at the beginning of its line.
    assert.equal(boxOf(made[1]!).x, 100);
    assert.equal(boxOf(made[1]!).y, 126 - PAD);
  });

  it("does not carry on into another element's writing", async () => {
    const { c } = reading();
    // Down the first line and on into a different control below.
    c.pointerDown({ x: 150, y: 110 });
    await settle();
    for (const pt of [
      { x: 250, y: 110 },
      { x: 250, y: 210 },
      { x: 350, y: 210 },
    ]) {
      c.pointerMove(pt);
      await settle();
    }
    c.pointerUp({ x: 350, y: 210 });
    await settle();
    const made = bands(c);
    assert.equal(made.length, 1, 'the sweep left the writing; it did not change line');
    assert.equal(boxOf(made[0]!).y, 100 - PAD);
  });

  it('does not start a band where the reader finds no line', async () => {
    // A surface that can place a box of text but not its lines. A band there would cover
    // words nobody measured.
    const { c } = reading(() => ({
      rect: { x: 100, y: 100, w: 300, h: 200 },
      axis: 'x',
      line: false,
      owner: 'p1',
    }));
    await sweep(c, { x: 150, y: 150 }, { x: 320, y: 160 });
    assert.equal(bands(c).length, 0);
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it("stays one band while the hand wanders over the line's edges", async () => {
    // Every sample within half a line-height of the box: tracing, not a line change.
    const { c } = reading(() => FIRST);
    c.pointerDown({ x: 150, y: 110 });
    await settle();
    for (const pt of [
      { x: 200, y: 94 },
      { x: 250, y: 126 },
      { x: 300, y: 96 },
    ]) {
      c.pointerMove(pt);
      await settle();
    }
    c.pointerUp({ x: 300, y: 96 });
    await settle();
    assert.equal(bands(c).length, 1);
  });

  it('is ordinary ink where there is no writing', async () => {
    const { c } = reading(() => null);
    await sweep(c, { x: 150, y: 400 }, { x: 320, y: 410 });
    assert.equal(bands(c).length, 0);
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it('is ordinary ink on a surface that cannot read', async () => {
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
    c.setTool('highlighter');
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it('leaves a gesture already over as the ink it became', async () => {
    // A reader slower than the stroke: the answer lands after the lift, and correcting a
    // committed mark into a band would move something the user finished making.
    let answer!: (run: TextRun | null) => void;
    const c = new Controller({
      author: 'a',
      emitOps: () => {},
      onChange: () => {},
      readTextRun: () => new Promise((resolve) => (answer = resolve)),
    });
    c.setTool('highlighter');
    c.pointerDown({ x: 150, y: 110 });
    c.pointerMove({ x: 250, y: 110 });
    c.pointerUp({ x: 320, y: 110 });
    answer(FIRST);
    await settle();
    assert.equal(bands(c).length, 0);
    assert.equal(c.scene.shapes()[0]!.type, 'stroke');
  });

  it('withdraws the trail it previewed before the band arrived', async () => {
    const { c, frames } = reading();
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    // The stroke and the band share an id, so the peer's committed put supersedes either.
    const id = bands(c)[0]!.id;
    const retracted = frames.some((f) => f.kind !== 'shape' && f.id === id && f.done === true);
    assert(retracted, 'the freehand preview is retracted when the band takes over');
    assert(
      frames.some((f) => f.kind === 'shape' && f.shape.type === 'highlight'),
      'the band is previewed as a shape',
    );
  });

  it('a tap on a word leaves nothing', async () => {
    const { c } = reading();
    c.pointerDown({ x: 150, y: 110 });
    await settle();
    c.pointerMove({ x: 152, y: 110 });
    await settle();
    c.pointerUp({ x: 152, y: 110 });
    await settle();
    assert.equal(c.scene.shapes().length, 0);
  });

  it('belongs to the writing it was measured against', async () => {
    // Guessing is off, so the tool's default rung is the picture — but a band's ends came
    // from the element's own text, and left on the screen it would sit over whatever
    // scrolls into its place.
    const rungs: AttachRung[] = [
      { target: null, kind: 'screen', name: 'Screen', rect: { x: 0, y: 0, w: 1000, h: 600 } },
      {
        target: { kind: 'window', id: 'window:1' },
        kind: 'window',
        name: 'Reader',
        rect: { x: 50, y: 50, w: 500, h: 400 },
      },
      {
        target: { kind: 'element', id: 'window:1#2/0' },
        kind: 'element',
        name: 'StaticText',
        rect: { x: 100, y: 100, w: 300, h: 20 },
      },
    ];
    const { c } = reading(pageOfText);
    c.setAttachAuto(false);
    c.setAttachLadder(rungs, { x: 150, y: 110 });
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    const band = bands(c)[0]!;
    assert(band.parentId, 'a band attaches to the element whose writing it covers');
  });

  it('gives the wheel no say: a band belongs to the writing it was laid on', async () => {
    const rungs: AttachRung[] = [
      { target: null, kind: 'screen', name: 'Screen', rect: { x: 0, y: 0, w: 1000, h: 600 } },
      {
        target: { kind: 'window', id: 'window:1' },
        kind: 'window',
        name: 'Reader',
        rect: { x: 50, y: 50, w: 500, h: 400 },
      },
      {
        target: { kind: 'element', id: 'window:1#2/0' },
        kind: 'element',
        name: 'StaticText',
        rect: { x: 100, y: 100, w: 300, h: 20 },
      },
    ];
    const { c } = reading(pageOfText);
    c.setAttachLadder(rungs, { x: 150, y: 110 });
    // Rolled out towards the window, which the Highlighter does not answer to.
    c.stepAttachRung(-1);
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    const band = bands(c)[0]!;
    const frame = band.parentId ? c.scene.getFrame(band.parentId) : null;
    assert.equal(frame?.target?.id, 'window:1#2/0', 'still the paragraph the reader named');
  });

  it('the Eraser shortens a band rather than leaving it whole', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 380, y: 110 });
    assert.equal(bands(c).length, 1);
    c.setTool('eraser');
    c.setStyle({ size: 8 });
    c.pointerDown({ x: 250, y: 110 });
    c.pointerMove({ x: 250, y: 112 });
    c.pointerUp({ x: 250, y: 112 });
    const left = bands(c);
    assert.equal(left.length, 2, 'erasing the middle of a highlight leaves its two ends');
    // Neither piece may still claim the whole sentence.
    assert.deepEqual(
      left.map((s) => (s.geometry as HighlightGeometry).marked),
      [undefined, undefined],
    );
  });
});

/** A screen, a window, and the element the paragraph is in. */
const READER_RUNGS: AttachRung[] = [
  { target: null, kind: 'screen', name: 'Screen', rect: { x: 0, y: 0, w: 1000, h: 600 } },
  {
    target: { kind: 'window', id: 'window:1' },
    kind: 'window',
    name: 'Reader',
    rect: { x: 50, y: 50, w: 500, h: 400 },
  },
  {
    target: { kind: 'element', id: 'window:1#2/0' },
    kind: 'element',
    name: 'StaticText',
    rect: PARA_BOX,
  },
];

describe('what the Highlighter is over before it draws', () => {
  it('guesses the element whose writing a band would be laid on, guessing off', async () => {
    // A band is laid on an element's words and belongs to that element, so the tool picks
    // that rung even where the user has asked for nothing to be guessed — and the
    // ladder's own border is then round the paragraph.
    const { c } = reading();
    c.setAttachAuto(false);
    c.setAttachLadder(READER_RUNGS, { x: 150, y: 110 }, { by: 'pen' });
    await settle();
    const state = c.attachState()!;
    assert.equal(state.shown, true, 'the outline is up');
    assert.equal(state.rungs[state.index]?.name, 'StaticText');
  });

  it('names the paragraph even where a chip sits deeper under the pointer', async () => {
    // A file-link chip in the middle of a paragraph earns a rung of its own: it is a
    // control. The writing still names its block, and a band over the chip takes the
    // paragraph, so the outline must not jump to the chip on the way past it.
    const chip: AttachRung = {
      target: { kind: 'element', id: 'window:1#2/0/1' },
      kind: 'element',
      name: 'desk_grab.rs:118',
      rect: { x: 200, y: 101, w: 80, h: 18 },
    };
    const { c } = reading();
    c.setAttachAuto(false);
    c.setAttachLadder([...READER_RUNGS, chip], { x: 240, y: 110 }, { by: 'pen' });
    await settle();
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]?.name, 'StaticText', 'the block, not the chip');
  });

  it('says it with the border alone and names no rung', async () => {
    // A hovering pen is otherwise shown the panel, since it has no wheel and the panel is
    // its only way to choose. Over writing there is nothing to choose: the band goes on the
    // paragraph whatever the ladder says, so the border says it and the panel stays down.
    const { c } = reading();
    c.setAttachLadder(READER_RUNGS, { x: 150, y: 110 }, { by: 'pen' });
    await settle();
    assert.equal(c.attachState()!.shown, true, 'the border is up');
    assert.equal(c.attachState()!.panel, false, 'and nothing names a rung');
    // And the wheel cannot bring it up: there is no rung for the user to work for.
    c.stepAttachRung(-1);
    assert.equal(c.attachState()!.panel, false);
  });

  it('lets go of the element once the pointer is off the writing', async () => {
    const { c } = reading();
    c.setAttachAuto(false);
    c.setAttachLadder(READER_RUNGS, { x: 150, y: 110 }, { by: 'pen' });
    await settle();
    assert.equal(c.attachState()!.rungs[c.attachState()!.index]?.kind, 'element');
    c.setAttachLadder(READER_RUNGS, { x: 150, y: 400 }, { by: 'pen' });
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]?.kind, 'screen', 'back to what guessing-off means');
  });

  it("is not the Pen's business", async () => {
    const { c } = reading();
    c.setTool('pen');
    c.setAttachAuto(false);
    c.setAttachLadder(READER_RUNGS, { x: 150, y: 110 }, { by: 'pen' });
    await settle();
    const state = c.attachState()!;
    assert.equal(state.rungs[state.index]?.kind, 'screen');
  });

  it('a press on what was offered bands with no round trip', async () => {
    const { c, asked } = reading();
    c.setAttachLadder(READER_RUNGS, { x: 150, y: 110 }, { by: 'pen' });
    await settle();
    const before = asked.length;
    c.pointerDown({ x: 150, y: 110 });
    // No settle: the band is there on the press, out of the answer the hover already had.
    c.pointerMove({ x: 320, y: 110 });
    assert.equal(asked.length, before, 'nothing was asked at the press');
    assert.equal(c.liveLayer().draft?.type, 'highlight', 'and the band is already drawn');
    c.pointerUp({ x: 320, y: 110 });
  });

  it('hands the line back to a surface with no ladder to outline it with', async () => {
    // What an editor over a still picture is: a still has no elements, so it asks here and draws the
    // aim itself. A reader that places lines and no element answers with the line.
    const paint: unknown[] = [];
    const { c } = reading(
      (from) => {
        const run = pageOfText(from);
        return run ? { ...run, ownerRect: null } : null;
      },
      { onChange: () => paint.push(1) },
    );
    c.aimBand({ x: 150, y: 110 });
    await settle();
    assert.deepEqual(c.bandAim(), PARAGRAPH[0], 'the line under the pointer');
    const cursor = c.cursor(1);
    assert.ok(cursor.kind === 'brush' && cursor.overText);
    assert.ok(paint.length > 0, 'and the surface was told to repaint');
    // A different line is a different offer; the same one again is not worth a frame.
    const seen = paint.length;
    c.aimBand({ x: 150, y: 136 });
    await settle();
    assert.deepEqual(c.bandAim(), PARAGRAPH[1]);
    assert.ok(paint.length > seen, 'the second line redrew');
    c.aimBand(null);
    assert.equal(c.bandAim(), null, 'and the pointer leaving takes the offer away');
  });

  it('uses recognized writing for the marker cursor without starting a stroke', () => {
    const { c, asked } = reading(pageOfText, { isTextAt: (at) => !!pageOfText(at) });
    const on = c.cursor(1, { x: 150, y: 110 });
    const off = c.cursor(1, { x: 150, y: 400 });
    assert.ok(on.kind === 'brush' && on.overText);
    assert.ok(off.kind === 'brush' && !off.overText);
    assert.equal(asked.length, 0);
  });

  it('offers nothing off the writing', async () => {
    const { c } = reading();
    c.aimBand({ x: 150, y: 400 });
    await settle();
    assert.equal(c.bandAim(), null);
  });
});

describe('bands that touch', () => {
  it('a band drawn onto its neighbour becomes one mark', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 220, y: 110 });
    assert.equal(bands(c).length, 1);
    // A second sweep starting where the first ended.
    await sweep(c, { x: 300, y: 110 }, { x: 215, y: 110 });
    const left = bands(c);
    assert.equal(left.length, 1, 'two highlights on one line, touching, are one area');
    const box = boxOf(left[0]!);
    assert.equal(box.x, 120);
    assert.equal(box.x + box.w, 300);
  });

  it('keeps the words of the band it grew over', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 220, y: 110 });
    await sweep(c, { x: 300, y: 110 }, { x: 215, y: 110 });
    const marked = markedText(bands(c)[0]!);
    assert(marked?.includes('the quick brown fox'), 'what the first band covered survives');
  });

  it('comes apart again when the pen is pulled back', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 220, y: 110 });
    // Out to touch the first band, then back off it before the lift.
    c.pointerDown({ x: 380, y: 110 });
    await settle();
    for (const pt of [
      { x: 300, y: 110 },
      { x: 215, y: 110 },
      { x: 300, y: 110 },
    ]) {
      c.pointerMove(pt);
      await settle();
    }
    c.pointerUp({ x: 300, y: 110 });
    await settle();
    assert.equal(bands(c).length, 2, 'pulled back off it, the neighbour is left alone');
  });

  it('hides the band it is taking over while the pen is down', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 220, y: 110 });
    const first = bands(c)[0]!.id;
    c.pointerDown({ x: 380, y: 110 });
    await settle();
    c.pointerMove({ x: 215, y: 110 });
    await settle();
    // Two translucent marks stacked read darker than one, so the old band comes off the
    // base layer for as long as the new one covers it.
    assert.equal(
      c.shapesForRender().some((s) => s.id === first),
      false,
    );
    c.pointerUp({ x: 215, y: 110 });
    await settle();
  });

  it('undoing the join hands the neighbour back and keeps the band', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 220, y: 110 });
    await sweep(c, { x: 300, y: 110 }, { x: 215, y: 110 });
    assert.equal(bands(c).length, 1);
    c.undo();
    assert.equal(bands(c).length, 2, 'one undo unmerges');
  });

  it('leaves a band of another colour alone', async () => {
    const { c } = reading();
    await sweep(c, { x: 120, y: 110 }, { x: 220, y: 110 });
    c.setStyle({ highlight: '#00ff0055' });
    await sweep(c, { x: 300, y: 110 }, { x: 215, y: 110 });
    assert.equal(bands(c).length, 2, 'a different marker is a different mark');
  });
});

describe('a marker taken to opaque', () => {
  it('is a redaction and records nothing', async () => {
    const { c } = reading();
    c.setStyle({ highlight: '#000000' });
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    const band = bands(c)[0]!;
    assert(isRedaction(band), 'an opaque band over writing hides it');
    assert.equal((band.geometry as HighlightGeometry).marked, undefined);
    assert.equal(markedText(band), null);
  });

  it('gives up words it recorded when it is turned opaque', async () => {
    // Drawn see-through, so it read its words; taken to opaque afterwards, it is hiding
    // them, and nothing that hands the scene out may still carry them.
    const { c } = reading();
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    const band = bands(c)[0]!;
    assert.equal(markedText(band), 'the quick brown fox');
    assert.equal(markedText({ ...band, style: { ...band.style, color: '#ffd54f' } }), null);
  });

  it('hides nothing when its ink is multiplied, and keeps its words', async () => {
    const { c } = reading();
    c.setStyle({ highlight: '#ffd54f', blend: 'multiply' });
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    const band = bands(c)[0]!;
    assert.equal(isRedaction(band), false);
    assert.equal(markedText(band), 'the quick brown fox');
  });

  it('is drawn with the scene while it multiplies, which holds what it multiplies with', () => {
    const drawing = (blend: 'over' | 'multiply') => {
      const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
      c.setStyle({ blend });
      c.setTool('highlighter');
      c.pointerDown({ x: 10, y: 10 });
      c.pointerMove({ x: 60, y: 40 });
      c.pointerMove({ x: 120, y: 90 });
      return { live: c.liveLayer().draft != null, scene: c.shapesForRender().length };
    };
    assert.deepEqual(drawing('over'), { live: true, scene: 0 });
    assert.deepEqual(drawing('multiply'), { live: false, scene: 1 });
  });

  it("takes the marker's colour, not the pen's", async () => {
    const { c } = reading();
    c.setStyle({ color: '#ff0000', highlight: '#00ff0080' });
    await sweep(c, { x: 150, y: 110 }, { x: 320, y: 110 });
    assert.equal(bands(c)[0]!.style.color, '#00ff0080');
  });
});
