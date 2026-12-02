/**
 * Where the engine gets the few canvases it makes itself: the context it measures text with,
 * the Eraser's copy of a picture, a shrunk picture, the grid's mask. A page's document makes
 * them unless a runtime without one says how ({@link setCanvasFactory}); with neither, those
 * features stand down and everything else runs.
 */

/** What the engine asks of a canvas it made. A page's canvas is one. */
export interface ScratchCanvas {
  width: number;
  height: number;
  getContext(id: '2d'): CanvasRenderingContext2D | null;
  toDataURL(type?: string): string;
}

export type CanvasFactory = (width: number, height: number) => ScratchCanvas | null;

function inDocument(width: number, height: number): ScratchCanvas | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

let factory: CanvasFactory = inDocument;

/** Make the engine's canvases with `make` from now on: a runtime fact, set once at start. */
export function setCanvasFactory(make: CanvasFactory): void {
  factory = make;
}

/** A canvas of this size, or null where the runtime has none. */
export function scratchCanvas(width: number, height: number): ScratchCanvas | null {
  return factory(width, height);
}

/** A canvas the engine made, handed to `drawImage`. */
export function asImageSource(canvas: ScratchCanvas): CanvasImageSource {
  return canvas as unknown as CanvasImageSource;
}
