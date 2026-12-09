import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { type CaptureAnnotation, exportAnnotations } from './export.ts';
import { ANCHOR_INHERITANCE, type EndpointAnchors, type FramePose, GROUP_INHERITANCE, type TransformInheritance } from './model/frames.ts';
import { fromTRS, translation } from './model/matrix.ts';
import { Scene } from './model/scene.ts';
import {
  BARE_MARKERS,
  type Geometry,
  IDENTITY_TRANSFORM,
  type MosaicStyle,
  type SegmentMarkers,
  type ShapeType,
  toStrokePoints,
} from './model/shapes.ts';
import { applyTransform } from './render/geometry.ts';

function expectType<T extends CaptureAnnotation['type']>(
  annotation: CaptureAnnotation | undefined,
  type: T,
): Extract<CaptureAnnotation, { type: T }> {
  if (!annotation || annotation.type !== type) assert.fail(`expected a ${type} annotation, got ${annotation?.type}`);

  return annotation as Extract<CaptureAnnotation, { type: T }>;
}

let clock = 0;
function put(
  scene: Scene,
  id: string,
  type: ShapeType,
  geometry: Geometry,
  extra: {
    color?: string;
    fill?: string;
    background?: string;
    size?: number;
    x?: number;
    y?: number;
    parentId?: string;
    inheritance?: TransformInheritance;
    anchors?: EndpointAnchors;
    markers?: SegmentMarkers;
    mosaic?: MosaicStyle;
    radius?: number;
  } = {},
): void {
  clock += 1;
  scene.applyPut({
    id,
    stamp: { c: clock, a: 't' },
    fields: {
      type,
      transform: translation(extra.x ?? 0, extra.y ?? 0),
      geometry,
      style: {
        color: extra.color ?? '#cc2222',
        size: extra.size ?? 4,
        ...(extra.fill ? { fill: extra.fill } : {}),
        ...(extra.background ? { background: extra.background } : {}),
        ...(extra.markers ? { markers: extra.markers } : {}),
        ...(extra.mosaic ? { mosaic: extra.mosaic } : {}),
        ...(extra.radius !== undefined && extra.radius !== 0 && !Number.isNaN(extra.radius) ? { radius: extra.radius } : {}),
      },
      z: `z${clock}`,
      parentId: extra.parentId ?? null,
      transformInheritance: extra.inheritance ?? GROUP_INHERITANCE,
      anchors: extra.anchors ?? null,
      deleted: false,
    },
  });
}

/** A reference frame with a 200×100 base box and a center pivot pinned at pose x/y. */
function putFrame(scene: Scene, id: string, pose: Partial<FramePose> = {}): void {
  clock += 1;
  scene.applyPut({
    kind: 'frame',
    id,
    stamp: { c: clock, a: 't' },
    fields: {
      pose: { x: 500, y: 300, scaleX: 1, scaleY: 1, rotation: 0, ...pose },
      size: { w: 200, h: 100 },
      pivot: { x: 0.5, y: 0.5 },
      deleted: false,
    },
  });
}

function circle(cx: number, cy: number, r: number, n = 24) {
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * 2 * Math.PI;
    return { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) };
  });
}

describe('exportAnnotations', () => {
  it('a highlight exports its band and the words under it', () => {
    clock = 0;
    const scene = new Scene();
    put(
      scene,
      't:1',
      'highlight',
      { w: 300, h: 20, marked: 'Connection refused' },
      {
        x: 100,
        y: 100,
        color: '#ffd54f59',
      },
    );
    // A band drawn where nothing could read the words: the geometry stands, the field goes.
    put(scene, 't:2', 'highlight', { w: 120, h: 18 }, { x: 40, y: 200, color: '#ffd54f59' });

    const { annotations } = exportAnnotations(scene);
    const band = expectType(annotations[0], 'highlight');
    assert.deepEqual(band.bbox, [100, 100, 300, 20]);
    assert.equal(band.color, '#ffd54f59');
    assert.equal(band.marked, 'Connection refused');
    const unread = expectType(annotations[1], 'highlight');
    assert.equal('marked' in unread, false, 'unread words are absent, never empty');
  });

  it('an opaque band is a redaction and files none of its words', () => {
    // Drawn see-through, so it read what it covered; taken to opaque afterwards, it is
    // hiding those words, and the export is one of the places that must not carry them.
    clock = 0;
    const scene = new Scene();
    put(
      scene,
      't:1',
      'highlight',
      { w: 300, h: 20, marked: 'hunter2' },
      {
        x: 100,
        y: 100,
        color: '#000000',
      },
    );
    const { annotations } = exportAnnotations(scene);
    const band = expectType(annotations[0], 'highlight');
    assert.equal('marked' in band, false);
    assert.equal(band.color, '#000000');
  });

  it('maps each tool to its declared annotation type', () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'stroke', { points: toStrokePoints(circle(100, 100, 40)) });
    put(scene, 't:2', 'arrow', { a: { x: 10, y: 20 }, b: { x: 50, y: 60 } });
    put(scene, 't:3', 'text', { text: "what's this?", w: 80, h: 30 }, { x: 200, y: 300 });
    put(scene, 't:4', 'ellipse', { w: 30, h: 30 }, { x: 5, y: 5 });
    // What the Line tool makes: an arrow wearing nothing.
    put(scene, 't:5', 'arrow', { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }, { markers: BARE_MARKERS });
    put(scene, 't:6', 'image', { src: 'data:image/png;base64,AA==', w: 40, h: 30 });

    const { annotations, next } = exportAnnotations(scene);
    assert.deepEqual(
      annotations.map((a) => [a.id, a.order, a.type]),
      [
        ['a1', 1, 'freehand'],
        ['a2', 2, 'arrow'],
        ['a3', 3, 'text'],
        ['a4', 4, 'shape'],
        ['a5', 5, 'arrow'],
        ['a6', 6, 'image'],
      ],
    );
    assert.equal(next, 7);

    const freehand = expectType(annotations[0], 'freehand');
    assert.ok(freehand.enclosedBbox, 'a closed stroke encloses a region');
    const arrow = expectType(annotations[1], 'arrow');
    assert.deepEqual(arrow.from, [10, 20]);
    assert.deepEqual(arrow.to, [50, 60]);
    const text = expectType(annotations[2], 'text');
    assert.equal(text.content, "what's this?");
    assert.deepEqual(text.bbox, [200, 300, 80, 30]);
    const ellipse = expectType(annotations[3], 'shape');
    assert.equal(ellipse.shape, 'ellipse');
    assert.deepEqual(ellipse.bbox, [5, 5, 30, 30]);
    // A line is an arrow, and says so by wearing nothing: exact ends, no head.
    const line = expectType(annotations[4], 'arrow');
    assert.deepEqual(
      [line.from, line.to],
      [
        [0, 0],
        [100, 0],
      ],
    );
    assert.equal(line.head, 'none');
    assert.equal(line.tail, undefined, "a bare tail is the default, so it isn't written");
    const image = expectType(annotations[5], 'image');
    assert.equal(image.src, 'data:image/png;base64,AA==');
    assert.equal('crop' in image, false, 'a whole picture says nothing of a crop');
  });

  it('says which part of its picture a cropped image shows', () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'image', {
      src: 'data:image/png;base64,AA==',
      w: 40,
      h: 30,
      crop: { x: 1 / 3, y: 0, w: 0.5, h: 1 },
    });
    const image = expectType(exportAnnotations(scene).annotations[0], 'image');
    assert.deepEqual(image.crop, [0.3333, 0, 0.5, 1]);
  });

  it('keeps ids stable across deletions (gaps, no renumbering)', () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'rect', { w: 10, h: 10 });
    put(scene, 't:2', 'rect', { w: 10, h: 10 });
    put(scene, 't:3', 'rect', { w: 10, h: 10 });
    clock += 1;
    scene.applyPut({ id: 't:2', stamp: { c: clock, a: 't' }, fields: { deleted: true } });

    const { annotations, next } = exportAnnotations(scene);
    assert.deepEqual(
      annotations.map((a) => a.id),
      ['a1', 'a3'],
    );
    assert.deepEqual(
      annotations.map((a) => a.order),
      [1, 2],
    );
    assert.equal(next, 4);
  });

  it('orders by creation stamp, not arrival or paint order', () => {
    clock = 0;
    const scene = new Scene();
    // Arrives second but was created first (lower stamp), painted on top (higher z).
    scene.applyPut({
      id: 'b:1',
      stamp: { c: 5, a: 'b' },
      fields: {
        type: 'rect',
        transform: IDENTITY_TRANSFORM,
        geometry: { w: 1, h: 1 },
        style: { color: '#000', size: 1 },
        z: 'z9',
        parentId: null,
        deleted: false,
      },
    });
    scene.applyPut({
      id: 'a:1',
      stamp: { c: 2, a: 'a' },
      fields: {
        type: 'rect',
        transform: IDENTITY_TRANSFORM,
        geometry: { w: 1, h: 1 },
        style: { color: '#000', size: 1 },
        z: 'z0',
        parentId: null,
        deleted: false,
      },
    });

    const { annotations } = exportAnnotations(scene);
    assert.deepEqual(
      annotations.map((a) => a.id),
      ['a1', 'a2'],
    );
    // a1 is the earlier stamp — author "a"'s shape.
    assert.equal(annotations[0]?.order, 1);
  });

  it('pads a freehand bbox by half the stroke width', () => {
    clock = 0;
    const scene = new Scene();
    put(
      scene,
      't:1',
      'stroke',
      {
        points: toStrokePoints([
          { x: 0, y: 10 },
          { x: 100, y: 10 },
        ]),
      },
      { size: 8 },
    );
    const { annotations } = exportAnnotations(scene);
    const ink = expectType(annotations[0], 'freehand');
    assert.deepEqual(ink.bbox, [-4, 6, 108, 8]);
  });

  it('leaves enclosedBbox null for open strokes', () => {
    clock = 0;
    const scene = new Scene();
    const open = Array.from({ length: 20 }, (_, i) => ({ x: i * 10, y: 100 + (i % 3) * 20 }));
    put(scene, 't:1', 'stroke', { points: toStrokePoints(open) });
    const { annotations } = exportAnnotations(scene);
    const stroke = expectType(annotations[0], 'freehand');
    assert.equal(stroke.enclosedBbox, null);
  });

  it("reports a rotated shape's tilt as `angle`, and omits it when axis-aligned", () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'rect', { w: 100, h: 20 });
    scene.applyPut({
      id: 't:2',
      stamp: { c: 50, a: 't' },
      fields: {
        type: 'text',
        // 30° clockwise (logical y runs down), scaled — angle ignores the scale.
        transform: fromTRS(100, 100, 3, 3, (30 * Math.PI) / 180),
        geometry: { text: 'tilted', w: 80, h: 30 },
        style: { color: '#cc2222', size: 4 },
        z: 'z50',
        parentId: null,
        transformInheritance: GROUP_INHERITANCE,
        deleted: false,
      },
    });

    const { annotations } = exportAnnotations(scene);
    const flat = expectType(annotations[0], 'shape');
    assert.equal('angle' in flat, false, 'an axis-aligned shape ships no angle');
    const tilted = expectType(annotations[1], 'text');
    assert.equal(tilted.angle, 30);
    // JSON drops the absent field, so an unrotated annotation is unchanged.
    assert.equal(JSON.stringify(flat).includes('angle'), false);
  });

  it('reports the tilt a frame-attached shape is actually drawn at', () => {
    clock = 0;
    const scene = new Scene();
    putFrame(scene, 'f', { rotation: (45 * Math.PI) / 180 });
    put(scene, 't:1', 'rect', { w: 100, h: 20 }, { parentId: 'f' });
    const annotation = expectType(exportAnnotations(scene).annotations[0], 'shape');
    assert.equal(annotation.angle, 45, "the frame's rotation is included");
  });

  it('bakes rotation and scale into arrow endpoints (no transform crosses the wire)', () => {
    clock = 0;
    const scene = new Scene();
    // A 100-long arrow along +x, then scaled ×2 and spun 90° about the origin.
    scene.applyPut({
      id: 't:1',
      stamp: { c: 1, a: 't' },
      fields: {
        type: 'arrow',
        transform: fromTRS(300, 200, 2, 2, Math.PI / 2),
        geometry: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
        style: { color: '#cc2222', size: 4 },
        z: 'z1',
        parentId: null,
        transformInheritance: GROUP_INHERITANCE,
        deleted: false,
      },
    });
    const arrow = expectType(exportAnnotations(scene).annotations[0], 'arrow');
    // Final page-space points: the tail at the origin, the head 200 units *down*.
    assert.deepEqual(arrow.from.map(Math.round), [300, 200]);
    assert.deepEqual(arrow.to.map(Math.round), [300, 400]);
    // The consumer is never handed a matrix to unwind.
    assert.equal('transform' in arrow, false);
  });

  it("ships a curved arrow's bow as an absolute point, and nothing when it is straight", () => {
    clock = 0;
    const scene = new Scene();
    // A 100-long arrow along +x, bowed a quarter of its length across, then scaled ×2
    // and spun 90° about the origin — the same pose as the test above.
    scene.applyPut({
      id: 't:1',
      stamp: { c: 1, a: 't' },
      fields: {
        type: 'arrow',
        transform: fromTRS(300, 200, 2, 2, Math.PI / 2),
        geometry: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, curve: { t: 0.5, u: -0.25 } },
        style: { color: '#cc2222', size: 4 },
        z: 'z1',
        parentId: null,
        transformInheritance: GROUP_INHERITANCE,
        deleted: false,
      },
    });
    const curved = expectType(exportAnnotations(scene).annotations[0], 'arrow');
    // Midway between the ends (300,300), pushed 50 logical units off the chord — which
    // the ×2 spin turns into +x, not -y. The curve travels resolved, never as t/u.
    assert.deepEqual(curved.via?.map(Math.round), [350, 300]);
    assert.deepEqual(curved.from.map(Math.round), [300, 200]);

    clock = 0;
    const straight = new Scene();
    put(straight, 't:1', 'arrow', { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } });
    const flat = expectType(exportAnnotations(straight).annotations[0], 'arrow');
    assert.equal('via' in flat, false, 'a straight arrow carries no bow at all');
  });

  it("exports a connector's endpoints from where its anchors resolve", () => {
    clock = 0;
    const scene = new Scene();
    // Two elements: left pinned at (200,200), right at (700,400). Base box 200×100,
    // center pivot → left spans (100,150)-(300,250), right (600,350)-(800,450).
    putFrame(scene, 'l', { x: 200, y: 200 });
    putFrame(scene, 'r', { x: 700, y: 400 });
    put(
      scene,
      't:1',
      'arrow',
      { a: { x: 0, y: 0 }, b: { x: 0, y: 0 } },
      {
        anchors: {
          a: { frameId: 'l', at: { x: 200, y: 50 } }, // the left element's right edge
          b: { frameId: 'r', at: { x: 0, y: 50 } }, //  the right element's left edge
        },
      },
    );

    const arrow = expectType(exportAnnotations(scene).annotations[0], 'arrow');
    assert.deepEqual(arrow.from, [300, 200]);
    assert.deepEqual(arrow.to, [600, 400]);

    // Move the left element; only the tail follows, and the export says so directly.
    clock += 1;
    scene.applyPut({
      kind: 'frame',
      id: 'l',
      stamp: { c: clock, a: 't' },
      fields: { pose: { x: 300, y: 200, scaleX: 1, scaleY: 1, rotation: 0 } },
    });
    const moved = expectType(exportAnnotations(scene).annotations[0], 'arrow');
    assert.deepEqual(moved.from, [400, 200]);
    assert.deepEqual(moved.to, [600, 400], 'the head is unmoved');
  });

  it('exports a translation-only attached shape translated, never scaled or rotated', () => {
    clock = 0;
    const scene = new Scene();
    putFrame(scene, 'f', { scaleX: 3, scaleY: 3, rotation: 1.1 });
    put(
      scene,
      't:1',
      'text',
      { text: 'here', w: 80, h: 30 },
      {
        x: 200,
        y: 300,
        parentId: 'f',
        inheritance: ANCHOR_INHERITANCE,
      },
    );
    const { annotations } = exportAnnotations(scene);
    const text = expectType(annotations[0], 'text');
    // Only the pivot translation (500−100, 300−50) applies — the box keeps its size.
    assert.deepEqual(text.bbox, [600, 550, 80, 30]);
  });

  it("exports a full-inheritance attached shape through the frame's whole pose", () => {
    clock = 0;
    const scene = new Scene();
    putFrame(scene, 'f', { scaleX: 2, scaleY: 3 });
    // Filled, as a box the renderer paints through the shape's own matrix.
    put(scene, 't:1', 'rect', { w: 100, h: 20 }, { x: 10, y: 20, parentId: 'f', fill: '#eee' });
    put(scene, 't:2', 'arrow', { a: { x: 0, y: 0 }, b: { x: 50, y: 0 } }, { parentId: 'f' });

    const { annotations } = exportAnnotations(scene);
    const rect = expectType(annotations[0], 'shape');
    // Frame matrix is [2,0,0,3,300,150]; the local box (10,20)-(110,40) maps to
    // (320,210)-(520,270) — width ×2, height ×3.
    assert.deepEqual(rect.bbox, [320, 210, 200, 60]);
    const arrow = expectType(annotations[1], 'arrow');
    assert.deepEqual(arrow.from, [300, 150]);
    assert.deepEqual(arrow.to, [400, 150]);
  });

  it("a reference frame consumes no annotation id and doesn't shift next", () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'rect', { w: 10, h: 10 });
    putFrame(scene, 'f');
    put(scene, 't:2', 'rect', { w: 10, h: 10 }, { parentId: 'f' });
    putFrame(scene, 'g');
    // Deleting a frame likewise leaves no gap (unlike a shape tombstone).
    clock += 1;
    scene.applyPut({ kind: 'frame', id: 'g', stamp: { c: clock, a: 't' }, fields: { deleted: true } });

    const { annotations, next } = exportAnnotations(scene);
    assert.deepEqual(
      annotations.map((a) => a.id),
      ['a1', 'a2'],
    );
    assert.deepEqual(
      annotations.map((a) => a.order),
      [1, 2],
    );
    assert.equal(next, 3);
  });

  it('the raster and the export place an attached shape identically', () => {
    clock = 0;
    const scene = new Scene();
    putFrame(scene, 'f', { scaleX: 2, scaleY: 3, rotation: Math.PI / 2 });
    put(scene, 't:1', 'rect', { w: 100, h: 20 }, { x: 10, y: 20, parentId: 'f', fill: '#eee' });
    const box = expectType(exportAnnotations(scene).annotations[0], 'shape').bbox;

    // The raster path: the renderer paints a resolved shape's box through its own transform.
    const [shape] = scene.resolvedShapes();
    assert.ok(shape, 'the attached rect resolves');
    const painted = [
      [0, 0],
      [100, 0],
      [100, 20],
      [0, 20],
    ].map(([lx, ly]) => applyTransform(shape.transform, lx!, ly!));
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    const xs = painted.map((p) => p.x);
    const ys = painted.map((p) => p.y);
    assert.deepEqual(
      [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map(round),
      box.map(round),
      "the painted quad's AABB is exactly the exported bbox",
    );
  });
  it('exports a mosaic as its own type, with the block size the brush implies', () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'mosaic', { w: 40, h: 30 }, { x: 10, y: 20, size: 4 });

    const { annotations, mosaics } = exportAnnotations(scene);
    const m = expectType(annotations[0], 'mosaic');
    assert.deepEqual(m.bbox, [10, 20, 40, 30]);
    assert.equal(m.cell, 12, 'cell = size × 3');
    assert.equal(m.angle, undefined, 'axis-aligned, so no angle ships');
    // The instruction beside the index: the same shape, as exact corners.
    assert.deepEqual(mosaics, [
      {
        id: 'a1',
        quad: [
          [10, 20],
          [50, 20],
          [50, 50],
          [10, 50],
        ],
        cell: 12,
      },
    ]);
  });

  it("hands the app the eraser's holes in a mosaic, and nothing for one never erased", () => {
    clock = 0;
    const scene = new Scene();
    const trail = {
      rx: 0.1,
      ry: 0.2,
      points: [
        [0.2, 0.5],
        [0.8, 0.5],
      ] as [number, number][],
    };
    put(scene, 't:1', 'mosaic', { w: 40, h: 30, erased: [trail, { rx: 0.1, ry: 0.1, points: [] }] }, { size: 4 });
    put(scene, 't:2', 'mosaic', { w: 40, h: 30, erased: [] }, { size: 4 });
    const { mosaics } = exportAnnotations(scene);
    assert.deepEqual(mosaics[0]!.erased, [trail], 'a trail with no points takes nothing and is left out');
    assert.equal('erased' in mosaics[1]!, false);
  });

  it("hands the app a mosaic's corner radius along its sides, held to half the shorter one", () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'mosaic', { w: 40, h: 30 }, { size: 4, radius: 10 });
    put(scene, 't:2', 'mosaic', { w: 40, h: 30 }, { size: 4, radius: 90 });
    put(scene, 't:3', 'mosaic', { w: 40, h: 30 }, { size: 4 });
    const { mosaics } = exportAnnotations(scene);
    assert.deepEqual(
      mosaics.map((m) => m.radius),
      [10, 15, undefined],
    );
  });

  it("says which effect a mosaic used, and only when it isn't the old one", () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'mosaic', { w: 40, h: 30 }, { mosaic: { effect: 'blur', strength: 5 } });
    put(scene, 't:2', 'mosaic', { w: 40, h: 30 }, { mosaic: { effect: 'mosaic', strength: 5 } });

    const { annotations, mosaics } = exportAnnotations(scene);
    const blur = expectType(annotations[0], 'mosaic');
    const blocks = expectType(annotations[1], 'mosaic');
    assert.equal(blur.effect, 'blur');
    assert.equal(blur.cell, 15, "a blur's `cell` is its radius: strength × 3");
    assert.equal(blocks.effect, undefined, "blocks are what the field's absence means");
    // The bake instruction carries the same choice, or the app would redact one way
    // while the annotations claimed the other.
    assert.deepEqual(
      mosaics.map((m) => [m.effect, m.cell]),
      [
        ['blur', 15],
        [undefined, 15],
      ],
    );
  });

  it('ships a scrim with the colour it washes, and neither without the other', () => {
    clock = 0;
    const scene = new Scene();
    // The *background* is what a scrim is made of; the ink colour beside it is not.
    put(
      scene,
      't:1',
      'mosaic',
      { w: 40, h: 30 },
      {
        color: '#cc2222',
        background: '#0000ff',
        mosaic: { effect: 'blur', strength: 5, scrim: 0.5 },
      },
    );
    // No scrim: the colour is whatever background the brush held, and says nothing about
    // the redaction — so it must not travel beside it.
    put(
      scene,
      't:2',
      'mosaic',
      { w: 40, h: 30 },
      {
        color: '#cc2222',
        background: '#0000ff',
        mosaic: { effect: 'blur', strength: 5 },
      },
    );

    const { annotations, mosaics } = exportAnnotations(scene);
    const washed = expectType(annotations[0], 'mosaic');
    const bare = expectType(annotations[1], 'mosaic');
    assert.equal(washed.scrim, 0.5);
    assert.equal(washed.color, '#0000ff');
    assert.equal(bare.scrim, undefined, 'no wash, no field');
    assert.equal(bare.color, undefined, 'no wash, no colour');
    // The bake instruction carries the pair too, or the picture's pixels and its annotations
    // would disagree about what the user saw.
    assert.deepEqual(
      mosaics.map((m) => [m.scrim, m.color]),
      [
        [0.5, '#0000ff'],
        [undefined, undefined],
      ],
    );
  });

  it('floors a blur wider than a block, because a narrow blur is readable', () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'mosaic', { w: 40, h: 30 }, { mosaic: { effect: 'blur', strength: 1 } });
    assert.equal(expectType(exportAnnotations(scene).annotations[0], 'mosaic').cell, 8);
  });

  it("floors a mosaic's cell so a hairline brush can't leave it legible", () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'mosaic', { w: 40, h: 30 }, { size: 1 });
    assert.equal(expectType(exportAnnotations(scene).annotations[0], 'mosaic').cell, 4);
  });

  it('a rotated mosaic ships an exact quad, which its bbox cannot express', () => {
    clock = 0;
    const scene = new Scene();
    clock += 1;
    scene.applyPut({
      id: 't:1',
      stamp: { c: clock, a: 't' },
      fields: {
        type: 'mosaic',
        // 90° about the local origin: (0,0)→(0,0), (40,0)→(0,40), (40,30)→(-30,40).
        transform: fromTRS(0, 0, 1, 1, Math.PI / 2),
        geometry: { w: 40, h: 30 },
        style: { color: '#cc2222', size: 4 },
        z: 'z1',
        parentId: null,
        transformInheritance: GROUP_INHERITANCE,
        anchors: null,
        deleted: false,
      },
    });

    const { annotations, mosaics } = exportAnnotations(scene);
    const m = expectType(annotations[0], 'mosaic');
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    assert.deepEqual(m.bbox.map(round), [-30, 0, 30, 40], 'the axis-aligned cover');
    assert.equal(m.angle, 90);
    assert.deepEqual(
      mosaics[0]!.quad.map(([x, y]) => [round(x), round(y)]),
      [
        [0, 0],
        [0, 40],
        [-30, 40],
        [-30, 0],
      ],
      'the bbox is a cover; only the quad says which pixels to destroy',
    );
  });

  it('ships no mosaics for a drawing that has none', () => {
    clock = 0;
    const scene = new Scene();
    put(scene, 't:1', 'rect', { w: 10, h: 10 });
    assert.deepEqual(exportAnnotations(scene).mosaics, []);
  });
});
