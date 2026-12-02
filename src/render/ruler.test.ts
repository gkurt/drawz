import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fromTRS } from "#src/model/matrix.ts";
import { GROUP_INHERITANCE } from "#src/model/frames.ts";
import { RULER_DEPTH, type Shape, type Transform } from "#src/model/shapes.ts";
import {
  RULER_DEPTH_STEP,
  logicalPer,
  niceStep,
  offeredUnits,
  rulerFrame,
  rulerLabels,
  rulerLengthStep,
  rulerMetrics,
  rulerScale,
  rulerUnitTag,
  sizingDepth,
} from "./ruler.ts";
import { snapSize } from "./geometry.ts";

function ruler(transform: Transform, w = 200, h = RULER_DEPTH): Shape {
  return {
    id: "r",
    type: "ruler",
    transform,
    geometry: { w, h },
    style: { color: "#000", size: 2, fill: null },
    z: "a0",
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

describe("rulerFrame", () => {
  it("reads the measuring edge off the transformed box, so a scaled ruler measures its page length", () => {
    const f = rulerFrame(ruler(fromTRS(10, 20, 3, 1, 0)));
    assert.ok(f);
    assert.deepEqual(f.at, { x: 10, y: 20 });
    assert.equal(f.len, 600);
    assert.equal(f.depth, RULER_DEPTH);
    assert.equal(f.angle, 0);
    assert.equal(f.side, 1);
  });

  it("carries the heading of a turned ruler", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 1, Math.PI / 2)));
    assert.ok(f);
    assert.ok(Math.abs(f.angle - Math.PI / 2) < 1e-9);
    assert.ok(Math.abs(f.len - 200) < 1e-9);
    assert.equal(f.side, 1);
  });

  it("says which side the body is on when the ruler is mirrored, so the numbers need not be", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, -1, 0)));
    assert.ok(f);
    assert.equal(f.side, -1);
  });

  it("has no frame with nothing to measure", () => {
    assert.equal(rulerFrame(ruler(fromTRS(0, 0, 1, 1, 0), 0)), null);
    assert.equal(rulerFrame(ruler(fromTRS(0, 0, 1, 1, 0), 200, 0)), null);
  });
});

describe("rulerUnitTag", () => {
  it("writes the unit in the numbers' lane at the zero end", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 1, 0)))!;
    const m = rulerMetrics(f.depth);
    const tag = rulerUnitTag(f, m)!;
    assert.ok(tag);
    assert.ok(tag.x > 0 && tag.x < m.labelSize, "beside the zero, clear of its tick");
    assert.ok(tag.y < m.labelAt && tag.y + tag.h > m.labelAt, "in the numbers' own lane");
    assert.equal(tag.h, m.labelSize, "as tall as the writing and no taller");
  });

  it("has nothing to name on a ruler too thin to number", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 8 / RULER_DEPTH, 0)))!;
    assert.equal(rulerMetrics(f.depth).labels, false);
    assert.equal(rulerUnitTag(f), null);
  });

  it("stays on a ruler shorter than itself rather than hanging off the end", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 1, 0), 12))!;
    const tag = rulerUnitTag(f)!;
    assert.equal(tag.w, 12);
    assert.equal(tag.x, 0);
  });

  it("keeps its writing inside the body at every thickness", () => {
    for (const depth of [44, 30, 22, 17]) {
      const f = rulerFrame(ruler(fromTRS(0, 0, 1, depth / RULER_DEPTH, 0)))!;
      const tag = rulerUnitTag(f)!;
      assert.ok(tag, `${depth}: numbered, so named`);
      assert.ok(tag.y >= -1e-9, `${depth}: the writing starts inside the body`);
      assert.ok(tag.y + tag.h <= f.depth + 1e-9, `${depth}: and ends inside it`);
    }
  });

  it("presses on more ground than it writes on, all of it the ruler's own", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 1, 0), 400))!;
    const tag = rulerUnitTag(f)!;
    const xs = tag.corners.map((c) => c.x);
    const ys = tag.corners.map((c) => c.y);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    assert.ok(w >= 28 - 1e-9 && h >= 28 - 1e-9, "a pen and a finger can land on it");
    assert.ok(w > tag.w && h > tag.h, "which is more than the writing takes");
    assert.ok(Math.min(...xs) >= -1e-9 && Math.max(...xs) <= f.len + 1e-9, "along the ruler");
    assert.ok(Math.min(...ys) >= -1e-9 && Math.max(...ys) <= f.depth + 1e-9, "and inside it");
  });

  it("follows the ruler's turn, so what is pressed is where the unit is written", () => {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 1, Math.PI / 2)))!;
    const tag = rulerUnitTag(f)!;
    // Along the edge is +y now, into the body is -x.
    for (const c of tag.corners) assert.ok(c.x <= 1e-9 && c.y >= -1e-9);
  });
});

describe("niceStep", () => {
  it("rounds up to the next 1, 2 or 5 times a power of ten", () => {
    assert.equal(niceStep(1), 1);
    assert.equal(niceStep(1.2), 2);
    assert.equal(niceStep(3), 5);
    assert.equal(niceStep(6), 10);
    assert.equal(niceStep(77), 100);
    assert.equal(niceStep(0.03), 0.05);
  });

  it("answers a step for a length that cannot have one", () => {
    assert.equal(niceStep(0), 1);
    assert.equal(niceStep(Number.NaN), 1);
  });
});

describe("logicalPer / offeredUnits", () => {
  it("turns a source's pixels into logical units, and its points into more of them", () => {
    // Two device pixels per logical unit on a 2x source: one pixel is half a unit, and one
    // point — being two pixels — is a whole one.
    const retina = { perUnit: 2, scale: 2 };
    assert.equal(logicalPer("px", retina), 0.5);
    assert.equal(logicalPer("pt", retina), 1);
  });

  it("reads percent off the logical page alone, whatever the pixels are", () => {
    assert.equal(logicalPer("pct", null), 10);
    assert.equal(logicalPer("pct", { perUnit: 7, scale: 3 }), 10);
  });

  it("has no answer about pixels where the surface has none", () => {
    assert.equal(logicalPer("px", null), null);
    assert.equal(logicalPer("pt", null), null);
    assert.equal(logicalPer("px", { perUnit: 0, scale: 1 }), null);
  });

  it("offers percent alone where nothing can say what a pixel is", () => {
    assert.deepEqual(offeredUnits(null), ["pct"]);
  });

  it("offers no points where a point is a pixel, there being nothing to switch to", () => {
    assert.deepEqual(offeredUnits({ perUnit: 1, scale: 1 }), ["px", "pct"]);
    assert.deepEqual(offeredUnits({ perUnit: 2, scale: 2 }), ["px", "pt", "pct"]);
  });
});

describe("rulerScale", () => {
  it("reads pixels through the surface's answer, so the same ruler measures 2x as much on a 2x source", () => {
    assert.equal(rulerScale(500, "px", logicalPer("px", { perUnit: 1, scale: 1 })!).total, 500);
    assert.equal(rulerScale(500, "px", logicalPer("px", { perUnit: 2, scale: 2 })!).total, 1000);
    // And the same edge in points reads half of what it does in pixels on that source.
    assert.equal(rulerScale(500, "pt", logicalPer("pt", { perUnit: 2, scale: 2 })!).total, 500);
  });

  it("reads percent off the logical page, so the whole page is a hundred of them", () => {
    assert.equal(rulerScale(500, "pct", 10).total, 50);
    assert.equal(rulerScale(1000, "pct", 10).total, 100);
  });

  it("numbers ticks at a readable step, with tenths between and the middle one taller", () => {
    const s = rulerScale(500, "px", 1);
    // One pixel per logical unit, so the numbers are every fifty of both.
    assert.equal(s.step, 50);
    const numbered = s.ticks.filter((t) => t.rank === 2).map((t) => t.value);
    assert.deepEqual(numbered, [0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500]);
    assert.deepEqual(
      s.ticks.filter((t) => t.rank === 1).map((t) => t.value),
      [25, 75, 125, 175, 225, 275, 325, 375, 425, 475],
    );
    // Tenths of a step: never closer together than the minimum, by construction.
    assert.equal(s.ticks.length, 101);
  });

  it("stands each tick where its reading falls on the edge, not where its number does", () => {
    // Two pixels per logical unit: a tick reading 100 px stands fifty units along.
    const s = rulerScale(500, "px", 0.5);
    for (const t of s.ticks) assert.ok(Math.abs(t.at - t.value / 2) < 1e-9);
    assert.equal(s.ticks.at(-1)!.at, 500);
  });

  it("bounds the ticks a ruler drawn across the page can cost", () => {
    assert.ok(rulerScale(100_000, "px", 0.001).ticks.length <= 401);
  });

  it("writes decimals only where two numbers would read alike", () => {
    assert.equal(rulerScale(500, "px", 1).decimals, 0);
    // A source so small that a numbered step is a fraction of one of its pixels: whole
    // numbers would put the same "0" against several ticks.
    assert.ok(rulerScale(500, "px", 200).decimals > 0);
  });
});

describe("rulerMetrics", () => {
  it("sizes the markings off the depth, so a ruler pulled thin marks itself finer", () => {
    const thick = rulerMetrics(88);
    const thin = rulerMetrics(44);
    assert.equal(thick.reach[2], thin.reach[2] * 2, "the ticks scale with it");
    assert.equal(thick.labelAt, thin.labelAt * 2, "and so does where the numbers sit");
    assert.equal(thick.labelSize, thin.labelSize * 2);
  });

  it("steps rather than slides, so a resize does not restyle the scale per pixel", () => {
    assert.equal(sizingDepth(44), 44);
    // Everything within half a step of the placed depth is drawn as the placed depth.
    for (const depth of [39, 42, 44, 46, 49]) {
      assert.equal(rulerMetrics(depth).labelSize, rulerMetrics(44).labelSize, `${depth}`);
    }
    // And past it the writing goes to the next size, not to a fraction more.
    assert.equal(rulerMetrics(56).labelSize, rulerMetrics(55).labelSize);
    assert.ok(rulerMetrics(56).labelSize > rulerMetrics(44).labelSize);
  });

  it("steps at the very sizes a Shift-resize snaps a ruler's thickness to", () => {
    for (const n of [1, 2, 3, 4, 5]) {
      const at = RULER_DEPTH_STEP * n;
      assert.equal(sizingDepth(at), at, `${at} is a size of its own`);
    }
  });

  it("keeps every marking inside the body it is drawn in", () => {
    for (const depth of [11, 20, 27.5, 33, 44, 60, 120]) {
      const m = rulerMetrics(depth);
      for (const r of m.reach) assert.ok(r <= depth + 1e-9, `${depth}: tick fits`);
      if (m.labels) {
        assert.ok(m.reach[2] < m.labelAt, `${depth}: no number is crossed by a tick`);
        assert.ok(m.labelAt + m.labelSize / 2 <= depth, `${depth}: the writing fits`);
      }
    }
  });

  it("keeps the ticks visible on a ruler too thin for them to have width", () => {
    for (const w of rulerMetrics(1).width) assert.ok(w >= 0.5, "a hairline is the floor");
  });

  it("takes the numbers off a ruler too thin to read them on", () => {
    assert.equal(rulerMetrics(44).labels, true);
    assert.equal(rulerMetrics(33).labels, true);
    assert.equal(rulerMetrics(22).labels, true, "small writing still reads");
    assert.equal(rulerMetrics(11).labels, false, "a third of eleven units does not");
  });

  it("gives nearly the whole body to the ticks once the numbers are gone", () => {
    const bare = rulerMetrics(10);
    assert.equal(bare.labels, false);
    assert.ok(bare.reach[0] < bare.reach[1] && bare.reach[1] < bare.reach[2], "still ranked");
    // Measured against the room it has rather than the stepped size, and still stopping
    // short of the far edge: a tick running into it stops reading as a tick.
    assert.ok(bare.reach[2] > 10 * 0.7 && bare.reach[2] < 10, "the longest all but spans it");
  });
});

describe("rulerLabels", () => {
  /** A stand-in for the canvas: every glyph `per` wide, as a monospace face would be. */
  function measurer(per: number) {
    return (text: string) => text.length * per;
  }

  /** The labels of a ruler `len` long and `depth` deep, at `per` units per glyph. */
  function labels(len: number, per: number, depth = RULER_DEPTH) {
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, depth / RULER_DEPTH, 0), len))!;
    const m = rulerMetrics(f.depth);
    return { f, m, out: rulerLabels(f, rulerScale(f.len, "px", 1), m, measurer(per)) };
  }

  it("writes no number past either end of the ruler", () => {
    const { f, out } = labels(500, 9);
    assert.ok(out.length > 2);
    for (const l of out) {
      assert.ok(l.x - l.w / 2 >= -1e-9, `${l.text} runs off the start`);
      assert.ok(l.x + l.w / 2 <= f.len + 1e-9, `${l.text} runs off the end`);
    }
  });

  it("pushes the far end in flush, and leaves the rest on their own ticks", () => {
    const { f, out } = labels(500, 9);
    const end = out.find((l) => l.text === "500")!;
    assert.equal(end.x, f.len - end.w / 2, "the last number sits flush with the end");
    for (const l of out) {
      if (l === end) continue;
      assert.equal(l.x, l.at, "a number in the middle stands on its own tick");
    }
  });

  it("gives the zero's place to the unit, which is written beside it", () => {
    const { f, m, out } = labels(500, 9);
    const tag = rulerUnitTag(f, m)!;
    assert.ok(
      !out.some((l) => l.text === "0"),
      "the unit says what this end is, so the 0 is not written under it",
    );
    // And nothing else is written over it either.
    for (const l of out) {
      assert.ok(l.x - l.w / 2 >= tag.x + tag.w, `${l.text} runs over the unit`);
    }
  });

  it("drops a number that would touch one already placed", () => {
    // Writing wide enough that ten numbers cannot fit in five hundred units.
    const { out } = labels(500, 26);
    assert.ok(out.length < 11, "some were dropped");
    const sorted = [...out].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1]!;
      const b = sorted[i]!;
      assert.ok(b.x - a.x >= (a.w + b.w) / 2, `${a.text} and ${b.text} overlap`);
    }
  });

  it("keeps the reading when only one number fits", () => {
    const { out } = labels(160, 20);
    assert.equal(out.length, 1);
    assert.notEqual(out[0]!.text, "0", "the number kept is the one that reads something");
  });

  it("numbers a ruler too short for two ticks with its own length, at the end", () => {
    // Forty-five units at one per unit: the step is fifty, so the only numbered tick is zero.
    const f = rulerFrame(ruler(fromTRS(0, 0, 1, 22 / RULER_DEPTH, 0), 45))!;
    const m = rulerMetrics(f.depth);
    const out = rulerLabels(f, rulerScale(f.len, "px", 1), m, measurer(4));
    assert.equal(out.length, 1);
    assert.equal(out[0]!.text, "45", "what the edge reads end to end");
    assert.equal(out[0]!.at, 45, "written at the end it measures to");
    assert.ok(out[0]!.x + out[0]!.w / 2 <= f.len + 1e-9, "and still on the ruler");
  });

  it("writes nothing on a ruler too thin to read", () => {
    assert.deepEqual(labels(500, 9, 10).out, []);
  });
});

describe("a Shift-resize's snapping", () => {
  it("lands a length on a minor tick, so a snapped ruler ends on a marking", () => {
    const scale = rulerScale(500, "px", 1);
    // Numbers every 50 with tenths between them, so a tick is every 5.
    assert.equal(rulerLengthStep(scale), 5);
    assert.equal(snapSize(501, 5), 500);
    assert.equal(snapSize(508, 5), 510);
    // Every landing is on a tick of the scale it is being read at.
    for (const len of [123, 337, 481]) {
      const snapped = snapSize(len, rulerLengthStep(scale));
      assert.ok(
        rulerScale(snapped, "px", 1).ticks.some((t) => Math.abs(t.at - snapped) < 1e-9),
        `${len} snapped to ${snapped}, which is not a marking`,
      );
    }
  });

  it("lands a depth on a quarter of the one a ruler is drawn at", () => {
    assert.equal(snapSize(RULER_DEPTH + 2, RULER_DEPTH_STEP), RULER_DEPTH);
    assert.equal(snapSize(30, RULER_DEPTH_STEP), 33);
  });

  it("never snaps a size away to nothing", () => {
    assert.equal(snapSize(0.1, 2.5), 2.5);
    assert.equal(snapSize(-5, 2.5), 2.5);
  });
});
