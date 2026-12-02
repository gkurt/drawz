// Comment threads pinned to the drawing: the Comment tool marks a point or an area, the page
// opens its own composer there, and the threads live in the scene beside the ink.
import { type Author, messageText, NOTE_PIN_PX, type Point, type Thread, type ThreadPlace, toScreen } from 'drawzee';
import type { Surface } from 'drawzee/dom';
import { DrawingCanvas, useDrawing } from 'drawzee/react';
import { type SubmitEvent, useEffect, useRef, useState } from 'react';
import { History, Tools, useRead } from './controls.tsx';
import { claimKeys, keysOf, touched } from './shared.ts';

const ME: Author = { id: 'you', kind: 'operator', name: 'You' };
const REVIEWER: Author = { id: 'sam', kind: 'device', name: 'Sam' };

export function Comments() {
  const surface = useRef<Surface | null>(null);
  const [draft, setDraft] = useState<{ place: ThreadPlace; at: Point } | null>(null);
  const drawing = useDrawing({
    author: 'you',
    emitOps: () => {},
    placeComment: (place) => {
      const v = surface.current?.viewport;
      if (v) setDraft({ place, at: toScreen(v, place.at.x, place.at.y) });
    },
  });
  const { controller } = drawing;
  const threads = useRead(drawing, (c) => c.threads());
  const open = useRead(drawing, (c) => c.openThread());

  // The demo starts with the Comment tool out and a thread already left, once its drawing exists.
  useEffect(() => {
    controller.setThreadAuthor(ME);
    controller.setTool('comment');
    touched(drawing);
    if (controller.threads().length > 0) return;
    // A thread somebody left before you arrived, so the panel has something in it.
    const made = controller.addThread({
      at: { x: 640, y: 120 },
      area: { x: 470, y: 120, w: 170, h: 90 },
      author: REVIEWER,
      parts: [{ type: 'text', text: 'Can this box be a little wider? The label wraps on small screens.' }],
    });
    if (made)
      controller.reply(made.thread, { author: ME, parts: [{ type: 'text', text: 'Good catch, widening it.' }], replyTo: made.message });
    controller.selectThread(null);
  }, [controller, drawing]);

  const start = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = textOf(e.currentTarget);
    if (draft && text) controller.addThread({ ...draft.place, author: ME, parts: [{ type: 'text', text }] });
    setDraft(null);
  };

  return (
    <div className="comments">
      <div className="bar">
        <Tools drawing={drawing} groups={[['', ['comment', 'select', 'pen', 'rect', 'arrow']]]} />
        <History drawing={drawing} clear={false} />
      </div>
      <div className="comments-body">
        <div className="stage paper">
          <Mock />
          <DrawingCanvas
            drawing={drawing}
            keys={keysOf(drawing)}
            pointer={{ down: claimKeys(drawing) }}
            onSurface={(s) => {
              surface.current = s;
            }}
          />
          {threads.map((t, i) => (
            <Pin key={t.id} n={i + 1} thread={t} open={t.id === open} onOpen={() => controller.selectThread(t.id === open ? null : t.id)} />
          ))}
          {draft && (
            <form className="composer" style={{ left: draft.at.x, top: draft.at.y }} onSubmit={start}>
              {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the composer opens because the user just asked for it */}
              <textarea
                name="text"
                autoFocus
                placeholder="Leave a comment"
                rows={3}
                onKeyDown={(e) => e.key === 'Escape' && setDraft(null)}
              />
              <div>
                <button type="button" onClick={() => setDraft(null)}>
                  Cancel
                </button>
                <button type="submit">Comment</button>
              </div>
            </form>
          )}
        </div>
        <aside className="threads">
          <h3>{threads.length === 1 ? '1 thread' : `${threads.length} threads`}</h3>
          {threads.length === 0 && <p className="hint">Tap or drag with the Comment tool (N) to start one.</p>}
          {threads.map((t, i) => (
            <ThreadCard key={t.id} n={i + 1} thread={t} open={t.id === open} drawing={drawing} />
          ))}
        </aside>
      </div>
    </div>
  );
}

function ThreadCard({ n, thread, open, drawing }: { n: number; thread: Thread; open: boolean; drawing: ReturnType<typeof useDrawing> }) {
  const { controller } = drawing;
  const reply = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const text = textOf(form);
    if (text) controller.reply(thread.id, { author: ME, parts: [{ type: 'text', text }] });
    form.reset();
  };
  return (
    <article className="thread" data-open={open} data-resolved={thread.resolved !== null}>
      <header>
        <button type="button" className="link" onClick={() => controller.selectThread(open ? null : thread.id)}>
          #{n} {thread.area ? 'area' : 'point'}
        </button>
        {thread.resolved ? (
          <button type="button" onClick={() => controller.resolveThread(thread.id, null)}>
            Reopen
          </button>
        ) : (
          <button type="button" onClick={() => controller.resolveThread(thread.id, ME)}>
            Resolve
          </button>
        )}
        <button type="button" onClick={() => controller.deleteThread(thread.id)}>
          Delete
        </button>
      </header>
      {thread.messages.map((m) => (
        <div key={m.id} className="message" data-reply={m.replyTo !== null}>
          <strong>{m.author.name ?? m.author.id}</strong> {messageText(m.parts)}
        </div>
      ))}
      {thread.resolved ? (
        <p className="hint">Resolved by {thread.resolved.by.name}</p>
      ) : (
        <form onSubmit={reply}>
          <input name="text" placeholder="Reply" />
        </form>
      )}
    </article>
  );
}

/**
 * A thread's pin, and the area it is about. The renderer paints no pins: they are the page's
 * own elements, the same size at every zoom, with the bottom-left corner on the thread's place.
 */
function Pin({ n, thread, open, onOpen }: { n: number; thread: Thread; open: boolean; onOpen: () => void }) {
  if (!thread.at) return null;
  // The page's 1000 units span the stage, so a page unit is a tenth of its width.
  const unit = (v: number) => `${v * 0.1}cqw`;
  return (
    <>
      {thread.area && (
        <div
          className="pin-area"
          data-open={open}
          style={{ left: unit(thread.area.x), top: unit(thread.area.y), width: unit(thread.area.w), height: unit(thread.area.h) }}
        />
      )}
      <button
        type="button"
        className="pin"
        data-open={open}
        data-resolved={thread.resolved !== null}
        style={{ left: unit(thread.at.x), top: `calc(${unit(thread.at.y)} - ${NOTE_PIN_PX}px)`, width: NOTE_PIN_PX, height: NOTE_PIN_PX }}
        title={messageText(thread.messages[0]?.parts ?? [])}
        onClick={onOpen}
      >
        {n}
      </button>
    </>
  );
}

/** What was written in a form's `text` field. */
function textOf(form: HTMLFormElement): string {
  const value = new FormData(form).get('text');
  return typeof value === 'string' ? value.trim() : '';
}

/** A sketch of a sign-up form to review. */
function Mock() {
  return (
    <div className="mock">
      <h4>Create your account</h4>
      <label>
        Email <span className="field" />
      </label>
      <label>
        Password <span className="field" />
      </label>
      <span className="mock-button">Sign up</span>
      <p>By signing up you agree to the terms of service and the privacy policy.</p>
    </div>
  );
}
