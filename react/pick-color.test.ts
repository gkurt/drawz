import { describe, expect, test } from 'bun:test';
import { hexToHsv } from '#toolbar/index.ts';
import { hueAt, pickColorInZone, scrollPick, stepPresetTone } from './pick-color.ts';

/** Just enough of an element for the zone readers: a box, data attributes and children. */
interface Stub {
  dataset: Record<string, string>;
  getBoundingClientRect: () => Pick<DOMRect, 'left' | 'top' | 'width' | 'height' | 'right' | 'bottom'>;
  getAttribute: (name: string) => string | null;
  querySelectorAll: (selector: string) => Stub[];
}

function stub(box: [number, number, number, number], data: Record<string, string> = {}, children: Stub[] = []): Stub {
  const [left, top, width, height] = box;
  const attrs = new Map(Object.entries(data).map(([k, v]) => [`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v]));
  const below = (name: string): Stub[] =>
    children.flatMap((c) => [...(c.getAttribute(name) === null ? [] : [c]), ...c.querySelectorAll(`[${name}]`)]);
  return {
    dataset: data,
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
    getAttribute: (name) => attrs.get(name) ?? null,
    querySelectorAll: (selector) => below(/^\[([^\]=]+)/.exec(selector)?.[1] ?? ''),
  };
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stub stands in for the DOM, which bun:test has none of.
const element = (s: Stub): HTMLElement => s as unknown as HTMLElement;
const el = (...args: Parameters<typeof stub>): HTMLElement => element(stub(...args));

describe('picking a colour by zone', () => {
  test('the ring reads clockwise from straight up and reports its hue', () => {
    const ring = el([0, 0, 100, 100], { pickZone: 'hue' });
    expect(hueAt(ring, 50, 0)).toBeCloseTo(0);
    expect(hueAt(ring, 100, 50)).toBeCloseTo(90);
    let told = -1;
    const picked = pickColorInZone(ring, 100, 50, '#ff000080', { onHue: (h) => (told = h) });
    expect(told).toBeCloseTo(90);
    expect(hexToHsv(picked ?? '').h).toBeCloseTo(90, 0);
    expect(hexToHsv(picked ?? '').a).toBeCloseTo(0x80 / 255, 2);
  });

  test('the opacity row fades along its width', () => {
    const row = el([0, 0, 200, 10], { pickZone: 'opacity', hue: '0' });
    expect(pickColorInZone(row, 50, 5, '#ff0000')).toBe('#ff000040');
  });

  test('a preset is picked whole, and a kept colour by its digits', () => {
    const presets = el([0, 0, 40, 20], { pickZone: 'presets' }, [
      stub([0, 0, 20, 20], { preset: '#ff0000' }),
      stub([20, 0, 20, 20], { preset: '#00ff00' }),
    ]);
    expect(pickColorInZone(presets, 30, 10, '#123456', { alpha: true })).toBe('#00ff00');
    const kept = el([0, 0, 20, 20], { pickZone: 'kept' }, [stub([0, 0, 20, 20], { kept: '#abcdef80' })]);
    expect(pickColorInZone(kept, 5, 5, null, { alpha: true })).toBe('#abcdef80');
    expect(pickColorInZone(kept, 5, 5, null)).toBe('#abcdef');
  });

  test('a notch over a preset steps its tones at the opacity in force', () => {
    const presets = stub([0, 0, 20, 20], { pickZone: 'presets' }, [stub([0, 0, 20, 20], { preset: '#888888' })]);
    const tones = () => ['#444444', '#888888', '#cccccc'];
    expect(stepPresetTone(element(presets), 5, 5, '#88888880', 1, tones)).toBe('#cccccc80');
    const popover = el([0, 0, 20, 20], {}, [presets]);
    expect(scrollPick(popover, 5, 5, -1, '#888888', { presetTones: tones })).toBe('#444444');
  });

  test('a notch while the ring is held moves saturation, the triangle held opacity', () => {
    const ring = stub([0, 0, 100, 100], { pickZone: 'hue', hue: '0' });
    const popover = el([0, 0, 100, 100], {}, [ring]);
    expect(hexToHsv(scrollPick(popover, 0, 0, -1, '#ff0000', { held: element(ring) }) ?? '').s).toBeCloseTo(0.95, 2);
    const shade = el([0, 0, 100, 100], { pickZone: 'shade' });
    expect(scrollPick(popover, 0, 0, -1, '#ff0000', { held: shade })).toBeNull();
    expect(scrollPick(popover, 0, 0, -1, '#ff0000', { held: shade, alpha: true })).toBe('#ff0000f2');
  });
});
