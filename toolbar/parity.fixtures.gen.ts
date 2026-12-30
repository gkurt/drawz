/**
 * Writes {@link ./parity.fixtures.json} from this package's ladder panel, tools and colour maths, so the inputs are
 * authored once and the answers are never typed by hand.
 *
 * ```bash
 * bun run toolbar/parity.fixtures.gen.ts
 * ```
 *
 * Regenerating is a deliberate act: it declares that the TypeScript side changed on purpose,
 * and the Rust test then fails until `crates/draw/src/toolbar` is brought along.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ladderWindow, PEEK_DEPTH, peekStrength, rungIcon } from './ladder.ts';
import { colorFacts } from './parity.color.ts';
import { toolFacts } from './parity.tools.ts';

/** Far enough either side of {@link PEEK_DEPTH} to catch the cutoff moving. */
const OFFSETS = [-4, -3, -2, -1, 0, 1, 2, 3, 4];

/** A ladder read from each end and from the middle, plus the degenerate ones. */
const WINDOWS: { why: string; rungs: string[]; index: number }[] = [
  { why: 'the middle of a long ladder', rungs: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], index: 3 },
  { why: 'the first rung, so the rows above ran out', rungs: ['a', 'b', 'c', 'd'], index: 0 },
  { why: 'the last rung, so the rows below ran out', rungs: ['a', 'b', 'c', 'd'], index: 3 },
  { why: 'a ladder shorter than the window', rungs: ['a'], index: 0 },
  { why: 'no ladder at all', rungs: [], index: 0 },
  { why: 'an index past the end', rungs: ['a', 'b'], index: 5 },
];

/** Every kind, and an element under each family of role, from macOS and from ARIA. */
const RUNGS: { kind: 'screen' | 'window' | 'element' | 'mark'; role: string | null }[] = [
  { kind: 'screen', role: null },
  { kind: 'window', role: 'AXButton' },
  { kind: 'mark', role: null },
  { kind: 'element', role: 'AXButton' },
  { kind: 'element', role: 'link' },
  { kind: 'element', role: 'AXTextArea' },
  { kind: 'element', role: 'heading' },
  { kind: 'element', role: 'AXGroup' },
  { kind: 'element', role: null },
];

const out = {
  comment:
    'Cross-language parity for the ladder panel, the tools and the colour maths, shared by toolbar/parity.test.ts and crates/draw/src/toolbar/parity.rs. Written by parity.fixtures.gen.ts from the TypeScript side; the Rust side only ever asserts.',
  constants: { PEEK_DEPTH, PEEK_ROWS: PEEK_DEPTH * 2 + 1 },
  peekStrength: OFFSETS.map((offset) => ({ offset, strength: peekStrength(offset) })),
  ladderWindow: WINDOWS.map((c) => ({ ...c, rows: ladderWindow(c.rungs, c.index) })),
  rungIcon: RUNGS.map((r) => ({ ...r, icon: rungIcon(r) })),
  tools: toolFacts(),
  color: colorFacts(),
};

const path = fileURLToPath(new URL('./parity.fixtures.json', import.meta.url));
writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
console.log(`wrote ${path}`);
