import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { alphaOf, opaqueOf, withOpacity } from '#src/model/color.ts';
import { BACKGROUNDS, COLORS, DEFAULT_PALETTE } from '#src/model/palette.ts';
import type { ToolId } from '#src/tools/tools.ts';
import { DrawingKeys } from './keyboard.ts';

/** A stub Controller recording just the calls `DrawingKeys` makes. */
function stubController(
  init: {
    tool?: ToolId;
    transforming?: boolean;
    selected?: string[];
    editable?: boolean;
    anyToSelect?: boolean;
    copied?: boolean;
    cropping?: boolean;
  } = {},
) {
  const calls: string[] = [];
  let tool: ToolId = init.tool ?? 'pen';
  let style = { color: '#000000', size: 4 };
  let cropping = init.cropping ?? false;
  const ctl = {
    isTransforming: () => init.transforming ?? false,
    cancelStroke: () => calls.push('cancelStroke'),
    endCrop: () => {
      if (!cropping) return false;
      cropping = false;
      calls.push('endCrop');
      return true;
    },
    editSelectedText: () => {
      calls.push('editSelectedText');
      return init.editable ?? false;
    },
    getSelectedIds: () => init.selected ?? [],
    selectAll: () => {
      calls.push('selectAll');
      return init.anyToSelect ?? false;
    },
    deleteSelection: () => {
      const ids = init.selected ?? [];
      if (ids.length === 0) return false;
      calls.push(`delete:${ids.join(',')}`);
      return true;
    },
    copySelection: () => {
      calls.push('copySelection');
      return (init.selected ?? []).length;
    },
    canPaste: () => init.copied ?? false,
    palette: () => DEFAULT_PALETTE,
    paste: () => {
      calls.push('paste');
      return ['p'];
    },
    duplicateSelection: () => {
      calls.push('duplicateSelection');
      return (init.selected ?? []).map((id) => `${id}'`);
    },
    setTool: (t: ToolId) => {
      tool = t;
      calls.push(`setTool:${t}`);
    },
    getTool: () => tool,
    getPointer: () => null,
    setPointer: (kind: string | null) => {
      calls.push(`setPointer:${kind}`);
    },
    setStyle: (patch: Partial<typeof style>) => {
      style = { ...style, ...patch };
      calls.push(`setStyle:${patch.color ?? ''}`);
    },
    getStyle: () => style,
    pasteInPlace: () => {
      calls.push('pasteInPlace');
      return ['p'];
    },
    copyStyle: () => {
      calls.push('copyStyle');
      return (init.selected ?? []).length > 0;
    },
    pasteStyle: () => {
      calls.push('pasteStyle');
      return (init.selected ?? []).length > 0;
    },
    nudgeSelection: (dx: number, dy: number) => {
      calls.push(`nudge:${dx},${dy}`);
      return (init.selected ?? []).length > 0;
    },
    restack: (move: string) => {
      calls.push(`restack:${move}`);
      return (init.selected ?? []).length > 0;
    },
    groupSelection: () => {
      calls.push('groupSelection');
      return (init.selected ?? []).length > 1 ? 'f' : null;
    },
    ungroupSelection: () => {
      calls.push('ungroupSelection');
      return (init.selected ?? []).length > 1;
    },
    stepSize: (delta: number) => {
      calls.push(`stepSize:${delta}`);
      return true;
    },
    undo: () => calls.push('undo'),
    redo: () => calls.push('redo'),
    clear: () => calls.push('clear'),
  };
  return { ctl: ctl as unknown as Controller, calls, getStyle: () => style };
}

function key(
  k: string,
  mods: {
    ctrl?: boolean;
    meta?: boolean;
    shift?: boolean;
    alt?: boolean;
    /** What the key's position is called, for the chords matched by position. */
    code?: string;
    on?: string;
  } = {},
): KeyboardEvent {
  return {
    key: k,
    code: mods.code ?? '',
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
    target: mods.on ? { tagName: mods.on } : null,
  } as unknown as KeyboardEvent;
}

describe('DrawingKeys', () => {
  it('maps a tool key to setTool', () => {
    const { ctl, calls } = stubController();
    const dk = new DrawingKeys({ controller: ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('r')), true);
    assert.deepEqual(calls, ['setTool:rect']);
  });

  it('prioritizes transform-cancel over Escape→deselect', () => {
    const { ctl, calls } = stubController({ tool: 'pen', transforming: true });
    const dk = new DrawingKeys({ controller: ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('Escape')), true);
    assert.deepEqual(calls, ['cancelStroke']); // NOT setTool:none
  });

  it('Escape puts down whatever tool is in hand, the Select tool included', () => {
    const drawing = stubController({ tool: 'pen' });
    const dkA = new DrawingKeys({ controller: drawing.ctl, platform: 'mac' });
    assert.equal(dkA.keydown(key('Escape')), true);
    assert.deepEqual(drawing.calls, ['setTool:none']);

    const select = stubController({ tool: 'select' });
    const dkB = new DrawingKeys({ controller: select.ctl, platform: 'mac' });
    assert.equal(dkB.keydown(key('Escape')), true);
    assert.deepEqual(select.calls, ['setTool:none']);

    // Already empty-handed: Escape is the surface's own.
    const idle = stubController({ tool: 'none' });
    const dkC = new DrawingKeys({ controller: idle.ctl, platform: 'mac' });
    assert.equal(dkC.keydown(key('Escape')), false);
    assert.deepEqual(idle.calls, []);
  });

  it('Cmd+A takes hold of everything, and leaves the chord alone with nothing to take', () => {
    const drawn = stubController({ tool: 'select', anyToSelect: true });
    const dkA = new DrawingKeys({ controller: drawn.ctl, platform: 'mac' });
    assert.equal(dkA.keydown(key('a', { meta: true })), true);
    assert.deepEqual(drawn.calls, ['selectAll']);

    // An empty page (or an empty hand): the chord goes back to whatever else wants it.
    const empty = stubController({ tool: 'select' });
    const dkB = new DrawingKeys({ controller: empty.ctl, platform: 'mac' });
    assert.equal(dkB.keydown(key('a', { meta: true })), false);

    // Bare A is still the tool row's, not a select-all.
    const bare = stubController({ tool: 'select', anyToSelect: true });
    const dkC = new DrawingKeys({ controller: bare.ctl, platform: 'mac' });
    dkC.keydown(key('a'));
    assert.deepEqual(
      bare.calls.filter((c) => c === 'selectAll'),
      [],
    );
  });

  it('Enter opens the box on held text, and is left alone otherwise', () => {
    const held = stubController({ tool: 'text', editable: true });
    const dkA = new DrawingKeys({ controller: held.ctl, platform: 'mac' });
    assert.equal(dkA.keydown(key('Enter')), true);
    assert.deepEqual(held.calls, ['editSelectedText']);

    // Nothing to write in: the surface keeps its Return.
    const bare = stubController({ tool: 'text' });
    const dkB = new DrawingKeys({ controller: bare.ctl, platform: 'mac' });
    assert.equal(dkB.keydown(key('Enter')), false);

    // A focused control answers Return itself, held text or not.
    const onButton = stubController({ tool: 'text', editable: true });
    const dkC = new DrawingKeys({ controller: onButton.ctl, platform: 'mac' });
    assert.equal(dkC.keydown(key('Enter', { on: 'BUTTON' })), false);
    assert.deepEqual(onButton.calls, []);
  });

  it('Escape and Enter end crop mode before either means anything else', () => {
    for (const k of ['Escape', 'Enter']) {
      const cropping = stubController({ tool: 'select', editable: true, cropping: true });
      const dk = new DrawingKeys({ controller: cropping.ctl, platform: 'mac' });
      assert.equal(dk.keydown(key(k)), true);
      assert.deepEqual(cropping.calls, ['endCrop'], k);
    }
    // A handle in hand goes back first; crop mode stays for the next Escape.
    const dragging = stubController({ transforming: true, cropping: true });
    new DrawingKeys({ controller: dragging.ctl, platform: 'mac' }).keydown(key('Escape'));
    assert.deepEqual(dragging.calls, ['cancelStroke']);
  });

  it('routes undo/redo through the modifier chords', () => {
    const { ctl, calls } = stubController();
    const dk = new DrawingKeys({ controller: ctl, platform: 'mac' });
    dk.keydown(key('z', { meta: true }));
    dk.keydown(key('z', { meta: true, shift: true }));
    assert.deepEqual(calls, ['undo', 'redo']);
  });

  it('Delete erases the selection via the edit.delete binding', () => {
    const withSel = stubController({ selected: ['a', 'b'] });
    const dk = new DrawingKeys({ controller: withSel.ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('Delete')), true);
    assert.deepEqual(withSel.calls, ['delete:a,b']);

    // With nothing selected the key falls through to the app.
    const noSel = stubController({ selected: [] });
    const dk2 = new DrawingKeys({ controller: noSel.ctl, platform: 'mac' });
    assert.equal(dk2.keydown(key('Backspace')), false);
  });

  it('copy and duplicate answer only with something held', () => {
    const held = stubController({ selected: ['a'] });
    const dk = new DrawingKeys({ controller: held.ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('c', { meta: true })), true);
    assert.equal(dk.keydown(key('d', { meta: true })), true);
    assert.deepEqual(held.calls, ['copySelection', 'duplicateSelection']);

    // With nothing held both fall through, which is what leaves the page around the surface
    // its own Copy and Download chords.
    const bare = stubController({ selected: [] });
    const dk2 = new DrawingKeys({ controller: bare.ctl, platform: 'mac' });
    assert.equal(dk2.keydown(key('c', { meta: true })), false);
    assert.equal(dk2.keydown(key('d', { meta: true })), false);
  });

  it('paste answers only with something copied', () => {
    const empty = stubController({ copied: false });
    const dk = new DrawingKeys({ controller: empty.ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('v', { meta: true })), false);
    assert.deepEqual(empty.calls, []);

    const full = stubController({ copied: true });
    const dk2 = new DrawingKeys({ controller: full.ctl, platform: 'mac' });
    assert.equal(dk2.keydown(key('v', { meta: true })), true);
    assert.deepEqual(full.calls, ['paste']);
  });

  it("a paste with nothing of the drawing's own is offered to the surface, and its own wins", () => {
    let offered = 0;
    const pasteOutside = () => {
      offered += 1;
      return true;
    };
    const empty = stubController({ copied: false });
    const dk = new DrawingKeys({ controller: empty.ctl, platform: 'mac', pasteOutside });
    assert.equal(dk.keydown(key('v', { meta: true })), true);
    assert.equal(offered, 1);

    const full = stubController({ copied: true });
    const dk2 = new DrawingKeys({ controller: full.ctl, platform: 'mac', pasteOutside });
    assert.equal(dk2.keydown(key('v', { meta: true })), true);
    assert.equal(offered, 1);
    assert.deepEqual(full.calls, ['paste']);
  });

  it("an arrow nudges what is held, by ten with Shift, and is the page's own with nothing held", () => {
    const held = stubController({ selected: ['s1'] });
    const dk = new DrawingKeys({ controller: held.ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('ArrowRight')), true);
    assert.equal(dk.keydown(key('ArrowUp', { shift: true })), true);
    assert.deepEqual(held.calls, ['nudge:1,0', 'nudge:0,-10']);

    const empty = stubController();
    const dk2 = new DrawingKeys({ controller: empty.ctl, platform: 'mac' });
    assert.equal(dk2.keydown(key('ArrowRight')), false);
  });

  it('the bracket chords restack, and the bare brackets step the size', () => {
    const held = stubController({ selected: ['s1'] });
    const dk = new DrawingKeys({ controller: held.ctl, platform: 'mac' });
    // Matched by position: Shift over a bracket prints a brace.
    assert.equal(dk.keydown(key(']', { meta: true, code: 'BracketRight' })), true);
    assert.equal(dk.keydown(key('{', { meta: true, shift: true, code: 'BracketLeft' })), true);
    assert.equal(dk.keydown(key('[', { code: 'BracketLeft' })), true);
    assert.deepEqual(held.calls, ['restack:forward', 'restack:back', 'stepSize:-1']);
  });

  it('the style clipboard and grouping answer only with enough held', () => {
    const two = stubController({ selected: ['s1', 's2'] });
    const dk = new DrawingKeys({ controller: two.ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('c', { meta: true, alt: true })), true);
    assert.equal(dk.keydown(key('v', { meta: true, alt: true })), true);
    assert.equal(dk.keydown(key('g', { meta: true })), true);
    assert.equal(dk.keydown(key('g', { meta: true, shift: true })), true);
    assert.deepEqual(two.calls, ['copyStyle', 'pasteStyle', 'groupSelection', 'ungroupSelection']);

    const bare = stubController();
    const dk2 = new DrawingKeys({ controller: bare.ctl, platform: 'mac' });
    assert.equal(dk2.keydown(key('c', { meta: true, alt: true })), false);
    assert.equal(dk2.keydown(key('g', { meta: true })), false);
  });

  it('paste in place takes the same clipboard as paste', () => {
    const full = stubController({ copied: true });
    const dk = new DrawingKeys({ controller: full.ctl, platform: 'mac' });
    assert.equal(dk.keydown(key('v', { meta: true, shift: true })), true);
    assert.deepEqual(full.calls, ['pasteInPlace']);

    const empty = stubController({ copied: false });
    const dk2 = new DrawingKeys({ controller: empty.ctl, platform: 'mac' });
    assert.equal(dk2.keydown(key('v', { meta: true, shift: true })), false);
  });

  it('a color key sets the base color immediately', () => {
    const { ctl, getStyle } = stubController();
    const dk = new DrawingKeys({
      controller: ctl,
      platform: 'mac',
      colorSlots: ['#aaa000', '#00bb00'],
    });
    assert.equal(dk.keydown(key('2')), true);
    assert.equal(getStyle().color, '#00bb00');
    dk.dispose();
  });

  it('ignores keys while a text field is focused', () => {
    const { ctl, calls } = stubController();
    const dk = new DrawingKeys({
      controller: ctl,
      platform: 'mac',
      isEditing: () => true,
    });
    assert.equal(dk.keydown(key('r')), false);
    assert.deepEqual(calls, []);
  });

  it("follows the surface's own key map, and hands it back what it alone knows", () => {
    const { ctl, calls } = stubController();
    const asked: string[] = [];
    const dk = new DrawingKeys({
      controller: ctl,
      platform: 'mac',
      resolve: (e) => (e.key === 'x' ? 'tool.rect' : e.key === 'y' ? 'app.toggle' : null),
      onAction: (action) => (asked.push(action), action === 'app.toggle'),
    });
    assert.equal(dk.keydown(key('r')), false);
    assert.equal(dk.keydown(key('x')), true);
    assert.equal(dk.keydown(key('y')), true);
    assert.deepEqual(calls, ['setTool:rect']);
    assert.deepEqual(asked, ['app.toggle']);
  });

  it('a held color key lets go on the release of that key alone', () => {
    const { ctl } = stubController();
    const dk = new DrawingKeys({ controller: ctl, platform: 'mac' });
    dk.keydown(key('2', { code: 'Digit2' }));
    assert.equal(dk.keyup(key('3', { code: 'Digit3' })), false);
    assert.equal(dk.keyup(key('@', { code: 'Digit2', shift: true })), true);
    assert.equal(dk.keyup(key('2', { code: 'Digit2' })), false);
    dk.dispose();
  });
});

/** A real drawing with two boxes on it, and keys over it. */
function drawn(opts: Partial<ConstructorParameters<typeof DrawingKeys>[0]>) {
  const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
  for (const x of [10, 200]) {
    c.setTool('rect');
    c.pointerDown({ x, y: 10 });
    c.pointerMove({ x: x + 80, y: 60 });
    c.pointerUp({ x: x + 80, y: 60 });
  }
  c.deselect();
  const dk = new DrawingKeys({ controller: c, platform: 'mac', ...opts });
  const press = (k: string) => {
    const took = dk.keydown(key(k));
    dk.keyup(key(k));
    return took;
  };
  return { c, press };
}

describe("DrawingKeys with colors: 'selection'", () => {
  it('colours what is held and leaves the next mark alone, in one undo', () => {
    const { c, press } = drawn({ colors: 'selection' });
    const ink = c.getStyle().color;
    const was = c.scene.resolvedShapes().map((s) => s.style.color);
    c.setTool('select');
    c.selectAll();
    press('5');
    assert.deepEqual(new Set(c.scene.resolvedShapes().map((s) => s.style.color)), new Set([COLORS[4]]));
    assert.equal(c.getStyle().color, ink);
    c.undo();
    assert.deepEqual(
      c.scene.resolvedShapes().map((s) => s.style.color),
      was,
    );
  });

  it("colours the next mark with nothing held, a highlighter in its own ink and a mosaic's wash from the backgrounds", () => {
    const { c, press } = drawn({ colors: 'selection' });
    c.setTool('pen');
    press('4');
    assert.equal(c.getStyle().color, COLORS[3]);
    c.setTool('highlighter');
    const alpha = alphaOf(c.brush().color);
    press('6');
    assert.equal(c.getStyle().color, COLORS[3], "the pen's ink stays");
    assert.equal(opaqueOf(c.brush().color).toLowerCase(), COLORS[5].toLowerCase());
    assert.equal(alphaOf(c.brush().color), alpha);
    c.setTool('mosaic');
    press('4');
    assert.equal(opaqueOf(c.brush().color), BACKGROUNDS[3]);
  });

  it('keeps a held marker see-through', () => {
    const { c, press } = drawn({ colors: 'selection' });
    c.setTool('select');
    c.selectAll();
    c.styleSelection({ color: withOpacity('#ffd400', 0.35) });
    const alpha = alphaOf(c.brush().color);
    press('5');
    assert.equal(alphaOf(c.brush().color), alpha);
    assert.ok(alpha < 1);
  });
});

describe('DrawingKeys on Escape', () => {
  it("lets go of what is held and returns to Select with escape: 'select', then leaves the key alone", () => {
    const { c, press } = drawn({ escape: 'select' });
    c.selectAll();
    c.setTool('rect');
    assert.equal(press('Escape'), true);
    assert.equal(c.getTool(), 'select');
    assert.equal(c.getSelectedIds().length, 0);
    assert.equal(press('Escape'), false);
    c.selectAll();
    assert.equal(press('Escape'), true, 'the Select tool in hand still lets go');
    assert.equal(c.getSelectedIds().length, 0);
  });

  it('cancels a gesture first', () => {
    const { ctl, calls } = stubController({ transforming: true, selected: ['a'] });
    new DrawingKeys({ controller: ctl, platform: 'mac', escape: 'select' }).keydown(key('Escape'));
    assert.deepEqual(calls, ['cancelStroke']);
  });
});
