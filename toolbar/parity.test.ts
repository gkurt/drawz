import { describe, it } from 'bun:test';
/**
 * Half of the cross-language guard: this package's ladder panel, tools and colour maths against
 * {@link ./parity.fixtures.json}. `crates/draw/src/toolbar/parity.rs` holds the other half
 * against the same file.
 *
 * This half failing means the fixture is stale: the change was deliberate, so run
 * `bun run toolbar/parity.fixtures.gen.ts` and port the change to `crates/draw/src/toolbar`,
 * which its half will now be failing for.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ladderWindow, PEEK_DEPTH, peekStrength, type RungIcon, rungIcon } from './ladder.ts';
import { colorFacts } from './parity.color.ts';
import { toolFacts } from './parity.tools.ts';

interface Fixtures {
  constants: { PEEK_DEPTH: number; PEEK_ROWS: number };
  peekStrength: { offset: number; strength: number }[];
  ladderWindow: { why: string; rungs: string[]; index: number; rows: { rung: string | null; offset: number }[] }[];
  rungIcon: { kind: 'screen' | 'window' | 'element' | 'mark'; role: string | null; icon: RungIcon }[];
  tools: ReturnType<typeof toolFacts>;
  color: ReturnType<typeof colorFacts>;
}

const fixtures: Fixtures = JSON.parse(readFileSync(fileURLToPath(new URL('./parity.fixtures.json', import.meta.url)), 'utf8'));

describe('parity fixtures', () => {
  it('holds every constant the Rust twin also holds', () => {
    assert.deepEqual({ PEEK_DEPTH, PEEK_ROWS: PEEK_DEPTH * 2 + 1 }, fixtures.constants);
  });

  it('fades a peek the way the fixture records', () => {
    for (const { offset, strength } of fixtures.peekStrength) assert.equal(peekStrength(offset), strength, `offset ${offset}`);
  });

  it('draws the same rows for every ladder', () => {
    for (const c of fixtures.ladderWindow) assert.deepEqual(ladderWindow(c.rungs, c.index), c.rows, c.why);
  });

  it('gives every rung the picture the fixture records', () => {
    for (const r of fixtures.rungIcon) assert.equal(rungIcon(r), r.icon, `${r.kind} ${r.role}`);
  });

  it('says of every tool what the fixture records', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(toolFacts())), fixtures.tools);
  });

  it('answers every colour as the fixture records', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(colorFacts())), fixtures.color);
  });
});
