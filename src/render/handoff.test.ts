import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { fromStrokePoints, type Point, type Shape, type StrokePoints, toStrokePoints } from '#src/model/shapes.ts';
import { PointerHistory } from '#src/pointer/history.ts';
import { LiveHandoff, SceneHandoff } from './handoff.ts';

function rect(id: string, x = 0): Shape {
  return {
    id,
    type: 'rect',
    transform: [1, 0, 0, 1, x, 0],
    geometry: { w: 10, h: 10 },
    style: { color: '#000', size: 2 },
    z: `a${id}`,
    parentId: null,
    transformInheritance: { rotation: true, scale: true },
    deleted: false,
  };
}

describe('SceneHandoff', () => {
  it('hands the whole scene over first, then only what changed', () => {
    const h = new SceneHandoff();
    const a = rect('1');
    const b = rect('2');
    const first = h.next([a, b])!;
    assert.deepEqual(first.order, ['1', '2']);
    assert.equal(first.put.length, 2);
    assert.deepEqual(Object.keys(first.put[0]!).sort(), ['geometry', 'id', 'style', 'transform', 'type', 'z']);
    // A scene builds new objects each frame; the stored fields keep their identity.
    assert.equal(h.next([{ ...a }, { ...b }]), null, 'nothing changed, nothing is sent');
    const moved = h.next([{ ...a, transform: [1, 0, 0, 1, 40, 0] }, { ...b }])!;
    assert.deepEqual(moved, { put: [{ id: '1', transform: [1, 0, 0, 1, 40, 0] }] }, 'a move is its transform');
  });

  it('compares a transform worked out afresh by value', () => {
    const h = new SceneHandoff();
    const a = rect('1', 5);
    h.next([a]);
    assert.equal(h.next([{ ...a, transform: [1, 0, 0, 1, 5, 0] }]), null);
  });

  it('sends the order whenever a shape is added, removed or restacked', () => {
    const h = new SceneHandoff();
    const a = rect('1');
    const b = rect('2');
    h.next([a, b]);
    assert.deepEqual(h.next([b, a]), { put: [], order: ['2', '1'] }, 'restacked');
    assert.deepEqual(h.next([b]), { put: [], order: ['2'] }, 'removed');
    const c = rect('3');
    const added = h.next([b, c])!;
    assert.deepEqual(added.order, ['2', '3']);
    assert.deepEqual(
      added.put.map((p) => p.id),
      ['3'],
      'only the new one comes whole',
    );
  });
});

describe('LiveHandoff', () => {
  const pointer = (history: PointerHistory, atSecs: number) => ({
    kind: 'laser',
    history,
    keepSecs: 1,
    atSecs,
    x: 1,
    y: 2,
    color: '',
  });

  it("sends a pointer's history whole once, then what was pushed since", () => {
    const h = new LiveHandoff();
    const history = new PointerHistory();
    history.push({ at: 1, kind: 'down', x: 1, y: 2, button: 'primary' });
    const first = h.next({ eraser: { x: 0, y: 0, r: 4 }, pointers: [pointer(history, 1)] });
    assert.equal(first.eraser?.r, 4, 'the rest of the layer goes as it is');
    const [p] = first.pointers;
    assert.equal(p!.fresh, true);
    assert.equal(p!.events.length, 1);
    assert.ok(p!.keep > 0);

    history.push({ at: 1.1, kind: 'move', x: 3, y: 3 });
    const [q] = h.next({ pointers: [pointer(history, 1.1)] }).pointers;
    assert.equal(q!.id, p!.id, 'the same history keeps its id');
    assert.equal(q!.fresh, false);
    assert.deepEqual(
      q!.events.map((e) => e.kind),
      ['move'],
    );
    assert.deepEqual(h.next({ pointers: [pointer(history, 1.2)] }).pointers[0]!.events, []);
  });

  it("sends a pointer's size, picture and place as they stand, and the natural pointer without them", () => {
    const h = new LiveHandoff();
    const history = new PointerHistory();
    const picture = { src: 'data:image/png;base64,AA', width: 20, height: 24, hotspot: [0.05, 0.04] as [number, number] };
    const over = { x: 0, y: 0, w: 1, h: 1 };
    const [p] = h.next({ pointers: [{ ...pointer(history, 1), size: 1.5, picture, over }] }).pointers;
    assert.deepEqual([p!.size, p!.picture, p!.over], [1.5, picture, over]);
    const [q] = h.next({ pointers: [pointer(history, 1.1)] }).pointers;
    assert.deepEqual([q!.size, q!.picture, q!.over], [1, null, null]);
  });

  it('sends a cleared history whole again, and another history under its own id', () => {
    const h = new LiveHandoff();
    const history = new PointerHistory();
    history.push({ at: 1, kind: 'move', x: 1, y: 2 });
    const [p] = h.next({ pointers: [pointer(history, 1)] }).pointers;
    history.clear();
    history.push({ at: 2, kind: 'move', x: 5, y: 5 });
    const [q] = h.next({ pointers: [pointer(history, 2)] }).pointers;
    assert.equal(q!.fresh, true);
    assert.deepEqual(
      q!.events.map((e) => e.x),
      [5],
    );
    const [, r] = h.next({ pointers: [pointer(history, 2), pointer(new PointerHistory(), 2)] }).pointers;
    assert.notEqual(r!.id, p!.id);
  });

  const stroke = (points: Point[]): Shape => ({ ...rect('s'), type: 'stroke', geometry: { points: toStrokePoints(points) } });
  const xs = (points: StrokePoints | undefined) => (points ? fromStrokePoints(points).map((p) => p.x) : undefined);
  const drawn = (frame: ReturnType<LiveHandoff['next']>) => xs((frame.draft?.geometry as { points: StrokePoints } | undefined)?.points);
  const trail = (points: Point[]) => [{ id: 's', author: 'me', points: toStrokePoints(points), color: '#000', size: 2 }];

  it('sends a stroke being drawn whole once, then only its new points', () => {
    const h = new LiveHandoff();
    const points = [
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ];
    const first = h.next({ draft: stroke(points), provisional: trail(points) });
    assert.deepEqual(drawn(first), [1, 2]);
    assert.deepEqual(xs(first.provisional?.[0]?.points), [1, 2]);
    assert.deepEqual(
      first.trails.map((t) => t.keep),
      [0, 0],
    );
    assert.equal(first.trails[1]!.provisional, 0);

    points.push({ x: 3, y: 0 });
    const second = h.next({ draft: stroke(points), provisional: trail(points) });
    assert.deepEqual(drawn(second), [3], "the draft's new point alone");
    assert.deepEqual(xs(second.provisional?.[0]?.points), [3], 'and the trail its new point');
    assert.deepEqual(
      second.trails.map((t) => t.keep),
      [2, 2],
    );
    assert.deepEqual(
      second.trails.map((t) => t.id),
      first.trails.map((t) => t.id),
    );
    assert.equal(h.next({ draft: stroke(points), provisional: trail(points) }).trails[0]!.keep, 3);
  });

  it('sends a stroke again from the first point that changed, and whole after a reset', () => {
    const h = new LiveHandoff();
    const points = [
      { x: 1, y: 0, p: 0.5 },
      { x: 2, y: 0, p: 0.5 },
    ];
    h.next({ draft: stroke(points) });
    points[1]!.p = 0.7;
    const moved = h.next({ draft: stroke(points) });
    assert.equal(moved.trails[0]!.keep, 1, 'a point changed in place goes again');
    assert.deepEqual(drawn(moved), [2]);
    h.reset();
    assert.equal(h.next({ draft: stroke(points) }).trails[0]!.keep, 0);
    // Another stroke is another trail, and one left out of a frame starts over.
    const other = h.next({ draft: { ...stroke(points), id: 't' } });
    assert.equal(other.trails[0]!.keep, 0);
    assert.equal(h.next({ draft: stroke(points) }).trails[0]!.keep, 0);
  });
});
