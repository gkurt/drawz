/**
 * Writes {@link ./scene.fixtures.json} from this package's {@link Scene}: op logs authored
 * here, and what `resolvedShapes` and `clipOf` make of each, so `crates/draw`'s scene is held
 * to the answers this one gives.
 *
 * ```bash
 * bun run src/model/scene.fixtures.gen.ts
 * ```
 *
 * Regenerating declares that the TypeScript scene changed on purpose; the Rust half then
 * fails until it is brought along. Never run it to make a red test green.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { FramePose, FrameRect } from "./frames.ts";
import { Scene } from "./scene.ts";
import type { OpBatch, PutOp } from "#src/sync/ops.ts";

const ME = "alice";
const PEER = "bob";

let counter = 0;
/** The next stamp by `author`, counting up across the whole file. */
function stamp(author = ME, c = ++counter): { c: number; a: string } {
  return { c, a: author };
}

const STYLE = { color: "#1f6feb", size: 3, fill: null };

function shape(id: string, fields: Record<string, unknown>, s = stamp()): PutOp {
  return { id, stamp: s, fields: fields as PutOp["fields"] } as PutOp;
}

function frame(id: string, fields: Record<string, unknown>, s = stamp()): PutOp {
  return { kind: "frame", id, stamp: s, fields: fields as PutOp["fields"] } as PutOp;
}

function rect(id: string, z: string, extra: Record<string, unknown> = {}): PutOp {
  return shape(id, {
    type: "rect",
    transform: [1, 0, 0, 1, 100, 80],
    geometry: { w: 120, h: 60 },
    style: STYLE,
    z,
    ...extra,
  });
}

function arrow(id: string, z: string, extra: Record<string, unknown> = {}): PutOp {
  return shape(id, {
    type: "arrow",
    transform: [1, 0, 0, 1, 10, 20],
    geometry: { a: { x: 0, y: 0 }, b: { x: 200, y: 50 }, curve: { t: 0.5, u: 0.2 } },
    style: STYLE,
    z,
    ...extra,
  });
}

const POSE = { x: 400, y: 300, scaleX: 1.5, scaleY: 0.75, rotation: 0.3 };

function windowFrame(id: string, target: string, pose: FramePose = POSE): PutOp {
  return frame(id, {
    pose,
    size: { w: 200, h: 100 },
    pivot: { x: 0.5, y: 0.5 },
    target: { kind: target.includes("#") ? "element" : "window", id: target },
  });
}

interface Live {
  poses?: [string, FramePose][];
  clips?: [string, FrameRect[]][];
  orphans?: string[];
  showOrphans?: boolean;
}

const CASES: { why: string; batches: OpBatch[]; live?: Live }[] = [
  {
    why: "a spotlight paints under ink whatever its z, a mosaic where its z puts it, and id breaks a tie",
    batches: [
      [
        rect("r2", "a2"),
        rect("r1", "a2"),
        rect("r0", "a1"),
        shape("m", {
          type: "mosaic",
          transform: [1, 0, 0, 1, 0, 0],
          geometry: { w: 50, h: 50 },
          style: { ...STYLE, mosaic: { effect: "blur", strength: 4 } },
          z: "a1V",
        }),
        shape("s", {
          type: "spotlight",
          transform: [1, 0, 0, 1, 0, 0],
          geometry: { w: 50, h: 50 },
          style: STYLE,
          z: "z9",
        }),
      ],
    ],
  },
  {
    why: "a stale put loses to the field it would overwrite, and a tie on the counter goes to the author",
    batches: [
      [shape("s", { type: "rect", geometry: { w: 10, h: 10 }, style: STYLE, z: "a0" }, stamp(ME, 10))],
      [shape("s", { geometry: { w: 99, h: 99 } }, stamp(ME, 5))],
      [shape("s", { style: { ...STYLE, color: "#00ff00" } }, stamp(ME, 11))],
      [shape("s", { style: { ...STYLE, color: "#0000ff" } }, stamp(PEER, 11))],
      [shape("s", { style: { ...STYLE, color: "#ff0000" } }, stamp("aaron", 11))],
    ],
  },
  {
    why: "a tombstone hides a shape, an incomplete record is none, and a missing transform is identity",
    batches: [
      [rect("gone", "a0"), shape("half", { type: "rect", z: "a1" })],
      [shape("gone", { deleted: true })],
      [shape("bare", { type: "ellipse", geometry: { w: 30, h: 20 }, z: "a2" })],
    ],
  },
  {
    why: "a legacy line is a bare arrow, and a legacy opacity folds into colour and fill",
    batches: [
      [
        shape("line", {
          type: "line",
          geometry: { a: { x: 0, y: 0 }, b: { x: 40, y: 0 } },
          style: { color: "#C8102E", size: 2 },
          z: "a0",
        }),
        shape("faded", {
          type: "rect",
          geometry: { w: 10, h: 10 },
          style: { color: "#C8102E", size: 2, fill: "#ffffff", opacity: 0.5 },
          z: "a1",
        }),
      ],
    ],
  },
  {
    why: "a child composes under its frame's pose; a position-only child ignores rotation and scale",
    batches: [
      [
        frame("g", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0.5, y: 0.5 } }),
        rect("full", "a0", { parentId: "g" }),
        rect("anchored", "a1", {
          parentId: "g",
          transformInheritance: { rotation: false, scale: false },
        }),
        rect("scaleOnly", "a2", {
          parentId: "g",
          transformInheritance: { rotation: false, scale: true },
        }),
      ],
    ],
  },
  {
    why: "a frame that has not arrived, or was deleted, or lacks a pivot, binds nothing",
    batches: [
      [
        rect("early", "a0", { parentId: "later" }),
        frame("dead", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 } }),
        rect("onDead", "a1", { parentId: "dead" }),
        frame("partial", { pose: POSE, size: { w: 200, h: 100 } }),
        rect("onPartial", "a2", { parentId: "partial" }),
      ],
      [frame("dead", { deleted: true })],
    ],
  },
  {
    why: "a live pose replaces the stored one for every child",
    batches: [[windowFrame("w", "window:7"), rect("r", "a0", { parentId: "w" })]],
    live: { poses: [["w", { x: 50, y: 60, scaleX: 2, scaleY: 2, rotation: 0 }]] },
  },
  {
    why: "a pinned arrow takes its ends from their frames, a free end from its own transform, a missing frame keeps the point",
    batches: [
      [
        windowFrame("wa", "window:1#2/3"),
        windowFrame("wb", "window:2", { x: 700, y: 200, scaleX: 1, scaleY: 1, rotation: 0 }),
        arrow("both", "a0", {
          anchors: { a: { frameId: "wa", at: { x: 10, y: 20 } }, b: { frameId: "wb", at: { x: 0, y: 0 } } },
        }),
        arrow("oneEnd", "a1", { anchors: { a: null, b: { frameId: "wb", at: { x: 50, y: 50 } } } }),
        arrow("lost", "a2", { anchors: { a: { frameId: "nowhere", at: { x: 1, y: 1 } }, b: null } }),
        rect("notArrow", "a3", { anchors: { a: { frameId: "wa", at: { x: 0, y: 0 } }, b: null } }),
      ],
    ],
  },
  {
    why: "orphaned ink is left out; a connector only when every pinned end is gone",
    batches: [
      [
        windowFrame("x", "window:3"),
        windowFrame("y", "window:4"),
        rect("onX", "a0", { parentId: "x" }),
        rect("onY", "a1", { parentId: "y" }),
        arrow("half", "a2", {
          anchors: { a: { frameId: "x", at: { x: 0, y: 0 } }, b: { frameId: "y", at: { x: 5, y: 5 } } },
        }),
        arrow("whole", "a3", {
          anchors: { a: { frameId: "x", at: { x: 0, y: 0 } }, b: { frameId: "x", at: { x: 9, y: 9 } } },
        }),
      ],
    ],
    live: { orphans: ["x"] },
  },
  {
    why: "orphans come back when shown",
    batches: [[windowFrame("x", "window:3"), rect("onX", "a0", { parentId: "x" })]],
    live: { orphans: ["x"], showOrphans: true },
  },
  {
    why: "clips: a window's occlusion, an element's window, a connector in one window or two",
    batches: [
      [
        windowFrame("win", "window:5"),
        windowFrame("el", "window:5#1/2"),
        windowFrame("other", "window:6"),
        rect("onWin", "a0", { parentId: "win" }),
        rect("free", "a1"),
        arrow("inOne", "a2", {
          anchors: { a: { frameId: "win", at: { x: 0, y: 0 } }, b: { frameId: "el", at: { x: 5, y: 5 } } },
        }),
        arrow("acrossTwo", "a3", {
          anchors: { a: { frameId: "win", at: { x: 0, y: 0 } }, b: { frameId: "other", at: { x: 5, y: 5 } } },
        }),
        arrow("oneFree", "a4", { anchors: { a: { frameId: "win", at: { x: 0, y: 0 } }, b: null } }),
        rect("covered", "a5", { parentId: "other" }),
      ],
    ],
    live: {
      clips: [
        ["win", [{ x: 0, y: 0, w: 300, h: 200 }, { x: 300, y: 0, w: 50, h: 40 }]],
        ["el", [{ x: 10, y: 10, w: 20, h: 20 }]],
        ["other", []],
      ],
    },
  },
  {
    why: "a group on a window rides the window's live pose, a group in it composes through both, each link filtering its own frame",
    batches: [
      [
        windowFrame("win", "window:8"),
        frame("g", {
          pose: { x: 30, y: -20, scaleX: 1.25, scaleY: 0.8, rotation: -0.4 },
          size: { w: 80, h: 40 },
          pivot: { x: 0.5, y: 0.5 },
          parentId: "win",
          transformInheritance: { rotation: false, scale: false },
        }),
        frame("inner", {
          pose: { x: 5, y: 15, scaleX: 2, scaleY: 2, rotation: 0.9 },
          size: { w: 10, h: 10 },
          pivot: { x: 0, y: 0 },
          parentId: "g",
          transformInheritance: { rotation: true, scale: true },
        }),
        rect("inG", "a0", { parentId: "g" }),
        rect("inInner", "a1", { parentId: "inner" }),
        rect("anchoredInInner", "a2", {
          parentId: "inner",
          transformInheritance: { rotation: false, scale: false },
        }),
        arrow("pinnedToGroup", "a3", {
          anchors: { a: { frameId: "inner", at: { x: 1, y: 2 } }, b: { frameId: "win", at: { x: 0, y: 0 } } },
        }),
      ],
    ],
    live: {
      poses: [["win", { x: 120, y: 80, scaleX: 1.1, scaleY: 0.9, rotation: 0 }]],
      clips: [["win", [{ x: 0, y: 0, w: 400, h: 300 }]]],
    },
  },
  {
    why: "a cycle is broken at its newest link, read in one order",
    batches: [
      [
        frame("p", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 } }),
        frame("q", { pose: { ...POSE, x: 10 }, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 } }),
        frame("self", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 }, parentId: "self" }),
        rect("onP", "a0", { parentId: "p" }),
        rect("onQ", "a1", { parentId: "q" }),
        rect("onSelf", "a2", { parentId: "self" }),
      ],
      [frame("p", { parentId: "q", transformInheritance: { rotation: true, scale: true } }, stamp(PEER, 900))],
      [frame("q", { parentId: "p", transformInheritance: { rotation: true, scale: false } }, stamp(ME, 901))],
    ],
  },
  {
    why: "a cycle is broken at its newest link, read in the other order",
    batches: [
      [frame("q", { parentId: "p", transformInheritance: { rotation: true, scale: false } }, stamp(ME, 901))],
      [frame("p", { parentId: "q", transformInheritance: { rotation: true, scale: true } }, stamp(PEER, 900))],
      [
        frame("p", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 } }, stamp(ME, 902)),
        frame("q", { pose: { ...POSE, x: 10 }, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 } }, stamp(ME, 903)),
        rect("onP", "a0", { parentId: "p" }),
        rect("onQ", "a1", { parentId: "q" }),
      ],
    ],
  },
  {
    why: "a frame under a dead or missing parent reads as top-level, and a target's frame is a root whatever it names",
    batches: [
      [
        frame("gone", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0.5, y: 0.5 } }),
        frame("underGone", { pose: { ...POSE, x: 5 }, size: { w: 20, h: 20 }, pivot: { x: 0, y: 0 }, parentId: "gone" }),
        frame("underNothing", { pose: { ...POSE, y: 5 }, size: { w: 20, h: 20 }, pivot: { x: 0, y: 0 }, parentId: "nowhere" }),
        frame("host", { pose: POSE, size: { w: 200, h: 100 }, pivot: { x: 0, y: 0 } }),
        frame("win", {
          pose: { x: 3, y: 4, scaleX: 1, scaleY: 1, rotation: 0 },
          size: { w: 200, h: 100 },
          pivot: { x: 0, y: 0 },
          target: { kind: "window", id: "window:9" },
          parentId: "host",
        }),
        rect("a", "a0", { parentId: "underGone" }),
        rect("b", "a1", { parentId: "underNothing" }),
        rect("c", "a2", { parentId: "win" }),
      ],
      [frame("gone", { deleted: true })],
    ],
  },
  {
    why: "ink in a group on a window is orphaned with the window, and a connector pinned in its group shares the window's clip",
    batches: [
      [
        windowFrame("w1", "window:11"),
        windowFrame("w2", "window:12"),
        frame("g1", { pose: POSE, size: { w: 50, h: 50 }, pivot: { x: 0, y: 0 }, parentId: "w1" }),
        rect("grouped", "a0", { parentId: "g1" }),
        rect("onW2", "a1", { parentId: "w2" }),
        arrow("withinW1", "a2", {
          anchors: { a: { frameId: "g1", at: { x: 0, y: 0 } }, b: { frameId: "w1", at: { x: 9, y: 9 } } },
        }),
      ],
    ],
    live: {
      orphans: ["w2"],
      clips: [["w1", [{ x: 0, y: 0, w: 100, h: 100 }]]],
    },
  },
  {
    why: "a ruler is an aid, never ink",
    batches: [
      [
        rect("ink", "a0"),
        shape("ruler", {
          type: "ruler",
          geometry: { w: 300, h: 40, unit: "px" },
          style: STYLE,
          z: "a1",
        }),
      ],
    ],
  },
];

/** The renderer's half of a shape: what `drawScene` reads. The binding fields are the
 *  scene's business and already folded into `transform` and `geometry`. */
function renderable(s: { id: string; type: string; transform: unknown; geometry: unknown; style: unknown; z: string }) {
  return { id: s.id, type: s.type, transform: s.transform, geometry: s.geometry, style: s.style, z: s.z };
}

/** What the file holds; `scene.parity.test.ts` compares it with the file to catch a stale one. */
export const out = CASES.map(({ why, batches, live }) => {
  const scene = new Scene();
  for (const batch of batches) scene.applyBatch(batch);
  if (live?.poses) scene.previewFramePoses(live.poses);
  if (live?.clips) scene.previewFrameClips(live.clips);
  if (live?.orphans) scene.previewFrameOrphans(live.orphans);
  if (live?.showOrphans) scene.showOrphans(true);
  const resolved = scene.resolvedShapes();
  const clips: Record<string, FrameRect[] | null> = {};
  for (const s of scene.shapes()) clips[s.id] = scene.clipOf(s);
  return { why, batches, live: live ?? {}, resolved: resolved.map(renderable), clips };
});

if (import.meta.main) {
  const path = fileURLToPath(new URL("./scene.fixtures.json", import.meta.url));
  writeFileSync(path, `${JSON.stringify(out, null, 1)}\n`);
  process.stdout.write(`wrote ${out.length} cases to ${path}\n`);
}
