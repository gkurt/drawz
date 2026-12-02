/** Which shapes ask a surface for its backdrop. What a mosaic paints is `crates/draw`'s, held
 *  to its contract there (`mosaic.rs`) and by the ink goldens. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasMosaic } from "./mosaic.ts";
import type { Shape } from "#src/model/shapes.ts";
import { translation } from "#src/model/matrix.ts";
import { GROUP_INHERITANCE } from "#src/model/frames.ts";

function mosaic(over: Partial<Shape> = {}): Shape {
  return {
    id: "m1",
    type: "mosaic",
    transform: translation(10, 20),
    geometry: { w: 40, h: 30 },
    style: { color: "#cc2222", size: 4 },
    z: "z1",
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
    ...over,
  };
}

describe("hasMosaic", () => {
  it("spots a mosaic among other shapes", () => {
    const rect = mosaic({ id: "r", type: "rect" });
    assert.equal(hasMosaic([rect]), false);
    assert.equal(hasMosaic([rect, mosaic()]), true);
    assert.equal(hasMosaic([]), false);
  });
});
