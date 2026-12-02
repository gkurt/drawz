//! Groups that hang off a frame: grouped ink on a window keeps riding the window, a group in
//! a group, and the verbs on them (press, drill, move, nudge, delete, undo, re-home).
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { ANCHOR_INHERITANCE, type FramePose, GROUP_INHERITANCE, type TransformInheritance } from '#src/model/frames.ts';
import { translation } from '#src/model/matrix.ts';
import { DEFAULT_STYLE } from '#src/model/shapes.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { setSelection } from './select.ts';
import type { ControllerState } from './state.ts';
import type { AttachRung } from './types.ts';

function solo(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

function pair() {
  let a!: Controller;
  let b!: Controller;
  a = new Controller({ author: 'a', emitOps: (batch: OpBatch) => b.applyRemoteOps(batch), onChange: () => {} });
  b = new Controller({ author: 'b', emitOps: (batch: OpBatch) => a.applyRemoteOps(batch), onChange: () => {} });
  return { a, b };
}

const hold = (c: Controller, ids: string[]) => setSelection((c as unknown as { ctl: ControllerState }).ctl, ids);

const pose = (x: number, y: number): FramePose => ({ x, y, scaleX: 1, scaleY: 1, rotation: 0 });

/** A window the app tracks, as a peer would have minted it. */
function window(c: Controller, id: string, at: FramePose, target = id): string {
  c.applyRemoteOps([
    {
      kind: 'frame',
      id,
      stamp: c.tick(),
      fields: {
        pose: at,
        size: { w: 400, h: 300 },
        pivot: { x: 0, y: 0 },
        target: { kind: 'window', id: target },
        deleted: false,
      },
    },
  ]);
  return id;
}

let seq = 0;
/** A 100×60 rectangle at page (x,y), on `frame` (position only, as the attachment panel binds) or the page. */
function rect(
  c: Controller,
  x: number,
  y: number,
  frame: string | null = null,
  inheritance: TransformInheritance = ANCHOR_INHERITANCE,
): string {
  const id = `b:${++seq}`;
  const local = frame ? c.scene.toLocalIn(frame, inheritance, translation(x, y)) : translation(x, y);
  c.applyRemoteOps([
    {
      id,
      stamp: c.tick(),
      fields: {
        type: 'rect',
        transform: local,
        geometry: { w: 100, h: 60 },
        style: DEFAULT_STYLE,
        z: `a${seq}`,
        parentId: frame,
        transformInheritance: inheritance,
        deleted: false,
      },
    },
  ]);
  return id;
}

const at = (c: Controller, id: string): [number, number] => {
  const t = c.scene.resolvedShape(id)!.transform;
  return [Math.round(t[4] * 1e6) / 1e6, Math.round(t[5] * 1e6) / 1e6];
};

const sorted = (ids: readonly string[] | null | undefined) => [...(ids ?? [])].sort();

/** Move the window as the app reports it, then let the motion settle into the document. */
function moveWindow(c: Controller, id: string, to: FramePose) {
  c.previewFramePoses([{ frameId: id, pose: to }]);
  c.settleFramePoses();
}

describe('grouping ink on a window', () => {
  it('hangs the group off the window, so the window carries it and everything in it', () => {
    const c = solo();
    const win = window(c, 'b:frame:w', pose(50, 50));
    const one = rect(c, 100, 100, win);
    const two = rect(c, 300, 100, win);
    c.setTool('select');
    hold(c, [one, two]);
    const group = c.groupSelection()!;
    assert.ok(group);
    assert.equal(c.scene.frameParentOf(group)?.id, win, 'the group is on the window');
    assert.deepEqual(c.scene.getFrame(group)!.transformInheritance, ANCHOR_INHERITANCE, "on the ink's own link");
    assert.equal(c.scene.get(one)!.parentId, group);
    assert.deepEqual(at(c, one), [100, 100], 'nothing moved');
    assert.deepEqual(c.boundTargets(), [{ frameId: win, target: { kind: 'window', id: win } }]);
    moveWindow(c, win, pose(80, 20));
    assert.deepEqual(at(c, one), [130, 70]);
    assert.deepEqual(at(c, two), [330, 70]);
    // A window grown says nothing to position-only ink, grouped or not.
    moveWindow(c, win, { ...pose(80, 20), scaleX: 2, scaleY: 2 });
    assert.deepEqual(at(c, two), [330, 70]);
  });

  it('takes the group with one press, moves it within the window, and the window still carries it', () => {
    const c = solo();
    const win = window(c, 'b:frame:w', pose(0, 0));
    const one = rect(c, 100, 100, win);
    const two = rect(c, 300, 100, win);
    c.setTool('select');
    hold(c, [one, two]);
    c.groupSelection();
    c.deselect();
    // On the first one's top edge: a click takes the whole group.
    c.pointerDown({ x: 150, y: 100 });
    c.pointerUp({ x: 150, y: 100 });
    assert.deepEqual(sorted(c.getSelectedIds()), sorted([one, two]));
    c.pointerDown({ x: 150, y: 100 });
    c.pointerMove({ x: 170, y: 130 });
    c.pointerUp({ x: 170, y: 130 });
    assert.deepEqual(at(c, one), [120, 130]);
    assert.deepEqual(at(c, two), [320, 130]);
    assert.equal(c.scene.targetFrameOf(c.scene.get(one)!.parentId!), win, 'still on the window');
    c.nudgeSelection(5, 0);
    assert.deepEqual(at(c, two), [325, 130]);
    moveWindow(c, win, pose(10, 10));
    assert.deepEqual(at(c, one), [135, 140]);
  });

  it("ungroups back onto the window on the group's link, and undo and redo walk both steps", () => {
    const c = solo();
    const win = window(c, 'b:frame:w', pose(50, 50));
    const one = rect(c, 100, 100, win);
    const two = rect(c, 300, 100, win);
    c.setTool('select');
    hold(c, [one, two]);
    const group = c.groupSelection()!;
    assert.equal(c.ungroupSelection(), true);
    for (const id of [one, two]) {
      assert.equal(c.scene.get(id)!.parentId, win, 'back on the window');
      assert.deepEqual(c.scene.get(id)!.transformInheritance, ANCHOR_INHERITANCE);
    }
    assert.deepEqual(at(c, one), [100, 100]);
    c.undo();
    assert.equal(c.scene.get(one)!.parentId, group, 'undo regroups');
    c.undo();
    assert.equal(c.scene.get(one)!.parentId, win, 'and undoes the grouping');
    assert.deepEqual(at(c, one), [100, 100]);
    c.redo();
    assert.equal(c.scene.get(two)!.parentId, group);
    c.redo();
    assert.equal(c.scene.get(two)!.parentId, win);
  });

  it('deletes the group with its ink and brings both back', () => {
    const c = solo();
    const win = window(c, 'b:frame:w', pose(0, 0));
    const one = rect(c, 100, 100, win);
    const two = rect(c, 300, 100, win);
    c.setTool('select');
    hold(c, [one, two]);
    c.groupSelection();
    c.erase(c.getSelectedIds());
    assert.equal(c.scene.shapes().length, 0);
    c.undo();
    assert.deepEqual(at(c, two), [300, 100]);
    assert.deepEqual(sorted(c.scene.groupOf(one)), sorted([one, two]));
  });

  it("converges on a peer, the window's motion included", () => {
    const { a, b } = pair();
    const win = window(a, 'b:frame:w', pose(0, 0));
    b.applyRemoteOps(a.scene.toOps());
    const one = rect(a, 100, 100, win);
    const two = rect(a, 300, 100, win);
    b.applyRemoteOps(a.scene.toOps());
    a.setTool('select');
    hold(a, [one, two]);
    a.groupSelection();
    moveWindow(a, win, pose(40, 0));
    assert.deepEqual(at(b, one), [140, 100]);
    assert.deepEqual(sorted(b.scene.groupOf(two)), sorted([one, two]));
  });
});

describe('groups in groups', () => {
  it('nests a group held whole in the new one, drills one level a press, and ungroups one level', () => {
    const c = solo();
    const one = rect(c, 0, 0);
    const two = rect(c, 200, 0);
    const three = rect(c, 400, 0);
    c.setTool('select');
    hold(c, [one, two]);
    const inner = c.groupSelection()!;
    hold(c, [one, two, three]);
    const outer = c.groupSelection()!;
    assert.equal(c.scene.frameParentOf(inner)?.id, outer, 'the inner group went in whole');
    assert.equal(c.scene.get(one)!.parentId, inner, 'and kept its ink');
    assert.equal(c.scene.get(three)!.parentId, outer);
    c.deselect();
    c.pointerDown({ x: 50, y: 0 });
    c.pointerUp({ x: 50, y: 0 });
    assert.deepEqual(sorted(c.getSelectedIds()), sorted([one, two, three]));
    c.pointerDown({ x: 50, y: 0 }, { taps: 2 });
    c.pointerUp({ x: 50, y: 0 });
    assert.deepEqual(sorted(c.getSelectedIds()), sorted([one, two]), 'a second press: the inner group');
    c.pointerDown({ x: 50, y: 0 }, { taps: 3 });
    c.pointerUp({ x: 50, y: 0 });
    assert.deepEqual(c.getSelectedIds(), [one], 'a third: the shape');
    hold(c, [one, two, three]);
    assert.equal(c.ungroupSelection(), true);
    assert.equal(c.scene.frameParentOf(inner), null, 'the inner group is on the page again');
    assert.deepEqual(sorted(c.scene.groupOf(one)), sorted([one, two]));
    assert.equal(c.scene.groupOf(three), null);
    assert.deepEqual(at(c, three), [400, 0]);
    c.undo();
    assert.equal(c.scene.frameParentOf(inner)?.id, outer, 'undo puts the group back in its group');
  });

  it('turns a nested group with its parent and keeps its ink in place relative to it', () => {
    const c = solo();
    const one = rect(c, 0, 0);
    const two = rect(c, 200, 0);
    const three = rect(c, 400, 0);
    c.setTool('select');
    hold(c, [one, two]);
    const inner = c.groupSelection()!;
    hold(c, [one, two, three]);
    const outer = c.groupSelection()!;
    const turned: FramePose = { ...c.scene.getFrame(outer)!.pose, rotation: Math.PI / 2 };
    c.updateReferenceFrame(outer, turned);
    // The outer group's corner is the turn's centre: (x,0) goes to (0,x).
    assert.deepEqual(at(c, two), [0, 200]);
    assert.deepEqual(at(c, three), [0, 400]);
    assert.equal(c.scene.frameParentOf(inner)?.id, outer);
  });
});

describe('mixed selections', () => {
  it('groups on the nearest frame the pieces share, and on the page when they share none', () => {
    const c = solo();
    const w1 = window(c, 'b:frame:1', pose(0, 0));
    const w2 = window(c, 'b:frame:2', pose(500, 0));
    const a = rect(c, 10, 10, w1);
    const b = rect(c, 200, 10, w1);
    const d = rect(c, 10, 200, w1);
    const e = rect(c, 600, 10, w2);
    c.setTool('select');
    hold(c, [a, b]);
    const g1 = c.groupSelection()!;
    // One shape drilled out of a group on w1, with a loose one on w1: the group goes on w1.
    hold(c, [a, d]);
    const g2 = c.groupSelection()!;
    assert.equal(c.scene.frameParentOf(g2)?.id, w1);
    assert.equal(c.scene.get(a)!.parentId, g2, 'taken out of the group it was in');
    assert.equal(c.scene.get(b)!.parentId, g1);
    // Ink on two windows has nothing in common: the group is on the page.
    hold(c, [d, e]);
    const g3 = c.groupSelection()!;
    assert.equal(c.scene.frameParentOf(g3), null);
    assert.deepEqual(at(c, e), [600, 10]);
  });
});

describe('re-homing a group from the wheel', () => {
  const rungs = (): AttachRung[] => [
    { target: null, kind: 'screen', name: 'Screen', rect: { x: 0, y: 0, w: 1000, h: 800 } },
    { target: { kind: 'window', id: 'window:1' }, kind: 'window', name: 'W', rect: { x: 0, y: 0, w: 1000, h: 800 } },
  ];

  it('takes a group held whole onto the window as a group', () => {
    const c = solo();
    const one = rect(c, 100, 100);
    const two = rect(c, 300, 100);
    c.setTool('select');
    hold(c, [one, two]);
    const group = c.groupSelection()!;
    c.setAttachLadder(rungs(), { x: 150, y: 100 });
    c.pointerDown({ x: 150, y: 100 });
    c.stepAttachRung(1);
    c.pointerUp({ x: 150, y: 100 });
    const win = c.scene.frameParentOf(group)?.id;
    assert.ok(win, 'the group now hangs off a frame');
    assert.deepEqual(c.scene.getFrame(win)!.target, { kind: 'window', id: 'window:1' });
    assert.equal(c.scene.get(one)!.parentId, group, 'still a group');
    assert.deepEqual(at(c, one), [100, 100]);
    c.undo();
    assert.equal(c.scene.frameParentOf(group), null, 'one undo takes it back off');
  });
});

describe('a group on a window', () => {
  it('is re-anchored with its window, so the first true pose moves none of it', () => {
    const c = solo();
    const win = window(c, 'b:frame:w', pose(0, 0));
    const one = rect(c, 100, 100, win, GROUP_INHERITANCE);
    const two = rect(c, 300, 100, win, GROUP_INHERITANCE);
    c.setTool('select');
    hold(c, [one, two]);
    c.groupSelection();
    const ctl = (c as unknown as { ctl: ControllerState }).ctl;
    ctl.provisionalFrames.add(win);
    c.previewFramePoses([{ frameId: win, pose: { ...pose(20, 30), scaleX: 1.5, scaleY: 1.5 } }]);
    assert.deepEqual(at(c, one), [100, 100]);
    assert.deepEqual(at(c, two), [300, 100]);
  });
});
