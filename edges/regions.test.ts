import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { type NormRect, snapRect } from '#src/index.ts';
import { analyze, type EdgeField, emptyField } from './field.ts';
import { areaTargets } from './lines.ts';
import { findRegions, freshAreas, offerAreas, sameArea, unionRect } from './regions.ts';

const W = 200;
const H = 160;

/** A blank mid-grey canvas, no edges anywhere. */
function blank(width = W, height = H, level = 128): Float32Array {
  return new Float32Array(width * height).fill(level);
}

/** Paint a filled rectangle of `level` into a luma plane. */
function fill(luma: Float32Array, x: number, y: number, w: number, h: number, level: number, width = W) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) luma[yy * width + xx] = level;
}

/** A hollow rectangle: four drawn lines, each side's length given separately so a test can leave one short. */
function outline(
  luma: Float32Array,
  x: number,
  y: number,
  w: number,
  h: number,
  level: number,
  sides: { left?: number; right?: number; top?: number; bottom?: number } = {},
) {
  const T = 2; // line thickness
  fill(luma, x, y, w, T, level); // top
  fill(luma, x, y + h - T, (sides.bottom ?? 1) * w, T, level);
  fill(luma, x, y, T, (sides.left ?? 1) * h, level);
  fill(luma, x + w - T, y, T, (sides.right ?? 1) * h, level);
  if (sides.top !== undefined) fill(luma, x + sides.top * w, y, w - sides.top * w, T, 128); // erase the remainder
}

/** Text-like noise: short strokes that alternate direction. */
function scribble(luma: Float32Array, x: number, y: number, w: number, h: number, width = W) {
  for (let yy = y; yy < y + h; yy += 2) {
    for (let xx = x; xx < x + w; xx += 3) {
      luma[yy * width + xx] = 20;
      if (xx + 1 < x + w) luma[yy * width + xx + 1] = 230;
    }
  }
}

/** Whether some region matches `px` within a pixel or two. Regions are asserted by
 *  presence, not index: the raster's own bounds are valid sides, so a panel on a blank
 *  canvas legitimately comes with the bands above and below it. */
function has(regions: readonly NormRect[], px: [number, number, number, number], tol = 0.02): boolean {
  const [x, y, w, h] = px;
  return regions.some(
    (r) =>
      Math.abs(r.x - x / (W - 1)) < tol &&
      Math.abs(r.y - y / (H - 1)) < tol &&
      Math.abs(r.width - w / (W - 1)) < tol &&
      Math.abs(r.height - h / (H - 1)) < tol,
  );
}

test('a lone filled panel is found at its bounds', () => {
  const luma = blank();
  fill(luma, 40, 30, 100, 80, 30);
  const regions = findRegions(analyze(luma, W, H));
  assert.ok(has(regions, [40, 30, 100, 80]), JSON.stringify(regions));
});

test('an empty screen yields nothing', () => {
  assert.deepEqual(findRegions(analyze(blank(), W, H)), []);
});

test('text does not close a rectangle', () => {
  const luma = blank();
  scribble(luma, 30, 30, 120, 90);
  assert.deepEqual(findRegions(analyze(luma, W, H)), []);
});

test('two side-by-side panels are both reported', () => {
  const luma = blank();
  fill(luma, 20, 30, 60, 90, 40);
  fill(luma, 120, 30, 60, 90, 220);
  const regions = findRegions(analyze(luma, W, H));
  assert.ok(has(regions, [20, 30, 60, 90]), JSON.stringify(regions));
  assert.ok(has(regions, [120, 30, 60, 90]), JSON.stringify(regions));
});

test('a drawn box closes, but not once one of its sides is mostly missing', () => {
  const whole = blank();
  outline(whole, 40, 30, 100, 80, 30);
  // The tolerance is the ink: this 2px outline reads as near-identical inner and outer
  // rectangles and dedup keeps one. Anywhere within the lines' thickness is the drawn box.
  assert.ok(has(findRegions(analyze(whole, W, H)), [40, 30, 100, 80], 0.04));

  // The same box with only the top third of its left side drawn: three sides and a stub is not "surrounded".
  const gapped = blank();
  outline(gapped, 40, 30, 100, 80, 30, { left: 0.3 });
  assert.ok(!has(findRegions(analyze(gapped, W, H)), [40, 30, 100, 80], 0.04));
});

/** A pane against the edge of the screen has only one drawn side: a sidebar, a dock, a full-height split. */
test("a region can be closed by the screen's own edges", () => {
  const luma = blank();
  // One full-height divider a third of the way across.
  fill(luma, 60, 0, 3, H, 30);
  const regions = findRegions(analyze(luma, W, H));
  assert.ok(
    regions.some((r) => r.x < 0.02 && Math.abs(r.width - 60 / (W - 1)) < 0.03),
    `expected the strip left of the divider: ${JSON.stringify(regions)}`,
  );
});

/** But not the whole screen, which every caller already offers by other means. */
test('the whole raster is never offered as a region', () => {
  const luma = blank();
  fill(luma, 60, 0, 3, H, 30);
  for (const r of findRegions(analyze(luma, W, H))) assert.ok(r.width * r.height <= 0.9, `too big: ${JSON.stringify(r)}`);
});

test('a nested panel does not displace the window that contains it', () => {
  const luma = blank();
  fill(luma, 20, 20, 160, 120, 60);
  fill(luma, 40, 40, 60, 50, 200);
  const regions = findRegions(analyze(luma, W, H));
  assert.ok(has(regions, [20, 20, 160, 120]), JSON.stringify(regions));
  assert.ok(
    regions.every((r) => r.support >= 0.7),
    JSON.stringify(regions),
  );
});

test('the count is capped', () => {
  const luma = blank();
  fill(luma, 20, 30, 60, 90, 40);
  fill(luma, 120, 30, 60, 90, 220);
  const field = analyze(luma, W, H);
  assert.ok(findRegions(field).length > 1);
  assert.equal(findRegions(field, { max: 1 }).length, 1);
});

test('a row of adjacent tiles is reported tile by tile', () => {
  const luma = blank();
  // Four tiles with hairline gaps. The band they form is also closed, but each tile is
  // closed better (its sides are its own, where the band's are interrupted at every gap).
  for (let i = 0; i < 4; i++) fill(luma, 8 + i * 48, 40, 44, 70, 30);
  const regions = findRegions(analyze(luma, W, H));
  for (let i = 0; i < 4; i++) assert.ok(has(regions, [8 + i * 48, 40, 44, 70]), `tile ${i}: ${JSON.stringify(regions)}`);
});

test('a lower support bar admits a rectangle a higher one rejects', () => {
  const luma = blank();
  fill(luma, 40, 30, 100, 80, 30);
  // A quarter of the left side erased. Any more and the side's longest run falls under the detection bar.
  fill(luma, 40, 50, 5, 25, 128);
  const field = analyze(luma, W, H);
  // Suppression off and a generous cap: the point is the gate, not the ranking.
  const all = (minSupport: number) => findRegions(field, { minSupport, max: 20, sameArea: 1 });
  assert.ok(!has(all(0.7), [40, 30, 100, 80]));
  assert.ok(has(all(0.6), [40, 30, 100, 80]));
});

/**
 * The failure that started the confidence work, from a real 4K desktop: the divider
 * between a sidebar and its content survives the downscale as a 2-luma step between two
 * near-white panes. An absolute gradient floor rejected it, so no pane was ever offered.
 */
test('a hairline divider between two near-white panes is found', () => {
  const luma = blank(W, H, 252);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < 60; x++) luma[y * W + x] = 249; // a barely different pane
    luma[y * W + 60] = 250; // and the line between them
  }
  const field = analyze(luma, W, H);
  const divider = field.verticals.find((e) => Math.abs(e.index - 60) <= 2);
  assert.ok(divider, `expected a vertical near x=60: ${JSON.stringify(field.verticals)}`);
  assert.ok(divider.energy > 0.9, `expected it to run the height: ${divider.energy}`);
  const regions = findRegions(field);
  assert.ok(has(regions, [0, 0, 60, H - 1]), JSON.stringify(regions));
});

/**
 * The other half of the same measurement: a photo wallpaper. A smooth ramp steps by a
 * couple of luma per pixel the whole way down, so a floor low enough for the hairline
 * turns every column into an edge unless a step also has to stand out from its neighbours.
 */
test('a smooth gradient is not a field of edges', () => {
  const luma = blank();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) luma[y * W + x] = 40 + (x * 2 + y * 1.5) / 2;

  const field = analyze(luma, W, H);
  assert.equal(field.verticals.length, 0, JSON.stringify(field.verticals));
  assert.equal(field.horizontals.length, 0, JSON.stringify(field.horizontals));
  assert.deepEqual(findRegions(field), []);
});

/** A rectangle whose four sides are drawn beats one closed mostly by the screen's own
 *  bounds; the old ranking handed the first slot to a slab with one line across it. */
test('a drawn box outranks a bigger slab of screen', () => {
  const luma = blank();
  fill(luma, 20, 100, W - 40, 3, 30); // one long line low on the screen
  fill(luma, 30, 20, 90, 60, 30); // a panel above it, drawn on all four sides
  const regions = findRegions(analyze(luma, W, H));
  const panel = regions.findIndex((r) => Math.abs(r.x - 30 / (W - 1)) < 0.02 && Math.abs(r.y - 20 / (H - 1)) < 0.02);
  assert.equal(panel, 0, `expected the panel first: ${JSON.stringify(regions)}`);
});

/** Two panes side by side rank above the pair taken together: a line running the full way
 *  across a candidate means it is two things. The container stays on offer, just not first. */
test('panes rank above the area that contains both', () => {
  const luma = blank(W, H, 250);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < 100; x++) luma[y * W + x] = 246;
    luma[y * W + 100] = 200; // the seam
  }
  const regions = findRegions(analyze(luma, W, H));
  const left = regions.findIndex((r) => r.x < 0.02 && r.width < 0.6);
  const both = regions.findIndex((r) => r.x < 0.02 && r.width > 0.9);
  assert.ok(left >= 0, `expected the left pane: ${JSON.stringify(regions)}`);
  if (both >= 0) assert.ok(left < both, `expected the pane first: ${JSON.stringify(regions)}`);
});

/** But a rule inside a pane is content, not a seam: a sidebar full of list separators is one area. */
test('a faint rule inside a pane does not split it', () => {
  const luma = blank(W, H, 252);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < 60; x++) luma[y * W + x] = 249;
    luma[y * W + 60] = 250;
  }
  // Separators across the sidebar only, as faint as a real list draws.
  for (const y of [50, 90]) for (let x = 4; x < 56; x++) luma[y * W + x] = 246;

  const regions = findRegions(analyze(luma, W, H));
  const sidebar = regions.findIndex((r) => r.x < 0.02 && Math.abs(r.width - 60 / (W - 1)) < 0.03);
  assert.ok(sidebar >= 0, `expected the whole sidebar: ${JSON.stringify(regions)}`);
  const slice = regions.findIndex((r) => r.x < 0.02 && r.height < 0.4);
  if (slice >= 0) assert.ok(sidebar < slice, `expected it above its slices: ${JSON.stringify(regions)}`);
});

/** A maximized window contains the sidebar and the main pane; "mostly inside" must not read as "already have this one". */
test('a pane inside a bigger area is not a duplicate of it', () => {
  const window = { x: 0, y: 0.02, width: 1, height: 0.98 };
  const sidebar = { x: 0, y: 0.02, width: 0.18, height: 0.98 };
  const mainPane = { x: 0.18, y: 0.02, width: 0.82, height: 0.98 };
  assert.ok(!sameArea(window, sidebar), 'a sidebar is not its window');
  assert.ok(!sameArea(window, mainPane), 'a main pane is not its window');
  // But a restatement of the same rectangle still is one.
  assert.ok(sameArea(window, { ...window, x: 0.004 }));
  assert.ok(sameArea(sidebar, { ...sidebar, width: 0.184 }));
});

/** A tag with an id, so a test can say which offer survived rather than which rectangle. */
const tag = (id: string, r: NormRect) => ({ id, ...r });

const PANE = { x: 0.2, y: 0.1, width: 0.5, height: 0.6 };
const OTHER = { x: 0.75, y: 0.1, width: 0.2, height: 0.6 };

test('the named list is taken exactly as given', () => {
  // Two offers for one rectangle, both named. Whoever ranked them meant both.
  const named = [tag('window', PANE), tag('area', { ...PANE, x: 0.204 })];
  assert.deepEqual(
    offerAreas(named).map((r) => r.id),
    ['window', 'area'],
  );
});

test('a later wave is offered only where it says something new', () => {
  const offered = offerAreas(
    [tag('window', PANE)],
    [tag('element', { ...PANE, width: 0.504 }), tag('content', OTHER)],
    [tag('detected', { ...OTHER, y: 0.104 }), tag('fresh', { x: 0, y: 0, width: 0.15, height: 0.2 })],
  );
  assert.deepEqual(
    offered.map((r) => r.id),
    ['window', 'content', 'fresh'],
    'the element restates the window and the detected area restates the content',
  );
});

/** Two late sources land in either order, and the offered set must not depend on which arrived first. */
test('waves are filtered against everything ahead of them, not just the first', () => {
  const late = tag('detected', { ...OTHER, x: 0.754 });
  const elements = [tag('element', OTHER)];
  assert.deepEqual(
    offerAreas([tag('window', PANE)], elements, [late]).map((r) => r.id),
    ['window', 'element'],
  );
});

test('an empty wave changes nothing, and no wave at all is the named list', () => {
  const named = [tag('window', PANE)];
  assert.deepEqual(offerAreas(named, [], []), named);
  assert.deepEqual(offerAreas(named), named);
  assert.deepEqual(
    offerAreas([], [tag('detected', PANE)]).map((r) => r.id),
    ['detected'],
  );
});

test('a pixel pass keeps what is new, counts what is not, and stops at its budget', () => {
  const frame = { width: W, height: H };
  const known = [PANE];
  const found = [
    { ...PANE, y: 0.104 }, // the same rectangle: a duplicate
    { ...PANE, y: 0.13, height: 0.57 }, // that rectangle without its title bar: also one
    { x: 0.75, y: 0.1, width: 0.2, height: 0.2 },
    { x: 0.75, y: 0.35, width: 0.2, height: 0.2 },
    { x: 0.75, y: 0.6, width: 0.2, height: 0.2 },
  ];
  const { kept, duplicates } = freshAreas(found, known, frame, 2);
  assert.equal(duplicates, 2, 'both restatements of the named pane are counted');
  assert.equal(kept.length, 2, 'and the budget stops it two short of the rest');
  assert.deepEqual(kept, [found[2], found[3]]);
});

/** "Found twelve, kept none" and "found none" are different states, and the surfaces have no devtools to tell them apart. */
test("a pixel pass with nothing known keeps its budget's worth", () => {
  const found = [PANE, OTHER, { x: 0, y: 0.8, width: 0.4, height: 0.15 }];
  const { kept, duplicates } = freshAreas(found, [], { width: W, height: H }, 5);
  assert.equal(duplicates, 0);
  assert.deepEqual(kept, found);
});

test('snapping pulls a nearby edge in and leaves a far one alone', () => {
  const luma = blank();
  // A light panel: its left boundary steps luma upward, the direction a left-edge resize looks for.
  fill(luma, 40, 30, 100, 80, 220);
  const field = analyze(luma, W, H);
  // The gradient peaks on either pixel of the boundary; take the one detected.
  const edge = field.verticals.find((e) => Math.abs(e.pos - 40 / (W - 1)) < 0.02)?.pos;
  assert.ok(edge !== undefined, "expected a vertical at the panel's left side");
  assert.equal(Math.sign(field.verticals.find((e) => e.pos === edge)!.sign), 1);

  const near = snapRect(field, { x: edge + 0.002, y: 0.5, width: 0.2, height: 0.2 }, { left: true });
  assert.equal(near.guideX, edge);
  assert.equal(near.rect.x, edge);

  const far = snapRect(field, { x: edge + 0.05, y: 0.5, width: 0.2, height: 0.2 }, { left: true });
  assert.equal(far.guideX, null);
  assert.equal(far.rect.x, edge + 0.05);
});

test('the raster bounds are snap targets unless turned off', () => {
  const field = analyze(blank(), W, H);
  const rect = { x: 0.002, y: 0.5, width: 0.2, height: 0.2 };
  assert.equal(snapRect(field, rect, { left: true }).rect.x, 0);
  assert.equal(snapRect(field, rect, { left: true }, { bounds: false }).rect.x, 0.002);
});

test('a union of picked areas is the box that holds them all', () => {
  const sidebar = { x: 0, y: 0.1, width: 0.2, height: 0.8 };
  const main = { x: 0.25, y: 0.05, width: 0.7, height: 0.6 };
  assert.deepEqual(unionRect([sidebar]), sidebar, 'one area unions to itself');
  assert.deepEqual(unionRect([sidebar, main]), {
    x: 0,
    y: 0.05,
    width: 0.95,
    height: 0.85,
  });
  // Order can't matter, and the gap between two areas is inside the box: a crop is a rectangle.
  assert.deepEqual(unionRect([main, sidebar]), unionRect([sidebar, main]));
  assert.equal(unionRect([]), null);
});

test('a union tolerates a rect handed over inside-out', () => {
  const box = unionRect([{ x: 0.6, y: 0.6, width: -0.2, height: -0.1 }])!;
  assert.ok(Math.abs(box.x - 0.4) < 1e-9 && Math.abs(box.y - 0.5) < 1e-9);
  assert.ok(Math.abs(box.width - 0.2) < 1e-9 && Math.abs(box.height - 0.1) < 1e-9);
});

/** A window with a title bar and a divider: the two panes inside are each closed twice,
 *  once against the title bar's rule and once against the window's top edge. */
function panedWindow(titleRows: number): Float32Array {
  const luma = blank();
  const [x, y, w, h] = [20, 16, 160, 128];
  fill(luma, x, y, w, 2, 20);
  fill(luma, x, y + h - 2, w, 2, 20);
  fill(luma, x, y, 2, h, 20);
  fill(luma, x + w - 2, y, 2, h, 20);
  fill(luma, x, y + titleRows, w, 2, 20); // the title bar's rule
  fill(luma, x + 40, y + titleRows + 2, 2, h - titleRows - 2, 20); // sidebar divider
  return luma;
}

/** How many offered regions are ways of saying `of`, overlapping it by most of itself. Loose on purpose. */
function waysOfSaying(regions: readonly NormRect[], of: NormRect): number {
  return regions.filter((r) => {
    const w = Math.min(r.x + r.width, of.x + of.width) - Math.max(r.x, of.x);
    const h = Math.min(r.y + r.height, of.y + of.height) - Math.max(r.y, of.y);
    if (w <= 0 || h <= 0) return false;
    const hit = w * h;
    return hit / (r.width * r.height + of.width * of.height - hit) > 0.7;
  }).length;
}

/** The two panes of {@link panedWindow}, as the run under the title bar closes them. */
const SIDEBAR: NormRect = { x: 0.11, y: 0.14, width: 0.19, height: 0.75 };
const CONTENT: NormRect = { x: 0.31, y: 0.15, width: 0.59, height: 0.75 };

/** Five slots, and nested boxes have more restatements than boxes: a pane and the same pane
 *  plus its title bar differ by a strip of chrome nobody is choosing between. */
test('a pane and the same pane plus its title bar are one offer', () => {
  const field = analyze(panedWindow(6), W, H);
  const loose = findRegions(field, { crowdStrip: 0 });
  assert.ok(waysOfSaying(loose, CONTENT) > 1, 'the content pane, said more than once');
  assert.ok(waysOfSaying(loose, SIDEBAR) > 1, 'the sidebar, said more than once');

  const kept = findRegions(field);
  assert.equal(waysOfSaying(kept, CONTENT), 1, 'the content pane, once');
  assert.equal(waysOfSaying(kept, SIDEBAR), 1, 'the sidebar, once');
});

/** The rule's risk: sharing three sides with something kept is also what a sidebar does.
 *  Only a difference the size of chrome makes two rectangles one offer. */
test('a sidebar is not a strip of the window around it', () => {
  const kept = findRegions(analyze(panedWindow(12), W, H));
  const offered = (r: NormRect) =>
    kept.some(
      (k) =>
        Math.abs(k.x - r.x) < 0.02 &&
        Math.abs(k.y - r.y) < 0.02 &&
        Math.abs(k.width - r.width) < 0.02 &&
        Math.abs(k.height - r.height) < 0.02,
    );
  assert.ok(offered({ x: 0.1, y: 0.113, width: 0.8, height: 0.787 }), 'the window');
  assert.ok(offered({ x: 0.11, y: 0.188, width: 0.19, height: 0.713 }), 'its sidebar');
  assert.ok(offered({ x: 0.31, y: 0.188, width: 0.59, height: 0.713 }), 'the pane beside it');
});

test("areaTargets snaps to the field's lines, then each area's edges facing both ways", () => {
  const field: EdgeField = {
    ...emptyField(),
    verticals: [{ pos: 0.25, sign: 1, index: 50, energy: 1, confidence: 1, support: { pos: new Int32Array(1), neg: new Int32Array(1) } }],
  };
  const targets = areaTargets(field, [{ x: 0.5, y: 0.1, width: 0.25, height: 0.5 }]);
  assert.deepEqual(
    targets.verticals.map((m) => [m.pos, m.sign]),
    [
      [0.25, 1],
      [0.5, 1],
      [0.5, -1],
      [0.75, 1],
      [0.75, -1],
    ],
  );
  assert.deepEqual(
    targets.horizontals.map((m) => m.pos),
    [0.1, 0.1, 0.6, 0.6],
  );
});
