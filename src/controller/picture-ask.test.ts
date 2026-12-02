/**
 * The Image tool's place, kept for a chooser of the page's when the app answers no
 * `pickImage` itself: where a picture may come from (a file, the camera, a screen) is the
 * page's to offer.
 */
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';

describe('the Image tool asking for a picture', () => {
  it('keeps the place it marked for the page to answer', () => {
    const changes: number[] = [];
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => changes.push(1) });
    c.setTool('image');
    c.pointerDown({ x: 40, y: 50 });
    c.pointerUp({ x: 40, y: 50 });
    assert.deepEqual(c.pictureAsk(), { at: { x: 40, y: 50 }, box: null });
    const heard = changes.length;
    c.dropPictureAsk();
    assert.equal(c.pictureAsk(), null);
    assert.ok(changes.length > heard, 'letting it go is news to whoever drew the chooser');
  });

  it('keeps the box a drag drew', () => {
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
    c.setTool('image');
    c.pointerDown({ x: 100, y: 100 });
    c.pointerMove({ x: 300, y: 200 });
    c.pointerUp({ x: 300, y: 200 });
    assert.deepEqual(c.pictureAsk(), { at: { x: 200, y: 150 }, box: { w: 200, h: 100 } });
  });

  it('is never kept where the app answers the tool itself', () => {
    const asked: unknown[] = [];
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, pickImage: (at, box) => asked.push({ at, box }) });
    c.setTool('image');
    c.pointerDown({ x: 40, y: 50 });
    c.pointerUp({ x: 40, y: 50 });
    assert.equal(asked.length, 1);
    assert.equal(c.pictureAsk(), null);
  });
});
