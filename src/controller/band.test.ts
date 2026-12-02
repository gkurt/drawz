import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import type { TextRun } from '#src/model/highlight.ts';
import type { Point } from '#src/model/shapes.ts';

/** Three lines of one paragraph, 18 tall on a 24 leading, from x=100 to x=400. */
const LINE_H = 18;
const LEADING = 24;
const TOP = 100;
const OWNER = { x: 100, y: TOP, w: 300, h: LEADING * 3 };

const LINES = [0, 1, 2].map((row) => ({
  x: 100,
  y: TOP + row * LEADING,
  w: 300,
  h: LINE_H,
}));

function paragraph(pt: Point): TextRun | null {
  if (pt.x < OWNER.x || pt.x > OWNER.x + OWNER.w) return null;
  const row = Math.floor((pt.y - TOP) / LEADING);
  if (row < 0 || row > 2) return null;
  // The leading between two lines is nobody's.
  if (pt.y > LINES[row]!.y + LINE_H) return null;
  return {
    rect: LINES[row]!,
    axis: 'x',
    line: true,
    owner: 'p',
    ownerRect: OWNER,
    // Every line of the paragraph, which is what a sweep changes line over.
    lines: LINES,
    lineIndex: row,
  };
}

function reader(): Controller {
  return new Controller({
    author: 'a',
    emitOps: () => {},
    onChange: () => {},
    readTextRun: (from) => Promise.resolve(paragraph(from)),
  });
}

/** Let every ask in flight land: the reader answers on the microtask queue, and a probe
 *  around the nib is up to three of them in a row. */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
}

function lineMid(row: number): number {
  return TOP + row * LEADING + LINE_H / 2;
}

function highlights(c: Controller) {
  return c.scene.resolvedShapes().filter((s) => s.type === 'highlight');
}

describe('the highlighter over writing', () => {
  it('lays one band per line swept, and writes nothing before the lift', async () => {
    const c = reader();
    c.setTool('highlighter');
    c.pointerDown({ x: 150, y: lineMid(0) });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(0), p: 0.5 });
    c.pointerMove({ x: 300, y: lineMid(1), p: 0.5 });
    c.pointerMove({ x: 300, y: lineMid(2), p: 0.5 });
    assert.equal(highlights(c).length, 0, 'nothing is committed while the pen is down');
    c.pointerUp({ x: 350, y: lineMid(2) });
    const bands = highlights(c).sort((a, b) => a.transform[5] - b.transform[5]);
    assert.equal(bands.length, 3);
    // The first line runs from the pen-down to its end; the middle one is whole.
    assert.ok(bands[0]!.transform[4] >= 149 && bands[0]!.transform[4] <= 151);
    const middle = bands[1]!.geometry as { w: number };
    assert.equal(Math.round(middle.w), 300);
  });

  it('sweeping back up takes the lines off again', async () => {
    const c = reader();
    c.setTool('highlighter');
    c.pointerDown({ x: 150, y: lineMid(0) });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(0), p: 0.5 });
    c.pointerMove({ x: 300, y: lineMid(1), p: 0.5 });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(2), p: 0.5 });
    await settle();
    // Back to the first line.
    c.pointerMove({ x: 300, y: lineMid(1), p: 0.5 });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(0), p: 0.5 });
    await settle();
    c.pointerUp({ x: 300, y: lineMid(0) });
    const bands = highlights(c);
    assert.equal(bands.length, 1, 'only the first line is left');
    const g = bands[0]!.geometry as { w: number };
    assert.equal(Math.round(g.w), 150, 'and it runs from the pen-down to the pen');
  });

  it('a pen-down just off the words still finds them, within the nib', async () => {
    const c = reader();
    c.setTool('highlighter');
    // Five above the first line: the point itself is on nothing.
    assert.equal(paragraph({ x: 150, y: TOP - 5 }), null);
    c.pointerDown({ x: 150, y: TOP - 5 });
    await settle();
    c.pointerMove({ x: 300, y: TOP - 5, p: 0.5 });
    c.pointerUp({ x: 300, y: TOP - 5 });
    const bands = highlights(c);
    assert.equal(bands.length, 1);
    assert.ok(Math.abs(bands[0]!.transform[5] - TOP) < LINE_H, 'the band is on the line, not where the pen was');
  });

  it('a flick across the lines skips none of them', async () => {
    // One sample on the first line and one on the last, which is what a quick flick with a
    // pen reports. The line between was never under the pen and is marked all the same:
    // the sweep is the selection between its two ends, not the lines it happened to be
    // sampled on.
    const c = reader();
    c.setTool('highlighter');
    c.pointerDown({ x: 150, y: lineMid(0) });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(2), p: 0.5 });
    c.pointerUp({ x: 300, y: lineMid(2) });
    assert.equal(highlights(c).length, 3);
  });

  it('a sweep that leaves the writing stays on the line it left', async () => {
    // Off the bottom of the paragraph: there is nothing there to highlight, and the last
    // line the sweep was on keeps the band rather than the mark chasing the pen.
    const c = reader();
    c.setTool('highlighter');
    c.pointerDown({ x: 150, y: lineMid(0) });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(1), p: 0.5 });
    c.pointerMove({ x: 300, y: TOP + LEADING * 8, p: 0.5 });
    c.pointerUp({ x: 300, y: TOP + LEADING * 8 });
    const bands = highlights(c);
    assert.equal(bands.length, 2);
    assert.ok(
      bands.every((b) => b.transform[5] < TOP + LEADING * 3),
      'both bands are on the paragraph',
    );
  });

  it('returning to the pen-down leaves no band at all', async () => {
    const c = reader();
    c.setTool('highlighter');
    c.pointerDown({ x: 150, y: lineMid(0) });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(0), p: 0.5 });
    c.pointerMove({ x: 300, y: lineMid(1), p: 0.5 });
    await settle();
    c.pointerMove({ x: 300, y: lineMid(0), p: 0.5 });
    await settle();
    c.pointerMove({ x: 152, y: lineMid(0), p: 0.5 });
    c.pointerUp({ x: 152, y: lineMid(0) });
    assert.equal(highlights(c).length, 0);
  });
});
