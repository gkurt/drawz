// Drawing over a screen: every tool over a desk of windows the page draws into one picture.
// The picture is the backdrop, so a mosaic hides what is under it wherever the window goes;
// the Highlighter reads the windows' writing, the ruler their pixels; ink drawn on a window or
// a button hangs off it, follows it when dragged and is orphaned while it is closed. Beside it, a
// second machine holds the same drawing over a pretend network, only to show it arriving.
import { type Controller, exportAnnotations, instrumentFor, parseDocument, serializeDocument, targetFramePose } from 'drawzee';
import { createDrawing, type Drawing, type Surface } from 'drawzee/dom';
import { DrawingCanvas, useDrawing } from 'drawzee/react';
import { exportPicture } from 'drawzee/web';
import { Braces, Dot, FileOutput, FolderOpen, ImageDown, type LucideIcon, Magnet, Navigation2, Save, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DrawzeeLadder } from '@/components/drawzee/drawzee-ladder';
import { DrawzeePictureSources } from '@/components/drawzee/drawzee-picture-sources';
import { Board, IconButton } from './controls.tsx';
import { DESK, Desk } from './desk.ts';
import { download, Net, sameScene, setActive, touched, useValue } from './shared.ts';

const POINTERS: [string, LucideIcon][] = [
  ['laser', Sparkles],
  ['arrowhead', Navigation2],
  ['aim', Dot],
];

/** When a mark snaps, in the order the button steps through. */
const SNAP_WHEN = ['held', 'always', 'never'] as const;

/** Tell the controller where every window or button it hangs off is now, and which are gone. */
function follow(controller: Controller, desk: Desk): void {
  const poses = [];
  const gone = [];
  for (const { frameId, target } of controller.boundTargets()) {
    const rect = desk.rectOf(target.id);
    const frame = controller.scene.getFrame(frameId);
    if (!frame) continue;
    if (rect) poses.push({ frameId, pose: targetFramePose(frame.size, rect) });
    else gone.push(frameId);
  }
  controller.previewFramePoses(poses);
  controller.previewFrameOrphans(gone);
}

export function Screen() {
  const [desk] = useState(() => new Desk());
  const windows = useSyncExternalStore(desk.subscribe, desk.windows);
  const [net] = useState(() => new Net());
  const drawing = useDrawing({
    ...net.hooksFor('you'),
    selectionBar: true,
    readTextRun: (from, to) => Promise.resolve(desk.readTextRun(from, to)),
    sourcePixels: () => desk.sourcePixels(),
    ladderAt: (x, y) => desk.ladderAt({ x, y }),
  });
  const { controller } = drawing;
  const [surface, setSurface] = useState<Surface | null>(null);
  const [output, setOutput] = useState<{ title: string; text: string } | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  const frame = useRef<HTMLDivElement | null>(null);

  // The keys go here until another drawing is pressed in; the pen starts out.
  useEffect(() => {
    net.join('you', controller);
    setActive(drawing);
    controller.setTool('pen');
    touched(drawing);
  }, [net, controller, drawing]);

  // The wheel walks the ladder while one is up: outward to the desk, inward to the button.
  useEffect(() => {
    const el = frame.current;
    const onWheel = (e: WheelEvent) => {
      if (!controller.attachState()) return;
      e.preventDefault();
      controller.stepAttachRung(e.deltaY > 0 ? 1 : -1);
    };
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => el?.removeEventListener('wheel', onWheel);
  }, [controller]);

  const show = (title: string, value: unknown) => setOutput({ title, text: JSON.stringify(value, null, 2) });
  const load = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      controller.loadDocument(parseDocument(await picked.text()));
    } catch (err) {
      setOutput({ title: 'SceneFormatError', text: String(err) });
    }
  };
  const snapWhen = useValue(drawing, (c) => c.snapping().when);
  const stepSnap = () => {
    controller.setSnapping({ when: SNAP_WHEN[(SNAP_WHEN.indexOf(snapWhen) + 1) % SNAP_WHEN.length] });
    touched(drawing);
  };
  const toggle = (id: string) => {
    desk.toggle(id);
    follow(controller, desk);
  };
  const pointer = useValue(drawing, (c) => c.getPointer());
  const pick = (kind: string) => {
    controller.setPointer(pointer === kind ? null : kind);
    touched(drawing);
  };

  return (
    <div className="screen">
      <div className="frame" ref={frame}>
        <Board
          drawing={drawing}
          backdrop={desk}
          style={{ aspectRatio: `${DESK.w} / ${DESK.h}` }}
          onSurface={setSurface}
          overlay={
            <>
              <DrawzeeLadder surface={surface} inset={{ bottom: 112 }} />
              <DrawzeePictureSources surface={surface} />
            </>
          }
          pointer={{
            down: (e, at) => {
              // Where the windows are before any of them moves: the first pose a new frame
              // hears is taken as a correction to the ladder it was drawn against, not motion.
              follow(controller, desk);
              // A tool in hand draws over the windows, title bars and all; with none, the
              // presses are the desk's, as they would be the apps' under a real overlay.
              const idle = controller.getTool() === 'none' && controller.getPointer() === null;
              if (idle && desk.grab(at)) {
                if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId);
                return true;
              }
              controller.setAttachLadder(desk.ladderAt(at), at, { by: instrumentFor(e.pointerType) });
              return false;
            },
            move: (e, at) => {
              if (!desk.dragTo(at)) {
                controller.setAttachLadder(desk.ladderAt(at), at, { by: instrumentFor(e.pointerType) });
                return false;
              }
              follow(controller, desk);
              return true;
            },
            up: () => {
              if (!desk.release()) return false;
              // The page tracks the windows, so it says when they have stopped and the poses can be written.
              controller.settleFramePoses();
              return true;
            },
          }}
          extra={
            <>
              {windows
                .toSorted((x, y) => x.name.localeCompare(y.name))
                .map((w) => (
                  <button key={w.id} type="button" className="mini" aria-pressed={w.open} onClick={() => toggle(w.id)}>
                    {w.name.toLowerCase()}
                  </button>
                ))}
              {POINTERS.map(([kind, icon]) => (
                <IconButton key={kind} icon={icon} tip={`setPointer('${kind}')`} pressed={pointer === kind} onClick={() => pick(kind)} />
              ))}
              <IconButton icon={Magnet} tip={`setSnapping({ when: '${snapWhen}' })`} pressed={snapWhen !== 'never'} onClick={stepSnap} />
              <IconButton
                icon={Save}
                tip="serializeDocument(toDocument()) → .json"
                onClick={() =>
                  download(
                    new Blob([serializeDocument(controller.toDocument({ savedAt: new Date().toISOString() }))], {
                      type: 'application/json',
                    }),
                    'drawing.drawzee.json',
                  )
                }
              />
              <IconButton icon={FolderOpen} tip="loadDocument()" onClick={() => file.current?.click()} />
              <IconButton
                icon={ImageDown}
                tip="exportPicture() → .png"
                onClick={() =>
                  void exportPicture(controller, { size: desk.canvas, backdrop: desk }).then((png) => png && download(png, 'screen.png'))
                }
              />
              <IconButton icon={Braces} tip="drawzee/scene@1" onClick={() => show('toDocument()', controller.toDocument())} />
              <IconButton
                icon={FileOutput}
                tip="exportAnnotations()"
                onClick={() => show('exportAnnotations(scene)', exportAnnotations(controller.scene))}
              />
              <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void load(e.target.files?.[0])} />
            </>
          }
        >
          <Picture canvas={desk.canvas} />
        </Board>
        {output && (
          <div className="output">
            <div className="output-head">
              <code>{output.title}</code>
              <button type="button" className="mini" onClick={() => setOutput(null)}>
                close
              </button>
            </div>
            <pre>{output.text}</pre>
          </div>
        )}
      </div>
      <Mirror net={net} desk={desk} local={drawing} />
    </div>
  );
}

/** Another machine on the same drawing: it only watches, so nothing here takes a press. */
function Mirror({ net, desk, local }: { net: Net; desk: Desk; local: Drawing }) {
  const [drawing] = useState(() => {
    const peer = createDrawing({ ...net.hooksFor('peer') });
    net.join('peer', peer.controller);
    return peer;
  });
  const synced = useSynced(local, drawing, net);
  const picture = useRef<HTMLCanvasElement | null>(null);

  // The same screen is on show there, so its ink follows the windows as they move here.
  useEffect(() => {
    const repaint = () => {
      const ctx = picture.current?.getContext('2d');
      ctx?.drawImage(desk.canvas, 0, 0, ctx.canvas.width, ctx.canvas.height);
      follow(drawing.controller, desk);
    };
    repaint();
    const off = desk.subscribe(repaint);
    return () => {
      off();
    };
  }, [desk, drawing]);

  return (
    <figure className="device" aria-hidden>
      <div className="device-screen" style={{ aspectRatio: `${DESK.w} / ${DESK.h}` }}>
        <canvas ref={picture} width={DESK.w / 2} height={DESK.h / 2} />
        <DrawingCanvas drawing={drawing} backdrop={desk} interactive={false} keys={{ resolve: () => null }} />
      </div>
      <div className="device-base" />
      <figcaption>
        another machine · <span data-ok={synced}>{synced ? 'in sync' : 'syncing'}</span>
      </figcaption>
    </figure>
  );
}

/** Whether the two hold the same drawing with nothing in flight. Debounced: a whole-scene
 *  comparison per pointer move would stall the page. */
function useSynced(a: Drawing, b: Drawing, net: Net): boolean {
  const [synced, setSynced] = useState(true);
  useEffect(
    function watchConvergence() {
      let timer = 0;
      const check = () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => setSynced(net.pending() === 0 && sameScene(a.controller, b.controller)), 50);
      };
      const off = [a.subscribe(check), b.subscribe(check), net.subscribe(check)];
      return () => {
        clearTimeout(timer);
        for (const stop of off) stop();
      };
    },
    [a, b, net],
  );
  return synced;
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
