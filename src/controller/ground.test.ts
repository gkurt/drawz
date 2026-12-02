import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { parseDocument } from '#src/model/document.ts';
import { NO_GROUND } from '#src/model/ground.ts';
import type { OpBatch } from '#src/sync/ops.ts';

function peer(author: string, ground?: ConstructorParameters<typeof Controller>[0]['ground']) {
  const sent: OpBatch[] = [];
  const c = new Controller({ author, emitOps: (b) => sent.push(b), onChange: () => {}, ...(ground ? { ground } : {}) });
  return { c, sent };
}

describe('the ground', () => {
  it("is the app's default until someone chooses another, and none without one", () => {
    assert.deepEqual(peer('a').c.ground(), NO_GROUND);
    const { c, sent } = peer('a', { color: '#ffffff', pattern: 'dots' });
    assert.equal(c.ground().pattern, 'dots');
    assert.equal(sent.length, 0);
  });

  it('reaches a peer, and an undo takes it back for both', () => {
    const a = peer('a', { color: '#ffffff' });
    const b = peer('b', { color: '#ffffff' });
    assert.equal(a.c.setGround({ pattern: 'grid', color: '#0b1220' }), true);
    for (const batch of a.sent.splice(0)) b.c.applyRemoteOps(batch);
    assert.equal(b.c.ground().pattern, 'grid');
    assert.equal(b.c.ground().color, '#0b1220');
    a.c.undo();
    for (const batch of a.sent.splice(0)) b.c.applyRemoteOps(batch);
    assert.equal(b.c.ground().pattern, 'none');
    assert.equal(b.c.ground().color, '#ffffff');
  });

  it('writes nothing for a change to what it already is', () => {
    const { c, sent } = peer('a', { pattern: 'dots' });
    assert.equal(c.setGround({ pattern: 'dots' }), false);
    assert.equal(sent.length, 0);
    assert.equal(c.canUndo(), false);
  });

  it('is saved with the drawing, and a document without one puts the default back', () => {
    const a = peer('a', { color: '#ffffff' });
    a.c.setGround({ pattern: 'lines', sheet: { w: 800, h: 600 } });
    const saved = parseDocument(JSON.stringify(a.c.toDocument()));
    const b = peer('b', { color: '#ffffff' });
    b.c.loadDocument(saved);
    assert.equal(b.c.ground().pattern, 'lines');
    assert.deepEqual(b.c.ground().sheet, { w: 800, h: 600 });
    b.c.loadDocument(parseDocument(JSON.stringify(peer('c').c.toDocument())));
    assert.equal(b.c.ground().pattern, 'none');
    assert.equal(b.c.ground().sheet, null);
  });

  it('gives the drawing its extent: the sheet, else the marks, else none', () => {
    const { c } = peer('a');
    assert.equal(c.extent(), null);
    c.addText(100, 100);
    assert.ok(c.extent());
    c.setGround({ sheet: { w: 640, h: 480 } });
    assert.deepEqual(c.extent(), { x: 0, y: 0, w: 640, h: 480 });
  });
});
