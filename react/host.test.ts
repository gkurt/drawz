import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { keptForm } from './host.ts';

describe('a kept colour', () => {
  it('is one entry whether or not a picker wrote its opacity', () => {
    assert.equal(keptForm('#C8102EFF'), keptForm('#c8102e'));
    assert.equal(keptForm('#c8102e80'), '#c8102e80');
  });

  it('is never something that is no colour', () => {
    for (const raw of ['', 'red', '#12', 42, null, undefined]) assert.equal(keptForm(raw), null);
  });
});
