// The homepage: each part of drawzee running, one section each.
import { DEFAULT_BINDINGS, detectPlatform, type DrawingAction } from 'drawzee';
import { inkLoaded, loadInk } from 'drawzee/web';
import { type ReactNode, useEffect, useState } from 'react';
import { Screen } from './Screen.tsx';

const SECTIONS: [string, string][] = [
  ['screen', 'screen'],
  ['keys', 'keys'],
  ['api', 'api'],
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
        <Renderer />
      </header>
      <main id="top">
        <section className="hero">
          <h1>Collaborative drawing engine.</h1>
          <p>
            TS core: op-based LWW scene + <code>Controller</code>. Rust ink renderer: Skia native, wasm on <code>&lt;canvas&gt;</code>. No
            chrome.
          </p>
        </section>
        <Section
          id="screen"
          title="screen"
          note="mediaBackdrop over the desk · readTextRun · sourcePixels · ladderAt → ink follows its window · No tool → drag a title bar · ⌘ snaps onto the lines in the picture · emitOps → applyRemoteOps on the machine beside it"
        >
          <Screen />
        </Section>
        <Section id="keys" title="keys" note="DEFAULT_BINDINGS">
          <Shortcuts />
        </Section>
        <Section id="api" title="api">
          <Usage />
        </Section>
      </main>
      <footer>
        MIT · <a href="https://github.com/gkurt/drawzee">github.com/gkurt/drawzee</a>
      </footer>
    </>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} className="section">
      <h2>
        {title}
        {note && <small>{note}</small>}
      </h2>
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
    <span className="renderer" data-ok={loaded}>
      {loaded ? 'wasm' : 'loading'}
    </span>
  );
}

function Shortcuts() {
  const groups = new Map<string, DrawingAction[]>();
  for (const action of Object.keys(DEFAULT_BINDINGS).filter(isAction)) {
    const group = action.slice(0, action.indexOf('.'));
    groups.set(group, [...(groups.get(group) ?? []), action]);
  }
  return (
    <div className="keys">
      {[...groups].map(([group, actions]) => (
        <dl key={group}>
          {actions.map((a) => (
            <div key={a}>
              <dt>{a}</dt>
              <dd>
                <kbd>{chordOf(a)}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      ))}
    </div>
  );
}

function isAction(key: string): key is DrawingAction {
  return key in DEFAULT_BINDINGS;
}

const mac = detectPlatform() === 'mac';

/** The first chord bound to an action, spelled for this platform. */
function chordOf(action: DrawingAction): string {
  const chord = DEFAULT_BINDINGS[action][0];
  if (!chord) return '';
  return chord
    .replace('CmdOrCtrl+', mac ? '⌘' : 'Ctrl+')
    .replace('Shift+', mac ? '⇧' : 'Shift+')
    .replace('Alt+', mac ? '⌥' : 'Alt+')
    .replace('Arrow', '')
    .replace('Backspace', '⌫')
    .replace('Escape', 'Esc');
}

const DOM = `import { createDrawing } from 'drawzee/dom';
import 'drawzee/fonts.css';

const drawing = createDrawing({ author, emitOps: send });
drawing.mount(el, { backdrop });
drawing.controller.setTool('pen');`;

const REACT = `import { DrawingCanvas, useDrawing, useDrawingState } from 'drawzee/react';

const drawing = useDrawing({ author, emitOps: send });
const tool = useDrawingState(drawing, (c) => c.getTool());
<DrawingCanvas drawing={drawing} />`;

const SYNC = `emitOps          → applyRemoteOps         // reliable, LWW
emitProvisional  → applyRemoteProvisional // best effort
emitTransform    → applyRemoteTransform
emitCursor       → applyRemoteCursor
serializeDocument(toDocument()) ↔ loadDocument(parseDocument(text))`;

function Usage() {
  return (
    <div className="usage">
      <Snippet title="drawzee/dom" code={DOM} />
      <Snippet title="drawzee/react" code={REACT} />
      <Snippet title="sync" code={SYNC} />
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
