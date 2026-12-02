import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { textBox } from '#src/render/measure.ts';
import { written } from './handwriting.ts';

const box = { minX: 100, minY: 50, maxX: 260, maxY: 82 };

describe('written', () => {
  it("starts where the ink started, in a box the text's own size", () => {
    const out = written('hello', box);
    assert.equal(out?.x, 100);
    assert.equal(out?.y, 50);
    // The box measures the word, not the ink it replaces ({@link textBox}).
    assert.equal(out?.w, textBox('hello', 32).w);
    assert.equal(out?.h, textBox('hello', 32).h);
  });

  it('takes its size from the ink, so a word written large is set large', () => {
    assert.equal(written('hello', box)?.fontSize, 32);
    assert.equal(written('hello', { ...box, maxY: 130 })?.fontSize, 80);
  });

  it('collapses a reading that came back as two lines — a run is one mark', () => {
    assert.equal(written('two \n  words\n', box)?.text, 'two words');
  });

  it('refuses a reading of nothing', () => {
    assert.equal(written('', box), null);
    assert.equal(written('   \n ', box), null);
  });

  /** Handed a mark it cannot read, the recognizer confidently answers with the punctuation
   *  the strokes resemble: a hand-drawn `G` comes back as `(,)`. */
  it('refuses a reading with no letter or digit in it, which is how a misread arrives', () => {
    assert.equal(written('(,)', box), null);
    assert.equal(written('- ~', box), null);
    assert.equal(written('...', box), null);
    assert.equal(written('!', box)?.text, undefined);
  });

  it('keeps a reading that has writing in it, whatever else it carries', () => {
    assert.equal(written('(a)', box)?.text, '(a)');
    assert.equal(written('42%', box)?.text, '42%');
  });

  it('refuses ink too small to have been a word, where the recognizer is reading noise', () => {
    assert.equal(written('l', { minX: 0, minY: 0, maxX: 30, maxY: 4 }), null);
  });

  it('refuses ink too large to have been one, where it read an edge of something else', () => {
    assert.equal(written('O', { minX: 0, minY: 0, maxX: 900, maxY: 700 }), null);
  });

  it('refuses a box with no extent', () => {
    assert.equal(written('x', { minX: 5, minY: 5, maxX: 5, maxY: 40 }), null);
  });
});
