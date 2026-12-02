// The homepage: what drawzee is, then each of its parts working, one section at a time.
import { DEFAULT_BINDINGS, type DrawingAction } from 'drawzee';
import { inkLoaded, loadInk } from 'drawzee/web';
import { type ReactNode, useEffect, useState } from 'react';
import { Collab } from './Collab.tsx';
import { Comments } from './Comments.tsx';
import { Follow } from './Follow.tsx';
import { Playground } from './Playground.tsx';
import { Pointers } from './Pointers.tsx';
import { chordOf } from './shared.ts';

const SECTIONS: [string, string][] = [
  ['playground', 'Playground'],
  ['collaboration', 'Collaboration'],
  ['follow', 'Ink that follows'],
  ['comments', 'Comments'],
  ['pointers', 'Pointers'],
  ['keys', 'Shortcuts'],
  ['use', 'Use it'],
];

export function App() {
  return (
    <>
      <header className="top">
        <a className="brand" href="#top">
          drawzee
        </a>
        <nav>
          {SECTIONS.map(([id, name]) => (
            <a key={id} href={`#${id}`}>
              {name}
            </a>
          ))}
        </nav>
      </header>
      <main id="top">
        <section className="hero">
          <h1>A collaborative drawing engine, and the Rust that paints its ink.</h1>
          <p className="lede">
            drawzee is an op-based scene that merges between peers, a controller a surface drives with pointer and key events, and a
            renderer in Rust that paints natively on Skia or, compiled to wasm, straight onto your page's canvas. It brings no toolbar:
            every button below is the page's own.
          </p>
          <Renderer />
        </section>

        <Section id="playground" title="Every tool, over a picture">
          <p>
            Draw over this made-up dashboard. The Mosaic pixelates the billing details under it, the Magnifier enlarges the chart's fine
            print, the Spotlight dims the rest. The Highlighter lays a band on the report's lines, because the page tells the engine where
            its writing is (<code>readTextRun</code>), and the Ruler measures in the picture's own pixels (<code>sourcePixels</code>). Hold
            a wobbly stroke still and it becomes the shape you meant.
          </p>
          <Playground />
        </Section>

        <Section id="collaboration" title="Two peers, one drawing">
          <p>
            Each peer has its own controller. Committed ops travel on a reliable channel and merge last-writer-wins per field; the stroke
            under a pen, a drag in progress and the pointer stream on a best-effort one. Go offline, draw on both sides, and reconnect: the
            two drawings converge.
          </p>
          <Collab />
        </Section>

        <Section id="follow" title="Ink that follows what it was drawn on">
          <p>
            The page tells the controller what is under the pointer as an attachment ladder (<code>setAttachLadder</code>): the desk, a
            window, a control in it. Draw on a window, then drag it by its title bar: the ink moves with it (<code>previewFramePoses</code>
            ). Close it and its ink goes too, until it opens again. Roll the wheel while drawing to choose what the ink belongs to.
          </p>
          <Follow />
        </Section>

        <Section id="comments" title="Threads pinned to the drawing">
          <p>
            The Comment tool marks a point or an area and asks the page to open a composer (<code>placeComment</code>). Threads, replies and
            resolutions live in the scene, so they sync and save with the ink.
          </p>
          <Comments />
        </Section>

        <Section id="pointers" title="Pointers that are yours to paint">
          <p>
            The engine keeps every pointer's history and streams it to peers; what a kind looks like is the app's, through{' '}
            <code>pointerStyle</code> and <code>setPointerPainter</code> (or natively, from a crate of your own over{' '}
            <code>drawzee-web</code>). Pick one and move over the slide.
          </p>
          <Pointers />
        </Section>

        <Section id="keys" title="Shortcuts">
          <p>
            The default key map, as <code>DEFAULT_BINDINGS</code> declares it. A surface can bring its own (<code>keys.resolve</code>), as
            this page does so that only the drawing you last pressed in hears them. Hold a number key to cycle that colour's tones.
          </p>
          <Shortcuts />
        </Section>

        <Section id="use" title="Use it">
          <Usage />
        </Section>
      </main>
      <footer>
        drawzee is MIT licensed. <a href="https://github.com/gkurt/drawzee">Source on GitHub</a>.
      </footer>
    </>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Which renderer is painting: the wasm module once it has loaded. */
function Renderer() {
  const [loaded, setLoaded] = useState(inkLoaded());
  // The module is fetched and compiled once per page; this says when it is done.
  useEffect(() => {
    void loadInk().then(() => setLoaded(true));
  }, []);
  return (
    <p className="renderer" data-ok={loaded}>
      {loaded ? 'Ink painted by crates/draw, compiled to wasm' : 'Loading the wasm renderer…'}
    </p>
  );
}

const GROUP_NAMES: Record<string, string> = { tool: 'Tools', edit: 'Editing', style: 'Size', color: 'Colours' };

function Shortcuts() {
  const groups = new Map<string, DrawingAction[]>();
  for (const action of Object.keys(DEFAULT_BINDINGS).filter(isAction)) {
    const group = action.slice(0, action.indexOf('.'));
    groups.set(group, [...(groups.get(group) ?? []), action]);
  }
  return (
    <div className="keys">
      {[...groups].map(([group, actions]) => (
        <div key={group}>
          <h3>{GROUP_NAMES[group] ?? group}</h3>
          <dl>
            {actions.map((a) => (
              <div key={a}>
                <dt>{nameOf(a)}</dt>
                <dd>
                  <kbd>{chordOf(a)}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

function isAction(key: string): key is DrawingAction {
  return key in DEFAULT_BINDINGS;
}

function nameOf(action: DrawingAction): string {
  const [, name = action] = action.split('.');
  return name.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

const DOM = `import { createDrawing } from 'drawzee/dom';
import 'drawzee/fonts.css';

const drawing = createDrawing({ author: 'me', emitOps: (batch) => send(batch) });
drawing.mount(container, { mosaic: backdrop });
toolButton.onclick = () => drawing.controller.setTool('pen');
drawing.subscribe(() => show(drawing.controller.getTool()));`;

const REACT = `import { DrawingCanvas, useDrawing, useDrawingState } from 'drawzee/react';

function Board() {
  const drawing = useDrawing({ author: 'me', emitOps: send });
  const tool = useDrawingState(drawing, (c) => c.getTool());
  return <DrawingCanvas drawing={drawing} style={{ height: 400 }} />;
}`;

const SYNC = `// Committed ops: reliable, merged last-writer-wins.
emitOps: (batch) => socket.send(batch)        →  peer.applyRemoteOps(batch)
// Live: best effort.
emitProvisional: (p) => ...                   →  peer.applyRemoteProvisional(p)
emitTransform: (frame) => ...                 →  peer.applyRemoteTransform(frame)
emitCursor: (x, y, opts) => ...               →  peer.applyRemoteCursor(author, x, y, opts)
// Saved: drawzee/scene@1.
const doc = controller.toDocument();          →  controller.loadDocument(parseDocument(text))`;

const VITE = `import { drawzee } from 'drawzee/vite';

// Keeps the wasm renderer built, and rebuilt when its Rust changes.
// Pass { crate } to load a crate of your own over drawzee-web instead.
export default defineConfig({ plugins: [drawzee()] });`;

function Usage() {
  return (
    <div className="usage">
      <Snippet title="A surface in a page (drawzee/dom)" code={DOM} />
      <Snippet title="In React (drawzee/react)" code={REACT} />
      <Snippet title="Between peers, and on disk" code={SYNC} />
      <Snippet title="The renderer in your build (drawzee/vite)" code={VITE} />
    </div>
  );
}

function Snippet({ title, code }: { title: string; code: string }) {
  return (
    <figure className="snippet">
      <figcaption>{title}</figcaption>
      <pre>
        <code>{code}</code>
      </pre>
    </figure>
  );
}
