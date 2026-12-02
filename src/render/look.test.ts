import { afterEach, describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { DEFAULT_LOOK, look, resetLook, setLook, subscribeLook } from './look.ts';
import { textFont } from './measure.ts';

describe('look', () => {
  afterEach(resetLook);

  it('takes a hex colour as six digits, and keeps what was there for anything else', () => {
    setLook({ accent: '#123456cc', dot: 'tomato' });
    assert.equal(look().accent, '#123456');
    assert.equal(look().dot, DEFAULT_LOOK.dot);
  });

  it('changes only the faces named, and an empty stack names none', () => {
    setLook({ fonts: { sans: 'Inter, sans-serif', mono: ' ' } });
    assert.deepEqual(look().fonts, { ...DEFAULT_LOOK.fonts, sans: 'Inter, sans-serif' });
  });

  it('is the face text is measured in, and tells who listens', () => {
    let heard = 0;
    const stop = subscribeLook(() => (heard += 1));
    setLook({ fonts: { hand: 'Caveat' } });
    stop();
    setLook({ fonts: { hand: 'Kalam' } });
    assert.equal(heard, 1);
    assert.ok(textFont(10, { font: 'hand', bold: false }).endsWith('Kalam'));
  });
});
