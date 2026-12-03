import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { type Author, Controller } from '#src/index.ts';
import { drawingThreads } from './threads.tsx';

const ME: Author = { id: 'me', name: 'Me', kind: 'operator' };

function drawing() {
  const listeners = new Set<() => void>();
  const controller = new Controller({
    author: 'a',
    emitOps: () => {},
    onChange: () => {
      for (const l of listeners) l();
    },
  });
  return {
    controller,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

describe('drawingThreads', () => {
  it("reads and acts on a drawing's threads through its controller", () => {
    const d = drawing();
    const threads = drawingThreads(d);
    let heard = 0;
    threads.subscribe(() => heard++);
    d.controller.setThreadAuthor(ME);
    assert.equal(threads.read().author, ME);
    threads.addThread({ at: { x: 10, y: 20 }, author: ME, parts: [{ type: 'text', text: 'here' }] });
    const [thread] = threads.read().threads;
    assert.ok(thread, 'the thread is read back');
    assert.ok(heard > 0, 'and the change was heard');
    threads.reply(thread.id, { author: ME, parts: [{ type: 'text', text: 'and here' }], replyTo: null });
    threads.resolveThread(thread.id, ME);
    const after = threads.read().threads[0];
    assert.equal(after?.messages.length, 2);
    assert.equal(after?.resolved?.by.id, 'me');
    threads.deleteThread(thread.id);
    assert.deepEqual(threads.read().threads, []);
  });
});
