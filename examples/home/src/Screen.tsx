// Drawing over a screen: a desk of windows the page paints into one picture, a blank canvas in
// front. The registry's bars run the drawing; the page only says where its windows are, so ink
// drawn on one follows it when dragged. Beside it, another machine holds the same drawing.
import { instrumentFor, parseDocument, serializeDocument } from 'drawzee';
import { createDrawing, type Drawing, type PointerHooks, type Surface } from 'drawzee/dom';
import { DrawingCanvas } from 'drawzee/react';
import { ToolbarProvider, useToolbar, useToolbarState } from 'drawzee/react/toolbar';
import { exportPicture } from 'drawzee/web';
import { Dot, Navigation2, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ColorKey } from '@/components/drawzee/drawzee-color-picker';
import { DrawzeeLadder } from '@/components/drawzee/drawzee-ladder';
import { DrawzeePictureSources } from '@/components/drawzee/drawzee-picture-sources';
import { DrawzeeSelectionBar } from '@/components/drawzee/drawzee-selection-bar';
import { SizeKey } from '@/components/drawzee/drawzee-slider-button';
import { DrawzeeThreads } from '@/components/drawzee/drawzee-threads';
import { DEFAULT_TOOLS, type StackItem, StackKey, ToolBar, type ToolLayout } from '@/components/drawzee/drawzee-toolbar';
import { DESK, Desk } from './desk.ts';
import { Link } from './link.ts';

// The bar floats over the top of the stage; the selection's bar and the ladder keep clear of it.
const INSET = { top: 56 };

type PointerKind = 'laser' | 'arrowhead' | 'aim';

const POINTERS: StackItem<PointerKind>[] = [
  { id: 'laser', icon: <Sparkles />, label: 'Laser' },
  { id: 'arrowhead', icon: <Navigation2 />, label: 'Arrowhead' },
  { id: 'aim', icon: <Dot />, label: 'Aim' },
];

/** Every tool, a presenter's pointers, the next mark's size and colour, and history: one bar. */
const TOOLS: ToolLayout = [
  ...DEFAULT_TOOLS,
  [<PointerKey key="pointer" />],
  [<SizeKey key="size" />, <ColorKey key="color" />],
  ['undo', 'redo', 'clear'],
];

function setUp() {
  const desk = new Desk();
  const link = new Link();
  const local = createDrawing({
    ...link.hooks('you'),
    selectionBar: true,
    readTextRun: (from, to) => Promise.resolve(desk.readTextRun(from, to)),
    sourcePixels: () => desk.sourcePixels(),
    ladderAt: (x, y) => desk.ladderAt({ x, y }),
  });
  const peer = createDrawing(link.hooks('peer'));
  link.join('you', local.controller);
  link.join('peer', peer.controller);
  // A comment is signed by whoever writes it, so the drawing has to know who that is.
  local.controller.setThreadAuthor({ id: 'you', kind: 'operator', name: 'You' });
  // Both show the same screen, so the ink on either follows its windows.
  desk.subscribe(() => {
    desk.follow(local.controller);
    desk.follow(peer.controller);
  });
  local.controller.setTool('pen');
  return { desk, link, local, peer, pointer: windowPresses(desk, local) };
}

/**
 * What the page does with a press before the drawing does: with no tool in hand a title bar
 * drags its window, as it would under a real overlay; otherwise the press draws, and the
 * drawing hears what it lands on.
 */
function windowPresses(desk: Desk, drawing: Drawing): PointerHooks {
  const { controller } = drawing;
  const offer = (e: PointerEvent, at: { x: number; y: number }) =>
    controller.setAttachLadder(desk.ladderAt(at), at, { by: instrumentFor(e.pointerType) });
  return {
    down: (e, at) => {
      // Where the windows are before any of them moves: a new frame takes its first pose as
      // a correction to the ladder it was drawn against, not as motion.
      desk.follow(controller);
      const idle = controller.getTool() === 'none' && controller.getPointer() === null;
      if (idle && desk.grab(at)) {
        if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId);
        return true;
      }
      offer(e, at);
      return false;
    },
    move: (e, at) => {
      if (desk.dragTo(at)) return true;
      offer(e, at);
      return false;
    },
    up: () => {
      if (!desk.release()) return false;
      // The windows have stopped, so their poses are written for everyone.
      controller.settleFramePoses();
      return true;
    },
  };
}

export function Screen() {
  const [{ desk, link, local, peer, pointer }] = useState(setUp);
  const [surface, setSurface] = useState<Surface | null>(null);
  return (
    <div className="screen">
      <div className="frame">
        <ToolbarProvider drawing={local}>
          <div className="stage" style={{ aspectRatio: `${DESK.w} / ${DESK.h}` }}>
            <Picture canvas={desk.canvas} />
            <DrawingCanvas drawing={local} backdrop={desk.backdrop} pointer={pointer} onSurface={setSurface} />
            <DrawzeeLadder surface={surface} inset={INSET} />
            <DrawzeePictureSources surface={surface} />
            <DrawzeeThreads surface={surface} inset={INSET} />
            <ToolBar tools={TOOLS} className="absolute inset-x-2.5 top-2.5 z-10 mx-auto w-fit flex-wrap justify-center" />
            <DrawzeeSelectionBar surface={surface} inset={INSET} />
          </div>
        </ToolbarProvider>
        <Actions desk={desk} drawing={local} />
      </div>
      <Mirror desk={desk} drawing={peer} link={link} />
    </div>
  );
}

/** The pointers a presenter shows in place of a tool, behind one key. */
function PointerKey() {
  const toolbar = useToolbar();
  const { pointer } = useToolbarState();
  const [last, setLast] = useState<PointerKind>('laser');
  const worn = POINTERS.find((p) => p.id === pointer)?.id ?? last;
  return (
    <StackKey
      items={POINTERS}
      worn={worn}
      pressed={pointer !== null}
      // Picking a tool leaves the pointer out, so a tap on the one shown puts it away.
      onPick={(kind) => {
        setLast(kind);
        toolbar.setPointer(kind === pointer ? null : kind);
      }}
    />
  );
}

/** The windows to close and open again, and the drawing to keep, open and export. */
function Actions({ desk, drawing }: { desk: Desk; drawing: Drawing }) {
  const { controller } = drawing;
  const windows = useSyncExternalStore(desk.subscribe, desk.windows);
  const file = useRef<HTMLInputElement | null>(null);
  const save = () => {
    const text = serializeDocument(controller.toDocument({ savedAt: new Date().toISOString() }));
    download(new Blob([text], { type: 'application/json' }), 'drawing.drawzee.json');
  };
  const open = async (picked: File | undefined) => {
    if (picked) controller.loadDocument(parseDocument(await picked.text()));
  };
  const png = async () => {
    const picture = await exportPicture(controller, { size: desk.canvas, backdrop: desk.backdrop });
    if (picture) download(picture, 'screen.png');
  };
  return (
    <div className="actions">
      {windows
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((w) => (
          <button key={w.id} type="button" aria-pressed={w.open} onClick={() => desk.toggle(w.id)}>
            {w.name.toLowerCase()}
          </button>
        ))}
      <span className="spacer" />
      <button type="button" onClick={save}>
        save
      </button>
      <button type="button" onClick={() => file.current?.click()}>
        open
      </button>
      <button type="button" onClick={() => void png()}>
        png
      </button>
      <input ref={file} type="file" accept=".json,.svg" hidden onChange={(e) => void open(e.target.files?.[0])} />
    </div>
  );
}

/** Another machine on the same drawing. It only watches, so nothing there takes a press. */
function Mirror({ desk, drawing, link }: { desk: Desk; drawing: Drawing; link: Link }) {
  const picture = useRef<HTMLCanvasElement | null>(null);
  const [latency, setLatency] = useState(link.latency);
  // The desk's canvas is shown in the stage already, so this screen copies it as it changes.
  useEffect(
    function copyDesk() {
      const copy = () => {
        const ctx = picture.current?.getContext('2d');
        ctx?.drawImage(desk.canvas, 0, 0, ctx.canvas.width, ctx.canvas.height);
      };
      copy();
      return desk.subscribe(copy);
    },
    [desk],
  );
  return (
    <figure className="device">
      <label className="delay">
        delay
        <input
          type="range"
          min={0}
          max={1000}
          step={10}
          value={latency}
          onChange={(e) => {
            const ms = Number(e.target.value);
            link.setLatency(ms);
            setLatency(ms);
          }}
        />
        <output>{latency}ms</output>
      </label>
      <div aria-hidden className="device-screen" style={{ aspectRatio: `${DESK.w} / ${DESK.h}` }}>
        <canvas ref={picture} width={DESK.w / 2} height={DESK.h / 2} />
        <DrawingCanvas drawing={drawing} backdrop={desk.backdrop} interactive={false} />
      </div>
      <div className="device-base" />
      <figcaption>another machine</figcaption>
    </figure>
  );
}

/** The desk's own canvas, shown as it is drawn. */
function Picture({ canvas }: { canvas: HTMLCanvasElement }) {
  const place = useCallback(
    (el: HTMLDivElement | null) => {
      if (el && canvas.parentElement !== el) el.append(canvas);
    },
    [canvas],
  );
  return <div ref={place} className="picture" />;
}

function download(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
