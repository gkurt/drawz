/**
 * Writes {@link ./golden}: the scenes authored here, the pictures they place, and where the
 * writing in them is laid out; then the picture of each scene as `crates/draw` paints it, the
 * renderer every surface paints with (`golden.rs`'s `write_the_goldens`). `golden.rs` holds
 * the renderer to those pictures, and to this package's text layout, which the controller
 * still decides.
 *
 * ```bash
 * bun run src/render/golden.gen.ts
 * ```
 *
 * Recording declares that the renderer changed on purpose. Running it to make a red test
 * green, without reading what moved, is the one thing this file is not for.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createCanvas, GlobalFonts, type Canvas } from "@napi-rs/canvas";

import { textFaceOf, toStrokePoints, type Point, type Shape, type Style, type Transform } from "#src/model/shapes.ts";
import { fromTRS } from "#src/model/matrix.ts";
import { setCanvasFactory, type ScratchCanvas } from "./canvas.ts";
import { aliasSystemUiFace } from "./fonts.ts";
import { baselineOffset, textFont, textLayout } from "./measure.ts";
import type { ShapeClip } from "./live.ts";

const OUT = fileURLToPath(new URL("./golden/", import.meta.url));
const MANIFEST = fileURLToPath(new URL("../../Cargo.toml", import.meta.url));
const FACE = fileURLToPath(new URL("../../crates/draw/fonts/PatrickHand-Regular.woff2", import.meta.url));

// What a browser supplies and Bun does not: the engine's canvases, for the measuring context
// (`measure.ts`). No document, so the first baseline comes from the canvas's own metrics,
// which is also the only answer the Rust side can give.
setCanvasFactory((w, h) => createCanvas(w, h) as unknown as ScratchCanvas);
GlobalFonts.register(readFileSync(FACE), "Patrick Hand");
aliasSystemUiFace(GlobalFonts);

let serial = 0;
function shape(
  type: Shape["type"],
  geometry: object,
  style: Partial<Style>,
  transform: Transform = [1, 0, 0, 1, 0, 0],
): Shape {
  serial += 1;
  return {
    id: `s${serial}`,
    type,
    transform,
    // A stroke is authored as samples and stored as the columns a document keeps.
    geometry: (type === "stroke" ? { points: toStrokePoints((geometry as { points: Point[] }).points) } : geometry) as Shape["geometry"],
    style: { color: "#C8102E", size: 4, ...style },
    z: `a${serial}`,
    parentId: null,
    transformInheritance: { rotation: true, scale: true },
    deleted: false,
  };
}

/** A wobbly line through `from`..`to`, the way a hand draws one, with pressure or without. */
function scribble(
  from: [number, number],
  to: [number, number],
  n: number,
  wobble: number,
  pressure: boolean,
): { x: number; y: number; p?: number }[] {
  const out: { x: number; y: number; p?: number }[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const x = from[0] + (to[0] - from[0]) * t;
    const y = from[1] + (to[1] - from[1]) * t + Math.sin(t * Math.PI * 3) * wobble;
    out.push(pressure ? { x, y, p: 0.3 + 0.6 * Math.sin(t * Math.PI) } : { x, y });
  }
  return out;
}

/** A picture with edges and colour in it, so a misplaced or resampled one shows. */
function picture(w: number, h: number): Canvas {
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, "#1d4ed8");
  g.addColorStop(1, "#f59e0b");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  for (let y = 0; y < h; y += 16) {
    for (let x = (y / 16) % 2 ? 16 : 0; x < w; x += 32) ctx.fillRect(x, y, 16, 16);
  }
  ctx.strokeStyle = "#111111";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, h);
  ctx.stroke();
  return c;
}

interface Scene {
  why: string;
  name: string;
  /** CSS px; the raster is this times `dpr`. */
  width: number;
  height: number;
  dpr: number;
  shapes: Shape[];
  /** `neutral`, `punch`, or `backdrop` (the {@link BACKDROP} picture over the whole target). */
  mosaic: "neutral" | "punch" | "backdrop";
  /** Per shape id, where it may paint. */
  clips?: Record<string, ShapeClip>;
}

const PICTURES = { "picture.png": picture(160, 96), "backdrop.png": picture(600, 390) };
const BACKDROP = "backdrop.png";

const SCENES: Scene[] = [
  {
    why: "freehand with and without pressure, a dot, two points, a corner, a highlighter",
    name: "strokes",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("stroke", { points: scribble([60, 80], [520, 120], 40, 30, true) }, { size: 8 }),
      shape("stroke", { points: scribble([60, 220], [520, 200], 60, 20, false) }, { color: "#2563eb", size: 6 }),
      shape("stroke", { points: [{ x: 700, y: 100 }] }, { color: "#16a34a", size: 12 }),
      shape("stroke", { points: [{ x: 760, y: 90 }, { x: 900, y: 160 }] }, { color: "#111111", size: 5 }),
      shape(
        "stroke",
        {
          points: [
            { x: 620, y: 320 },
            { x: 700, y: 240 },
            { x: 780, y: 330 },
            { x: 860, y: 240 },
            { x: 940, y: 330 },
          ],
        },
        { color: "#9333ea", size: 7 },
      ),
      shape("stroke", { points: scribble([80, 420], [900, 440], 50, 8, false) }, { color: "#facc1566", size: 28 }),
      shape(
        "stroke",
        { points: scribble([0, 0], [300, 0], 24, 12, true) },
        { color: "#0f766e", size: 5 },
        fromTRS(200, 560, 1.2, 0.8, -0.3),
      ),
    ],
  },
  {
    why: "segments straight and bowed, every marker, cut spans, a tap that draws nothing",
    name: "segments",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("arrow", { a: { x: 60, y: 60 }, b: { x: 440, y: 90 } }, { size: 4 }),
      shape(
        "arrow",
        { a: { x: 60, y: 180 }, b: { x: 440, y: 180 }, curve: { t: 0.5, u: 0.25 } },
        { color: "#2563eb", size: 5, markers: { a: "circle", b: "triangle", mid: "arrow" } },
      ),
      shape(
        "arrow",
        { a: { x: 520, y: 60 }, b: { x: 940, y: 200 } },
        { color: "#16a34a", size: 6, markers: { a: "dot", b: "bar", mid: "none" } },
      ),
      shape(
        "arrow",
        { a: { x: 60, y: 320 }, b: { x: 440, y: 420 }, cuts: [[0.3, 0.45], [0.7, 0.8]] },
        { color: "#9333ea", size: 8 },
      ),
      shape(
        "arrow",
        { a: { x: 520, y: 330 }, b: { x: 940, y: 330 }, curve: { t: 0.4, u: -0.3 }, cuts: [[0, 0.2], [0.55, 0.6]] },
        { color: "#ea580c", size: 6, markers: { a: "triangle", b: "arrow", mid: "dot" } },
      ),
      shape("arrow", { a: { x: 700, y: 560 }, b: { x: 701, y: 560 } }, { size: 6 }),
      shape(
        "arrow",
        { a: { x: 0, y: 0 }, b: { x: 200, y: 0 } },
        { color: "#111111", size: 3, markers: { a: "bar", b: "circle", mid: "triangle" } },
        fromTRS(120, 560, 1, 1, 0.4),
      ),
    ],
  },
  {
    why: "boxes: fills, a turned and stretched outline of one width, cut outlines, a band",
    name: "boxes",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("highlight", { w: 380, h: 60 }, { color: "#fde04788" }, [1, 0, 0, 1, 40, 520]),
      shape("rect", { w: 260, h: 160 }, { size: 4, fill: "#fecaca" }, [1, 0, 0, 1, 40, 40]),
      shape("rect", { w: 200, h: 100 }, { color: "#2563eb", size: 5 }, fromTRS(420, 80, 1.6, 0.7, 0.35)),
      shape("rect", { w: 220, h: 140 }, { color: "#111111", size: 6, fill: null, }, [1, 0, 0, 1, 740, 40]),
      shape(
        "rect",
        { w: 220, h: 140, cuts: [[0.1, 0.2], [0.6, 0.85]] },
        { color: "#9333ea", size: 6 },
        [1, 0, 0, 1, 40, 300],
      ),
      shape("ellipse", { w: 240, h: 150 }, { color: "#16a34a", size: 5, fill: "#bbf7d0aa" }, [1, 0, 0, 1, 360, 300]),
      shape(
        "ellipse",
        { w: 200, h: 200, cuts: [[0, 0.15], [0.5, 0.6]] },
        { color: "#ea580c", size: 7 },
        fromTRS(700, 300, 1.2, 0.8, 0.5),
      ),
    ],
  },
  {
    why: "writing measured and fitted, turned, light and dark, and numbered badges",
    name: "text",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("text", { text: "Hello, drawzee!\nSecond line", w: 260, h: 86 }, { color: "#C8102E", fontSize: 36 }, [1, 0, 0, 1, 40, 40]),
      shape("text", { text: "light ink", w: 160, h: 48 }, { color: "#fde047", fontSize: 40 }, [1, 0, 0, 1, 40, 200]),
      shape(
        "text",
        { text: "fitted into\na drawn box", w: 300, h: 90, constrained: true },
        { color: "#2563eb", fontSize: 60 },
        fromTRS(400, 60, 1.5, 1, 0),
      ),
      shape("text", { text: "turned", w: 120, h: 44 }, { color: "#111111", fontSize: 36 }, fromTRS(620, 260, 1, 1, -0.4)),
      shape(
        "text",
        { text: "a long line in a narrow box", w: 160, h: 160, constrained: true },
        { color: "#0f766e", fontSize: 60 },
        fromTRS(760, 420, 1.2, 0.9, 0),
      ),
      shape("text", { text: "a\n\nblank line", w: 150, h: 130 }, { color: "#9333ea", fontSize: 30 }, [1, 0, 0, 1, 40, 320]),
      shape("counter", { n: 1, r: 18 }, { color: "#C8102E" }, [1, 0, 0, 1, 400, 420]),
      shape("counter", { n: 12, r: 24 }, { color: "#fde047" }, [1, 0, 0, 1, 480, 420]),
      shape("counter", { n: 7, r: 14 }, { color: "#2563eb" }, fromTRS(600, 430, 1.5, 1.5, 0.3)),
    ],
  },
  {
    why: "mosaics over a backdrop: blocks, blur, honeycomb, a scrim, ink under and over",
    name: "mosaic",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("mosaic", { w: 260, h: 200 }, { mosaic: { effect: "mosaic", strength: 4 } }, [1, 0, 0, 1, 40, 40]),
      shape("mosaic", { w: 260, h: 200 }, { mosaic: { effect: "blur", strength: 5 } }, [1, 0, 0, 1, 360, 40]),
      shape("mosaic", { w: 260, h: 200 }, { mosaic: { effect: "honeycomb", strength: 6 } }, [1, 0, 0, 1, 680, 40]),
      shape(
        "mosaic",
        { w: 300, h: 180 },
        { mosaic: { effect: "mosaic", strength: 8, scrim: 0.5 }, background: "#F6F2EC" },
        fromTRS(200, 330, 1, 1, 0.2),
      ),
      shape("arrow", { a: { x: 560, y: 400 }, b: { x: 900, y: 560 } }, { size: 6 }),
    ],
  },
  {
    why: "a mosaic with no backdrop hides the ink under it on a flat ground",
    name: "mosaic-neutral",
    width: 300,
    height: 195,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("rect", { w: 800, h: 500 }, { size: 4, fill: "#bfdbfe" }, [1, 0, 0, 1, 100, 100]),
      shape("mosaic", { w: 400, h: 300 }, { mosaic: { effect: "mosaic", strength: 4 } }, [1, 0, 0, 1, 600, 350]),
    ],
  },
  {
    why: "punched, a mosaic pixelates the ink under it over nothing, for the picture's owner to fill",
    name: "mosaic-punch",
    width: 300,
    height: 195,
    dpr: 1,
    mosaic: "punch",
    shapes: [
      shape("rect", { w: 800, h: 500 }, { size: 4, fill: "#bfdbfe" }, [1, 0, 0, 1, 100, 100]),
      shape("mosaic", { w: 400, h: 300 }, { mosaic: { effect: "blur", strength: 4 } }, [1, 0, 0, 1, 200, 150]),
    ],
  },
  {
    why: "the eraser's holes in mosaics: the ink and the picture under them left as they are",
    name: "mosaic-erased",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("text", { text: "account 4417\nkey a8f3-11c9", w: 420, h: 220 }, { color: "#1d4ed8", fontSize: 72 }, [1, 0, 0, 1, 90, 90]),
      shape(
        "mosaic",
        {
          w: 400,
          h: 260,
          erased: [
            { rx: 0.06, ry: 0.0923, points: [[0.05, 0.2], [0.5, 0.6], [0.95, 0.4]] },
            { rx: 0.06, ry: 0.0923, points: [[0.8, 0.15]] },
          ],
        },
        { mosaic: { effect: "mosaic", strength: 4 } },
        [1, 0, 0, 1, 100, 80],
      ),
      shape(
        "mosaic",
        { w: 360, h: 240, erased: [{ rx: 0.05, ry: 0.075, points: [[0, 0.5], [1, 0.5]] }] },
        { mosaic: { effect: "honeycomb", strength: 6, scrim: 0.4 }, background: "#F6F2EC" },
        fromTRS(820, 140, 1, 1, 0.3),
      ),
      shape("arrow", { a: { x: 300, y: 600 }, b: { x: 700, y: 200 } }, { size: 6 }),
    ],
  },
  {
    why: "punched, a mosaic's hole keeps the ink under it crisp for the picture's owner to show through",
    name: "mosaic-erased-punch",
    width: 300,
    height: 195,
    dpr: 1,
    mosaic: "punch",
    shapes: [
      shape("text", { text: "4417 0921\n8830 1157", w: 420, h: 260 }, { color: "#1d4ed8", fontSize: 90 }, [1, 0, 0, 1, 190, 160]),
      shape(
        "mosaic",
        { w: 400, h: 300, erased: [{ rx: 0.1, ry: 0.133, points: [[0.1, 0.9], [0.9, 0.1]] }] },
        { mosaic: { effect: "mosaic", strength: 8 } },
        [1, 0, 0, 1, 200, 150],
      ),
    ],
  },
  {
    why: "rounded mosaics: corners in page units however stretched or turned, a hole through one, the picture's own corners left",
    name: "mosaic-rounded",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("text", { text: "account 4417\nkey a8f3-11c9", w: 420, h: 220 }, { color: "#1d4ed8", fontSize: 72 }, [1, 0, 0, 1, 90, 90]),
      shape("mosaic", { w: 400, h: 260 }, { mosaic: { effect: "mosaic", strength: 4 }, radius: 60 }, [1, 0, 0, 1, 100, 80]),
      shape(
        "mosaic",
        { w: 120, h: 100, erased: [{ rx: 0.1, ry: 0.1, points: [[0, 0.5], [1, 0.5]] }] },
        { mosaic: { effect: "honeycomb", strength: 6, scrim: 0.4 }, background: "#F6F2EC", radius: 40 },
        fromTRS(820, 140, 3, 2, 0.3),
      ),
      shape("mosaic", { w: 300, h: 160 }, { mosaic: { effect: "blur", strength: 6 }, radius: 999 }, [1, 0, 0, 1, 560, 420]),
    ],
  },
  {
    why: "punched, a rounded mosaic leaves its corners' ink as it was for the picture's owner to show",
    name: "mosaic-rounded-punch",
    width: 300,
    height: 195,
    dpr: 1,
    mosaic: "punch",
    shapes: [
      shape("text", { text: "4417 0921\n8830 1157", w: 420, h: 260 }, { color: "#1d4ed8", fontSize: 90 }, [1, 0, 0, 1, 190, 160]),
      shape("mosaic", { w: 400, h: 300 }, { mosaic: { effect: "mosaic", strength: 8 }, radius: 110 }, [1, 0, 0, 1, 200, 150]),
    ],
  },
  {
    why: "pictures whole and fitted into a drawn box, and ink clipped to what is not covered",
    name: "images-clips",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("image", { src: "picture.png", w: 320, h: 192 }, {}, [1, 0, 0, 1, 40, 40]),
      shape("image", { src: "picture.png", w: 300, h: 300, constrained: true }, {}, fromTRS(420, 40, 1.4, 0.8, 0.1)),
      shape("rect", { w: 400, h: 200 }, { size: 8, fill: "#fecaca" }, [1, 0, 0, 1, 60, 340]),
      shape("stroke", { points: scribble([520, 380], [940, 420], 30, 30, true) }, { size: 10 }),
      shape("ellipse", { w: 200, h: 120 }, { size: 6, fill: "#bbf7d0" }, [1, 0, 0, 1, 760, 500]),
    ],
    clips: {},
  },
  {
    why: "a surface at twice the density: every size in device pixels doubles, the mosaic's too",
    name: "dpr2",
    width: 300,
    height: 195,
    dpr: 2,
    mosaic: "backdrop",
    shapes: [
      shape("stroke", { points: scribble([60, 80], [520, 120], 40, 30, true) }, { size: 8 }),
      shape("rect", { w: 260, h: 160 }, { size: 4, fill: "#fecaca" }, fromTRS(560, 60, 1, 1, 0.2)),
      shape("text", { text: "dense", w: 120, h: 44 }, { color: "#2563eb", fontSize: 36 }, [1, 0, 0, 1, 60, 300]),
      shape("mosaic", { w: 300, h: 200 }, { mosaic: { effect: "honeycomb", strength: 4 } }, [1, 0, 0, 1, 380, 360]),
      shape("arrow", { a: { x: 60, y: 560 }, b: { x: 360, y: 440 } }, { size: 5, markers: { a: "dot", b: "triangle", mid: "none" } }),
    ],
  },
  {
    why: "dashes and dots, rounded corners whole and cut, elbows, the highlight's lines, ink's options",
    name: "styles",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("rect", { w: 200, h: 120 }, { color: "#2563eb", size: 4, dash: "dashed" }, [1, 0, 0, 1, 30, 30]),
      shape("ellipse", { w: 180, h: 120 }, { color: "#16a34a", size: 6, dash: "dotted" }, [1, 0, 0, 1, 260, 30]),
      shape("rect", { w: 200, h: 120 }, { size: 5, fill: "#fecaca", radius: 24 }, fromTRS(480, 30, 1.2, 1, 0.2)),
      shape(
        "rect",
        { w: 180, h: 120, cuts: [[0.05, 0.2], [0.6, 0.7]] },
        { color: "#9333ea", size: 6, radius: 40 },
        [1, 0, 0, 1, 760, 30],
      ),
      shape("arrow", { a: { x: 30, y: 220 }, b: { x: 300, y: 300 } }, { size: 4, dash: "dashed" }),
      shape(
        "arrow",
        { a: { x: 330, y: 200 }, b: { x: 560, y: 320 }, curve: { t: 0.5, u: 0.3 } },
        { color: "#0f766e", size: 5, dash: "dotted", markers: { a: "dot", b: "triangle", mid: "none" } },
      ),
      shape(
        "arrow",
        { a: { x: 600, y: 200 }, b: { x: 940, y: 320 }, curve: { t: 0.5, u: 0.3 } },
        { color: "#ea580c", size: 5, route: "elbow", markers: { a: "circle", b: "arrow", mid: "arrow" } },
      ),
      shape(
        "arrow",
        { a: { x: 60, y: 340 }, b: { x: 160, y: 560 } },
        { color: "#111111", size: 4, route: "elbow", dash: "dashed", markers: { a: "none", b: "triangle", mid: "bar" } },
      ),
      shape("highlight", { w: 200, h: 40 }, { color: "#2563eb59", band: "underline" }, [1, 0, 0, 1, 220, 360]),
      shape("highlight", { w: 200, h: 40 }, { color: "#C8102E", band: "strike" }, [1, 0, 0, 1, 220, 420]),
      shape("highlight", { w: 200, h: 40 }, { color: "#16a34a59", band: "box" }, [1, 0, 0, 1, 220, 480]),
      shape(
        "stroke",
        { points: scribble([460, 380], [940, 400], 40, 20, true) },
        { color: "#2563eb", size: 10, ink: { smoothing: 0.5, taper: 0, pressure: 0 } },
      ),
      shape(
        "stroke",
        { points: scribble([460, 460], [940, 480], 40, 20, true) },
        { color: "#9333ea", size: 12, ink: { smoothing: 0.5, taper: 0.6, pressure: 0.6 } },
      ),
      shape(
        "stroke",
        { points: scribble([460, 540], [940, 560], 40, 30, false) },
        { color: "#111111", size: 6, ink: { smoothing: 0.9, taper: 0.3, pressure: 0 } },
      ),
    ],
  },
  {
    why: "badges filled and outlined, round and square, counting in numbers and letters",
    name: "badges",
    width: 300,
    height: 195,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("counter", { n: 3, r: 30 }, { color: "#C8102E", badge: { look: "outline", shape: "circle", count: "numbers" } }, [1, 0, 0, 1, 40, 40]),
      shape("counter", { n: 4, r: 30 }, { color: "#2563eb", badge: { look: "filled", shape: "square", count: "numbers" } }, [1, 0, 0, 1, 160, 40]),
      shape("counter", { n: 27, r: 30 }, { color: "#fde047", badge: { look: "filled", shape: "circle", count: "letters" } }, [1, 0, 0, 1, 280, 40]),
      shape("counter", { n: 2, r: 30 }, { color: "#16a34a", badge: { look: "outline", shape: "square", count: "letters" } }, fromTRS(420, 40, 1.4, 1.4, 0.3)),
      shape("counter", { n: 1, r: 40 }, { color: "#111111", badge: { look: "outline", shape: "circle", count: "numbers" } }, [1, 0, 0, 1, 60, 220]),
    ],
  },
  {
    why: "finishes: a sticker edge, hard and soft shadows, a framed and rounded picture",
    name: "finishes",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("rect", { w: 220, h: 140 }, { color: "#2563eb", size: 6, finish: "sticker" }, [1, 0, 0, 1, 40, 40]),
      shape("ellipse", { w: 200, h: 140 }, { size: 4, fill: "#fde047", finish: "shadow" }, fromTRS(320, 40, 1, 1, 0.2)),
      shape("arrow", { a: { x: 600, y: 60 }, b: { x: 900, y: 200 } }, { size: 8, finish: "sticker" }),
      shape("stroke", { points: scribble([60, 300], [500, 340], 30, 30, true) }, { color: "#16a34a", size: 10, finish: "soft" }),
      shape(
        "image",
        { src: "picture.png", w: 320, h: 192 },
        { color: "#ffffff", radius: 24, border: 8, finish: "soft" },
        [1, 0, 0, 1, 560, 300],
      ),
      shape("image", { src: "picture.png", w: 160, h: 96 }, { color: "#111111", border: 4 }, fromTRS(120, 420, 1.5, 1.5, 0)),
    ],
  },
  {
    why: "writing set bold, centred and right, on a pill and in an outline, and finished",
    name: "text-options",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("text", { text: "Bold and\ncentred line", w: 220, h: 86 }, { color: "#C8102E", fontSize: 36, bold: true, align: "center" }, [1, 0, 0, 1, 60, 60]),
      shape("text", { text: "On a pill", w: 150, h: 48 }, { color: "#111111", fontSize: 40, plate: "pill" }, [1, 0, 0, 1, 420, 60]),
      shape("text", { text: "Outlined", w: 140, h: 48 }, { color: "#2563eb", fontSize: 40, plate: "outline" }, fromTRS(700, 80, 1, 1, 0.15)),
      shape(
        "text",
        { text: "set to the right\nof its box", w: 360, h: 120, constrained: true },
        { color: "#fde047", fontSize: 44, align: "right", plate: "pill" },
        [1, 0, 0, 1, 60, 300],
      ),
      shape("text", { text: "stuck on", w: 130, h: 48 }, { color: "#0f766e", fontSize: 40, finish: "sticker" }, [1, 0, 0, 1, 560, 400]),
    ],
  },
  {
    why: "spotlights dimming everything but two openings, and a magnifier over the backdrop",
    name: "spotlight-lens",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("spotlight", { w: 260, h: 180 }, { color: "#0000008c", spot: "rect" }, [1, 0, 0, 1, 60, 60]),
      shape("spotlight", { w: 220, h: 220 }, { color: "#0000008c", spot: "ellipse" }, [1, 0, 0, 1, 260, 160]),
      shape("arrow", { a: { x: 600, y: 80 }, b: { x: 420, y: 160 } }, { size: 6 }),
      shape("magnifier", { a: { x: 700, y: 420 }, b: { x: 860, y: 260 }, r: 90 }, { color: "#ffffff", size: 4, zoom: 3 }),
    ],
  },
  {
    why: "stamps of every glyph, light and dark, and callouts whose tails leave every side",
    name: "stamps-callouts",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("stamp", { r: 30 }, { color: "#16a34a", stamp: "check" }, [1, 0, 0, 1, 40, 40]),
      shape("stamp", { r: 30 }, { color: "#C8102E", stamp: "cross" }, [1, 0, 0, 1, 120, 40]),
      shape("stamp", { r: 30 }, { color: "#fde047", stamp: "warning" }, [1, 0, 0, 1, 200, 40]),
      shape("stamp", { r: 30 }, { color: "#2563eb", stamp: "question" }, fromTRS(280, 40, 1.4, 1.4, 0.2)),
      shape("text", { text: "Look here", w: 160, h: 48, tail: { x: -60, y: 140 } }, { color: "#C8102E", fontSize: 40, plate: "bubble" }, [1, 0, 0, 1, 560, 60]),
      shape("text", { text: "Over to the right", w: 260, h: 48, tail: { x: 420, y: 30 } }, { color: "#111111", fontSize: 40, plate: "bubble" }, [1, 0, 0, 1, 60, 300]),
      shape("text", { text: "Up", w: 60, h: 48, tail: { x: 30, y: -120 } }, { color: "#fde047", fontSize: 40, plate: "bubble" }, [1, 0, 0, 1, 700, 480]),
    ],
  },
  {
    why: "magnifiers: a rectangular lens, a rimless round one, and a wide rimmed one",
    name: "lenses",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("magnifier", { a: { x: 160, y: 140 }, b: { x: 520, y: 200 }, r: 150, ry: 70 }, { color: "#C8102E", size: 4, zoom: 2, lensShape: "rect" }),
      shape("magnifier", { a: { x: 720, y: 420 }, b: { x: 260, y: 560 }, r: 90 }, { color: "#ffffff", size: 0, zoom: 3 }),
      shape("magnifier", { a: { x: 900, y: 120 }, b: { x: 980, y: 520 }, r: 60, ry: 120 }, { color: "#111111", size: 8, zoom: 4, lensShape: "rect" }),
    ],
  },
  {
    why: "rounded corners on a spotlight's opening and a rectangular lens, and a stretched elliptical lens",
    name: "rounded-lenses",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("spotlight", { w: 300, h: 200 }, { color: "#0000008c", spot: "rect", radius: 48 }, [1, 0, 0, 1, 40, 40]),
      shape("magnifier", { a: { x: 200, y: 140 }, b: { x: 560, y: 220 }, r: 140, ry: 80 }, { color: "#C8102E", size: 4, zoom: 2, lensShape: "rect", radius: 36 }),
      shape("magnifier", { a: { x: 820, y: 160 }, b: { x: 360, y: 560 }, r: 160, ry: 70 }, { color: "#111111", size: 6, zoom: 3 }),
    ],
  },
  {
    why: "secondary colours set by hand: a pill's and a bubble's ground, a label's halo, badges' digits and ground, stamps' edges",
    name: "secondary",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "neutral",
    shapes: [
      shape("text", { text: "pill", w: 90, h: 48 }, { color: "#111111", fontSize: 40, plate: "pill", fill: "#fde047" }, [1, 0, 0, 1, 60, 60]),
      shape("text", { text: "Look", w: 100, h: 48, tail: { x: -40, y: 120 } }, { color: "#C8102E", fontSize: 40, plate: "bubble", fill: "#dbeafe" }, [1, 0, 0, 1, 300, 60]),
      shape("text", { text: "halo", w: 100, h: 48 }, { color: "#ffffff", fontSize: 40, fill: "#2563eb" }, [1, 0, 0, 1, 620, 60]),
      shape("counter", { r: 36, n: 3 }, { color: "#16a34a", fill: "#fde047" }, [1, 0, 0, 1, 80, 420]),
      shape("counter", { r: 36, n: 7 }, { color: "#2563eb", fill: "#fce7f3", badge: { look: "outline", shape: "circle", count: "numbers" } }, [1, 0, 0, 1, 200, 420]),
      shape("stamp", { r: 40 }, { color: "#C8102E", fill: "#111111", stamp: "cross" }, [1, 0, 0, 1, 360, 420]),
      shape("stamp", { r: 40 }, { color: "#111111", fill: "#fde047", stamp: "warning" }, [1, 0, 0, 1, 480, 420]),
    ],
  },
  {
    why: "the paint order decides what a mosaic hides: ink under it is pixelated, ink over it is not, and a lens over it enlarges the mosaic",
    name: "mosaic-order",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      // Under the mosaic, so it is pixelated with the picture.
      shape("ellipse", { w: 300, h: 240 }, { size: 12, fill: "#bbf7d0" }, [1, 0, 0, 1, 120, 120]),
      shape("mosaic", { w: 420, h: 320 }, { mosaic: { effect: "mosaic", strength: 6 } }, [1, 0, 0, 1, 80, 80]),
      shape("arrow", { a: { x: 100, y: 500 }, b: { x: 460, y: 160 } }, { size: 8 }),
      shape("magnifier", { a: { x: 300, y: 250 }, b: { x: 760, y: 380 }, r: 160 }, { color: "#111111", size: 4, zoom: 2 }),
    ],
  },
  {
    why: "finishes in a chosen colour and size: a wide coloured edge, long and blurred coloured shadows, one cast from off the canvas",
    name: "finishes-chosen",
    width: 600,
    height: 390,
    dpr: 1,
    mosaic: "backdrop",
    shapes: [
      shape("rect", { w: 220, h: 140 }, { color: "#2563eb", size: 2, finish: "sticker", finishColor: "#fde047", finishSize: 16 }, [1, 0, 0, 1, 60, 60]),
      shape("ellipse", { w: 200, h: 140 }, { size: 4, fill: "#ffffff", finish: "shadow", finishColor: "#C8102Ecc", finishSize: 24 }, [1, 0, 0, 1, 380, 60]),
      shape("arrow", { a: { x: 700, y: 120 }, b: { x: 940, y: 300 } }, { size: 8, finish: "soft", finishColor: "#2563eb", finishSize: 24 }),
      shape("rect", { w: 300, h: 120 }, { color: "#16a34a", size: 6, fill: "#16a34a", finish: "shadow", finishSize: 24 }, [1, 0, 0, 1, 80, -125]),
      shape("text", { text: "chosen", w: 130, h: 48 }, { color: "#0f766e", fontSize: 40, finish: "sticker", finishColor: "#111111", finishSize: 2 }, [1, 0, 0, 1, 120, 400]),
    ],
  },
];

// The clip scene's rectangle and stroke each lose a part to something over them; the ellipse is covered outright.
{
  const scene = SCENES.find((s) => s.name === "images-clips")!;
  const [, , rect, stroke, ellipse] = scene.shapes;
  scene.clips = {
    [rect!.id]: [
      { x: 60, y: 340, w: 150, h: 200 },
      { x: 260, y: 440, w: 200, h: 100 },
    ],
    [stroke!.id]: [{ x: 500, y: 300, w: 250, h: 200 }],
    [ellipse!.id]: [],
  };
}

function main(): void {
  mkdirSync(OUT, { recursive: true });
  for (const [file, canvas] of Object.entries(PICTURES)) {
    writeFileSync(OUT + file, canvas.toBuffer("image/png"));
  }
  // Where each text shape's writing goes, in numbers: a picture cannot hold layout to less
  // than the pixel napi-rs rounds text to, and these are what decide it.
  const measure = createCanvas(1, 1).getContext("2d") as unknown as CanvasRenderingContext2D;
  const layouts = SCENES.flatMap((scene) => scene.shapes)
    .filter((s) => s.type === "text")
    .map((s) => {
      const layout = textLayout(s);
      const face = textFaceOf(s.style);
      measure.font = textFont(layout.fontSize, face);
      return { id: s.id, ...layout, baseline: baselineOffset(measure, layout.fontSize, 0, face) };
    });
  const fixture = { backdrop: BACKDROP, scenes: SCENES, layouts };
  writeFileSync(OUT + "scenes.json", `${JSON.stringify(fixture, null, 2)}\n`);
  // The pictures, as the renderer paints the scenes just written.
  execFileSync(
    "cargo",
    ["test", "--manifest-path", MANIFEST, "-p", "drawzee", "--lib", "write_the_goldens", "--", "--ignored"],
    { stdio: "inherit" },
  );
  console.log(`wrote ${SCENES.length} scenes and their pictures to ${OUT}`);
}

main();
