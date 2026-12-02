// Drawing over a screen: every tool over a desk of windows the page draws into one picture.
// The picture is the backdrop, so a mosaic hides what is under it wherever the window goes;
// the Highlighter reads the windows' writing, the ruler their pixels; ink drawn on a window or
// a button hangs off it, follows it when dragged and is orphaned while it is closed.
import {
  type Bounds,
  type Controller,
  exportAnnotations,
  type FrameRect,
  instrumentFor,
  parseDocument,
  targetFramePose,
  toScreen,
  type Viewport,
} from 'drawzee';
import { useDrawing } from 'drawzee/react';
import { exportPicture } from 'drawzee/web';
import { Braces, FileOutput, FolderOpen, ImageDown, Save } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { Board, IconButton } from './controls.tsx';
import { DESK, Desk } from './desk.ts';
import { download, setActive, touched } from './shared.ts';

const TOOLS: ToolGroups = [
  ['select', 'none'],
  ['pen', 'brush', 'highlighter'],
  ['line', 'arrow', 'rect', 'ellipse'],
  ['text', 'callout', 'counter', 'stamp', 'image'],
  ['mosaic', 'spotlight', 'magnifier', 'ruler'],
  ['eraser', 'deleter'],
];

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
  const drawing = useDrawing({
    author: 'you',
    emitOps: () => {},
    selectionBar: true,
    readTextRun: (from, to) => Promise.resolve(desk.readTextRun(from, to)),
    sourcePixels: () => desk.sourcePixels(),
    ladderAt: (x, y) => desk.ladderAt({ x, y }),
  });
  const { controller } = drawing;
  const [output, setOutput] = useState<{ title: string; text: string } | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  const frame = useRef<HTMLDivElement | null>(null);

  // The keys go here until another drawing is pressed in; the pen starts out.
  useEffect(() => {
    setActive(drawing);
    controller.setTool('pen');
    touched(drawing);
  }, [controller, drawing]);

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
  const toggle = (id: string) => {
    desk.toggle(id);
    follow(controller, desk);
  };

  return (
    <div className="frame" ref={frame}>
      <Board
        drawing={drawing}
        tools={TOOLS}
        backdrop={desk}
        style={{ aspectRatio: `${DESK.w} / ${DESK.h}` }}
        overLive={(ctx, v) => paintLadder(ctx, v, controller)}
        pointer={{
          down: (e, at) => {
            // Where the windows are before any of them moves: the first pose a new frame
            // hears is taken as a correction to the ladder it was drawn against, not motion.
            follow(controller, desk);
            if (desk.grab(at)) {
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
            <IconButton
              icon={Save}
              tip="toDocument() → .json"
              onClick={() =>
                download(
                  new Blob([JSON.stringify(controller.toDocument({ savedAt: new Date().toISOString() }), null, 2)], {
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

/**
 * The ladder's chrome, which the engine leaves to the page: an outline round the rung in
 * effect, a line under writing a stroke would grow, and a small panel naming the rungs.
 */
function paintLadder(ctx: CanvasRenderingContext2D, v: Viewport, controller: Controller): void {
  const state = controller.attachState();
  if (!state) return;
  const rect = (r: FrameRect) => {
    const a = toScreen(v, r.x, r.y);
    const b = toScreen(v, r.x + r.w, r.y + r.h);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  };
  const box = (b: Bounds) => rect({ x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY });
  ctx.save();
  if (state.writing) {
    const r = box(state.writing);
    ctx.strokeStyle = '#2E7DEE';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(r.x, r.y + r.h);
    ctx.lineTo(r.x + r.w, r.y + r.h);
    ctx.stroke();
  }
  if (state.mark) {
    const r = box(state.mark);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#2E7DEE';
    ctx.strokeRect(r.x - 4, r.y - 4, r.w + 8, r.h + 8);
    ctx.setLineDash([]);
  }
  const rung = state.rungs[state.index];
  if (state.shown && rung !== undefined) {
    const r = rect(rung.rect);
    ctx.strokeStyle = '#2E7DEE';
    ctx.lineWidth = 2;
    ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
    if (state.panel) {
      ctx.font = '12px system-ui, sans-serif';
      const rows = state.rungs.map((g) => `${g.kind}: ${g.name}`);
      const w = Math.max(...rows.map((t) => ctx.measureText(t).width)) + 24;
      const x = Math.min(r.x + 8, ctx.canvas.clientWidth - w - 8);
      const y = Math.max(8, r.y + 8);
      ctx.fillStyle = 'rgba(17, 17, 17, 0.85)';
      ctx.beginPath();
      ctx.roundRect(x, y, w, rows.length * 20 + 8, 8);
      ctx.fill();
      for (const [i, text] of rows.entries()) {
        ctx.fillStyle = i === state.index ? '#ffffff' : 'rgba(255, 255, 255, 0.55)';
        ctx.fillText(`${i === state.index ? '› ' : '  '}${text}`, x + 8, y + 18 + i * 20);
      }
    }
  }
  ctx.restore();
}
