import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { browserCursor, cursorKit, toolCursor } from './cursor.ts';

/** The SVG a drawn cursor carries, decoded. */
function svgOf(css: string): string {
  const m = /url\("data:image\/svg\+xml,([^"]+)"\)/.exec(css);
  return m?.[1] ? decodeURIComponent(m[1]) : '';
}

describe('tool cursors', () => {
  it('draw a placing tool with its glyph, and fall back to the browser cursor', () => {
    const css = toolCursor({ kind: 'place', tool: 'rect' });
    assert.ok(css.endsWith(', crosshair'));
    assert.ok(svgOf(css).includes('<rect width="18"'));
    assert.ok(!svgOf(cursorKit({})({ kind: 'place', tool: 'rect' })).includes('scale('));
  });

  it('draw a brush as its tip, in its ink, and a tip too small to read as a crosshair with a dot', () => {
    const tip = svgOf(toolCursor({ kind: 'brush', diameter: 20, color: '#2e7dee', marker: false }));
    assert.ok(tip.includes('r="10"'));
    assert.ok(tip.includes('fill="#2e7dee"'));
    assert.ok(svgOf(toolCursor({ kind: 'brush', diameter: 3, color: '#2e7dee', marker: false })).includes('r="2.5" fill="#2e7dee"'));
  });

  it('uses a centred ink dot on the highlighter beam only over writing', () => {
    const marker = { kind: 'brush', diameter: 18, color: '#12ab3480', marker: true } as const;
    const css = toolCursor({ ...marker, overText: true });
    assert.ok(css.endsWith('12 12, text'));
    assert.ok(svgOf(css).includes('fill="#12ab34"'));
    assert.ok(toolCursor(marker).endsWith(', crosshair'));
    assert.equal(browserCursor({ ...marker, overText: true }), 'text');
    assert.ok(toolCursor({ ...marker, marker: false, overText: true }).endsWith(', crosshair'));
  });

  it('take an app’s own glyphs, solid ones too', () => {
    const kit = cursorKit({ rect: { body: '<path d="M0 0h10v10z"/>', box: 10, filled: true } });
    assert.ok(svgOf(kit({ kind: 'place', tool: 'rect' })).includes('<path d="M0 0h10v10z"/>'));
    assert.equal(kit({ kind: 'rotate', angle: 0 }), 'grab');
  });

  it('leave the rest to the browser', () => {
    assert.equal(toolCursor({ kind: 'text' }), 'text');
    assert.equal(toolCursor({ kind: 'resize', angle: Math.PI }), browserCursor({ kind: 'resize', angle: 0 }));
  });
});

describe('browserCursor', () => {
  it("a grip's pull picks the nearest of the four double arrows, either way round", () => {
    const at = (angle: number) => browserCursor({ kind: 'resize', angle });
    assert.equal(at(0), 'ew-resize');
    assert.equal(at(Math.PI), 'ew-resize');
    assert.equal(at(Math.PI / 4), 'nwse-resize');
    assert.equal(at(Math.PI / 2), 'ns-resize');
    assert.equal(at(-Math.PI / 2), 'ns-resize');
    assert.equal(at((3 * Math.PI) / 4), 'nesw-resize');
    assert.equal(at(-Math.PI / 4), 'nesw-resize');
    assert.equal(at(0.3), 'ew-resize');
  });

  it('a held hand grabs', () => {
    assert.equal(browserCursor({ kind: 'hand', held: false }), 'grab');
    assert.equal(browserCursor({ kind: 'hand', held: true }), 'grabbing');
  });
});
