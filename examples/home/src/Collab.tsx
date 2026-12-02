// Two peers on one drawing over a pretend network: ops merge last-writer-wins, strokes and
// drags stream live, and a disconnect holds committed ops until the link is back.
import type { ToolId } from 'drawzee';
import { createDrawing, type Drawing } from 'drawzee/dom';
import { DrawingCanvas } from 'drawzee/react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { History, Tools } from './controls.tsx';
import { claimKeys, keysOf, Net, sameScene } from './shared.ts';

const TOOLS: [string, ToolId[]][] = [['', ['select', 'pen', 'arrow', 'rect', 'text', 'eraser']]];

interface Peer {
  name: string;
  color: string;
  drawing: Drawing;
}

export function Collab() {
  const [{ net, peers }] = useState(() => {
    const net = new Net();
    const peers: [Peer, Peer] = [
      { name: 'Ada', color: '#C8102E', drawing: createDrawing(net.hooksFor('ada')) },
      { name: 'Lin', color: '#2E7DEE', drawing: createDrawing(net.hooksFor('lin')) },
    ];
    for (const [i, p] of peers.entries()) {
      net.join(i === 0 ? 'ada' : 'lin', p.drawing.controller);
      p.drawing.controller.setStyle({ color: p.color });
      p.drawing.controller.setTool('pen');
    }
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
    <div className="collab">
      <div className="bar">
        <label className="switch">
          <input type="checkbox" checked={online} onChange={(e) => net.setOnline(e.target.checked)} />
          {online ? 'Connected' : 'Offline'}
        </label>
        <label className="size">
          Latency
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
          <output>{latency} ms</output>
        </label>
        <span className="status" data-ok={synced}>
          {status(synced, online, pending)}
        </span>
      </div>
      <div className="peers">
        {peers.map((p) => (
          <div className="peer" key={p.name}>
            <div className="peer-head">
              <span className="dot" style={{ background: p.color }} />
              <strong>{p.name}</strong>
              <Tools drawing={p.drawing} groups={TOOLS} />
              <History drawing={p.drawing} clear={false} />
            </div>
            <div className="stage paper">
              <DrawingCanvas drawing={p.drawing} keys={keysOf(p.drawing)} pointer={{ down: claimKeys(p.drawing) }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function status(synced: boolean, online: boolean, pending: number): string {
  if (synced) return 'Both peers hold the same drawing';
  const batches = `${pending} batch${pending === 1 ? '' : 'es'}`;
  if (!online) return pending > 0 ? `${batches} held until the link is back` : 'Offline';
  return pending > 0 ? `${batches} on the way` : 'Converging…';
}

/** Whether the two peers agree, checked whenever either changes or the network settles. */
function useSynced(a: Drawing, b: Drawing, net: Net): boolean {
  const [synced, setSynced] = useState(true);
  // Comparing whole scenes is too dear for every render, so it runs a beat after the peers settle.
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
