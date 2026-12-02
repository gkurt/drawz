import { describe, it } from 'bun:test';
// Where a range of a text node's characters sits. Without a canvas every glyph is half the
// font size wide.
import assert from 'node:assert/strict';
import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import { fromTRS } from '#src/model/matrix.ts';
import { DEFAULT_STYLE, type Shape, type TextGeometry } from '#src/model/shapes.ts';
import { caretAt, onRows, rangeBox, textIn, textRows } from './text-range.ts';

function node(g: TextGeometry, sx = 1, fontSize = 20): Shape {
  return {
    id: 't',
    type: 'text',
    transform: fromTRS(0, 0, sx, sx, 0),
    geometry: g,
    style: { ...DEFAULT_STYLE, fontSize },
    z: 'a0',
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

describe("a text node's rows", () => {
  it('runs each line from its start to its last glyph, one line advance deep', () => {
    const text = textRows(node({ text: 'ab\n\tc', w: 0, h: 0 }));
    // A tab reaches its stop: four spaces of 10.
    assert.deepEqual(text.rows, [
      { x: 0, y: 0, w: 20, h: 24 },
      { x: 0, y: 24, w: 50, h: 24 },
    ]);
  });

  it('lays a box the user drew out in the page, at the size its writing was fitted to', () => {
    // Asked for 40, fitted to 20 by the box's height; the box twice the size sets it at 40.
    const fitted = textRows(node({ text: 'hello', w: 200, h: 24, constrained: true }, 1, 40));
    assert.equal(fitted.glyphs[0]![1]!.x0, 10);
    const scaled = textRows(node({ text: 'hello', w: 200, h: 24, constrained: true }, 2, 40));
    assert.equal(scaled.scale, 1, 'the writing is laid out in the page, not the node');
    assert.deepEqual(scaled.rows[0], { x: 0, y: 0, w: 100, h: 48 });
  });

  it('is under a point on the writing or within reach of it, and nothing in an empty node is', () => {
    const text = textRows(node({ text: 'hello', w: 0, h: 0 }));
    assert(onRows(text, { x: 25, y: 12 }, 0));
    assert(onRows(text, { x: 55, y: 28 }, 5));
    assert(!onRows(text, { x: 70, y: 12 }, 5));
    assert(!onRows(textRows(node({ text: '', w: 0, h: 0 })), { x: 0, y: 0 }, 50));
  });
});

describe('a range of characters', () => {
  const text = textRows(node({ text: 'ab\tcd', w: 0, h: 0 }));
  const spans = text.glyphs[0]!;

  it('puts the caret past a glyph once more than half of it is behind the point', () => {
    assert.deepEqual(
      [-5, 4, 5, 14, 29, 31, 999].map((x) => caretAt(spans, x)),
      [0, 0, 1, 1, 2, 3, 5],
    );
  });

  it('fills the glyphs between two carets, either way round, and nothing for none', () => {
    assert.deepEqual(rangeBox(text, 0, 1, 4), { x: 10, y: 0, w: 40, h: 24 });
    assert.deepEqual(rangeBox(text, 0, 4, 1), rangeBox(text, 0, 1, 4));
    assert.equal(rangeBox(text, 0, 2, 2), null);
    assert.equal(rangeBox(text, 3, 0, 1), null, 'a line the node does not have');
  });

  it("reads what a box covers by the glyphs' middles", () => {
    assert.equal(textIn(text, 0, { x: 10, y: 0, w: 40, h: 24 }), 'b\tc');
    assert.equal(textIn(text, 0, { x: 16, y: 0, w: 20, h: 24 }), '\t');
  });
});
