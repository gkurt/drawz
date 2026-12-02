import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { BACKGROUNDS, COLORS, markerPresets, paletteOf, shade, tonesOf } from './palette.ts';
import { HIGHLIGHT_ALPHA } from './shapes.ts';

describe('shade', () => {
  test('keeps a colour as see-through as it was', () => {
    // A tone of a marker is another marker. Shading used to return six digits, which
    // would have turned a tone-cycled highlight into an opaque bar — and now that an
    // opaque band is a redaction, into one that hides what it was colouring.
    assert.equal(shade('#c8102e59', -0.5), '#640817' + '59');
    assert.equal(shade('#c8102e', -0.5), '#640817');
    for (const tone of tonesOf('#c8102e59')) assert.equal(tone.length, 9, tone);
  });

  test('zero is the colour it was given, untouched', () => {
    assert.equal(shade('#c8102e59', 0), '#c8102e59');
  });
});

describe('markerPresets', () => {
  test("the palette's slots, at the marker's opacity", () => {
    const presets = markerPresets(HIGHLIGHT_ALPHA);
    assert.equal(presets.length, COLORS.length);
    // Picking one must arm a highlighter, never a redaction.
    assert(presets.every((c) => c.length === 9));
  });
});

describe("a drawing's palette", () => {
  test('is the defaults where the app names none, an empty list included', () => {
    assert.deepEqual(paletteOf({ colors: [] }), { colors: COLORS, backgrounds: BACKGROUNDS });
  });

  test('starts the drawing in its first ink', () => {
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, palette: { colors: ['#00ff00', '#0000ff'] } });
    assert.deepEqual(c.palette().colors, ['#00ff00', '#0000ff']);
    assert.equal(c.palette().backgrounds, BACKGROUNDS);
    assert.equal(c.getStyle().color, '#00ff00');
  });
});
