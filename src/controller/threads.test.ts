import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { Controller } from '#src/controller.ts';
import { exportAnnotations } from '#src/export.ts';
import { parseDocument } from '#src/model/document.ts';
import type { Author, MessagePart, ThreadPlace } from '#src/model/threads.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import type { AttachRung } from './types.ts';

const ana: Author = { id: 'ana', kind: 'operator', name: 'Ana' };
const claude: Author = { id: 'claude-code:s1', kind: 'agent', name: 'Claude Code' };
const say = (text: string): MessagePart[] => [{ type: 'text', text }];

/** Two controllers wired to each other, so whatever one commits the other applies. */
function pair(): [Controller, Controller, OpBatch[]] {
  const sent: OpBatch[] = [];
  let a: Controller | null = null;
  let b: Controller | null = null;
  a = new Controller({
    author: 'a',
    emitOps: (batch) => {
      sent.push(batch);
      b?.applyRemoteOps(batch);
    },
    onChange: () => {},
  });
  b = new Controller({ author: 'b', emitOps: (batch) => a?.applyRemoteOps(batch), onChange: () => {} });
  return [a, b, sent];
}

function solo(): Controller {
  return new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
}

describe('comment threads', () => {
  it('start with a pin and a first message, and reach a peer', () => {
    const [a, b] = pair();
    const ids = a.addThread({ at: { x: 10, y: 20 }, author: ana, parts: say('Why is this red?') })!;
    assert.match(ids.thread, /^t_[0-9a-z]{10}$/);
    assert.match(ids.message, /^m_[0-9a-z]{10}$/);
    const there = b.thread(ids.thread)!;
    assert.deepEqual(there.at, { x: 10, y: 20 });
    assert.equal(there.resolved, null);
    assert.equal(there.messages.length, 1);
    assert.deepEqual(there.messages[0]!.parts, say('Why is this red?'));
    assert.equal(there.messages[0]!.author.name, 'Ana');
  });

  it('refuse a message that says nothing', () => {
    const c = solo();
    assert.equal(c.addThread({ at: null, author: ana, parts: say('   ') }), null);
    assert.deepEqual(c.threads(), []);
  });

  it('nest replies, and anyone edits or deletes any message', () => {
    const [a, b] = pair();
    const { thread, message } = a.addThread({ at: { x: 0, y: 0 }, author: ana, parts: say('Is this aligned?') })!;
    const answer = b.reply(thread, { author: claude, parts: say('It is 2px off.'), replyTo: message })!;
    const followUp = a.reply(thread, { author: ana, parts: say('Fix it?'), replyTo: answer })!;
    assert.equal(a.thread(thread)!.messages.find((m) => m.id === followUp)!.replyTo, answer);

    assert.ok(a.editMessage(answer, say('It is 3px off.')));
    const edited = b.thread(thread)!.messages.find((m) => m.id === answer)!;
    assert.deepEqual(edited.parts, say('It is 3px off.'));
    assert.ok(edited.edited);

    // Ana deletes Claude's message: the follow-up hangs where it did.
    assert.ok(a.deleteMessage(answer));
    const left = b.thread(thread)!.messages;
    assert.deepEqual(
      left.map((m) => m.id),
      [message, followUp],
    );
    assert.equal(left[1]!.replyTo, message);
  });

  it('go when their last message does', () => {
    const c = solo();
    const { thread, message } = c.addThread({ at: null, author: ana, parts: say('A note') })!;
    c.deleteMessage(message);
    assert.equal(c.thread(thread), null);
  });

  it('resolve and reopen, by anyone, and Undo takes it back', () => {
    const [a, b] = pair();
    const { thread } = a.addThread({ at: { x: 1, y: 1 }, author: ana, parts: say('Done?') })!;
    assert.ok(b.resolveThread(thread, claude));
    assert.equal(a.thread(thread)!.resolved!.by.id, claude.id);
    b.undo();
    assert.equal(a.thread(thread)!.resolved, null);
    b.redo();
    assert.equal(a.thread(thread)!.resolved!.by.id, claude.id);
    assert.ok(a.resolveThread(thread, null));
    assert.equal(b.thread(thread)!.resolved, null);
  });

  it('are placed, moved and deleted as undoable actions, while messages are not undone', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 1, y: 1 }, author: ana, parts: say('Here') })!;
    c.reply(thread, { author: ana, parts: say('And here') });
    // Its note is moved the way any shape is: taken by its pin and carried.
    c.setTool('select');
    c.pointerDown({ x: 10, y: -10 });
    c.pointerMove({ x: 14, y: -6 });
    c.pointerUp({ x: 14, y: -6 });
    assert.deepEqual(c.thread(thread)!.at, { x: 5, y: 5 });
    c.undo();
    assert.deepEqual(c.thread(thread)!.at, { x: 1, y: 1 });
    // The reply was not an action on the drawing: the next undo takes the pin itself.
    c.undo();
    assert.equal(c.thread(thread), null);
    c.redo();
    assert.equal(c.thread(thread)!.messages.length, 2);
    c.deleteThread(thread);
    assert.equal(c.thread(thread), null);
    c.undo();
    assert.ok(c.thread(thread));
  });

  it('go with Clear, and come back with its Undo', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 1, y: 1 }, author: ana, parts: say('Note') })!;
    c.clear();
    assert.deepEqual(c.threads(), []);
    assert.deepEqual(c.scene.notes(), []);
    c.undo();
    assert.equal(c.thread(thread)!.messages.length, 1);
    assert.deepEqual(c.thread(thread)!.at, { x: 1, y: 1 }, 'its note comes back with it');
  });

  it('stay through a Clear that keeps the open ones, while the resolved ones go', () => {
    const c = solo();
    const open = c.addThread({ at: { x: 1, y: 1 }, author: ana, parts: say('Still broken') })!.thread;
    const done = c.addThread({ at: { x: 2, y: 2 }, author: ana, parts: say('Fixed') })!.thread;
    c.resolveThread(done, claude);
    c.clear({ keepOpenThreads: true });
    assert.deepEqual(
      c.threads().map((t) => t.id),
      [open],
    );
    assert.deepEqual(c.thread(open)!.at, { x: 1, y: 1 }, 'an open thread keeps its note');
    c.undo();
    assert.equal(c.threads().length, 2);
  });

  it('travel in the document under the same ids, and are never ink', () => {
    const c = solo();
    const { thread, message } = c.addThread({ at: { x: 3, y: 4 }, author: ana, parts: say('Keep me') })!;
    c.reply(thread, { author: claude, parts: say('Kept'), replyTo: message });
    // No ink, but not empty: a thread is work a Clear would take.
    assert.ok(!c.hasShapes());
    assert.ok(!c.isEmpty());
    assert.equal(exportAnnotations(c.scene).annotations.length, 0);

    const doc = parseDocument(JSON.stringify(c.toDocument()));
    assert.equal(doc.threads!.length, 1);
    assert.equal(doc.messages!.length, 2);

    const other = new Controller({ author: 'z', emitOps: () => {}, onChange: () => {} });
    other.addThread({ at: null, author: ana, parts: say('Not in the document') });
    other.loadDocument(doc);
    const loaded = other.threads();
    assert.deepEqual(
      loaded.map((t) => t.id),
      [thread],
    );
    assert.equal(loaded[0]!.messages[1]!.replyTo, message);
    assert.deepEqual(loaded[0]!.at, { x: 3, y: 4 }, 'its note travels with the drawing');
  });

  it('seed a joining peer', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 3, y: 4 }, author: ana, parts: say('Hello') })!;
    const joiner = new Controller({ author: 'j', emitOps: () => {}, onChange: () => {} });
    joiner.applyRemoteOps(c.scene.toOps());
    assert.equal(joiner.thread(thread)!.messages[0]!.author.id, ana.id);
  });
});

/** A screen with one window on it, what an app offers the Comment tool to pin to. */
const onWindow: AttachRung[] = [
  { target: null, kind: 'screen', name: 'Screen', rect: { x: 0, y: 0, w: 1000, h: 800 } },
  { target: { kind: 'window', id: 'window:1' }, kind: 'window', name: 'Notes', rect: { x: 100, y: 100, w: 400, h: 300 } },
];

function commenting(): [Controller, ThreadPlace[]] {
  const asked: ThreadPlace[] = [];
  const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, placeComment: (p) => asked.push(p) });
  c.setTool('comment');
  return [c, asked];
}

describe('the Comment tool', () => {
  it('asks for a thread on release: a tap at its point, a drag about the area, pinned at its corner', () => {
    const [c, asked] = commenting();
    c.pointerDown({ x: 40, y: 50 });
    assert.equal(asked.length, 0, 'nothing is asked for until the hand lets go');
    c.pointerUp({ x: 40, y: 50 });
    assert.deepEqual(asked[0], { at: { x: 40, y: 50 }, area: null, frame: null });

    c.pointerDown({ x: 300, y: 200 });
    c.pointerMove({ x: 100, y: 120 });
    assert.deepEqual(c.liveLayer().marquee, { x: 100, y: 120, w: 200, h: 80 }, 'the area shows as it is marked out');
    c.pointerUp({ x: 100, y: 120 });
    assert.deepEqual(asked[1], { at: { x: 300, y: 120 }, area: { x: 100, y: 120, w: 200, h: 80 }, frame: null });
    assert.equal(c.liveLayer().marquee, null);
    // Asking writes nothing: a composer let go of empty leaves the drawing as it was.
    assert.equal(c.threads().length, 0);
  });

  it('pins to the window under it, as a counter would, and the pin follows the window', () => {
    const [c, asked] = commenting();
    c.setAttachLadder(onWindow);
    c.pointerDown({ x: 150, y: 150 });
    c.pointerMove({ x: 250, y: 200 });
    c.pointerUp({ x: 250, y: 200 });
    const place = asked[0]!;
    assert.deepEqual(c.scene.getFrame(place.frame!)?.target, { kind: 'window', id: 'window:1' });
    const { thread } = c.addThread({ ...place, author: ana, parts: say('This box') })!;
    assert.deepEqual(c.thread(thread)!.at, { x: 250, y: 150 });
    assert.deepEqual(c.thread(thread)!.area, { x: 150, y: 150, w: 100, h: 50 });

    const frameId = place.frame!;
    const pose = c.scene.getFrame(frameId)!.pose;
    // The world's first word on a minted frame is a correction, not motion.
    c.previewFramePoses([{ frameId, pose: { ...pose } }]);
    c.previewFramePoses([{ frameId, pose: { ...pose, x: pose.x + 30, y: pose.y - 10 } }]);
    assert.deepEqual(c.thread(thread)!.at, { x: 280, y: 140 });
    assert.deepEqual(c.thread(thread)!.area, { x: 180, y: 140, w: 100, h: 50 });

    // Carried by its pin, which stands off the area's corner, it stays on its window.
    c.setTool('select');
    c.pointerDown({ x: 290, y: 130 });
    c.pointerMove({ x: 310, y: 290 });
    c.pointerUp({ x: 310, y: 290 });
    assert.equal(c.thread(thread)!.frame, frameId);
    assert.deepEqual(c.thread(thread)!.at, { x: 300, y: 300 });
    assert.deepEqual(c.thread(thread)!.area, { x: 200, y: 300, w: 100, h: 50 });
  });

  it('starts on the deepest thing under it, as a counter does, and an area on what holds it', () => {
    const rungs: AttachRung[] = [
      ...onWindow,
      { target: { kind: 'element', id: 'window:1#0/1' }, kind: 'element', name: 'Save', rect: { x: 120, y: 120, w: 60, h: 30 } },
    ];
    const [c, asked] = commenting();
    c.setAttachLadder(rungs);
    c.pointerDown({ x: 130, y: 130 });
    c.pointerUp({ x: 130, y: 130 });
    assert.deepEqual(c.scene.getFrame(asked[0]!.frame!)?.target, { kind: 'element', id: 'window:1#0/1' });
    // An area wider than the button is about the window that holds it.
    c.setAttachLadder(rungs);
    c.pointerDown({ x: 130, y: 130 });
    c.pointerMove({ x: 300, y: 250 });
    c.pointerUp({ x: 300, y: 250 });
    assert.deepEqual(c.scene.getFrame(asked[1]!.frame!)?.target, { kind: 'window', id: 'window:1' });
  });

  it('drops a press that a second finger turns into a pan', () => {
    const [c, asked] = commenting();
    c.pointerDown({ x: 10, y: 10 });
    c.cancelStroke();
    c.pointerUp({ x: 10, y: 10 });
    assert.equal(asked.length, 0);
  });
});

/** The thread a held note stands for. */
function threadOf(c: Controller, id: string): string {
  return (c.scene.get(id)!.geometry as { thread: string }).thread;
}

describe('notes on the drawing', () => {
  it('are selected when placed, the thread just written staying open', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!;
    assert.equal(c.getSelectedIds().length, 1);
    assert.equal(c.openThread(), thread);
    c.deselect();
    assert.equal(c.openThread(), null);
    c.selectThread(thread);
    assert.equal(c.openThread(), thread);
  });

  it('open their thread on a click on the pin, close it on the next, and open on nothing else', () => {
    const c = solo();
    const { thread } = c.addThread({
      at: { x: 250, y: 150 },
      area: { x: 150, y: 150, w: 100, h: 50 },
      author: ana,
      parts: say('This'),
    })!;
    c.deselect();
    c.setTool('select');
    // Its area's edge holds the note and opens nothing.
    c.pointerDown({ x: 150, y: 175 });
    c.pointerUp({ x: 150, y: 175 });
    assert.equal(c.getSelectedIds().length, 1);
    assert.equal(c.openThread(), null);
    // A click on the pin opens it.
    c.pointerDown({ x: 260, y: 140 });
    c.pointerUp({ x: 260, y: 140 });
    assert.equal(c.openThread(), thread);
    // Another closes it and keeps the note held, and a third opens it again.
    c.pointerDown({ x: 260, y: 140 });
    c.pointerUp({ x: 260, y: 140 });
    assert.equal(c.openThread(), null);
    assert.deepEqual(c.getSelectedIds(), [c.thread(thread)!.note]);
    c.pointerDown({ x: 260, y: 140 });
    c.pointerUp({ x: 260, y: 140 });
    assert.equal(c.openThread(), thread);
    // Select All holds it with everything and closes it.
    c.selectAll();
    assert.equal(c.openThread(), null);
    // Carried by its pin, it moves and stays shut.
    c.deselect();
    c.pointerDown({ x: 260, y: 140 });
    c.pointerMove({ x: 300, y: 180 });
    c.pointerUp({ x: 300, y: 180 });
    assert.equal(c.openThread(), null);
    assert.deepEqual(c.thread(thread)!.at, { x: 290, y: 190 });
  });

  it('wear pins the same size on screen at every zoom, however they are scaled', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!;
    c.deselect();
    c.setTool('select');
    // At half size the pin covers twice as much of the page.
    c.setViewScale(0.5);
    c.pointerDown({ x: 140, y: 60 });
    c.pointerUp({ x: 140, y: 60 });
    assert.equal(c.openThread(), thread);
    c.setViewScale(2);
    c.deselect();
    c.pointerDown({ x: 140, y: 60 });
    c.pointerUp({ x: 140, y: 60 });
    assert.equal(c.getSelectedIds().length, 0, 'zoomed in, the same place is off the pin');
  });

  it('say which are under the pointer, a pin whatever tool is in hand', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!;
    c.deselect();
    c.setTool('pen');
    c.pointerMove({ x: 110, y: 90 });
    assert.deepEqual(c.hoveredThreads(), [thread]);
    c.pointerMove({ x: 300, y: 300 });
    assert.deepEqual(c.hoveredThreads(), []);
  });

  it('wear no frame round a pin, and the bar stands beside it', () => {
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {}, selectionBar: true });
    c.setTool('select');
    c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') });
    assert.equal(c.liveLayer().selection, null);
    const v: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
    assert.ok(c.selectionBarPlace(v));
  });

  it('follow the window they were put on', () => {
    const [c, asked] = commenting();
    c.setAttachLadder(onWindow);
    c.pointerDown({ x: 150, y: 150 });
    c.pointerUp({ x: 150, y: 150 });
    const place = asked[0]!;
    c.addThread({ ...place, author: ana, parts: say('Here') });
    assert.deepEqual(
      c.scene.boundTargets().map((b) => b.frameId),
      [place.frame],
      'a frame holding only a note is fed where its window is',
    );
  });

  it('let a tap that closes one with the Comment tool place nothing', () => {
    const [c, asked] = commenting();
    c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') });
    c.pointerDown({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.equal(c.getSelectedIds().length, 0);
    assert.equal(asked.length, 0);
    c.pointerDown({ x: 400, y: 400 });
    c.pointerUp({ x: 400, y: 400 });
    assert.equal(asked.length, 1, 'the next tap places one');
  });

  it('are taken by a sweep over notes alone, never alongside ink, and go with Delete as one undo', () => {
    const c = solo();
    const a = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!.thread;
    const b = c.addThread({ at: { x: 150, y: 120 }, author: ana, parts: say('Two') })!.thread;
    c.addThread({ at: { x: 900, y: 900 }, author: ana, parts: say('Far') });
    c.setTool('select');
    c.deselect();
    c.pointerDown({ x: 50, y: 50 });
    c.pointerMove({ x: 200, y: 200 });
    c.pointerUp({ x: 200, y: 200 });
    assert.deepEqual(new Set(c.getSelectedIds().map((id) => threadOf(c, id))), new Set([a, b]));
    assert.equal(c.openThread(), null, 'two notes held open no card');

    // A rectangle in the sweep takes the sweep: the notes are left out.
    c.setTool('rect');
    c.pointerDown({ x: 60, y: 60 });
    c.pointerMove({ x: 80, y: 80 });
    c.pointerUp({ x: 80, y: 80 });
    c.setTool('select');
    c.deselect();
    c.pointerDown({ x: 50, y: 50 });
    c.pointerMove({ x: 200, y: 200 });
    c.pointerUp({ x: 200, y: 200 });
    assert.equal(c.getSelectedIds().length, 1);
    assert.equal(c.scene.get(c.getSelectedIds()[0]!)!.type, 'rect');

    c.selectThread(a);
    assert.ok(c.deleteSelection());
    assert.equal(c.thread(a), null, 'a note deleted takes its thread');
    assert.equal(c.threads().length, 2);
    c.undo();
    assert.equal(c.threads().length, 3);
    assert.ok(c.thread(a)!.at);
  });

  it('close their card and keep their note held', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!;
    c.selectThread(thread);
    assert.equal(c.openThread(), thread);
    c.closeThread();
    assert.equal(c.openThread(), null, 'the card is closed');
    assert.deepEqual(c.getSelectedIds(), [c.thread(thread)!.note], 'and the note is still held');
  });

  it("answer the selection's verbs: resolve or reopen, and nothing a note has no use for", () => {
    const c = solo();
    const a = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!.thread;
    assert.ok(!c.selectionActions().includes('resolve'), 'no resolving before the surface says who it is');
    c.setThreadAuthor(claude);
    const actions = c.selectionActions();
    assert.equal(actions[0], 'resolve');
    for (const gone of ['duplicate', 'group', 'copy-style', 'flip-x', 'front'] as const) assert.ok(!actions.includes(gone), gone);

    assert.ok(actions.includes('delete'));
    assert.ok(c.selectionAction('resolve'));
    assert.equal(c.thread(a)!.resolved!.by.id, claude.id);
    assert.equal(c.selectionActions()[0], 'reopen');
    assert.ok(c.selectionAction('reopen'));
    assert.equal(c.thread(a)!.resolved, null);
  });

  it('are taken by their pin whatever tool is in hand', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 100, y: 100 }, author: ana, parts: say('One') })!;
    c.deselect();
    c.setTool('pen');
    c.pointerDown({ x: 110, y: 90 });
    c.pointerMove({ x: 130, y: 110 });
    c.pointerUp({ x: 130, y: 110 });
    assert.deepEqual(c.getSelectedIds(), [c.thread(thread)!.note]);
    assert.deepEqual(c.thread(thread)!.at, { x: 120, y: 120 }, 'carried, not drawn over');
    assert.ok(!c.hasShapes());
  });

  it("size an area by its frame's handles, the pin staying its size", () => {
    const c = solo();
    const { thread } = c.addThread({
      at: { x: 250, y: 150 },
      area: { x: 150, y: 150, w: 100, h: 50 },
      author: ana,
      parts: say('This'),
    })!;
    c.setTool('select');
    c.pointerDown({ x: 250, y: 200 });
    c.pointerMove({ x: 300, y: 240 });
    c.pointerUp({ x: 300, y: 240 });
    assert.deepEqual(c.thread(thread)!.area, { x: 150, y: 150, w: 150, h: 90 });
    assert.deepEqual(c.thread(thread)!.at, { x: 300, y: 150 });
    assert.equal((c.scene.get(c.thread(thread)!.note!)!.geometry as { pin?: number }).pin, undefined, "a pin's size is never stored");
    c.undo();
    assert.deepEqual(c.thread(thread)!.area, { x: 150, y: 150, w: 100, h: 50 });
  });

  it('go when erased like any shape, their thread with them', () => {
    const c = solo();
    const { thread } = c.addThread({ at: { x: 10, y: 10 }, author: ana, parts: say('Gone') })!;
    const note = c.getSelectedIds()[0]!;
    c.erase([note]);
    assert.equal(c.thread(thread), null);
    c.undo();
    assert.ok(c.thread(thread));
  });
});

describe('a comment draft with no app to ask', () => {
  it('is kept by the controller until the thread layer posts it or lets it go', () => {
    const changes: number[] = [];
    const c = new Controller({ author: 'a', emitOps: () => {}, onChange: () => changes.push(1) });
    c.setTool('comment');
    c.pointerDown({ x: 40, y: 50 });
    c.pointerUp({ x: 40, y: 50 });
    assert.deepEqual(c.commentDraft(), { at: { x: 40, y: 50 }, area: null, frame: null });
    const heard = changes.length;
    c.dropCommentDraft();
    assert.equal(c.commentDraft(), null);
    assert.ok(changes.length > heard, 'letting it go is news to whoever drew the composer');
  });

  it('is never kept where the app answers the tool itself', () => {
    const [c, asked] = commenting();
    c.pointerDown({ x: 40, y: 50 });
    c.pointerUp({ x: 40, y: 50 });
    assert.equal(asked.length, 1);
    assert.equal(c.commentDraft(), null);
  });
});

describe('ink baked into the picture under it', () => {
  it('goes and comes back with the edit of the app, and a thread moves with what it is about', () => {
    const c = solo();
    c.setTool('rect');
    c.pointerDown({ x: 10, y: 10 });
    c.pointerMove({ x: 90, y: 60 });
    c.pointerUp({ x: 90, y: 60 });
    const pin = c.addThread({ at: { x: 10, y: 20 }, author: ana, parts: say('here') })!.thread;
    const area = c.addThread({ at: { x: 130, y: 50 }, area: { x: 100, y: 50, w: 30, h: 10 }, author: ana, parts: say('this') })!.thread;
    let picture = 'before';
    // The app's edit is made, then told: a quarter turn of a page 200 high.
    picture = 'turned';
    c.bakeInk({ undo: () => (picture = 'before'), redo: () => (picture = 'turned') }, (b) => ({
      x: 200 - b.y - b.h,
      y: b.x,
      w: b.h,
      h: b.w,
    }));
    const now = () => ({ marks: c.scene.resolvedShapes().length, pin: c.thread(pin)!.at, area: c.thread(area)!.area, picture });
    const baked = now();
    assert.equal(baked.marks, 0);
    assert.deepEqual(baked.pin, { x: 180, y: 10 });
    assert.deepEqual(baked.area, { x: 140, y: 100, w: 10, h: 30 });
    c.undo();
    assert.deepEqual(now(), { marks: 1, pin: { x: 10, y: 20 }, area: { x: 100, y: 50, w: 30, h: 10 }, picture: 'before' });
    c.redo();
    assert.deepEqual(now(), baked, 'one action each way');
  });
});
