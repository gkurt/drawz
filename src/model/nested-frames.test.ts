// Frames hanging off frames: a group on a window, a group in a group. Each link filters the
// pose of the frame it attaches to; what that frame took from above is the space it lives in.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { PutOp } from '#src/sync/ops.ts';
import { ANCHOR_INHERITANCE, type FramePose, GROUP_INHERITANCE, type ReferenceFrameFields } from './frames.ts';
import { apply, fromTRS, multiply, translation } from './matrix.ts';
import { Scene } from './scene.ts';
import { IDENTITY_TRANSFORM, type ShapeFields, type Transform } from './shapes.ts';

function shapeOp(id: string, c: number, fields: ShapeFields = {}): PutOp {
  return {
    id,
    stamp: { c, a: 'a' },
    fields: {
      type: 'rect',
      transform: IDENTITY_TRANSFORM,
      geometry: { w: 10, h: 10 },
      style: { color: '#000', size: 2 },
      z: `a${c}`,
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
      ...fields,
    },
  };
}

const pose = (p: Partial<FramePose> = {}): FramePose => ({
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  ...p,
});

/** A complete frame: base box 100×100, pivot at its top-left. */
function frameOp(id: string, c: number, fields: ReferenceFrameFields = {}, a = 'a'): PutOp {
  return {
    kind: 'frame',
    id,
    stamp: { c, a },
    fields: { pose: pose(), size: { w: 100, h: 100 }, pivot: { x: 0, y: 0 }, deleted: false, ...fields },
  };
}

function link(id: string, c: number, parentId: string | null, a = 'a'): PutOp {
  return { kind: 'frame', id, stamp: { c, a }, fields: { parentId, transformInheritance: GROUP_INHERITANCE } };
}

const WINDOW = { kind: 'window' as const, id: 'window:7' };

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9;
const nearT = (a: Transform, b: Transform) => a.every((v, i) => near(v, b[i]!));
const at = (scene: Scene, id: string, x = 0, y = 0) => apply(scene.resolvedShape(id)!.transform, x, y);

describe('nested reference frames', () => {
  it('composes translation, rotation and scale through two levels', () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('outer', 1, { pose: pose({ x: 100, y: 50, scaleX: 2, scaleY: 2, rotation: Math.PI / 2 }) }),
      frameOp('inner', 2, {
        pose: pose({ x: 10, y: 0, scaleX: 3, scaleY: 1, rotation: Math.PI / 2 }),
        parentId: 'outer',
        transformInheritance: GROUP_INHERITANCE,
      }),
      shapeOp('s', 3, { parentId: 'inner', transform: translation(1, 0) }),
    ]);
    // Inner: (1,0) scales to (3,0), turns to (0,3), lands at (10,3) in outer's space.
    // Outer: (10,3) scales to (20,6), turns to (-6,20), lands at (94,70).
    const p = at(scene, 's');
    assert.ok(near(p.x, 94) && near(p.y, 70), `${p.x},${p.y}`);
    const expected = multiply(fromTRS(100, 50, 2, 2, Math.PI / 2), multiply(fromTRS(10, 0, 3, 1, Math.PI / 2), translation(1, 0)));
    assert.ok(nearT(scene.resolvedShape('s')!.transform, expected));
    assert.deepEqual(scene.frameChain('inner'), ['inner', 'outer']);
  });

  it('filters each link by its own inheritance: a group on a window rides it without growing', () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('win', 1, { pose: pose({ x: 200, y: 100, scaleX: 2, scaleY: 3 }), target: WINDOW }),
      frameOp('group', 2, {
        pose: pose({ x: 20, y: 30, rotation: Math.PI / 2 }),
        parentId: 'win',
        transformInheritance: ANCHOR_INHERITANCE,
      }),
      shapeOp('s', 3, { parentId: 'group', transform: translation(5, 0) }),
    ]);
    // Group turns its child; the window only places the group.
    let p = at(scene, 's');
    assert.ok(near(p.x, 220) && near(p.y, 135), `${p.x},${p.y}`);
    scene.applyPut(frameOp('win', 4, { pose: pose({ x: 260, y: 90, scaleX: 5, scaleY: 1 }), target: WINDOW }));
    p = at(scene, 's');
    assert.ok(near(p.x, 280) && near(p.y, 125), 'moves with the window, never scaled by it');
  });

  it('a live pose on the window carries a nested group and its children', () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('win', 1, { pose: pose({ x: 200, y: 100 }), target: WINDOW }),
      frameOp('group', 2, { pose: pose({ x: 20, y: 30 }), parentId: 'win', transformInheritance: ANCHOR_INHERITANCE }),
      shapeOp('s', 3, { parentId: 'group', transform: translation(5, 5) }),
    ]);
    scene.previewFramePoses([['win', pose({ x: 300, y: 400 })]]);
    const p = at(scene, 's');
    assert.ok(near(p.x, 325) && near(p.y, 435));
    assert.deepEqual(scene.boundTargets(), [{ frameId: 'win', target: WINDOW }], 'the window is fed though only a group is on it');
  });

  it("keeps a target's frame a root whatever parent it names", () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('g', 1, { pose: pose({ x: 1000, y: 1000 }) }),
      frameOp('win', 2, { pose: pose({ x: 10, y: 20 }), target: WINDOW, parentId: 'g' }),
      shapeOp('s', 3, { parentId: 'win' }),
    ]);
    const p = at(scene, 's');
    assert.ok(near(p.x, 10) && near(p.y, 20));
    assert.equal(scene.frameParentOf('win'), null);
  });

  it('breaks a cycle at the link that closed it, the same on two replicas whatever the order', () => {
    const ops: PutOp[] = [
      frameOp('p', 1, { pose: pose({ x: 10 }) }),
      frameOp('q', 2, { pose: pose({ y: 20 }) }),
      shapeOp('s', 3, { parentId: 'q' }),
      // Two peers each re-parent one under the other: alice at 5, bob later at 6.
      link('p', 5, 'q', 'alice'),
      link('q', 6, 'p', 'bob'),
    ];
    const forward = new Scene();
    forward.applyBatch(ops);
    const backward = new Scene();
    backward.applyBatch([...ops].reverse());
    for (const scene of [forward, backward]) {
      assert.equal(scene.frameParentOf('q'), null, "bob's link closed the cycle and is ignored");
      assert.deepEqual(scene.frameParentOf('p'), { id: 'q', inheritance: GROUP_INHERITANCE });
      const p = at(scene, 's');
      assert.ok(near(p.x, 0) && near(p.y, 20), `${p.x},${p.y}`);
    }
    // Once alice's link goes, bob's counts again.
    forward.applyPut(link('p', 7, null, 'alice'));
    assert.deepEqual(forward.frameParentOf('q'), { id: 'p', inheritance: GROUP_INHERITANCE });
    const p = at(forward, 's');
    assert.ok(near(p.x, 10) && near(p.y, 20));
  });

  it('ignores a frame named as its own parent, and a longer loop is cut once', () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('self', 1, { parentId: 'self' }),
      frameOp('a', 2, { parentId: 'b' }),
      frameOp('b', 3, { parentId: 'c' }),
      frameOp('c', 4, { parentId: 'a' }),
    ]);
    assert.equal(scene.frameParentOf('self'), null);
    assert.equal(scene.frameParentOf('c'), null, 'the newest link of the three');
    assert.deepEqual(scene.frameChain('a'), ['a', 'b', 'c']);
  });

  it('reads a frame under a deleted or missing parent as top-level, and converges when the parent lands', () => {
    const early = new Scene();
    early.applyBatch([
      frameOp('inner', 2, { pose: pose({ x: 5 }), parentId: 'outer', transformInheritance: GROUP_INHERITANCE }),
      shapeOp('s', 3, { parentId: 'inner' }),
    ]);
    assert.ok(near(at(early, 's').x, 5), 'no parent yet: the pose reads as page space');
    const outer = frameOp('outer', 1, { pose: pose({ x: 100 }) });
    early.applyPut(outer);
    const inOrder = new Scene();
    inOrder.applyBatch([outer, ...early.toOps()]);
    for (const scene of [early, inOrder]) assert.ok(near(at(scene, 's').x, 105));
    early.applyPut({ kind: 'frame', id: 'outer', stamp: { c: 9, a: 'a' }, fields: { deleted: true } });
    assert.ok(near(at(early, 's').x, 5), 'a tombstoned parent resolves as identity');
  });

  it('orphans, clips and groups ink through the frames above it', () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('win', 1, { target: WINDOW }),
      frameOp('outer', 2, { parentId: 'win', transformInheritance: ANCHOR_INHERITANCE }),
      frameOp('inner', 3, { parentId: 'outer', transformInheritance: GROUP_INHERITANCE }),
      shapeOp('deep', 4, { parentId: 'inner' }),
      shapeOp('shallow', 5, { parentId: 'outer' }),
      shapeOp('loose', 6, { parentId: 'win' }),
    ]);
    assert.deepEqual(scene.groupsOf('deep'), ['outer', 'inner']);
    assert.deepEqual(scene.groupOf('deep'), ['deep', 'shallow'], 'the outermost group, all of it');
    assert.equal(scene.groupOf('loose'), null, 'ink on a window is not a group');
    assert.equal(scene.targetFrameOf('inner'), 'win');
    const clip = [{ x: 0, y: 0, w: 10, h: 10 }];
    scene.previewFrameClips([['win', clip]]);
    assert.deepEqual(scene.clipOf(scene.get('deep')!), clip);
    scene.previewFrameOrphans(['win']);
    assert.deepEqual(scene.orphanedShapeIds().sort(), ['deep', 'loose', 'shallow']);
    assert.equal(scene.resolvedShapes().length, 0);
  });

  it("round-trips a nested frame's link through ops and a snapshot", () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('win', 1, { pose: pose({ x: 50 }), target: WINDOW }),
      frameOp('g', 2, { pose: pose({ x: 7 }), parentId: 'win', transformInheritance: ANCHOR_INHERITANCE }),
      shapeOp('s', 3, { parentId: 'g' }),
    ]);
    const replayed = new Scene();
    replayed.applyBatch(scene.toOps());
    const restored = new Scene();
    restored.restore(scene.snapshot());
    for (const other of [replayed, restored]) {
      assert.deepEqual(other.getFrame('g'), scene.getFrame('g'));
      assert.ok(near(at(other, 's').x, 57));
    }
  });

  it('stores the local transform that puts a child of a nested frame where it is asked', () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('outer', 1, { pose: pose({ x: 30, y: 40, scaleX: 2, scaleY: 0.5, rotation: 0.4 }) }),
      frameOp('inner', 2, {
        pose: pose({ x: 3, y: 4, rotation: -1.2, scaleX: 1.5, scaleY: 1.5 }),
        parentId: 'outer',
        transformInheritance: GROUP_INHERITANCE,
      }),
      shapeOp('s', 3, { parentId: 'inner' }),
    ]);
    const world = fromTRS(12, 34, 1.1, 0.9, 0.25);
    scene.applyPut({ id: 's', stamp: { c: 4, a: 'a' }, fields: { transform: scene.toLocalTransform('s', world) } });
    assert.ok(nearT(scene.resolvedShape('s')!.transform, world));
  });
});
