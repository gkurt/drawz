// Pointers: the engine keeps each one's history and streams it to peers; how a kind looks is
// the app's. Here the page paints two kinds of its own, on the presenter's surface and on
// the audience's, which sees them arrive over the network.
import { plainPointer, type PointerHistory, type PointerStyle, toScreen } from 'drawzee';
import { createDrawing } from 'drawzee/dom';
import { DrawingCanvas } from 'drawzee/react';
import { type PagePointerPainter, setPointerPainter } from 'drawzee/web';
import { useEffect, useState } from 'react';
import { claimKeys, keysOf, Net, touched, useValue } from './shared.ts';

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
const paint: PagePointerPainter = (ctx, p, v) => {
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

const KINDS: [string | null, string][] = [
  ['laser', 'Laser'],
  ['ring', 'Ring'],
  ['dot', 'Plain dot'],
  [null, 'Back to the pen'],
];

export function Pointers() {
  const [{ presenter, audience }] = useState(() => {
    const net = new Net();
    net.setLatency(40);
    const presenter = createDrawing({ ...net.hooksFor('presenter'), pointerStyle });
    const audience = createDrawing({ ...net.hooksFor('audience'), pointerStyle });
    net.join('presenter', presenter.controller);
    net.join('audience', audience.controller);
    presenter.controller.setTool('pen');
    presenter.controller.setStyle({ color: '#ff2d55' });
    presenter.controller.setPointer('laser');
    return { presenter, audience };
  });
  const kind = useValue(presenter, (c) => c.getPointer());

  // The painter is the page's, for every surface on it, so it goes when this demo does.
  useEffect(() => {
    setPointerPainter(paint);
    return () => setPointerPainter(null);
  }, []);

  return (
    <div className="pointers">
      <div className="bar">
        <div className="tools">
          <div className="group">
            {KINDS.map(([k, name]) => (
              <button
                key={name}
                type="button"
                className="tool"
                aria-pressed={kind === k}
                onClick={() => {
                  presenter.controller.setPointer(k);
                  touched(presenter);
                }}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="peers">
        <div className="peer">
          <div className="peer-head">
            <strong>Presenter</strong>
          </div>
          <div className="stage paper slide">
            <Slide />
            <DrawingCanvas drawing={presenter} keys={keysOf(presenter)} pointer={{ down: claimKeys(presenter) }} />
          </div>
        </div>
        <div className="peer">
          <div className="peer-head">
            <strong>Audience</strong>
            <span className="hint">sees the same pointer, streamed</span>
          </div>
          <div className="stage paper slide">
            <Slide />
            <DrawingCanvas drawing={audience} interactive={false} keys={false} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Slide() {
  return (
    <div className="slide-body">
      <h4>Three things for Q4</h4>
      <ol>
        <li>Faster checkout</li>
        <li>Fewer support tickets</li>
        <li>One design system</li>
      </ol>
    </div>
  );
}
