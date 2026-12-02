// Two peers over a pretend network: committed ops reliable and merged last-writer-wins, live
// strokes, drags and pointers best effort, ops held across a disconnect.
import { createDrawing, type Drawing } from 'drawzee/dom';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { Board } from './controls.tsx';
import { Net, sameScene } from './shared.ts';

const TOOLS: ToolGroups = [['select', 'pen', 'arrow', 'rect', 'text', 'eraser']];

interface Peer {
  name: string;
  drawing: Drawing;
}

export function Collab() {
  const [{ net, peers }] = useState(() => {
    const net = new Net();
    const peer = (name: string, color: string): Peer => {
      const drawing = createDrawing({ ...net.hooksFor(name), selectionBar: true });
      net.join(name, drawing.controller);
      drawing.controller.setStyle({ color });
      drawing.controller.setTool('pen');
      return { name, drawing };
    };
    const peers: [Peer, Peer] = [peer('ada', '#C8102E'), peer('lin', '#2E7DEE')];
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
          <Board key={p.name} drawing={p.drawing} tools={TOOLS} className="paper tall" overlay={<span className="tag">{p.name}</span>} />
        ))}
      </div>
    </div>
  );
}

/** Whether the two peers agree. */
function useSynced(a: Drawing, b: Drawing, net: Net): boolean {
  const [synced, setSynced] = useState(true);
  // Debounced: a whole-scene comparison per pointer move would stall the page.
  useEffect(() => {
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
  }, [a, b, net]);
  return synced;
}
