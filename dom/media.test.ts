import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { memoryMedia } from './media.ts';

describe('memoryMedia', () => {
  it('names a file by what is in it, so the same file kept twice is one', async () => {
    const media = memoryMedia();
    const a = await media.keep(new Blob(['voice']));
    const b = await media.keep(new Blob(['voice']));
    const c = await media.keep(new Blob(['other']));
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(a, /^[0-9a-f]{64}$/);
  });

  it('answers a kept file as a URL until it is forgotten, and nothing for a name it never kept', async () => {
    const media = memoryMedia();
    const name = await media.keep(new Blob(['picture'], { type: 'image/png' }));
    assert.ok(media.url(name));
    media.forget?.(name);
    assert.equal(media.url(name), null);
    assert.equal(media.url('0'.repeat(64)), null);
  });
});
