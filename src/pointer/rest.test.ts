// The sizes here are `crates/pointer`'s, which paints the pointers: read from its source, so a
// change on one side alone fails here.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARROW_CLEARANCE_PT, builtinPointerAtRest, NOMINAL_GLYPH_PT } from './rest.ts';

const CRATE = join(import.meta.dir, '../../crates/pointer/src');
const rust = (file: string, name: string): number => {
  const m = new RegExp(`const ${name}: f64 = (-?[\\d.]+)`).exec(readFileSync(join(CRATE, file), 'utf8'));
  if (!m?.[1]) throw new Error(`${name} not found in ${file}`);
  return Number(m[1]);
};

describe('pointers at rest', () => {
  test("hold crates/pointer's sizes", () => {
    expect([NOMINAL_GLYPH_PT, ARROW_CLEARANCE_PT]).toEqual([
      rust('alphabet.rs', 'NOMINAL_GLYPH_PT'),
      rust('alphabet.rs', 'ARROW_CLEARANCE_PT'),
    ]);
    const aim = rust('renderers.rs', 'AIM_RADIUS_PT');
    const laser = rust('renderers.rs', 'LASER_RADIUS_PT');
    expect(builtinPointerAtRest('aim')?.box[0]).toBeCloseTo((aim * 2) / NOMINAL_GLYPH_PT);
    expect(builtinPointerAtRest('laser')?.box[0]).toBeCloseTo((laser * 2) / NOMINAL_GLYPH_PT);
    expect(rust('arrowhead.rs', 'ARROWHEAD_LENGTH_PT')).toBe(22);
    expect(rust('arrowhead.rs', 'ARROWHEAD_HALF_PT')).toBe(8.5);
    expect(rust('arrowhead.rs', 'NOTCH')).toBe(0.62);
    expect(builtinPointerAtRest('arrowhead')?.clearance).toBeCloseTo(ARROW_CLEARANCE_PT * (22 / NOMINAL_GLYPH_PT));
  });

  test('the dart leans into the lower right, its tip near the top left', () => {
    const dart = builtinPointerAtRest('arrowhead');
    expect(dart?.box[0]).toBeCloseTo(1.0083980388508804);
    expect(dart?.box[1]).toBeCloseTo(1.3774943905340216);
    expect(dart?.hotspot[0]).toBeCloseTo(0.16291218277279043);
    expect(dart?.hotspot[1]).toBeCloseTo(0.07259557693097567);
    expect(builtinPointerAtRest('os')).toBeNull();
  });
});
