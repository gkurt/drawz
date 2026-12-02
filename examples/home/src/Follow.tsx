// Ink that belongs to what it was drawn on: windows the page tracks, offered to the controller
// as an attachment ladder. A window dragged, ink and all follows; a window closed takes its
// ink out of sight until it opens again.
import {
  type AttachRung,
  type Bounds,
  type Controller,
  type FrameRect,
  instrumentFor,
  type Point,
  targetFramePose,
  type ToolId,
  toScreen,
  type Viewport,
} from 'drawzee';
import { DrawingCanvas, useDrawing } from 'drawzee/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { History, Tools } from './controls.tsx';
import { claimKeys, keysOf, touched } from './shared.ts';

const DESK = { w: 1000, h: 520 };
const TITLE = 30;

interface Win {
  id: string;
  name: string;
  rect: FrameRect;
  open: boolean;
  /** A control inside it, relative to its top-left: a rung below the window's own. */
  button: { name: string; rect: FrameRect };
}

/** Where the windows are: the world the drawing's frames follow, which only the page knows. */
class Desk {
  private wins: Win[] = [
    {
      id: 'notes',
      name: 'Notes',
      rect: { x: 50, y: 50, w: 400, h: 280 },
      open: true,
      button: { name: 'Save', rect: { x: 290, y: 220, w: 90, h: 36 } },
    },
    {
      id: 'checkout',
      name: 'Checkout',
      rect: { x: 540, y: 150, w: 400, h: 300 },
      open: true,
      button: { name: 'Pay now', rect: { x: 240, y: 240, w: 140, h: 40 } },
    },
  ];
  private readonly listeners = new Set<() => void>();
  /** The window being dragged by its title bar, and where the pointer last was. */
  private held: { id: string; last: Point } | null = null;

  windows = () => this.wins;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The window or control a target id names, where it is now; `null` for one that is gone. */
  rectOf(id: string): FrameRect | null {
    const [winId, part] = id.split('#');
    const win = this.wins.find((w) => w.id === winId);
    if (!win?.open) return null;
    if (!part) return win.rect;
    const b = win.button.rect;
    return { x: win.rect.x + b.x, y: win.rect.y + b.y, w: b.w, h: b.h };
  }

  /** The topmost open window under a point. */
  at(p: Point): Win | null {
    return this.wins.findLast((w) => w.open && inside(w.rect, p)) ?? null;
  }

  /** What a stroke here could belong to, outermost first: the desk, the window, the control. */
  ladderAt(p: Point): AttachRung[] {
    const rungs: AttachRung[] = [{ target: null, kind: 'screen', name: 'Desk', rect: { x: 0, y: 0, ...DESK } }];
    const win = this.at(p);
    if (!win) return rungs;
    rungs.push({ target: { kind: 'window', id: win.id }, kind: 'window', name: win.name, rect: win.rect });
    const button = this.rectOf(`${win.id}#button`)!;
    if (inside(button, p)) {
      rungs.push({
        target: { kind: 'element', id: `${win.id}#button` },
        kind: 'element',
        role: 'AXButton',
        name: win.button.name,
        rect: button,
      });
    }
    return rungs;
  }

  /** Take hold of the window whose title bar is under `at`, answering whether there was one. */
  grab(at: Point): boolean {
    const win = this.at(at);
    if (!win) return false;
    this.raise(win.id);
    if (at.y - win.rect.y >= TITLE) return false;
    this.held = { id: win.id, last: at };
    return true;
  }

  /** Move the window in hand with the pointer, answering whether one is in hand. */
  dragTo(at: Point): boolean {
    const held = this.held;
    if (!held) return false;
    const dx = at.x - held.last.x;
    const dy = at.y - held.last.y;
    held.last = at;
    this.update(held.id, (w) => ({ ...w, rect: { ...w.rect, x: w.rect.x + dx, y: w.rect.y + dy } }));
    return true;
  }

  /** Let go of the window in hand, answering whether one was. */
  release(): boolean {
    const had = this.held !== null;
    this.held = null;
    return had;
  }

  /** Bring a window to the front, as pressing on it does. */
  raise(id: string): void {
    const win = this.wins.find((w) => w.id === id);
    if (!win) return;
    this.wins = [...this.wins.filter((w) => w !== win), win];
    this.notify();
  }

  toggle(id: string): void {
    this.update(id, (w) => ({ ...w, open: !w.open }));
  }

  private update(id: string, change: (w: Win) => Win): void {
    this.wins = this.wins.map((w) => (w.id === id ? change(w) : w));
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Tell the controller where every target it hangs off is now, and which are gone. */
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

export function Follow() {
  const [desk] = useState(() => new Desk());
  const windows = useSyncExternalStore(desk.subscribe, desk.windows);
  const drawing = useDrawing({ author: 'you', emitOps: () => {}, ladderAt: (x, y) => desk.ladderAt({ x, y }) });
  const { controller } = drawing;
  const stage = useRef<HTMLDivElement | null>(null);

  // The demo starts with the pen out, once its drawing exists.
  useEffect(() => {
    controller.setTool('pen');
    controller.setStyle({ color: '#C8102E' });
    touched(drawing);
  }, [controller, drawing]);

  // The wheel walks the ladder: outward to the desk, inward to the control under the pen.
  useEffect(() => {
    const el = stage.current;
    const onWheel = (e: WheelEvent) => {
      if (!controller.attachState()) return;
      e.preventDefault();
      controller.stepAttachRung(e.deltaY > 0 ? 1 : -1);
    };
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => el?.removeEventListener('wheel', onWheel);
  }, [controller]);

  const toggle = (id: string) => {
    desk.toggle(id);
    follow(controller, desk);
  };

  return (
    <div className="follow">
      <div className="bar">
        <Tools
          drawing={drawing}
          groups={[['', ['select', 'pen', 'highlighter', 'arrow', 'rect', 'counter', 'text', 'eraser'] satisfies ToolId[]]]}
        />
        <History drawing={drawing} clear={false} />
        <div className="history">
          {windows
            .toSorted((x, y) => x.name.localeCompare(y.name))
            .map((w) => (
              <button key={w.id} type="button" onClick={() => toggle(w.id)}>
                {w.open ? 'Close' : 'Open'} {w.name}
              </button>
            ))}
        </div>
      </div>
      <div className="stage desk" ref={stage} style={{ aspectRatio: `${DESK.w} / ${DESK.h}` }}>
        {windows.map((w) => (
          <Window key={w.id} win={w} />
        ))}
        <DrawingCanvas
          drawing={drawing}
          keys={keysOf(drawing)}
          overLive={(ctx, v) => paintLadder(ctx, v, controller)}
          pointer={{
            down: claimKeys(drawing, (e, at) => {
              // Where the windows are before any of them moves: the first pose a new frame
              // hears is taken as a correction to the ladder it was drawn against, not motion.
              follow(controller, desk);
              if (desk.grab(at)) {
                if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId);
                return true;
              }
              controller.setAttachLadder(desk.ladderAt(at), at, { by: instrumentFor(e.pointerType) });
              return false;
            }),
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
        />
      </div>
    </div>
  );
}

function Window({ win }: { win: Win }) {
  if (!win.open) return null;
  const { rect, button } = win;
  return (
    <div className="win" style={box(rect)}>
      <div className="win-title" style={{ height: `${TITLE * 0.1}cqw` }}>
        <span className="lights" />
        {win.name}
      </div>
      <div className="win-body">
        {win.id === 'notes' ? (
          <ul>
            <li>Ship the onboarding flow</li>
            <li>Fix the flaky login test</li>
            <li>Call the printer people</li>
          </ul>
        ) : (
          <dl>
            <dt>Subtotal</dt>
            <dd>$84.00</dd>
            <dt>Shipping</dt>
            <dd>$6.50</dd>
            <dt>Total</dt>
            <dd>$90.50</dd>
          </dl>
        )}
      </div>
      <div className="win-button" style={box(button.rect)}>
        {button.name}
      </div>
    </div>
  );
}

/** Page units as container-width units: the page's 1000 units span the container. */
function box(r: FrameRect) {
  return { left: `${r.x * 0.1}cqw`, top: `${r.y * 0.1}cqw`, width: `${r.w * 0.1}cqw`, height: `${r.h * 0.1}cqw` };
}

function inside(r: FrameRect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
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
