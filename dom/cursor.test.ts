import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultCursor } from "./cursor.ts";

describe("defaultCursor", () => {
  it("a grip's pull picks the nearest of the four double arrows, either way round", () => {
    const at = (angle: number) => defaultCursor({ kind: "resize", angle });
    assert.equal(at(0), "ew-resize");
    assert.equal(at(Math.PI), "ew-resize");
    assert.equal(at(Math.PI / 4), "nwse-resize");
    assert.equal(at(Math.PI / 2), "ns-resize");
    assert.equal(at(-Math.PI / 2), "ns-resize");
    assert.equal(at((3 * Math.PI) / 4), "nesw-resize");
    assert.equal(at(-Math.PI / 4), "nesw-resize");
    assert.equal(at(0.3), "ew-resize");
  });

  it("a held hand grabs", () => {
    assert.equal(defaultCursor({ kind: "hand", held: false }), "grab");
    assert.equal(defaultCursor({ kind: "hand", held: true }), "grabbing");
  });
});
