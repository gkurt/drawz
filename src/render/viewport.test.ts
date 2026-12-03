import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { multiply, scaleTranslate } from '#src/model/matrix.ts';
import { LOGICAL_WIDTH } from '#src/model/shapes.ts';
import { toLogical, toScreen, type Viewport, viewportForRect, viewportForSource, viewportScale, WINDOW_CANVAS_WIDTH } from './viewport.ts';

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** `contain`-fit rect of `media` centered in `container`, a remote view's letterbox math. The
 *  fit scale is unbounded: a source smaller than the container scales up. */
function letterbox(container: { w: number; h: number }, media: { w: number; h: number }): { left: number; top: number; width: number } {
  const s = Math.min(container.w / media.w, container.h / media.h);
  const width = media.w * s;
  return { left: (container.w - width) / 2, top: (container.h - media.h * s) / 2, width };
}

describe('viewportForRect / display sources', () => {
  it('fits the logical width across the rect (a scale+translate matrix)', () => {
    const v = viewportForRect({ left: 10, top: 20, width: 2000 });
    assert.deepEqual(v, [2000 / LOGICAL_WIDTH, 0, 0, 2000 / LOGICAL_WIDTH, 10, 20]);
    assert.equal(viewportScale(v), 2000 / LOGICAL_WIDTH);
  });

  it('viewportForSource(display) equals the width-fit rect', () => {
    const a = viewportForSource({ kind: 'display', left: 5, top: 7, viewWidth: 1600 });
    const b = viewportForRect({ left: 5, top: 7, width: 1600 });
    assert.deepEqual(a, b);
  });
});

describe('viewportForSource / window sources', () => {
  it('scales the fixed sheet by viewWidth / contentWidth', () => {
    // 1600 points shown in 800 view px: 0.5×.
    const v = viewportForSource({ kind: 'window', left: 3, top: 4, viewWidth: 800, contentWidth: 1600 });
    assert.ok(near(viewportScale(v), (WINDOW_CANVAS_WIDTH / LOGICAL_WIDTH) * 0.5));
    assert.deepEqual([v[4], v[5]], [3, 4]);
  });

  it('falls back to viewWidth when contentWidth is missing (WCW/LW)', () => {
    const v = viewportForSource({ kind: 'window', left: 0, top: 0, viewWidth: 640 });
    assert.ok(near(viewportScale(v), WINDOW_CANVAS_WIDTH / LOGICAL_WIDTH));
  });

  it('honours a logical width the drawing declared, for either kind', () => {
    const display = viewportForSource({ kind: 'display', left: 0, top: 0, viewWidth: 1000, logicalWidth: 500 });
    assert.ok(near(viewportScale(display), 2));
    const window = viewportForSource({ kind: 'window', left: 0, top: 0, viewWidth: 800, contentWidth: 1600, logicalWidth: 640 });
    assert.ok(near(viewportScale(window), (WINDOW_CANVAS_WIDTH / 640) * 0.5));
    const unset = viewportForSource({ kind: 'display', left: 0, top: 0, viewWidth: 1000, logicalWidth: 0 });
    assert.ok(near(viewportScale(unset), 1000 / LOGICAL_WIDTH));
  });
});

describe('toScreen / toLogical', () => {
  it('round-trips through the matrix inverse', () => {
    const v = viewportForSource({ kind: 'window', left: 40, top: 12, viewWidth: 900, contentWidth: 1500 });
    const screen = toScreen(v, 321, 654);
    const back = toLogical(v, screen.x, screen.y);
    assert.ok(near(back.x, 321) && near(back.y, 654));
  });
});

describe('pan/zoom composition (remote view)', () => {
  // The formula a remote view would otherwise work out by hand:
  //   effScale = layout.scale·s;  effT = layout.t·s + C·(1−s) + t
  it('multiply(view, layout) matches the effScale/effT formula', () => {
    const layout = viewportForRect({ left: 30, top: 18, width: 1200 });
    const s = 2.5;
    const [cx, cy] = [400, 300];
    const t = { tx: 55, ty: -22 };
    const view = scaleTranslate(s, cx * (1 - s) + t.tx, cy * (1 - s) + t.ty);
    const composed = multiply(view, layout);
    assert.ok(near(composed[0], viewportScale(layout) * s));
    assert.ok(near(composed[4], layout[4] * s + cx * (1 - s) + t.tx));
    assert.ok(near(composed[5], layout[5] * s + cy * (1 - s) + t.ty));
  });
});

/** Map a logical point through a view and back to the source's content points. All views
 *  must agree on this point for the same logical input. */
function contentPointOf(
  v: Viewport,
  logical: { x: number; y: number },
  rect: { left: number; top: number; width: number },
  contentWidthPts: number,
): { x: number; y: number } {
  const p = toScreen(v, logical.x, logical.y);
  const perPt = rect.width / contentWidthPts;
  return { x: (p.x - rect.left) / perPt, y: (p.y - rect.top) / perPt };
}

describe('cross-view consistency (window sources)', () => {
  // A 1600×1000 pt window on a 2× display, streamed downscaled to 0.66×: the mapping must be
  // downscale-invariant.
  const dpr = 2;

  function views(wpts: number, hpts: number, streamScale = 0.66, surface = { w: 1024, h: 768 }) {
    // `host`, a surface laid over the window: covers it 1:1 in points.
    const host = viewportForSource({ kind: 'window', left: 0, top: 0, viewWidth: wpts, contentWidth: wpts });
    const hostRect = { left: 0, top: 0, width: wpts };
    // `capture`, a still of the window: the clean frame is native device px.
    const frameW = wpts * dpr;
    const capture = viewportForSource({ kind: 'window', left: 0, top: 0, viewWidth: frameW, contentWidth: wpts });
    const captureRect = { left: 0, top: 0, width: frameW };
    // `client`, a remote view: letterbox the downscaled video into a container.
    const streamed = { w: wpts * dpr * streamScale, h: hpts * dpr * streamScale };
    const rect = letterbox(surface, streamed);
    const client = viewportForSource({
      kind: 'window',
      left: rect.left,
      top: rect.top,
      viewWidth: rect.width,
      contentWidth: wpts,
    });
    return { host, hostRect, capture, captureRect, client, clientRect: rect };
  }

  it('maps one logical point to the same content point in every view', () => {
    const Wpts = 1600;
    const { host, hostRect, capture, captureRect, client, clientRect } = views(Wpts, 1000);
    for (const L of [
      { x: 250, y: 400 },
      { x: 0, y: 0 },
      { x: 800, y: 620 },
    ]) {
      const h = contentPointOf(host, L, hostRect, Wpts);
      const c = contentPointOf(capture, L, captureRect, Wpts);
      const cl = contentPointOf(client, L, clientRect, Wpts);
      assert.ok(near(c.x, h.x) && near(c.y, h.y), `capture vs host: ${JSON.stringify({ c, h })}`);
      assert.ok(near(cl.x, h.x) && near(cl.y, h.y), `client vs host: ${JSON.stringify({ cl, h })}`);
    }
  });

  it('agrees for a window far smaller than the remote surface (the picture scales UP)', () => {
    // A small window on a roomy tablet: the letterbox fit is > 1, so the remote view is an
    // upscale of the stream, and it must still land on the overlaid surface's content point.
    const Wpts = 300;
    const { host, hostRect, capture, captureRect, client, clientRect } = views(Wpts, 200);
    assert.ok(clientRect.width / (Wpts * dpr * 0.66) > 1, 'expected the stream to scale up');
    for (const L of [
      { x: 0, y: 0 },
      { x: 120, y: 90 },
      { x: 640, y: 400 },
    ]) {
      const h = contentPointOf(host, L, hostRect, Wpts);
      const c = contentPointOf(capture, L, captureRect, Wpts);
      const cl = contentPointOf(client, L, clientRect, Wpts);
      assert.ok(near(c.x, h.x) && near(c.y, h.y), `capture vs host: ${JSON.stringify({ c, h })}`);
      assert.ok(near(cl.x, h.x) && near(cl.y, h.y), `client vs host: ${JSON.stringify({ cl, h })}`);
    }
  });

  it('agrees at every stream tier and surface size, up- or downscaled', () => {
    const Wpts = 300;
    const L = { x: 210, y: 175 };
    for (const streamScale of [0.25, 0.5, 1, 2]) {
      for (const surface of [
        { w: 1024, h: 768 },
        { w: 2000, h: 848 },
        { w: 320, h: 240 },
      ]) {
        const v = views(Wpts, 200, streamScale, surface);
        const h = contentPointOf(v.host, L, v.hostRect, Wpts);
        const cl = contentPointOf(v.client, L, v.clientRect, Wpts);
        assert.ok(
          near(cl.x, h.x, 1e-9) && near(cl.y, h.y, 1e-9),
          `stream ${streamScale}× on ${surface.w}×${surface.h}: ${JSON.stringify({ cl, h })}`,
        );
      }
    }
  });

  it('keeps ink glued to the same content point when the window resizes', () => {
    // Draw, then resize: the sheet is anchored to content points, so a fixed logical point
    // must map to the same content point before and after.
    const Wpts = 1600;
    const L = { x: 300, y: 500 };
    const before = views(Wpts, 1000);
    const after = views(Wpts + 700, 1300); // window grown (content reflows)
    const cBefore = contentPointOf(before.client, L, before.clientRect, Wpts);
    const cAfter = contentPointOf(after.client, L, after.clientRect, Wpts + 700);
    assert.ok(near(cAfter.x, cBefore.x) && near(cAfter.y, cBefore.y));
    // And the remote view still agrees with the still after the resize.
    const capAfter = contentPointOf(after.capture, L, after.captureRect, Wpts + 700);
    assert.ok(near(capAfter.x, cAfter.x));
  });
});
