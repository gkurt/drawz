import { test } from 'bun:test';
/**
 * Where an edge is reported, not just whether it is found: the sub-pixel half of
 * {@link analyze}. The fixtures mirror a box downscale of a screenshot: an ideal step at a known
 * full-resolution position, box-averaged and u8-quantized, with the answer measured in real
 * pixels.
 */
import assert from 'node:assert/strict';
import { analyze } from './field.ts';

const W = 200;
const H = 160;
/** The downscale a 2400-wide frame takes to reach a 200-wide plane. */
const STEP = 12;

/** A luma plane holding a vertical ideal step at full-resolution column `xe`. */
function stepPlane(xe: number, left = 60, right = 190): Float32Array {
  const luma = new Float32Array(W * H);
  for (let i = 0; i < W; i++) {
    const covered = Math.min(1, Math.max(0, ((i + 1) * STEP - xe) / STEP));
    const value = Math.round(left + (right - left) * covered);
    for (let y = 0; y < H; y++) luma[y * W + i] = value;
  }
  return luma;
}

/** The strongest vertical the field found, as a full-resolution column. */
function foundAt(luma: Float32Array): number {
  const field = analyze(luma, W, H);
  assert.ok(field.verticals.length > 0, 'expected a vertical edge');
  return field.verticals[0]!.pos * W * STEP;
}

test('an edge is located through the downscale to within a pixel or two', () => {
  // Awkward fractions of a block, which an integer column can only answer to within half a
  // block.
  for (const xe of [1234, 777, 1901, 2005]) {
    const at = foundAt(stepPlane(xe));
    assert.ok(Math.abs(at - xe) < 2, `edge at ${xe} reported at ${at.toFixed(1)}`);
  }
});

test('a step between raster pixels reads as the boundary they share', () => {
  // A step exactly on a block boundary spreads its gradient over two columns; whichever one
  // peak-picking keeps must resolve to the boundary.
  const at = foundAt(stepPlane(102 * STEP));
  assert.ok(Math.abs(at - 102 * STEP) < 1, `expected ${102 * STEP}, got ${at.toFixed(1)}`);
});

test('the horizontal axis is refined the same way', () => {
  const ye = 777;
  const luma = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const covered = Math.min(1, Math.max(0, ((y + 1) * STEP - ye) / STEP));
    const value = Math.round(60 + 130 * covered);
    for (let x = 0; x < W; x++) luma[y * W + x] = value;
  }
  const field = analyze(luma, W, H);
  assert.ok(field.horizontals.length > 0, 'expected a horizontal edge');
  const at = field.horizontals[0]!.pos * H * STEP;
  assert.ok(Math.abs(at - ye) < 2, `edge at ${ye} reported at ${at.toFixed(1)}`);
});

test('a faint edge is still refined, just less exactly', () => {
  // A hairline: u8 quantization eats a larger share of a small step, so the tolerance is
  // looser, but the answer must stay well inside the block.
  const at = foundAt(stepPlane(1234, 240, 228));
  assert.ok(Math.abs(at - 1234) < 4, `edge at 1234 reported at ${at.toFixed(1)}`);
});
