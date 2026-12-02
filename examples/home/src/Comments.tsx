// Threads in the scene: the Comment tool marks a point or an area, the page opens its composer
// there. Pins are the page's elements; the renderer paints none.
import { type Author, messageText, NOTE_PIN_PX, type Point, type Thread, type ThreadPlace, toScreen } from 'drawzee';
import type { Surface } from 'drawzee/dom';
import { useDrawing } from 'drawzee/react';
import { type SubmitEvent, useEffect, useRef, useState } from 'react';
import type { ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { Board, useRead } from './controls.tsx';
import { touched } from './shared.ts';

const ME: Author = { id: 'you', kind: 'operator', name: 'You' };
const REVIEWER: Author = { id: 'sam', kind: 'device', name: 'Sam' };
const TOOLS: ToolGroups = [['comment', 'select', 'pen', 'rect', 'arrow']];

export function Comments() {
  const surface = useRef<Surface | null>(null);
  const [draft, setDraft] = useState<{ place: ThreadPlace; at: Point } | null>(null);
  const drawing = useDrawing({
    author: 'you',
    emitOps: () => {},
    selectionBar: true,
    placeComment: (place) => {
      const v = surface.current?.viewport;
      if (v) setDraft({ place, at: toScreen(v, place.at.x, place.at.y) });
    },
  });
  const { controller } = drawing;
  const threads = useRead(drawing, (c) => c.threads());
  const open = useRead(drawing, (c) => c.openThread());

  // The Comment tool starts out, with one thread already left.
  useEffect(() => {
    controller.setThreadAuthor(ME);
    controller.setTool('comment');
    touched(drawing);
    if (controller.threads().length > 0) return;
    const made = controller.addThread({
      at: { x: 700, y: 260 },
      area: { x: 210, y: 260, w: 490, h: 70 },
      author: REVIEWER,
      parts: [{ type: 'text', text: 'Widen this? Label wraps under 360px.' }],
    });
    if (made) controller.reply(made.thread, { author: ME, parts: [{ type: 'text', text: 'Ack.' }], replyTo: made.message });
    controller.selectThread(null);
  }, [controller, drawing]);

  const start = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = textOf(e.currentTarget);
    if (draft && text) controller.addThread({ ...draft.place, author: ME, parts: [{ type: 'text', text }] });
    setDraft(null);
  };

  return (
    <div className="frame comments-body">
      <Board
        drawing={drawing}
        tools={TOOLS}
        className="paper tall"
        onSurface={(s) => {
          surface.current = s;
        }}
        overlay={
          <>
            {threads.map((t, i) => (
              <Pin
                key={t.id}
                n={i + 1}
                thread={t}
                open={t.id === open}
                onOpen={() => controller.selectThread(t.id === open ? null : t.id)}
              />
            ))}
            {draft && (
              <form className="composer" style={{ left: draft.at.x, top: draft.at.y }} onSubmit={start}>
                {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the composer opens because the user just asked for it */}
                <textarea name="text" autoFocus rows={3} onKeyDown={(e) => e.key === 'Escape' && setDraft(null)} />
                <div>
                  <button type="button" className="mini" onClick={() => setDraft(null)}>
                    esc
                  </button>
                  <button type="submit" className="mini">
                    addThread
                  </button>
                </div>
              </form>
            )}
          </>
        }
      >
        <Mock />
      </Board>
      <aside className="threads">
        {threads.map((t, i) => (
          <ThreadCard key={t.id} n={i + 1} thread={t} open={t.id === open} drawing={drawing} />
        ))}
      </aside>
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
          #{n}
        </button>
        <button type="button" className="mini" onClick={() => controller.resolveThread(thread.id, thread.resolved ? null : ME)}>
          {thread.resolved ? 'reopen' : 'resolve'}
        </button>
        <button type="button" className="mini" onClick={() => controller.deleteThread(thread.id)}>
          delete
        </button>
      </header>
      {thread.messages.map((m) => (
        <div key={m.id} className="message" data-reply={m.replyTo !== null}>
          <strong>{m.author.name ?? m.author.id}</strong> {messageText(m.parts)}
        </div>
      ))}
      {!thread.resolved && (
        <form onSubmit={reply}>
          <input name="text" placeholder="reply" />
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
      <h4>Sign up</h4>
      <label>
        Email <span className="field" />
      </label>
      <label>
        Password <span className="field" />
      </label>
      <span className="mock-button">Create account</span>
    </div>
  );
}
