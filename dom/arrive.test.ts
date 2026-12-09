import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller, DEFAULT_STYLE, draftFromMark, embedDocument, isFault, type MarkDraft } from '#src/index.ts';
import { type Arrival, land, type PlaceImage } from './arrive.ts';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';

function drawing(author: string): Controller {
  return new Controller({ author, emitOps: () => {}, onChange: () => {} });
}

/** A drawing with one rectangle, kept in an SVG. */
function keptSvg(): string {
  const other = drawing('o');
  other.setTool('rect');
  other.pointerDown({ x: 0, y: 0 });
  other.pointerMove({ x: 100, y: 60 });
  other.pointerUp({ x: 100, y: 60 });
  return embedDocument(SVG, other.toDocument());
}

/** A place that records what it was handed and lands nothing as a shape. */
function placed(): { place: PlaceImage; files: Blob[] } {
  const files: Blob[] = [];
  return { files, place: async (file) => (files.push(file), 'picture') };
}

const svgFile = (text: string) => new Blob([text], { type: 'image/svg+xml' });

describe('an SVG arriving on a drawing', () => {
  it('adds the drawing it keeps, as marks, and hands no picture over', async () => {
    const c = drawing('a');
    const { place, files } = placed();
    assert.equal(await land(c, { images: [svgFile(keptSvg())], text: '' }, { x: 0, y: 0 }, place), true);
    assert.equal(files.length, 0);
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['rect'],
    );
    assert.deepEqual(
      c.getSelectedIds(),
      c.scene.shapes().map((s) => s.id),
    );
  });

  it('lands any other SVG as a picture', async () => {
    const c = drawing('a');
    const { place, files } = placed();
    assert.equal(await land(c, { images: [svgFile(SVG)], text: '' }, { x: 0, y: 0 }, place), true);
    assert.equal(files.length, 1);
    assert.equal(c.scene.shapes().length, 0);
  });

  it('reads the words of an SVG as its file, and other words as words', async () => {
    const c = drawing('a');
    const { place, files } = placed();
    const words: Arrival = { images: [], text: `<?xml version="1.0"?>\n${keptSvg()}` };
    await land(c, words, { x: 0, y: 0 }, place);
    assert.equal(files.length, 0);
    assert.deepEqual(
      c.scene.shapes().map((s) => s.type),
      ['rect'],
    );
    await land(c, { images: [], text: SVG }, { x: 0, y: 0 }, place);
    assert.equal(files.length, 1, 'a foreign SVG pasted as words is a picture too');
    await land(c, { images: [], text: 'an <svg> is a format' }, { x: 0, y: 0 }, place);
    assert.equal(c.scene.shapes().at(-1)?.type, 'text');
  });

  it('lands any other SVG as the marks a reader makes of it, held as one', async () => {
    const c = drawing('a');
    const { place, files } = placed();
    const mark = draftFromMark({ kind: 'rect', box: [0, 0, 10, 10] }, { ...DEFAULT_STYLE });
    assert.ok(!isFault(mark));
    const read = async (): Promise<MarkDraft[]> => [mark, { ...mark, transform: [1, 0, 0, 1, 20, 0] }];
    assert.equal(await land(c, { images: [svgFile(SVG)], text: '' }, { x: 0, y: 0 }, place, read), true);
    assert.equal(files.length, 0);
    assert.equal(c.getSelectedIds().length, 2);
    c.undo();
    assert.equal(c.scene.shapes().length, 0, 'one undo takes it all back');
  });

  it('lands an SVG as a picture where the reader makes nothing of it', async () => {
    const c = drawing('a');
    const { place, files } = placed();
    await land(c, { images: [svgFile(SVG)], text: '' }, { x: 0, y: 0 }, place, async () => null);
    assert.equal(files.length, 1);
  });
});
