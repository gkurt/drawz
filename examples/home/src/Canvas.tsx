// A shared canvas: two people on one drawing over a pretend network. Each has a blank canvas of
// their own to pan and zoom; marks, the ground, comment threads and pointers travel between
// them. Committed ops are reliable and wait out a disconnect; strokes, drags and pointers are
// best effort.
import { type Author, plainPointer, type PointerHistory, type PointerStyle, toScreen } from 'drawzee';
import { createDrawing, type Drawing, type Surface } from 'drawzee/dom';
import { ToolbarProvider } from 'drawzee/react/toolbar';
import { exportPicture, type PagePointerPainter, setPointerPainter } from 'drawzee/web';
import { Circle, Dot, ImageDown, type LucideIcon, Maximize, Sparkles } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { CanvasPicker } from '@/components/drawzee/drawzee-canvas';
import { TOOL_ICONS } from '@/components/drawzee/drawzee-icons';
import { DrawzeeMinimap, DrawzeeViewMenu } from '@/components/drawzee/drawzee-map';
import { DrawzeePictureSources } from '@/components/drawzee/drawzee-picture-sources';
import { DrawzeeThreadList, DrawzeeThreads } from '@/components/drawzee/drawzee-threads';
import type { ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { Board, IconButton } from './controls.tsx';
import { download, Net, sameScene, sourceOf, touched, useValue } from './shared.ts';

const TOOLS: ToolGroups = [['select'], ['pen', 'highlighter'], ['arrow', 'rect', 'ellipse'], ['text', 'comment', 'image'], ['eraser']];

/** The tool bar above, and the two bars below: what the map and the cards keep clear of. */
const MAP_INSET = { top: 56, bottom: 112 };

const TRAIL_SECS = 0.45;
const RING_SECS = 0.6;

const STYLES: Record<string, PointerStyle> = {
  laser: {
    id: 'laser',
    keepSecs: TRAIL_SECS,
    animating: (h: PointerHistory, secs: number) => {
      const last = h.at(secs);
      return last !== null && secs - last.at < TRAIL_SECS;
    },
  },
  ring: {
    id: 'ring',
    keepSecs: RING_SECS,
    animating: (h: PointerHistory, secs: number) => h.presses(secs - RING_SECS, secs).length > 0,
  },
};

const pointerStyle = (kind: string | null): PointerStyle => (kind === null ? undefined : STYLES[kind]) ?? plainPointer(kind);

/** A comet for `laser`, a ring that ripples on each press for `ring`; anything else is the renderer's dot. */
const paintPointer: PagePointerPainter = (ctx, p, v) => {
  const head = toScreen(v, p.x, p.y);
  const color = p.color || '#ff2d55';
  if (p.kind === 'laser') {
    const trail = p.history.path(p.atSecs - TRAIL_SECS, p.atSecs);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    for (const [i, b] of trail.entries()) {
      const a = trail[i - 1];
      const life = 1 - (p.atSecs - b.at) / TRAIL_SECS;
      if (a === undefined || life <= 0) continue;
      const pa = toScreen(v, a.x, a.y);
      const pb = toScreen(v, b.x, b.y);
      ctx.globalAlpha = life * 0.8;
      ctx.lineWidth = 2 + life * 6;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.shadowColor = color;
    ctx.shadowBlur = 16;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return true;
  }
  if (p.kind === 'ring') {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 14, 0, Math.PI * 2);
    ctx.stroke();
    for (const press of p.history.presses(p.atSecs - RING_SECS, p.atSecs)) {
      const age = (p.atSecs - press.at) / RING_SECS;
      if (age < 0 || age > 1) continue;
      const at = toScreen(v, press.x, press.y);
      ctx.globalAlpha = 1 - age;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(at.x, at.y, 14 + age * 40, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    return true;
  }
  return false;
};

const POINTERS: [string, LucideIcon][] = [
  ['laser', Sparkles],
  ['ring', Circle],
  ['dot', Dot],
];

interface Peer {
  author: Author;
  drawing: Drawing;
}

export function Canvas() {
  const [{ net, peers }] = useState(() => {
    const net = new Net();
    const peer = (id: string, name: string, color: string): Peer => {
      const drawing = createDrawing({
        ...net.hooksFor(id),
        selectionBar: true,
        pointerStyle,
        ground: { color: '#ffffff', pattern: 'dots', sheet: { w: 1200, h: 800 } },
      });
      net.join(id, drawing.controller);
      const author: Author = { id, kind: 'operator', name };
      drawing.controller.setThreadAuthor(author);
      drawing.controller.setStyle({ color });
      drawing.controller.setTool('pen');
      return { author, drawing };
    };
    const peers: [Peer, Peer] = [peer('ada', 'Ada', '#C8102E'), peer('lin', 'Lin', '#2E7DEE')];
    // Something on the canvas to start from, which reaches the other side as any edit does.
    const [a, b] = peers;
    const note = a.drawing.controller.addText(140, 140, 32);
    a.drawing.controller.setText(note, 'Draw here: it shows up next door.');
    a.drawing.controller.select(null);
    b.drawing.controller.addThread({
      at: { x: 760, y: 120 },
      author: b.author,
      parts: [{ type: 'text', text: 'Can the title sit higher?' }],
    });
    b.drawing.controller.selectThread(null);
    return { net, peers };
  });
  const [a, b] = peers;
  const online = useSyncExternalStore(
    (l) => net.subscribe(l),
    () => net.isOnline(),
  );
  const pending = useSyncExternalStore(
    (l) => net.subscribe(l),
    () => net.pending(),
  );
  const [latency, setLatency] = useState(() => net.getLatency());
  const synced = useSynced(a.drawing, b.drawing, net);

  // The painter is the page's, for every surface on it, so it goes when this demo does.
  useEffect(() => {
    setPointerPainter(paintPointer);
    return () => setPointerPainter(null);
  }, []);

  return (
    <div className="frame">
      <div className="strip">
        <label>
          <input type="checkbox" checked={online} onChange={(e) => net.setOnline(e.target.checked)} />
          link
        </label>
        <label>
          latency
          <input
            type="range"
            min={0}
            max={1000}
            step={10}
            value={latency}
            onChange={(e) => {
              net.setLatency(Number(e.target.value));
              setLatency(Number(e.target.value));
            }}
          />
          <output>{latency}ms</output>
        </label>
        <span className="status" data-ok={synced}>
          {synced ? 'converged' : `${pending} batch${pending === 1 ? '' : 'es'} ${online ? 'in flight' : 'queued'}`}
        </span>
      </div>
      <div className="peers">
        {peers.map((p) => (
          <PeerBoard key={p.author.id} peer={p} />
        ))}
      </div>
      <ToolbarProvider drawing={sourceOf(a.drawing)}>
        <aside className="threads">
          <DrawzeeThreadList className="max-w-md" />
        </aside>
      </ToolbarProvider>
    </div>
  );
}

/** One person's view: their board, their pointer, and every thread's pin. */
function PeerBoard({ peer }: { peer: Peer }) {
  const { drawing, author } = peer;
  const { controller } = drawing;
  const [surface, setSurface] = useState<Surface | null>(null);
  const pointer = useValue(drawing, (c) => c.getPointer());

  const pick = (kind: string | null) => {
    controller.setPointer(kind);
    touched(drawing);
  };

  return (
    <Board
      drawing={drawing}
      tools={TOOLS}
      camera
      className="tall"
      onSurface={setSurface}
      overlay={
        <>
          <span className="tag">{author.name}</span>
          <DrawzeeMinimap surface={surface} corner="top-right" inset={MAP_INSET} />
          <DrawzeeViewMenu surface={surface} />
          <DrawzeeThreads surface={surface} inset={MAP_INSET} />
          <DrawzeePictureSources surface={surface} />
        </>
      }
      extra={
        <>
          <CanvasPicker side="top" />
          {POINTERS.map(([kind, icon]) => (
            <IconButton key={kind} icon={icon} tip={`setPointer('${kind}')`} pressed={pointer === kind} onClick={() => pick(kind)} />
          ))}
          <IconButton icon={TOOL_ICONS.pen} tip="setPointer(null)" pressed={pointer === null} onClick={() => pick(null)} />
          <IconButton icon={Maximize} tip="camera.fit()" onClick={() => surface?.camera?.fit()} />
          <IconButton
            icon={ImageDown}
            tip="exportPicture() → .png"
            onClick={() => void exportPicture(controller, { scale: 2 }).then((png) => png && download(png, 'canvas.png'))}
          />
        </>
      }
    />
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
        timer = window.setTimeout(() => setSynced(net.isOnline() && net.pending() === 0 && sameScene(a.controller, b.controller)), 50);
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
