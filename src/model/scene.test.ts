import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { pagePoints } from '#src/render/geometry.ts';
import type { PutOp } from '#src/sync/ops.ts';
import { ANCHOR_INHERITANCE, type FramePose, GROUP_INHERITANCE, type ReferenceFrameFields } from './frames.ts';
import { decompose, translation } from './matrix.ts';
import { Scene } from './scene.ts';
import { IDENTITY_TRANSFORM, type ShapeFields, type Transform } from './shapes.ts';

function addOp(id: string, c: number, a: string, z: string, fields: ShapeFields = {}): PutOp {
  return {
    id,
    stamp: { c, a },
    fields: {
      type: 'rect',
      transform: IDENTITY_TRANSFORM,
      geometry: { w: 10, h: 10 },
      style: { color: '#000', size: 2 },
      z,
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
      ...fields,
    },
  };
}

/** A complete frame put: base box 200×100, center pivot, pivot pinned at (500,300). */
function frameOp(id: string, c: number, a: string, fields: ReferenceFrameFields = {}): PutOp {
  return {
    kind: 'frame',
    id,
    stamp: { c, a },
    fields: {
      pose: { x: 500, y: 300, scaleX: 1, scaleY: 1, rotation: 0 },
      size: { w: 200, h: 100 },
      pivot: { x: 0.5, y: 0.5 },
      deleted: false,
      ...fields,
    },
  };
}

function poseOp(id: string, c: number, a: string, pose: Partial<FramePose>): PutOp {
  return {
    kind: 'frame',
    id,
    stamp: { c, a },
    fields: { pose: { x: 500, y: 300, scaleX: 1, scaleY: 1, rotation: 0, ...pose } },
  };
}

const world = (scene: Scene, id: string): Transform => scene.resolvedShape(id)!.transform;

describe('Scene LWW merge', () => {
  it('converges regardless of op order', () => {
    const ops: PutOp[] = [
      addOp('a:1', 1, 'a', 'a0'),
      addOp('b:1', 2, 'b', 'a1'),
      { id: 'a:1', stamp: { c: 3, a: 'a' }, fields: { style: { color: '#f00', size: 2 } } },
      { id: 'a:1', stamp: { c: 4, a: 'b' }, fields: { style: { color: '#0f0', size: 2 } } },
    ];
    const forward = new Scene();
    for (const op of ops) forward.applyPut(op);
    const reverse = new Scene();
    for (const op of [...ops].reverse()) reverse.applyPut(op);

    assert.equal(reverse.get('a:1')?.style.color, forward.get('a:1')?.style.color);
    // Higher stamp wins the style field.
    assert.equal(forward.get('a:1')?.style.color, '#0f0');
    assert.deepEqual(
      forward.shapes().map((s) => s.id),
      ['a:1', 'b:1'],
    );
  });

  it("folds an older style's own opacity into its colours", () => {
    const scene = new Scene();
    // What an older document or peer sends: opaque colours and a separate number.
    scene.applyPut(
      addOp('a:1', 1, 'a', 'a0', {
        style: { color: '#c8102e', size: 2, fill: '#ffffff', opacity: 0.35 } as never,
      }),
    );
    const shape = scene.get('a:1')!;
    assert.equal(shape.style.color, '#c8102e59');
    // The fill too: one `globalAlpha` faded outline and fill together.
    assert.equal(shape.style.fill, '#ffffff59');
    assert.equal('opacity' in shape.style, false);
  });

  it('leaves a style that already carries its opacity alone', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a:1', 1, 'a', 'a0', { style: { color: '#c8102e59', size: 2 } }));
    assert.equal(scene.get('a:1')!.style.color, '#c8102e59');
  });

  it('folds a fully opaque older style back to the six digits it had', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a:1', 1, 'a', 'a0', { style: { color: '#c8102e', size: 2, opacity: 1 } as never }));
    assert.equal(scene.get('a:1')!.style.color, '#c8102e');
  });

  it('keeps per-field last-write-wins independent across field groups', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a:1', 1, 'a', 'a0'));
    // Older stamp on transform loses; newer on style wins.
    scene.applyPut({ id: 'a:1', stamp: { c: 5, a: 'a' }, fields: { transform: translation(50, 0) } });
    scene.applyPut({ id: 'a:1', stamp: { c: 2, a: 'a' }, fields: { transform: translation(99, 0) } });
    assert.equal(decompose(scene.get('a:1')!.transform).x, 50);
  });

  it('tombstones hide shapes and undo (newer stamp) restores them', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a:1', 1, 'a', 'a0'));
    scene.applyPut({ id: 'a:1', stamp: { c: 2, a: 'a' }, fields: { deleted: true } });
    assert.equal(scene.has('a:1'), false);
    scene.applyPut({ id: 'a:1', stamp: { c: 3, a: 'a' }, fields: { deleted: false } });
    assert.equal(scene.has('a:1'), true);
  });

  it('orders shapes by fractional z then id', () => {
    const scene = new Scene();
    scene.applyPut(addOp('b:1', 1, 'b', 'a2'));
    scene.applyPut(addOp('a:1', 2, 'a', 'a1'));
    scene.applyPut(addOp('c:1', 3, 'c', 'a1'));
    assert.deepEqual(
      scene.shapes().map((s) => s.id),
      ['a:1', 'c:1', 'b:1'],
    );
  });

  it('paints spotlights under every other shape whatever their z, and mosaics by their z', () => {
    const scene = new Scene();
    scene.applyPut(addOp('ink:1', 1, 'a', 'a0'));
    scene.applyPut(addOp('ink:2', 2, 'a', 'a3'));
    scene.applyPut(addOp('mos:1', 3, 'a', 'a4', { type: 'mosaic' }));
    scene.applyPut(addOp('mos:2', 4, 'a', 'a2', { type: 'mosaic' }));
    // Highest z, so under plain ordering it would cover everything.
    scene.applyPut(addOp('spot:1', 5, 'a', 'a5', { type: 'spotlight' }));
    const order = ['spot:1', 'ink:1', 'mos:2', 'ink:2', 'mos:1'];
    assert.deepEqual(
      scene.shapes().map((s) => s.id),
      order,
    );
    assert.deepEqual(
      scene.resolvedShapes().map((s) => s.id),
      order,
    );
    // The band is a paint decision, not a change to `z`.
    assert.equal(scene.topZ(), 'a5');
  });

  it('round-trips through toOps() for late-join seeding', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a:1', 1, 'a', 'a0'));
    scene.applyPut({ id: 'a:1', stamp: { c: 4, a: 'b' }, fields: { transform: translation(7, 0) } });
    const joined = new Scene();
    for (const op of scene.toOps()) joined.applyPut(op);
    assert.deepEqual(joined.get('a:1'), scene.get('a:1'));
  });
});

describe('Scene reference frames', () => {
  it('merges frame fields last-write-wins regardless of op order', () => {
    const ops: PutOp[] = [
      frameOp('a:frame:1', 1, 'a'),
      poseOp('a:frame:1', 3, 'a', { x: 700 }),
      poseOp('a:frame:1', 5, 'b', { x: 900 }),
      poseOp('a:frame:1', 2, 'b', { x: 111 }),
    ];
    const forward = new Scene();
    for (const op of ops) forward.applyPut(op);
    const reverse = new Scene();
    for (const op of [...ops].reverse()) reverse.applyPut(op);
    assert.equal(forward.getFrame('a:frame:1')!.pose.x, 900, 'highest stamp wins');
    assert.deepEqual(reverse.getFrame('a:frame:1'), forward.getFrame('a:frame:1'));
  });

  it('round-trips shapes and frames together through toOps()', () => {
    const scene = new Scene();
    scene.applyPut(frameOp('a:frame:1', 1, 'a'));
    scene.applyPut(addOp('a:1', 2, 'a', 'a0', { parentId: 'a:frame:1', transformInheritance: ANCHOR_INHERITANCE }));
    scene.applyPut(poseOp('a:frame:1', 4, 'a', { x: 640 }));

    const ops = scene.toOps();
    const joined = new Scene();
    for (const op of ops) joined.applyPut(op);
    assert.deepEqual(joined.getFrame('a:frame:1'), scene.getFrame('a:frame:1'));
    assert.deepEqual(joined.get('a:1'), scene.get('a:1'));
    assert.deepEqual(world(joined, 'a:1'), world(scene, 'a:1'));
    // Frames lead so a joiner never resolves a child before its parent exists.
    assert.equal(ops[0]!.kind, 'frame');
    // Opposite replay orders converge.
    const shuffled = new Scene();
    for (const op of [...ops].reverse()) shuffled.applyPut(op);
    assert.deepEqual(shuffled.getFrame('a:frame:1'), joined.getFrame('a:frame:1'));
    assert.deepEqual(shuffled.get('a:1'), joined.get('a:1'));
    assert.deepEqual(shuffled.toOps(), ops, 'and re-serialize identically');
  });

  it('resolves an attached shape by its inheritance policy', () => {
    const scene = new Scene();
    scene.applyPut(frameOp('f', 1, 'a'));
    scene.applyPut(poseOp('f', 2, 'a', { scaleX: 2, scaleY: 2 }));
    const local = translation(10, 20);
    scene.applyPut(addOp('anchored', 3, 'a', 'a0', { transform: local, parentId: 'f', transformInheritance: ANCHOR_INHERITANCE }));
    scene.applyPut(addOp('grouped', 4, 'a', 'a1', { transform: local, parentId: 'f', transformInheritance: GROUP_INHERITANCE }));

    // Anchor: only the pivot translation applies; no scale.
    assert.deepEqual(world(scene, 'anchored'), translation(410, 270));
    // Group: the scale about the pivot applies to position and size.
    assert.deepEqual(world(scene, 'grouped'), [2, 0, 0, 2, 320, 240]);
    // Neither rewrote what is stored.
    assert.deepEqual(scene.get('anchored')!.transform, local);
    assert.deepEqual(scene.get('grouped')!.transform, local);
    // toLocalTransform is the exact inverse for both.
    assert.deepEqual(scene.toLocalTransform('anchored', world(scene, 'anchored')), local);
    assert.deepEqual(scene.toLocalTransform('grouped', world(scene, 'grouped')), local);
  });

  it('converges whichever of the child and its frame arrives first', () => {
    const child = addOp('a:1', 2, 'a', 'a0', {
      transform: translation(10, 20),
      parentId: 'f',
      transformInheritance: GROUP_INHERITANCE,
    });
    const frame = frameOp('f', 1, 'a');

    const frameFirst = new Scene();
    frameFirst.applyPut(frame);
    frameFirst.applyPut(child);
    const childFirst = new Scene();
    childFirst.applyPut(child);
    // Before the frame lands the child sits at its local transform rather than vanishing.
    assert.deepEqual(world(childFirst, 'a:1'), translation(10, 20));
    assert.equal(childFirst.shapes().length, 1);
    childFirst.applyPut(frame);

    assert.deepEqual(world(childFirst, 'a:1'), world(frameFirst, 'a:1'));
    assert.deepEqual(world(childFirst, 'a:1'), translation(410, 270));
  });

  it('a tombstoned or unknown frame leaves its children visible', () => {
    const scene = new Scene();
    scene.applyPut(frameOp('f', 1, 'a'));
    scene.applyPut(addOp('a:1', 2, 'a', 'a0', { transform: translation(10, 20), parentId: 'f' }));
    scene.applyPut(addOp('a:2', 3, 'a', 'a1', { transform: translation(30, 40), parentId: 'ghost' }));
    assert.deepEqual(world(scene, 'a:2'), translation(30, 40), 'an unknown frame is identity');

    scene.applyPut({ kind: 'frame', id: 'f', stamp: { c: 4, a: 'a' }, fields: { deleted: true } });
    assert.equal(scene.getFrame('f'), null);
    assert.equal(scene.shapes().length, 2, 'children are not hidden with the frame');
    assert.deepEqual(world(scene, 'a:1'), translation(10, 20), 'resolution falls back to identity');
    // The tombstone merges back out, and the attachment resumes.
    scene.applyPut({ kind: 'frame', id: 'f', stamp: { c: 5, a: 'a' }, fields: { deleted: false } });
    assert.deepEqual(world(scene, 'a:1'), translation(410, 270));
  });

  it('keeps frames out of paint order, topZ, and creation order', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a:1', 1, 'a', 'a0'));
    scene.applyPut(frameOp('a:frame:1', 2, 'a'));
    scene.applyPut(frameOp('a:frame:2', 3, 'a'));
    assert.deepEqual(
      scene.shapes().map((s) => s.id),
      ['a:1'],
    );
    assert.equal(scene.topZ(), 'a0');
    assert.deepEqual(
      scene.creationOrder().map((r) => r.id),
      ['a:1'],
    );
    assert.equal(scene.get('a:frame:1'), null, 'a frame is not a shape');
    assert.equal(scene.has('a:frame:1'), false);
    assert.deepEqual(
      scene.frames().map((f) => f.id),
      ['a:frame:1', 'a:frame:2'],
    );
  });

  it('keeps the shape and frame keyspaces apart even when an id is reused', () => {
    const scene = new Scene();
    scene.applyPut(addOp('x', 1, 'a', 'a0', { transform: translation(1, 2) }));
    scene.applyPut(frameOp('x', 2, 'a'));
    // Neither put created the other's fields.
    assert.deepEqual(scene.get('x')!.transform, translation(1, 2));
    assert.equal(scene.getFrame('x')!.size.w, 200);
    // Tombstoning the frame leaves the shape alone (and vice versa).
    scene.applyPut({ kind: 'frame', id: 'x', stamp: { c: 3, a: 'a' }, fields: { deleted: true } });
    assert.equal(scene.has('x'), true);
    assert.equal(scene.getFrame('x'), null);
    scene.applyPut({ id: 'x', stamp: { c: 4, a: 'a' }, fields: { deleted: true } });
    assert.equal(scene.has('x'), false);
  });

  it('merges endpoint anchors LWW and resolves them whenever the frame lands', () => {
    const segment = addOp('a:1', 2, 'a', 'a0', {
      type: 'arrow',
      geometry: { a: { x: 0, y: 0 }, b: { x: 50, y: 0 } },
    });
    const pin: PutOp = {
      id: 'a:1',
      stamp: { c: 3, a: 'a' },
      fields: { anchors: { a: { frameId: 'f', at: { x: 200, y: 50 } }, b: null } },
    };
    const frame = frameOp('f', 1, 'a'); // effective = translation(400, 250)

    // Pin arrives before the frame: the end keeps its stored point.
    const late = new Scene();
    late.applyPut(segment);
    late.applyPut(pin);
    assert.deepEqual(pagePoints(late.resolvedShape('a:1')!), [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
    ]);
    late.applyPut(frame);

    const early = new Scene();
    for (const op of [frame, pin, segment]) early.applyPut(op);

    // Both converge, with only the pinned end relocated.
    for (const scene of [late, early]) {
      assert.deepEqual(pagePoints(scene.resolvedShape('a:1')!), [
        { x: 600, y: 300 },
        { x: 50, y: 0 },
      ]);
      // Resolution never rewrites the store.
      assert.deepEqual(scene.get('a:1')!.geometry, { a: { x: 0, y: 0 }, b: { x: 50, y: 0 } });
    }
    // A later put wins the anchors field like any other group.
    early.applyPut({ id: 'a:1', stamp: { c: 9, a: 'b' }, fields: { anchors: null } });
    assert.deepEqual(pagePoints(early.resolvedShape('a:1')!), [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
    ]);
  });

  it('substitutes an override without composing it through the frame twice', () => {
    const scene = new Scene();
    scene.applyPut(frameOp('f', 1, 'a'));
    scene.applyPut(addOp('a:1', 2, 'a', 'a0', { transform: translation(10, 20), parentId: 'f' }));
    const preview = translation(900, 900);
    assert.deepEqual(scene.resolvedShape('a:1', preview)!.transform, preview);
    const overridden = scene.resolvedShapes(new Map([['a:1', preview]]));
    assert.deepEqual(overridden[0]!.transform, preview);
    assert.deepEqual(scene.get('a:1')!.transform, translation(10, 20), 'the store is untouched');
  });
});

describe('Scene snapshot and restore', () => {
  it('restores the records, the stamps and the tombstones a snapshot held', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a', 1, 'x', 'a0'));
    scene.applyPut(addOp('b', 2, 'x', 'a1'));
    scene.applyPut({ id: 'b', stamp: { c: 3, a: 'x' }, fields: { deleted: true } });
    scene.applyPut(frameOp('f', 4, 'x'));
    const taken = scene.snapshot();

    const restored = new Scene();
    restored.restore(taken);
    assert.deepEqual(restored.snapshot(), taken);
    assert.deepEqual(
      restored.shapes().map((s) => s.id),
      ['a'],
      'the tombstone is kept but does not surface',
    );
    assert.ok(restored.getFrame('f'), 'frames come back too');
    // The stamps came back too, so a stale put is still discarded.
    assert.equal(restored.applyPut(addOp('a', 0, 'x', 'zzz')), false);
  });

  it('does not let a restored scene write into the snapshot it came from', () => {
    const scene = new Scene();
    scene.applyPut(addOp('a', 1, 'x', 'a0'));
    const taken = scene.snapshot();

    const first = new Scene();
    first.restore(taken);
    first.applyPut(addOp('a', 9, 'x', 'moved'));

    const second = new Scene();
    second.restore(taken);
    assert.equal(second.get('a')!.z, 'a0');
  });

  it('drops whatever it held before', () => {
    const scene = new Scene();
    scene.applyPut(addOp('old', 1, 'x', 'a0'));
    scene.restore({ shapes: [], frames: [] });
    assert.deepEqual(scene.shapes(), []);
  });
});
