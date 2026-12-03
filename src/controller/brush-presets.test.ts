// What the colour and size controls offer and revert to, for what each stands for now.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { alphaOf } from '#src/model/color.ts';
import { DEFAULT_PALETTE } from '#src/model/palette.ts';
import { DEFAULT_MOSAIC, DEFAULT_STYLE, HIGHLIGHT_ALPHA } from '#src/model/shapes.ts';
import { brushControls, brushDefaults, brushPresets } from './brush.ts';

describe('brushPresets', () => {
  it('offers inks to a pen, grounds to a mosaic, and thin inks to a marker', () => {
    assert.deepEqual(brushPresets(brushControls('pen', DEFAULT_STYLE, null), DEFAULT_PALETTE), DEFAULT_PALETTE.colors);
    assert.deepEqual(brushPresets(brushControls('mosaic', DEFAULT_STYLE, null), DEFAULT_PALETTE), DEFAULT_PALETTE.backgrounds);
    const marker = brushPresets(brushControls('highlighter', DEFAULT_STYLE, null), DEFAULT_PALETTE);
    assert.equal(marker.length, DEFAULT_PALETTE.colors.length);
    for (const c of marker) assert.ok(Math.abs(alphaOf(c) - HIGHLIGHT_ALPHA) < 0.01);
  });
});

describe('brushDefaults', () => {
  it('reverts a pen to the default ink and width, and a mosaic to its strength', () => {
    assert.deepEqual(brushDefaults(brushControls('pen', DEFAULT_STYLE, null)), { color: DEFAULT_STYLE.color, size: DEFAULT_STYLE.size });
    assert.equal(brushDefaults(brushControls('mosaic', DEFAULT_STYLE, null)).size, DEFAULT_MOSAIC.strength);
  });
});
