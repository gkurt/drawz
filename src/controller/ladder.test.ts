import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rungForBox } from "./ladder.ts";
import type { AttachRung } from "./types.ts";

function rung(kind: AttachRung["kind"], x: number, y: number, w: number, h: number): AttachRung {
  return { target: { kind: "element", id: `${x},${y}` }, kind, name: "", rect: { x, y, w, h } };
}

describe("rungForBox", () => {
  it("names the element by its size, wherever the ladder last saw it", () => {
    const rungs = [
      rung("window", 0, 0, 800, 600),
      rung("element", 100, 100, 300, 72),
      rung("element", 100, 200, 300, 40),
    ];
    // Scrolled up by 150 since the walk: same size, different place.
    assert.equal(rungForBox(rungs, { x: 100, y: -50, w: 300, h: 72 }), 1);
    assert.equal(rungForBox(rungs, { x: 100, y: 50, w: 300, h: 40 }), 2);
  });

  it("among rows of one size takes the nearest, and a window is never an element", () => {
    const rungs = [
      rung("window", 0, 0, 300, 40),
      rung("element", 100, 100, 300, 40),
      rung("element", 100, 140, 300, 40),
    ];
    assert.equal(rungForBox(rungs, { x: 100, y: 130, w: 300, h: 40 }), 2);
    assert.equal(rungForBox(rungs, { x: 0, y: 0, w: 300, h: 40 }), 1);
    assert.equal(rungForBox(rungs, { x: 100, y: 100, w: 200, h: 40 }), -1);
  });
});
