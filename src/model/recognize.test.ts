/**
 * What a stroke is a drawing of. Every case is a stroke built the way a hand builds one,
 * sampled along the figure with noise on it: a recognizer tuned on perfect geometry reads
 * every real drawing as nothing, and one tuned too loosely replaces marks somebody meant
 * to keep. The wobble is a fixed pseudo-random sequence, so a run never reports the weather.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { recognize } from "./recognize.ts";
import type { Point } from "./shapes.ts";

/** A hand: the same wobble every run, a few percent of a shape a couple of hundred units across. */
function hand(seed = 1): (amount: number) => number {
  let state = seed;
  return (amount: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return ((state / 2147483648) * 2 - 1) * amount;
  };
}

const along = (a: Point, b: Point, n: number, jitter = 0): Point[] => {
  const wobble = hand(n * 7 + 3);
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return { x: a.x + (b.x - a.x) * t + wobble(jitter), y: a.y + (b.y - a.y) * t + wobble(jitter) };
  });
};

const circle = (cx: number, cy: number, rx: number, ry: number, n: number, jitter = 0): Point[] => {
  const wobble = hand(n + 11);
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * Math.PI * 2;
    return { x: cx + Math.cos(t) * rx + wobble(jitter), y: cy + Math.sin(t) * ry + wobble(jitter) };
  });
};

/** A box drawn as one stroke, corner to corner, closing where it began. */
const box = (x: number, y: number, w: number, h: number, jitter = 0): Point[] => [
  ...along({ x, y }, { x: x + w, y }, 8, jitter),
  ...along({ x: x + w, y }, { x: x + w, y: y + h }, 8, jitter),
  ...along({ x: x + w, y: y + h }, { x, y: y + h }, 8, jitter),
  ...along({ x, y: y + h }, { x, y }, 8, jitter),
];

/** A stretch of a circle, drawn one way round. */
const arc = (
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
  n: number,
  jitter = 0,
): Point[] => {
  const wobble = hand(n + 5);
  return Array.from({ length: n }, (_, i) => {
    const t = from + ((to - from) * i) / (n - 1);
    return { x: cx + Math.cos(t) * r + wobble(jitter), y: cy + Math.sin(t) * r + wobble(jitter) };
  });
};

/** `p` turned about `pivot`. */
const turned = (p: Point, pivot: Point, angle: number): Point => ({
  x: pivot.x + (p.x - pivot.x) * Math.cos(angle) - (p.y - pivot.y) * Math.sin(angle),
  y: pivot.y + (p.x - pivot.x) * Math.sin(angle) + (p.y - pivot.y) * Math.cos(angle),
});

/** A closed figure drawn corner to corner, at an angle about its own centre. */
const tilted = (corners: Point[], pivot: Point, angle: number, jitter = 0): Point[] => {
  const at = corners.map((c) => turned(c, pivot, angle));
  return at.flatMap((c, i) => along(c, at[(i + 1) % at.length]!, 8, jitter));
};

const degrees = (radians: number | undefined): number => ((radians ?? 0) * 180) / Math.PI;

describe("recognize", () => {
  it("reads a hand-drawn straight stroke as a line, on its own ends", () => {
    const found = recognize(along({ x: 10, y: 40 }, { x: 210, y: 62 }, 24, 3));
    assert.equal(found?.type, "line");
    // The ends are the stroke's own, not the bounding box's corners: the two diagonals are different arrows.
    assert.ok(Math.hypot(found!.a.x - 10, found!.a.y - 40) < 6);
    assert.ok(Math.hypot(found!.b.x - 210, found!.b.y - 62) < 6);
  });

  it("reads a hand-drawn circle as an ellipse in its own box", () => {
    const found = recognize(circle(100, 100, 60, 60, 40, 4));
    assert.equal(found?.type, "ellipse");
    const w = found!.b.x - found!.a.x;
    const h = found!.b.y - found!.a.y;
    assert.ok(Math.abs(w - 120) < 16, `width ${w}`);
    assert.ok(Math.abs(h - 120) < 16, `height ${h}`);
  });

  it("reads a squashed circle as the ellipse it is, not as a circle", () => {
    const found = recognize(circle(100, 100, 90, 30, 40, 3));
    assert.equal(found?.type, "ellipse");
    assert.ok(found!.b.x - found!.a.x > 2 * (found!.b.y - found!.a.y));
  });

  it("reads a hand-drawn box as a rectangle", () => {
    const found = recognize(box(20, 30, 180, 90, 3));
    assert.equal(found?.type, "rect");
    assert.deepEqual(
      { x: Math.round(found!.a.x / 10) * 10, y: Math.round(found!.a.y / 10) * 10 },
      { x: 20, y: 30 },
    );
  });

  it("tells a box from a circle drawn in the same space", () => {
    assert.equal(recognize(box(0, 0, 160, 160, 3))?.type, "rect");
    assert.equal(recognize(circle(80, 80, 80, 80, 40, 3))?.type, "ellipse");
  });

  /** One barb off the tip is how an arrow is drawn without lifting the pen. */
  it("reads a shaft with a barb as an arrow pointing where the shaft went", () => {
    const shaft = along({ x: 0, y: 0 }, { x: 200, y: 0 }, 20, 2);
    const barb = along({ x: 200, y: 0 }, { x: 168, y: -22 }, 6, 2);
    const found = recognize([...shaft, ...barb]);
    assert.equal(found?.type, "arrow");
    assert.ok(found!.a.x < 10, "starts where the shaft started");
    assert.ok(found!.b.x > 190, "ends at the tip, not at the end of the barb");
  });

  it("keeps a plain line a line when the tail carries straight on", () => {
    // The same shaft with the last stretch continuing rather than turning back.
    const found = recognize(along({ x: 0, y: 0 }, { x: 240, y: 0 }, 26, 2));
    assert.equal(found?.type, "line");
  });

  /**
   * A head drawn without lifting the pen, three ways: two barbs with a retrace, a loop
   * round the point, a little closed triangle. The recognizer is told about none of them;
   * it looks for ink that stopped travelling and reached out sideways at the tip.
   */
  describe("reads a head drawn in one stroke", () => {
    const shaft = along({ x: 0, y: 0 }, { x: 200, y: 0 }, 20, 2);
    const tip = { x: 200, y: 0 };
    const aims = (what: string, head: Point[]) => {
      it(what, () => {
        const found = recognize([...shaft, ...head]);
        assert.equal(found?.type, "arrow", what);
        assert.ok(found!.a.x < 10, `starts where the shaft started (${found!.a.x})`);
        assert.ok(Math.hypot(found!.b.x - 200, found!.b.y) < 12, `points at the tip (${found!.b.x})`);
      });
    };

    aims("as two barbs with a retrace between them", [
      ...along(tip, { x: 170, y: -20 }, 5, 1.5).slice(1),
      ...along({ x: 170, y: -20 }, tip, 5, 1.5).slice(1),
      ...along(tip, { x: 170, y: 20 }, 5, 1.5).slice(1),
    ]);
    aims(
      "as a loop scribbled round the point",
      Array.from({ length: 12 }, (_, i) => {
        const t = Math.PI + (i / 11) * Math.PI * 2;
        return { x: 188 + 12 * Math.cos(t), y: 12 * Math.sin(t) };
      }),
    );
    aims("as a triangle closed back on the tip", [
      ...along(tip, { x: 172, y: -14 }, 4, 1).slice(1),
      ...along({ x: 172, y: -14 }, { x: 172, y: 14 }, 4, 1),
      ...along({ x: 172, y: 14 }, tip, 4, 1),
    ]);
  });

  /** Retracing a line is not drawing a head on it: only a head is drawn across the shaft. */
  it("keeps a retraced line a line, rather than reading the retrace as a head", () => {
    const shaft = along({ x: 0, y: 0 }, { x: 200, y: 0 }, 20, 2);
    const back = along({ x: 200, y: 0 }, { x: 150, y: 0 }, 6, 1.5).slice(1);
    assert.equal(recognize([...shaft, ...back])?.type, undefined);
  });

  /** An arc is a segment that bows, so the reading carries the point the ink passes
   *  through halfway along, the way the bend handle builds one. */
  describe("reads a curve as the arc it draws", () => {
    const bowed = (what: string, points: Point[], through: Point) => {
      it(what, () => {
        const found = recognize(points);
        assert.equal(found?.type, "line", what);
        assert.ok(found!.via, "carries where it bows through");
        const off = Math.hypot(found!.via!.x - through.x, found!.via!.y - through.y);
        assert.ok(off < 14, `bows through the middle of the ink (${off.toFixed(1)} away)`);
      });
    };

    // A quarter turn, a half turn, and a bow so gentle it is nearly a line; the last is the
    // common one, and the one a straight/curved threshold pair dropped between them.
    bowed("a broad sweep", arc(100, 100, 90, Math.PI, Math.PI * 1.5, 24, 2), { x: 100 - 63.6, y: 100 - 63.6 });
    bowed("a half circle", arc(100, 100, 90, Math.PI, Math.PI * 2, 26, 2), { x: 100, y: 10 });
    bowed("a bow that barely leaves its chord", arc(100, 300, 300, Math.PI * 1.15, Math.PI * 1.35, 24, 2), {
      x: 100 + 300 * Math.cos(Math.PI * 1.25),
      y: 300 + 300 * Math.sin(Math.PI * 1.25),
    });
  });

  /** The shaft is read by the same code that reads a line alone, so a head on a curve is an arrow that bows. */
  it("reads a head on a curved shaft as a bowed arrow", () => {
    const shaft = arc(100, 100, 90, Math.PI, Math.PI * 1.6, 22, 2);
    const tip = shaft[shaft.length - 1]!;
    const found = recognize([...shaft, ...along(tip, { x: tip.x - 30, y: tip.y - 18 }, 6, 1.5)]);
    assert.equal(found?.type, "arrow");
    assert.ok(found!.via, "and it bows");
  });

  /** A rectangle and an ellipse are read at the angle they were drawn at; the shape carries a transform. */
  describe("reads a closed figure at the angle it was drawn", () => {
    const corners = [
      { x: 20, y: 30 },
      { x: 200, y: 30 },
      { x: 200, y: 120 },
      { x: 20, y: 120 },
    ];
    const middle = { x: 110, y: 75 };

    for (const angle of [15, 30, -30]) {
      it(`a rectangle turned ${angle}°`, () => {
        const found = recognize(tilted(corners, middle, (angle * Math.PI) / 180, 3));
        assert.equal(found?.type, "rect");
        assert.ok(Math.abs(degrees(found!.angle) - angle) < 4, `angle ${degrees(found!.angle)}`);
        // The box it is turned about is the one drawn, not the much bigger upright box the ink spans.
        assert.ok(Math.abs(found!.b.x - found!.a.x - 180) < 20, "as wide as it was drawn");
        assert.ok(Math.abs(found!.b.y - found!.a.y - 90) < 20, "as tall as it was drawn");
      });
    }

    it("an ellipse turned 30°", () => {
      const turn = (30 * Math.PI) / 180;
      const points = circle(100, 100, 90, 30, 40, 3).map((p) => turned(p, { x: 100, y: 100 }, turn));
      const found = recognize(points);
      assert.equal(found?.type, "ellipse");
      assert.ok(Math.abs(degrees(found!.angle) - 30) < 5, `angle ${degrees(found!.angle)}`);
    });

    /**
     * An angle is only ever reported as a whole 15° step, because nobody means 21.3°. The
     * grid is applied to the answer and not to the search: fitting on the grid leaves the
     * box up to 7.5° out of true, so it no longer runs through its own corners and
     * `roundness` reads a rectangle between two grid lines as an ellipse.
     */
    for (const [drawn, reported] of [
      [-25, -30],
      [20, 15],
      [4, 0],
    ] as const) {
      it(`reads a rectangle drawn at ${drawn}° as ${reported}°`, () => {
        const found = recognize(tilted(corners, middle, (drawn * Math.PI) / 180, 3));
        assert.equal(found?.type, "rect");
        assert.equal(Math.round(degrees(found!.angle)), reported);
      });
    }

    /** The same rule the other way: a figure between the lines is still the figure it is. */
    for (const midpoint of [8, 23, 38]) {
      it(`keeps a rectangle drawn at ${midpoint}°, midway between two lines, a rectangle`, () => {
        const found = recognize(tilted(corners, middle, (midpoint * Math.PI) / 180, 6));
        assert.equal(found?.type, "rect");
        assert.equal(Math.round(degrees(found!.angle)) % 15, 0, "and on a line");
      });
    }

    /**
     * Round and square are told apart by where the ink is not: the two fit errors sit on
     * top of each other here, and on distance alone a shaken rectangle came back an oval.
     */
    for (const [what, jitter] of [
      ["shaken", 9],
      ["shaken hard", 16],
    ] as const) {
      it(`keeps a ${what} rectangle square`, () => {
        assert.equal(recognize(box(20, 30, 240, 120, jitter))?.type, "rect");
        assert.equal(recognize(box(20, 30, 300, 40, jitter))?.type, "rect", "and a long one");
      });
    }

    /** Nothing about a smooth figure's aspect makes it squarer, which a bare corner distance would say. */
    it("keeps a long oval round", () => {
      assert.equal(recognize(circle(150, 100, 150, 30, 60, 6))?.type, "ellipse");
      assert.equal(recognize(circle(150, 100, 160, 20, 60, 4))?.type, "ellipse", "and a longer one");
    });

    /**
     * A stroke sampled only at its corners fits its upright box almost exactly, so a turn
     * costs nearly nothing and the sweep stood the box on its corner to fit an ellipse
     * through four points. A tilt has to be worth something absolutely, not only as a ratio.
     */
    it("leaves a box drawn as four corners alone", () => {
      const corners: Point[] = [];
      for (const at of [
        { x: 100, y: 100 },
        { x: 300, y: 102 },
        { x: 298, y: 260 },
        { x: 101, y: 258 },
        { x: 100, y: 100 },
      ]) {
        for (let i = 0; i < 8; i += 1) corners.push({ ...at });
      }
      const found = recognize(corners);
      assert.equal(found?.type, "rect");
      assert.ok(Math.abs(degrees(found!.angle)) < 4, `upright, not ${degrees(found!.angle)}°`);
    });

    /** A hand-drawn box is never quite square to the screen, so some tilt always fits a
     *  hair better than none; a mark tipped two degrees off the window it annotates is worse. */
    it("leaves a figure drawn square to the screen square to it", () => {
      assert.equal(recognize(box(20, 30, 180, 90, 3))?.angle, undefined);
      assert.equal(recognize(circle(100, 100, 60, 60, 40, 4))?.angle, undefined);
      assert.equal(recognize(circle(100, 100, 90, 30, 40, 3))?.angle, undefined);
    });

    /** A diamond is a square, turned. */
    it("reads a diamond as the turned square it is", () => {
      const found = recognize(
        tilted(
          [
            { x: 40, y: 40 },
            { x: 160, y: 40 },
            { x: 160, y: 160 },
            { x: 40, y: 160 },
          ],
          { x: 100, y: 100 },
          Math.PI / 4,
          2,
        ),
      );
      assert.equal(found?.type, "rect");
      assert.ok(Math.abs(Math.abs(degrees(found!.angle)) - 45) < 4, `angle ${degrees(found!.angle)}`);
    });
  });

  describe("says nothing about", () => {
    const nothing = (what: string, points: Point[]) => {
      it(what, () => assert.equal(recognize(points), null));
    };

    nothing("a flick with barely any samples", along({ x: 0, y: 0 }, { x: 50, y: 0 }, 4));
    nothing(
      "a scribble that goes nowhere",
      Array.from({ length: 60 }, (_, i) => ({
        x: 100 + Math.cos(i * 2.3) * 4,
        y: 100 + Math.sin(i * 5.1) * 4,
      })),
    );
    nothing(
      "a wavy line nobody meant as straight",
      Array.from({ length: 40 }, (_, i) => ({ x: i * 6, y: Math.sin(i / 3) * 40 })),
    );
    nothing("a triangle, which is neither the box nor the ellipse it sits in", [
      ...along({ x: 100, y: 20 }, { x: 180, y: 180 }, 10),
      ...along({ x: 180, y: 180 }, { x: 20, y: 180 }, 10),
      ...along({ x: 20, y: 180 }, { x: 100, y: 20 }, 10),
    ]);
  });

  /** Every threshold is a fraction of the stroke, so a circle round a button and one round a window read alike. */
  it("reads the same drawing the same way at any size", () => {
    for (const scale of [0.25, 1, 8]) {
      const points = circle(100 * scale, 100 * scale, 60 * scale, 60 * scale, 40, 4 * scale);
      assert.equal(recognize(points)?.type, "ellipse", `at ${scale}×`);
    }
  });
});
