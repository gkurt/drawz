import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { alphaOf, opaqueOf, withOpacity } from '#src/model/color.ts';
import { DEFAULT_STYLE, MOSAIC_STRENGTH_MAX, mosaicOf, type Style } from '#src/model/shapes.ts';
import { brushControls, colorChange, sizeChange } from './brush.ts';
import { fontSizeFor } from './place.ts';

const style: Style = { ...DEFAULT_STYLE, background: '#102030', mosaic: { effect: 'mosaic', strength: 5, scrim: 0.5 } };

function drawing(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

function drag(c: Controller, tool: 'rect' | 'mosaic', from: number, to: number): void {
  c.setTool(tool);
  c.pointerDown({ x: from, y: from });
  c.pointerMove({ x: to, y: to });
  c.pointerUp({ x: to, y: to });
}

describe('brushControls', () => {
  it("shows a mosaic's ground with its scrim as opacity, and its strength as the size", () => {
    const b = brushControls('mosaic', style, null);
    assert.equal(b.colorRole, 'background');
    assert.equal(opaqueOf(b.color), '#102030');
    assert.equal(alphaOf(b.color), alphaOf(withOpacity('#000000', 0.5)));
    assert.equal(b.sizeMeaning, 'strength');
    assert.equal(b.size, 5);
    assert.equal(b.sizeRange.max, MOSAIC_STRENGTH_MAX);
  });

  it("shows the marker's own ink, a glyph's size for text and an eraser's reach", () => {
    assert.equal(brushControls('highlighter', style, null).colorRole, 'highlight');
    const text = brushControls('text', style, null);
    assert.equal(text.sizeMeaning, 'font');
    assert.equal(text.sizeShown, fontSizeFor('text', style.size));
    assert.equal(brushControls('eraser', style, null).sizeMeaning, 'eraser');
    assert.equal(brushControls('pen', style, null).sizeMeaning, 'size');
  });
});

describe('colorChange and sizeChange', () => {
  it("split a wash's colour into its ground and scrim, in one write", () => {
    const b = brushControls('mosaic', style, null);
    const change = colorChange(b, style, withOpacity('#405060', 0.25));
    assert.ok('style' in change);
    assert.equal(change.style.background, '#405060');
    assert.equal(mosaicOf({ ...style, ...change.style }).strength, 5, 'the strength is kept');
    assert.equal(change.style.mosaic?.scrim, alphaOf(withOpacity('#405060', 0.25)));
  });

  it('hold the size to the scale it stands on', () => {
    const change = sizeChange(brushControls('mosaic', style, null), style, 99);
    assert.ok('style' in change);
    assert.equal(change.style.mosaic?.strength, MOSAIC_STRENGTH_MAX);
  });

  it('restyle the selection when one is held: a mosaic-only one on its own scales', () => {
    const c = drawing();
    drag(c, 'mosaic', 10, 60);
    c.setTool('select');
    c.selectAll();
    const held = c.brush();
    assert.equal(held.held, true);
    assert.equal(held.sizeMeaning, 'strength');
    c.applyBrushChange(colorChange(held, c.getStyle(), withOpacity('#ffffff', 0.5)));
    c.applyBrushChange(sizeChange(c.brush(), c.getStyle(), 9));
    const sel = c.selectionStyle();
    assert.equal(sel?.background.value, '#ffffff');
    assert.equal(sel?.mosaic?.strength.value, 9);
    drag(c, 'rect', 100, 160);
    c.setTool('select');
    c.selectAll();
    assert.equal(c.brush().colorRole, 'color', 'a mixed selection is ink');
    assert.equal(c.brush().sizeMeaning, 'size');
  });

  it('prints the size of the letters held, and widths once anything else is held with them', () => {
    const c = drawing();
    c.setText(c.addText(10, 10, 35), 'big');
    c.setTool('select');
    c.selectAll();
    assert.equal(c.brush().sizeMeaning, 'font');
    assert.equal(c.brush().sizeShown, 35);
    assert.equal(c.brush().sizeMixed, false);
    c.applyBrushChange(sizeChange(c.brush(), c.getStyle(), 4));
    assert.equal(c.brush().sizeShown, fontSizeFor('text', 4), 'and follows the slider');
    c.setText(c.addText(10, 90, 50), 'bigger');
    c.selectAll();
    assert.equal(c.brush().sizeMixed, true);
    drag(c, 'rect', 600, 660);
    c.setTool('select');
    c.selectAll();
    assert.equal(c.brush().sizeMeaning, 'size');
  });

  it('is what the size key steps', () => {
    const c = drawing();
    c.setTool('mosaic');
    const before = c.brush().size;
    c.stepSize(2);
    assert.equal(c.brush().size, before + 2);
    assert.equal(c.getStyle().size, DEFAULT_STYLE.size, "the pen's width is untouched");
  });
});
