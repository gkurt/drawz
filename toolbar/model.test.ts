import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { alphaOf, BACKGROUNDS, COLORS, Controller, highlightOf } from '#src/index.ts';
import { groupLabel, paramLabel } from './labels.ts';
import { type DrawingSource, ToolbarModel } from './model.ts';
import { layoutParams } from './params.ts';
import { placeSelectionBar } from './place.ts';

/** A controller whose changes reach the model as a `Drawing`'s would. */
function source(): DrawingSource & { changed: () => void } {
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const l of listeners) l();
  };
  const controller = new Controller({ author: 'a', emitOps: () => {}, onChange: changed });
  return {
    controller,
    changed,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

function drawRect(c: Controller): void {
  c.setTool('rect');
  c.pointerDown({ x: 100, y: 100 });
  c.pointerMove({ x: 200, y: 160 });
  c.pointerUp({ x: 200, y: 160 });
}

describe('ToolbarModel', () => {
  it('announces its own commands, which a controller does not', () => {
    const model = new ToolbarModel(source());
    let heard = 0;
    model.subscribe(() => heard++);
    model.setTool('pen');
    assert.equal(model.state.tool, 'pen');
    assert.equal(heard, 1);
  });

  it('keeps the same state while nothing it shows changed', () => {
    const s = source();
    const model = new ToolbarModel(s);
    const before = model.state;
    s.changed();
    model.refresh();
    assert.equal(model.state, before);
  });

  it('shows and restyles the selection while something is held, the next mark otherwise', () => {
    const s = source();
    const model = new ToolbarModel(s);
    drawRect(s.controller);
    s.controller.setTool('select');
    s.controller.selectAll();
    model.refresh();
    assert.equal(model.state.held, true);
    assert.ok(model.state.actions.length > 0);
    model.setColor(COLORS[4]);
    assert.equal(s.controller.selectionStyle()?.color.value, COLORS[4]);
    assert.notEqual(s.controller.getStyle().color, COLORS[4], 'the next mark is untouched');
    s.controller.deselect();
    model.refresh();
    model.setSize(7);
    assert.equal(s.controller.getStyle().size, 7);
  });

  it("inks a marker in the colour picked, at the marker's own opacity", () => {
    const s = source();
    const model = new ToolbarModel(s);
    model.setTool('highlighter');
    assert.equal(model.state.colorRole, 'highlight');
    const alpha = alphaOf(highlightOf(s.controller.getStyle()));
    model.setColor(COLORS[3]);
    assert.equal(alphaOf(model.state.color), alpha);
  });

  it("offers grounds rather than inks for a mosaic's scrim", () => {
    const model = new ToolbarModel(source());
    model.setTool('mosaic');
    assert.equal(model.state.colorRole, 'background');
    assert.deepEqual(model.state.swatches, BACKGROUNDS);
  });

  it('holds the size to its range', () => {
    const model = new ToolbarModel(source());
    model.setSize(10_000);
    assert.equal(model.state.size, model.state.sizeRange.max);
  });

  it('hears the drawing only while something listens, and reads it fresh when asked', () => {
    const s = source();
    const model = new ToolbarModel(s);
    let heard = 0;
    const stop = model.subscribe(() => heard++);
    stop();
    s.controller.setTool('pen');
    s.changed();
    assert.equal(heard, 0);
    assert.equal(model.state.tool, 'pen');
  });

  it('tells a change listener about changes the state does not show', () => {
    const s = source();
    const model = new ToolbarModel(s);
    let changes = 0;
    model.subscribeChanges(() => changes++);
    s.changed();
    assert.equal(changes, 1);
  });
});

describe('placeSelectionBar', () => {
  const stage = { width: 800, height: 600 };
  const bar = { width: 200, height: 40 };

  it('stands centred on the side the selection prefers', () => {
    const p = placeSelectionBar({ left: 300, top: 300, right: 500, bottom: 400, prefer: 'above' }, bar, stage);
    assert.deepEqual(p, { left: 300, top: 250, side: 'above' });
  });

  it('takes the other side when the preferred one has no room', () => {
    const top = placeSelectionBar({ left: 300, top: 60, right: 500, bottom: 200, prefer: 'above' }, bar, stage, {
      inset: { top: 64 },
    });
    assert.equal(top.side, 'below');
    const bottom = placeSelectionBar({ left: 300, top: 300, right: 500, bottom: 580, prefer: 'below' }, bar, stage);
    assert.equal(bottom.side, 'above');
  });

  it('stays on the stage for a selection off its edge', () => {
    const p = placeSelectionBar({ left: -300, top: 300, right: -100, bottom: 400, prefer: 'below' }, bar, stage);
    assert.equal(p.left, 0);
    const q = placeSelectionBar({ left: 900, top: 300, right: 1100, bottom: 400, prefer: 'below' }, bar, stage);
    assert.equal(q.left, stage.width - bar.width);
  });
});

describe("the selection's parameters", () => {
  function heldRect() {
    const s = source();
    drawRect(s.controller);
    s.controller.setTool('select');
    s.controller.selectAll();
    return new ToolbarModel(s).state.params;
  }

  it('stands the primary ones on their own and groups the rest', () => {
    const { primary, groups } = layoutParams(heldRect());
    assert.deepEqual(
      primary.map((p) => p.decl.key),
      ['color', 'secondary'],
    );
    assert.deepEqual(
      groups.map((g) => g.key),
      ['stroke', 'finish'],
    );
    assert.ok(groups.every((g) => g.params.every((p) => p.decl.group === g.key && p.decl.primary !== true)));
  });

  it('spells keys out as sentences', () => {
    const labels = heldRect().map((p) => paramLabel(p.decl));
    assert.ok(labels.includes('Finish color'), labels.join());
    assert.equal(paramLabel({ ...heldRect()[0]!.decl, label: 'Mine' }), 'Mine');
    assert.equal(groupLabel('secondary'), 'Fill');
    assert.equal(groupLabel('finish'), 'Finish');
  });
});
