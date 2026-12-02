import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { ImageGeometry } from '#src/model/shapes.ts';
import { DECODED_BUDGET_BYTES, DISPLAY_MAX_EDGE, ImageCache, type PictureDecoder } from './images.ts';

function installImageStub(): {
  settle: (ok?: boolean) => Promise<void>;
  restore: () => void;
} {
  const made: {
    src: string;
    complete: boolean;
    naturalWidth: number;
    onload: (() => void) | null;
    onerror: (() => void) | null;
  }[] = [];
  const was = (globalThis as { Image?: unknown }).Image;
  (globalThis as { Image?: unknown }).Image = class {
    complete = false;
    naturalWidth = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    #src = '';
    get src(): string {
      return this.#src;
    }
    set src(url: string) {
      this.#src = url;
      made.push(this);
    }
  };
  return {
    // The cache settles a decode through a promise, so the picture is in hand a microtask
    // after `onload`. A picture with a blob is tried as a bounded `createImageBitmap` first,
    // and only reaches `Image` once that has failed — several turns later — so the wait is
    // for one to be built rather than a fixed number of turns.
    settle: async (ok = true) => {
      for (let turn = 0; turn < 20; turn += 1) {
        const batch = made.splice(0);
        for (const img of batch) {
          img.complete = true;
          img.naturalWidth = ok ? 10 : 0;
          if (ok) img.onload?.();
          else img.onerror?.();
        }
        await new Promise((done) => setTimeout(done, 0));
        // A turn that built nothing new is a turn with nothing still on its way.
        if (batch.length > 0 && made.length === 0) return;
      }
    },
    restore: () => {
      (globalThis as { Image?: unknown }).Image = was;
    },
  };
}

/** Which source is on the shape this frame. */
function srcOf(picture: CanvasImageSource | null): string | undefined {
  return (picture as { src?: string } | null)?.src;
}

const PICTURE: ImageGeometry = {
  w: 40,
  h: 30,
  src: 'data:image/jpeg;base64,cHJldmlldw==',
  blob: { hash: 'a'.repeat(64), w: 4000, h: 3000, type: 'image/jpeg' },
};

describe('an image shape whose picture travelled as a blob', () => {
  it('paints the preview, then the picture once its pixels are here, then the preview again', async () => {
    const images = installImageStub();
    try {
      let held: string | null = null;
      const cache = new ImageCache(
        () => {},
        () => held,
      );

      // Nothing has decoded yet: nothing painted, preview asked for.
      assert.equal(cache.image(PICTURE), null);
      await images.settle();
      assert.equal(srcOf(cache.image(PICTURE)), PICTURE.src);

      // The blob lands; the preview holds the frame until its pixels decode.
      held = 'asset://picture';
      assert.equal(srcOf(cache.image(PICTURE)), PICTURE.src);
      await images.settle();
      assert.equal(srcOf(cache.image(PICTURE)), 'asset://picture');

      // Released: back to the preview, never to nothing.
      held = null;
      assert.equal(srcOf(cache.image(PICTURE)), PICTURE.src);
    } finally {
      images.restore();
    }
  });

  it("keeps the preview when the picture's own file will not decode", async () => {
    const images = installImageStub();
    try {
      const cache = new ImageCache(
        () => {},
        () => 'asset://gone',
      );
      assert.equal(cache.image(PICTURE), null);
      await images.settle(false);
      // Both failed; neither is handed back as a picture with no pixels.
      assert.equal(cache.image(PICTURE), null);
      assert.equal(cache.busy, false);
    } finally {
      images.restore();
    }
  });

  it('paints its own src, and asks for no blob, when it never named one', async () => {
    const images = installImageStub();
    try {
      let asked = 0;
      const cache = new ImageCache(
        () => {},
        () => {
          asked += 1;
          return 'asset://never';
        },
      );
      const plain: ImageGeometry = { w: 10, h: 10, src: 'data:image/png;base64,cA==' };
      assert.equal(cache.image(plain), null);
      await images.settle();
      assert.equal(srcOf(cache.image(plain)), plain.src);
      assert.equal(asked, 0);
    } finally {
      images.restore();
    }
  });

  /** A scrub asks for the same picture every frame; it must not decode every frame. */
  it('decodes one source once, however often it is asked for', async () => {
    const images = installImageStub();
    try {
      let decodes = 0;
      const cache = new ImageCache(
        () => {},
        () => null,
        (src) => {
          decodes += 1;
          return Promise.resolve({ src } as unknown as CanvasImageSource);
        },
      );
      for (let i = 0; i < 10; i += 1) cache.image(PICTURE);
      await new Promise((done) => setTimeout(done, 0));
      cache.image(PICTURE);
      assert.equal(decodes, 1);
    } finally {
      images.restore();
    }
  });
});

/**
 * Outside a browser there is no `Image`; reaching for one threw out of the whole frame. The
 * decoder is the runtime's to supply.
 */
describe('a surface that is not a browser', () => {
  it('decodes through the decoder it was given, never through a global', async () => {
    const was = (globalThis as { Image?: unknown }).Image;
    delete (globalThis as { Image?: unknown }).Image;
    try {
      const cache = new ImageCache(
        () => {},
        () => null,
        (src) => Promise.resolve({ src } as unknown as CanvasImageSource),
      );
      assert.equal(cache.image(PICTURE), null);
      await new Promise((done) => setTimeout(done, 0));
      assert.equal(srcOf(cache.image(PICTURE)), PICTURE.src);
    } finally {
      (globalThis as { Image?: unknown }).Image = was;
    }
  });

  it('treats a decoder that throws as a source that will not decode', async () => {
    const was = (globalThis as { Image?: unknown }).Image;
    delete (globalThis as { Image?: unknown }).Image;
    try {
      const cache = new ImageCache(
        () => {},
        () => null,
        () => {
          throw new ReferenceError('Image is not defined');
        },
      );
      assert.equal(cache.image(PICTURE), null);
      await new Promise((done) => setTimeout(done, 0));
      // Missing one picture, not missing.
      assert.equal(cache.image(PICTURE), null);
      assert.equal(cache.busy, false);
    } finally {
      (globalThis as { Image?: unknown }).Image = was;
    }
  });
});

/**
 * A decoder that answers a picture of the size it was asked for, and remembers every ask.
 * `naturals` gives each source its own size for the asks that name none.
 */
function sizedDecoder(naturals: Record<string, [number, number]>, fallback: [number, number]) {
  const asks: (string | null)[] = [];
  const decode: PictureDecoder = (src, target) => {
    asks.push(target ? `${target.w}x${target.h}` : null);
    const [w, h] = naturals[src] ?? fallback;
    return Promise.resolve({
      src,
      width: target?.w ?? w,
      height: target?.h ?? h,
    } as unknown as CanvasImageSource);
  };
  return { asks, decode };
}

const tick = () => new Promise((done) => setTimeout(done, 0));

/** A phone photograph: far more pixels than any drawing paints it with. */
const PHOTO: ImageGeometry = {
  w: 450,
  h: 338,
  src: 'data:image/jpeg;base64,cHJldmlldw==',
  blob: { hash: 'b'.repeat(64), w: 4160, h: 3120, type: 'image/jpeg' },
};

/**
 * A drawing of camera photographs used to hold every one of them decoded at full resolution
 * for as long as it was open — about 50 MiB each — and the tab died a few pictures in.
 */
describe('what a picture costs while it is on screen', () => {
  it('decodes a photograph at the size it is painted, not the size it was taken', async () => {
    const { asks, decode } = sizedDecoder({}, [4160, 3120]);
    const cache = new ImageCache(
      () => {},
      () => 'asset://photo',
      decode,
    );
    assert.equal(cache.image(PHOTO), null);
    await tick();
    const shown = cache.image(PHOTO) as unknown as { width: number; height: number };
    assert.deepEqual([shown.width, shown.height], [DISPLAY_MAX_EDGE, 1200]);
    assert.equal(asks.at(0), `${DISPLAY_MAX_EDGE}x1200`, 'the blob is asked for at painting size');
  });

  it('decodes a picture already smaller than the painting size whole, once, for paint and bake both', async () => {
    const small: ImageGeometry = { ...PHOTO, blob: { hash: 'c'.repeat(64), w: 800, h: 600, type: 'image/png' } };
    const { asks, decode } = sizedDecoder({}, [800, 600]);
    const cache = new ImageCache(
      () => {},
      () => 'asset://small',
      decode,
    );
    assert.equal(cache.image(small), null);
    await tick();
    const shown = cache.image(small);
    assert.equal(asks.at(0), null, 'asked for whole: there is nothing to save by shrinking it');
    const asked = asks.length;
    assert.equal(cache.full(small), shown, 'the same pixels serve the eraser');
    assert.equal(asks.length, asked, 'which cost no second decode');
  });

  it('hands the full picture to the eraser and keeps none of it', async () => {
    const { asks, decode } = sizedDecoder({}, [4160, 3120]);
    const cache = new ImageCache(
      () => {},
      () => 'asset://photo',
      decode,
    );
    assert.equal(cache.full(PHOTO), null);
    await tick();
    const full = cache.full(PHOTO) as unknown as { width: number; height: number };
    assert.deepEqual([full.width, full.height], [4160, 3120], 'the bake keeps every pixel');
    assert.equal(cache.full(PHOTO), null, 'handed over, not held');
    assert.ok(
      asks.every((ask) => ask === null),
      'and every ask was for whole pixels: the painting copy was never disturbed',
    );
  });
});

describe('a drawing with more pictures in it than memory', () => {
  /** Three pictures, each too big to sit beside another. */
  function plain(src: string): ImageGeometry {
    return { w: 10, h: 10, src };
  }
  const HUGE: [number, number] = [4200, 4200];

  it('drops the least recently painted, and never a canvas it was lent', async () => {
    assert.ok(HUGE[0] * HUGE[1] * 4 > DECODED_BUDGET_BYTES, 'one of these spends the budget');
    let decodes = 0;
    const cache = new ImageCache(
      () => {},
      () => null,
      (src) => {
        decodes += 1;
        return Promise.resolve({ src, width: HUGE[0], height: HUGE[1] } as unknown as CanvasImageSource);
      },
    );
    const lent = { src: 'lent', width: 8, height: 8 } as unknown as CanvasImageSource;
    cache.hold('lent', lent);

    cache.image(plain('a'));
    await tick();
    assert.ok(cache.image(plain('a')), 'the first is painted');
    cache.image(plain('b'));
    await tick();
    assert.ok(cache.image(plain('b')), 'so is the second');
    assert.equal(cache.held, HUGE[0] * HUGE[1] * 4, 'and only one of them is still decoded');

    assert.equal(cache.image(plain('a')), null, 'the first went to make room');
    await tick();
    assert.equal(decodes, 3, 'and decodes again when it is painted again');
    assert.equal(cache.image(plain('lent')), lent, 'what the eraser lent is never dropped');
  });
});
