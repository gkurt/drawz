import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  MIN_BAND,
  bandFor,
  bandPad,
  bandsMeet,
  lineAt,
  lineIndexOf,
  linesOf,
  sameLine,
  sweepBands,
  unionBand,
  type TextRun,
} from "./highlight.ts";

/** A line of writing 20 units tall running from x=100 to x=400, in one paragraph. */
function line(y = 100, h = 20, owner = "p1"): TextRun {
  return { rect: { x: 100, y, w: 300, h }, axis: "x", line: true, owner };
}

/** A paragraph: a region, not a line. */
function region(): TextRun {
  return { rect: { x: 100, y: 100, w: 300, h: 200 }, axis: "x", line: false, owner: "p1" };
}

describe("bandFor", () => {
  test("a band takes the line's thickness, wherever the hand drew", () => {
    // Drawn well below the middle of the line: the band still covers the writing, because
    // covering the line is what a highlight means. A nib's worth of overshoot either side.
    const band = bandFor(line(), { x: 150, y: 117 }, { x: 300, y: 119 }, 4);
    const pad = bandPad(4, 20);
    assert.deepEqual(band, { x: 150, y: 100 - pad, w: 150, h: 20 + pad * 2 });
  });

  test("a fat brush overshoots more, but never onto the line below", () => {
    const thin = bandFor(line(), { x: 150, y: 110 }, { x: 300, y: 110 }, 4)!;
    const fat = bandFor(line(), { x: 150, y: 110 }, { x: 300, y: 110 }, 40)!;
    assert(fat.h > thin.h, "a wider marker lays a deeper band");
    // Capped at a fifth of the line either side, so it cannot reach a line 26 units down.
    assert.equal(bandPad(400, 20), 4);
    assert.equal(fat.h, 20 + bandPad(40, 20) * 2);
  });

  test("a band stops where the writing does", () => {
    // Started before the line and carried past its end: clipped to the words at both ends.
    const band = bandFor(line(), { x: 20, y: 110 }, { x: 900, y: 110 }, 4)!;
    assert.equal(band.x, 100);
    assert.equal(band.w, 300);
  });

  test("drawn right to left is the same band", () => {
    const forward = bandFor(line(), { x: 150, y: 110 }, { x: 300, y: 110 }, 4);
    const back = bandFor(line(), { x: 300, y: 110 }, { x: 150, y: 110 }, 4);
    assert.deepEqual(forward, back);
  });

  test("a stroke covering nothing is not a band", () => {
    assert.equal(bandFor(line(), { x: 150, y: 110 }, { x: 150 + MIN_BAND - 1, y: 110 }, 4), null);
    // Wholly past the end of the line clips to zero width.
    assert.equal(bandFor(line(), { x: 500, y: 110 }, { x: 600, y: 110 }, 4), null);
  });

  test("a region makes no band at all", () => {
    // "There is text somewhere in this box" does not say where the words are, and a band
    // laid on a guess covers the wrong ones. The highlighter stays freehand there.
    assert.equal(bandFor(region(), { x: 150, y: 160 }, { x: 300, y: 160 }, 10), null);
  });

  test("writing that runs down makes a band that runs down", () => {
    const down: TextRun = { rect: { x: 100, y: 100, w: 20, h: 300 }, axis: "y", line: true };
    const pad = bandPad(4, 20);
    assert.deepEqual(bandFor(down, { x: 110, y: 150 }, { x: 110, y: 300 }, 4), {
      x: 100 - pad,
      y: 150,
      w: 20 + pad * 2,
      h: 150,
    });
  });
});

/** The three lines of one paragraph, 20 tall on a 26 leading. */
const LINES = [
  { x: 100, y: 100, w: 300, h: 20 },
  { x: 100, y: 126, w: 300, h: 20 },
  // A last line the words ran out halfway across, the way a paragraph ends.
  { x: 100, y: 152, w: 140, h: 20 },
];

describe("linesOf", () => {
  test("the lines the surface placed, with the one under the pen among them", () => {
    const run: TextRun = { ...line(126), lines: LINES, lineIndex: 1 };
    assert.deepEqual(linesOf(run), LINES);
    assert.equal(lineIndexOf(run), 1);
  });

  test("a surface that placed only the line under the pen is that one line", () => {
    const run = line(126);
    assert.deepEqual(linesOf(run), [run.rect]);
    assert.equal(lineIndexOf(run), 0);
  });

  test("a said index nothing backs up is found by the box instead", () => {
    const run: TextRun = { ...line(126), lines: LINES, lineIndex: 9 };
    assert.equal(lineIndexOf(run), 1);
  });

  test("a region has no lines to sweep", () => {
    assert.deepEqual(linesOf(region()), []);
  });

  test("one row is one line however many times the surface read it", () => {
    // A reader that handed the first row over twice — once whole, once as its tail.
    const run: TextRun = {
      ...line(126),
      lines: [LINES[0]!, { x: 240, y: 100, w: 160, h: 20 }, LINES[1]!],
      lineIndex: 2,
    };
    assert.deepEqual(linesOf(run), [LINES[0], LINES[1]]);
    // And the index still names the line the pen went down on, not the one it used to.
    assert.equal(lineIndexOf(run), 1);
  });

  test("two pieces of writing on one row are one line covering both", () => {
    const run: TextRun = {
      rect: { x: 100, y: 100, w: 60, h: 20 },
      axis: "x",
      line: true,
      owner: "p1",
      lines: [
        { x: 100, y: 100, w: 60, h: 20 },
        { x: 170, y: 102, w: 30, h: 16 },
      ],
      lineIndex: 0,
    };
    assert.deepEqual(linesOf(run), [{ x: 100, y: 100, w: 100, h: 20 }]);
  });
});

describe("lineAt", () => {
  test("the line the tip is on", () => {
    assert.equal(lineAt(LINES, "x", { x: 200, y: 110 }), 0);
    assert.equal(lineAt(LINES, "x", { x: 200, y: 130 }), 1);
  });

  test("a tip in the leading takes the nearer line", () => {
    // Line 0 ends at 120, line 1 starts at 126.
    assert.equal(lineAt(LINES, "x", { x: 200, y: 121 }), 0);
    assert.equal(lineAt(LINES, "x", { x: 200, y: 125 }), 1);
  });

  test("a hand wandering over a line's edges stays on it", () => {
    assert.equal(lineAt(LINES, "x", { x: 200, y: 92 }), 0);
    assert.equal(lineAt(LINES, "x", { x: 200, y: 168 }), 2);
  });

  test("past the end of a short line is still on that line", () => {
    // What selecting text from the same place takes, and what lets a sweep run down the
    // ragged right edge of a paragraph.
    assert.equal(lineAt(LINES, "x", { x: 380, y: 160 }), 2);
    assert.equal(lineAt(LINES, "x", { x: 20, y: 160 }), 2);
  });

  test("a tip clear of the writing is on no line at all", () => {
    assert.equal(lineAt(LINES, "x", { x: 200, y: 300 }), null);
    assert.equal(lineAt(LINES, "x", { x: 200, y: 40 }), null);
    assert.equal(lineAt([], "x", { x: 200, y: 110 }), null);
  });
});

describe("sweepBands", () => {
  const at = (x: number, line: number) => ({ line, at: { x, y: LINES[line]!.y + 10 } });

  test("one line marks what the sweep covered", () => {
    const bands = sweepBands(LINES, "x", at(150, 0), at(300, 0));
    assert.equal(bands.length, 1);
    assert.equal(bands[0]!.from.x, 150);
    assert.equal(bands[0]!.to.x, 300);
  });

  test("a sweep down fills the line it started on and the lines between", () => {
    const bands = sweepBands(LINES, "x", at(150, 0), at(200, 2));
    assert.deepEqual(
      bands.map((b) => [b.line, b.from.x, b.to.x]),
      [
        [0, 150, 400],
        [1, 100, 400],
        [2, 100, 200],
      ],
    );
  });

  test("a flick over three lines marks three, not the two it was noticed on", () => {
    // The whole point of deriving the set: the middle line was never under the pen on any
    // sample, and it is marked all the same.
    const bands = sweepBands(LINES, "x", at(150, 0), at(200, 2));
    assert(bands.some((b) => b.line === 1));
  });

  test("a sweep up is the same selection, mirrored", () => {
    const down = sweepBands(LINES, "x", at(150, 0), at(200, 2));
    const up = sweepBands(LINES, "x", at(200, 2), at(150, 0));
    assert.deepEqual(up, down);
  });

  test("coming back to the line it started on leaves that line alone", () => {
    const bands = sweepBands(LINES, "x", at(150, 0), at(152, 0));
    assert.equal(bands.length, 1);
    assert.equal(bands[0]!.to.x, 152, "and shrunk to the pen, which is no band at all");
  });

  test("the ends are ordered by the writing, not by which came first", () => {
    const bands = sweepBands(LINES, "x", at(300, 0), at(150, 0));
    assert.equal(bands[0]!.from.x, 150);
    assert.equal(bands[0]!.to.x, 300);
  });

  test("a line index past the writing is clamped to it", () => {
    const bands = sweepBands(LINES, "x", at(150, 0), { line: 9, at: { x: 200, y: 400 } });
    assert.equal(bands.length, 3);
    assert.equal(bands[2]!.line, 2);
  });

  test("writing that runs down sweeps along its own axis", () => {
    const columns = [
      { x: 100, y: 50, w: 20, h: 300 },
      { x: 130, y: 50, w: 20, h: 300 },
    ];
    const bands = sweepBands(
      columns,
      "y",
      { line: 0, at: { x: 110, y: 150 } },
      { line: 1, at: { x: 140, y: 200 } },
    );
    assert.deepEqual(
      bands.map((b) => [b.line, b.from.y, b.to.y]),
      [
        [0, 150, 350],
        [1, 50, 200],
      ],
    );
  });
});

describe("sameLine", () => {
  test("two lines of a paragraph are different lines", () => {
    assert.equal(sameLine(LINES[0]!, LINES[1]!, "x"), false);
  });

  test("the same line measured twice is one line", () => {
    // A second read lands a point or two off; that is not another line.
    assert.equal(sameLine(LINES[0]!, { ...LINES[0]!, y: 101 }, "x"), true);
  });
});

describe("bandsMeet", () => {
  const band = { x: 100, y: 100, w: 100, h: 20 };

  test("two bands on one line that touch are one", () => {
    assert.equal(bandsMeet(band, { x: 200, y: 100, w: 60, h: 20 }, "x"), true);
    // Overlapping counts, and so does the space between two words.
    assert.equal(bandsMeet(band, { x: 180, y: 100, w: 60, h: 20 }, "x"), true);
    assert.equal(bandsMeet(band, { x: 201.5, y: 100, w: 60, h: 20 }, "x"), true);
  });

  test("a band further along the line is its own mark", () => {
    assert.equal(bandsMeet(band, { x: 240, y: 100, w: 60, h: 20 }, "x"), false);
  });

  test("a band on the line below is not touching, however close", () => {
    assert.equal(bandsMeet(band, { x: 200, y: 121, w: 60, h: 20 }, "x"), false);
  });

  test("the one band two make covers both", () => {
    assert.deepEqual(unionBand(band, { x: 200, y: 98, w: 60, h: 24 }), {
      x: 100,
      y: 98,
      w: 160,
      h: 24,
    });
  });
});
