// The chrome's words and abilities: an app sets them once at its root, a toolbar inside takes
// what it does not set itself, and a part with no provider round it gets the page's defaults.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { renderToString } from 'react-dom/server';
import { Controller } from '#src/index.ts';
import { CHROME_WORDS } from '#toolbar/index.ts';
import type { KeptColors, SampleColor } from './host.ts';
import { ChromeProvider, ToolbarProvider, useChromeWords, useKeptColors, useLayerProps, useSampleColor } from './toolbar.tsx';

const sample: SampleColor = () => Promise.resolve('#123456');
/** The kept colours a provider hands down, recording what is kept into it. A server render
 *  reads a store's server snapshot, so the test keeps a colour and looks at the write. */
let written: readonly string[] = [];
const kept: KeptColors = {
  read: () => [],
  write: (list) => {
    written = list;
  },
  subscribe: () => () => {},
};

function drawing() {
  const controller = new Controller({ author: 'a', emitOps: () => {}, onChange: () => {} });
  return { controller, subscribe: () => () => {} };
}

/** Keeps one colour, once, to see which store it lands in. */
function keepNow(colors: { keep: (c: string) => void }): boolean {
  written = [];
  colors.keep('#abcdef');
  return written.includes('#abcdef');
}

/** What a part reads, written out as the page would render it. */
function Reads() {
  const words = useChromeWords();
  return (
    <pre
      data-zoom-in={words.zoomIn}
      data-sample={String(useSampleColor() === sample)}
      data-kept={String(keepNow(useKeptColors()))}
      data-layer={Object.keys(useLayerProps()).join(' ')}
    />
  );
}

function read(tree: React.ReactNode): { zoomIn: string; sample: boolean; kept: boolean; layer: string[] } {
  const html = renderToString(tree);
  const attr = (name: string) => new RegExp(`data-${name}="([^"]*)"`).exec(html)?.[1] ?? '';
  return { zoomIn: attr('zoom-in'), sample: attr('sample') === 'true', kept: attr('kept') === 'true', layer: attr('layer').split(' ') };
}

describe('ChromeProvider', () => {
  it('gives a part with no drawing the root’s words and abilities', () => {
    const got = read(
      <ChromeProvider words={{ zoomIn: 'Closer' }} sampleColor={sample} keptColors={kept} layer={{ 'data-app': '' }}>
        <Reads />
      </ChromeProvider>,
    );
    assert.equal(got.zoomIn, 'Closer');
    assert.equal(got.sample, true);
    assert.equal(got.kept, true);
    assert.ok(got.layer.includes('data-app'));
  });

  it('lets a toolbar inside take what it does not set itself', () => {
    const got = read(
      <ChromeProvider words={{ zoomIn: 'Closer' }} sampleColor={sample} keptColors={kept}>
        <ToolbarProvider drawing={drawing()} labels={{ words: { zoomOut: 'Further' } }}>
          <Reads />
        </ToolbarProvider>
      </ChromeProvider>,
    );
    assert.equal(got.zoomIn, 'Closer');
    assert.equal(got.sample, true);
    assert.equal(got.kept, true);
  });

  it('answers the defaults with no provider at all', () => {
    const got = read(<Reads />);
    assert.equal(got.zoomIn, CHROME_WORDS.zoomIn);
  });
});
