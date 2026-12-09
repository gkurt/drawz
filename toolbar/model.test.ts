import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { alphaOf, BACKGROUNDS, COLORS, Controller, highlightOf, type SelectionAction } from '#src/index.ts';
import { ACTION_LABELS, groupLabel, optionLabel, paramLabel } from './labels.ts';
import { type DrawingSource, ToolbarModel } from './model.ts';
import { layoutActions, layoutParams, wornChoice } from './params.ts';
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

  it('offers the bar nothing for an open thread, whose card has the verbs, and offers them for a held note', () => {
    const src = source();
    const model = new ToolbarModel(src);
    model.subscribe(() => {});
    const c = src.controller;
    c.setThreadAuthor({ id: 'ana', kind: 'operator', name: 'Ana' });
    const { thread } = c.addThread({ at: { x: 10, y: 20 }, author: c.threadAuthor()!, parts: [{ type: 'text', text: 'Why?' }] })!;
    c.selectThread(thread);
    src.changed();
    assert.equal(c.openThread(), thread);
    assert.deepEqual(model.state.actions, []);
    c.deselect();
    c.selectAll();
    src.changed();
    assert.equal(c.openThread(), null);
    // Read again: the assertion above narrowed `model.state.actions` to none.
    const offered: readonly SelectionAction[] = model.state.actions;
    assert.ok(offered.includes('resolve'));
  });

  it("carries the whole brush, the selection's style and the next counter for a palette of its own", () => {
    const src = source();
    const model = new ToolbarModel(src);
    model.subscribe(() => {});
    src.controller.setStyle({ background: '#102030' });
    model.refresh();
    assert.equal(model.state.style.background, '#102030', 'a role the colour control is not showing');
    assert.equal(model.state.selection, null);
    assert.equal(model.state.nextCounter, 1);
    drawRect(src.controller);
    src.controller.setTool('select');
    src.controller.selectAll();
    src.changed();
    // Read again: the assertion above narrowed `model.state.selection` to null.
    const after = model.state;
    assert.equal(after.selection?.size.mixed, false);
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

  it('names a key no table knows by its declared label, else spells it out', () => {
    const decl = heldRect()[0]!.decl;
    assert.equal(paramLabel({ ...decl, key: 'cornerRadius', alias: undefined, label: undefined }), 'Corner radius');
    assert.equal(paramLabel({ ...decl, key: 'cornerRadius', alias: undefined, label: 'Mine' }), 'Mine');
    assert.equal(groupLabel('some-group'), 'Some group');
    assert.equal(optionLabel('some-param', 'soft_edge'), 'Soft edge');
  });

  it('wears a choice on a group only when that group declares one', () => {
    const { groups } = layoutParams(heldRect());
    for (const g of groups) {
      const worn = wornChoice(g);
      if (worn) assert.ok(g.params.includes(worn.param) && worn.param.decl.control.kind === 'choice');
    }
  });
});

describe("the selection's actions", () => {
  it('puts every offered action on the bar or in the menu, once', () => {
    const all = Object.keys(ACTION_LABELS).filter((k): k is SelectionAction => k in ACTION_LABELS);
    const { bar, align, menu } = layoutActions(all);
    const placed = [...bar, ...align, ...menu.flat()];
    assert.equal(new Set(placed).size, placed.length);
    assert.deepEqual([...placed].sort(), [...all].sort());
  });

  it('offers only what the selection answers to', () => {
    const { bar, align, menu } = layoutActions(['delete', 'front']);
    assert.deepEqual(bar, ['delete']);
    assert.deepEqual(align, []);
    assert.deepEqual(menu, [['front']]);
  });
});
