import { afterAll, beforeAll, describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { Controller, LOGICAL_WIDTH } from '#src/index.ts';
import { PictureEditor, type PictureStep, settledStep, sizeAfter, stepTransform } from './picture-editor.ts';

// The canvases a page's document would make, which Bun has none of.
const page = globalThis as { document?: unknown };
const had = page.document;
beforeAll(() => {
  page.document = { createElement: () => createCanvas(1, 1) };
});
afterAll(() => {
  if (had === undefined) delete page.document;
  else page.document = had;
});

function canvasOf(width: number, height: number): HTMLCanvasElement {
  return createCanvas(width, height) as unknown as HTMLCanvasElement;
}

const SIZE = { width: 40, height: 20 };

/** A picture with a colour of its own in each quarter. */
function quarters(): HTMLCanvasElement {
  const canvas = canvasOf(SIZE.width, SIZE.height);
  const ctx = canvas.getContext('2d')!;
  for (const [i, color] of ['#ff0000', '#00ff00', '#0000ff', '#ffff00'].entries()) {
    ctx.fillStyle = color;
    ctx.fillRect((i % 2) * 20, Math.floor(i / 2) * 10, 20, 10);
  }
  return canvas;
}

/** The colours of a picture's four quarters, as letters: `rg/by` as {@link quarters} makes it. */
function read(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext('2d')!;
  const at = (x: number, y: number) => {
    const [r, g] = ctx.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data;
    return r! > 128 ? (g! > 128 ? 'y' : 'r') : g! > 128 ? 'g' : 'b';
  };
  return `${at(0.25, 0.25)}${at(0.75, 0.25)}/${at(0.25, 0.75)}${at(0.75, 0.75)}`;
}

function editing() {
  const controller = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
  const editor = new PictureEditor(controller, quarters());
  return { controller, editor };
}

/** The middle of what is drawn over, on the page. */
function drawBox(c: Controller, x: number, y: number): void {
  c.setTool('rect');
  c.pointerDown({ x, y });
  c.pointerMove({ x: x + 100, y: y + 80 });
  c.pointerUp({ x: x + 100, y: y + 80 });
}

describe('PictureEditor', () => {
  it('turns and flips the picture, and Undo and Redo walk through the steps', async () => {
    const { controller, editor } = editing();
    assert.equal(read(await editor.render()), 'rg/by');
    const seen: string[] = [];
    // Asked for together, made in that order.
    await Promise.all([editor.rotate(90), editor.flip('x'), editor.rotate(180)]);
    for (;;) {
      seen.push(read(await editor.render()));
      if (!controller.canUndo()) break;
      controller.undo();
    }
    assert.deepEqual(seen, ['yg/br', 'rb/gy', 'br/yg', 'rg/by']);
    assert.deepEqual(editor.size, SIZE);
    controller.redo();
    assert.equal(read(await editor.render()), 'br/yg');
    assert.deepEqual(editor.size, { width: 20, height: 40 });
    assert.deepEqual(editor.steps, [{ kind: 'rotate', by: 90 }]);
  });

  it('keeps the marks through a crop, on the same page, and one Undo takes the crop back', async () => {
    const { controller, editor } = editing();
    drawBox(controller, 300, 200);
    const marks = JSON.stringify(controller.scene.resolvedShapes());
    assert.equal(await editor.crop({ x: 10, y: 5, width: 20, height: 10 }), true);
    assert.deepEqual(editor.size, { width: 20, height: 10 });
    assert.equal(JSON.stringify(controller.scene.resolvedShapes()), marks);
    // The page did not move: a pixel of the picture is where it was.
    const unit = SIZE.width / LOGICAL_WIDTH;
    assert.deepEqual(editor.region, { x: 10 / unit, y: 5 / unit, w: 20 / unit, h: 10 / unit });
    assert.equal(editor.unit, unit);
    // A crop of the crop is told in its own pixels.
    await editor.crop({ x: 0, y: 0, width: 10, height: 5 });
    assert.equal(editor.region.x, 10 / unit);
    controller.undo();
    controller.undo();
    assert.deepEqual(editor.size, SIZE);
    assert.equal(JSON.stringify(controller.scene.resolvedShapes()), marks);
    controller.undo();
    assert.equal(controller.isEmpty(), true, 'and then the mark itself');
  });

  it('changes nothing, and records nothing, for a step that would', async () => {
    const { controller, editor } = editing();
    assert.equal(await editor.crop({ x: 0, y: 0, width: 40, height: 20 }), false);
    assert.equal(await editor.crop({ x: 90, y: 0, width: 5, height: 5 }), false);
    assert.equal(await editor.resize(SIZE), false);
    assert.equal(controller.canUndo(), false);
  });

  it('makes again a picture it let go of', async () => {
    const controller = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
    const editor = new PictureEditor(controller, quarters(), { keepPixels: 1 });
    await editor.rotate(90);
    await editor.flip('x');
    await editor.resize({ width: 60, height: 90 });
    controller.undo();
    controller.undo();
    assert.equal(read(await editor.render()), 'br/yg');
  });

  it('says how the picture came to be, for the same to be done to a file', async () => {
    const { editor } = editing();
    await editor.crop({ x: 0, y: 0, width: 20, height: 20 });
    await editor.rotate(270);
    const stages = editor.stages();
    assert.deepEqual(
      stages.map((s) => [s.width, s.height, s.step?.kind ?? null]),
      [
        [40, 20, 'crop'],
        [20, 20, 'rotate'],
        [20, 20, null],
      ],
    );
    for (const stage of stages) assert.equal(await stage.ink(), null);
  });

  it('paints the picture where the viewport puts its part of the page', async () => {
    const { editor } = editing();
    await editor.crop({ x: 20, y: 0, width: 20, height: 20 });
    const canvas = canvasOf(1000, 500);
    const ctx = canvas.getContext('2d')!;
    assert.equal(editor.backdrop(() => null).paint(ctx, null), false);
    assert.equal(editor.backdrop(() => [1, 0, 0, 1, 0, 0]).paint(ctx, null), true);
    const alpha = (x: number) => ctx.getImageData(x, 100, 1, 1).data[3];
    assert.deepEqual([alpha(490), alpha(510), alpha(990)], [0, 255, 255]);
  });
});

describe('a step', () => {
  const steps: PictureStep[] = [
    { kind: 'crop', x: 3, y: 4, width: 10, height: 6 },
    { kind: 'rotate', by: 90 },
    { kind: 'rotate', by: 180 },
    { kind: 'rotate', by: 270 },
    { kind: 'flip', axis: 'x' },
    { kind: 'flip', axis: 'y' },
    { kind: 'resize', width: 80, height: 10 },
  ];

  it('fills the size it leaves, exactly', () => {
    for (const step of steps) {
      const [a, b, c, d, e, f] = stepTransform(step, SIZE);
      const part = step.kind === 'crop' ? step : { x: 0, y: 0, ...SIZE };
      const xs = [part.x, part.x + part.width];
      const ys = [part.y, part.y + part.height];
      const corners = xs.flatMap((x) => ys.map((y) => [a * x + c * y + e, b * x + d * y + f] as const));
      const { width, height } = sizeAfter(step, SIZE);
      const min = (i: 0 | 1) => Math.min(...corners.map((p) => p[i]));
      const max = (i: 0 | 1) => Math.max(...corners.map((p) => p[i]));
      assert.deepEqual(
        [min(0), min(1), max(0), max(1)].map((v) => v + 0),
        [0, 0, width, height],
        JSON.stringify(step),
      );
    }
  });

  it('is held to whole pixels inside the picture', () => {
    const crop = settledStep({ kind: 'crop', x: -5, y: 2.4, width: 20.2, height: 100 }, SIZE);
    assert.deepEqual(crop, { kind: 'crop', x: 0, y: 2, width: 15, height: 18 });
    assert.deepEqual(settledStep({ kind: 'resize', width: 0.2, height: 9.6 }, SIZE), { kind: 'resize', width: 1, height: 10 });
  });
});
