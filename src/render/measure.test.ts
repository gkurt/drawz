import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fromTRS, scaleOf } from "../model/matrix.ts";
import { DEFAULT_STYLE, type Shape, type TextGeometry } from "../model/shapes.ts";
import { GROUP_INHERITANCE } from "../model/frames.ts";
import {
  fitFontSize,
  lineRuns,
  lineWidth,
  tabStop,
  textEditorBox,
  textEntryStyle,
  textLayout,
  textPageSize,
  TEXT_LINE_HEIGHT,
  TEXT_TAB_SIZE,
} from "./measure.ts";

const CAP = 40;

function node(g: Partial<TextGeometry>, sx = 1, sy = sx, turn = 0): Shape {
  return {
    id: "t",
    type: "text",
    transform: fromTRS(0, 0, sx, sy, turn),
    geometry: { text: "", w: 400, h: 100, constrained: true, ...g },
    style: { ...DEFAULT_STYLE, fontSize: CAP },
    z: "a0",
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

describe("fitting text to a box", () => {
  it("never sets it above the size it was asked for", () => {
    assert.equal(fitFontSize("hi", 10_000, 10_000, CAP), CAP);
  });

  it("takes whichever of the box's sides binds first", () => {
    assert.equal(fitFontSize("x", 10_000, 24, CAP), 24 / TEXT_LINE_HEIGHT);
    const narrow = fitFontSize("xxxx", 40, 10_000, CAP);
    assert.ok(narrow < CAP, "four glyphs do not fit 40 units at the full size");
  });

  it("counts a line per line break", () => {
    const one = fitFontSize("x", 10_000, 36, CAP);
    const three = fitFontSize("x\nx\nx", 10_000, 36 * 3, CAP);
    assert.ok(Math.abs(three - one) < 1e-9, "three lines want three times the room");
  });
});

describe("the editor laid over a text node", () => {
  it("is told the node's own turn, so it sits at the slant the glyphs are painted at", () => {
    const turn = Math.PI / 6;
    for (const shape of [node({ text: "hi" }, 1, 1, turn), node({ text: "hi", constrained: undefined }, 2, 2, turn)]) {
      assert.ok(Math.abs(textEditorBox(shape).angle - turn) < 1e-9);
    }
  });

  it("is as wide as what is written, plus room for the caret and no more", () => {
    const shape = node({ text: "hello", constrained: undefined });
    const box = textEditorBox(shape);
    const written = (shape.geometry as TextGeometry).w;
    assert.ok(box.w >= written, "the writing fits");
    assert.ok(box.w < written + CAP, "and the edge does not stand characters past it");
  });
});

describe("a tab in a line of writing", () => {
  // Every character 10 wide, a space 6: stops every 24.
  const measure = (s: string) => [...s].reduce((sum, c) => sum + (c === " " ? 6 : 10), 0);

  it("advances to the next stop from the line's start", () => {
    assert.equal(tabStop(0, 6), 24);
    assert.equal(tabStop(10, 6), 24);
    assert.equal(tabStop(30, 6), 48);
  });

  it("skips a stop under half a space away, as the browser's textarea does", () => {
    assert.equal(tabStop(21, 6), 24, "three away is half a space: still that stop");
    assert.equal(tabStop(22, 6), 48, "two away is too close to see");
  });

  it("is handed to a canvas as the runs between the tabs, each at its stop", () => {
    assert.deepEqual(lineRuns("ab\tc\t\td", measure), [
      { text: "ab", x: 0 },
      { text: "c", x: 24 },
      { text: "d", x: 72 },
    ]);
    assert.equal(lineWidth("ab\tc\t\td", measure), 82);
    assert.equal(lineWidth("ab\t", measure), 24, "a trailing tab still takes its room");
  });

  it("leaves a line without one whole, and does not measure it to say so", () => {
    let asked = 0;
    const counting = (s: string) => {
      asked++;
      return measure(s);
    };
    assert.deepEqual(lineRuns("a b", counting), [{ text: "a b", x: 0 }]);
    assert.equal(asked, 0);
  });

  it("is set by the editor at the renderer's stops", () => {
    assert.equal(textEntryStyle(20).tabSize, String(TEXT_TAB_SIZE));
  });
});

describe("what a text node is set at", () => {
  it("is its own font size unless the box is the user's", () => {
    assert.equal(textPageSize(node({ text: "hello", constrained: undefined })), CAP);
  });

  it("shrinks as more is written into a constrained box, and never grows past the cap", () => {
    const short = textPageSize(node({ text: "hi" }));
    assert.equal(short, CAP, "two glyphs fit the box at the full size");
    const long = textPageSize(node({ text: "a much longer line of writing" }));
    assert.ok(long < short, "a longer line is set smaller to stay inside");
  });

  it("lays a reshaped box's writing out in page space, so the letters never stretch", () => {
    const wide = node({ text: "hi" }, 3, 1);
    const { pose, w, h } = textLayout(wide);
    const frame = scaleOf(pose);
    assert.ok(
      Math.abs(frame.sx - 1) < 1e-9 && Math.abs(frame.sy - 1) < 1e-9,
      "the frame carries the node's place and turn, not its scale",
    );
    assert.deepEqual([w, h], [400 * 3, 100], "and the box it fills is the page-space one");
  });

  it("refits when a constrained box is reshaped along one axis", () => {
    const text = "a much longer line of writing";
    const square = textPageSize(node({ text }));
    assert.ok(textPageSize(node({ text }, 3, 1)) > square, "a wider box sets it larger");
    assert.ok(textPageSize(node({ text }, 0.4, 1)) < square, "a narrower one sets it smaller");
  });

  it("holds the cap in page space, whatever the node was scaled to", () => {
    assert.equal(textPageSize(node({ text: "hi" }, 4)), CAP, "scaling up stops at the cap");
    const shrunk = textPageSize(node({ text: "a much longer line of writing" }, 0.5));
    const full = textPageSize(node({ text: "a much longer line of writing" }));
    assert.ok(Math.abs(shrunk - full / 2) < 1e-9, "and scaling down takes the writing with it");
  });
});
