import type { CursorIntent } from '#src/index.ts';

/** The browser's own cursor for each intent: a page with a cursor kit of its own passes
 *  `SurfaceOptions.cursor` instead. */
export function defaultCursor(intent: CursorIntent): string {
  switch (intent.kind) {
    case 'arrow':
      return 'default';
    case 'hand':
      return intent.held ? 'grabbing' : 'grab';
    case 'place':
    case 'brush':
      return 'crosshair';
    case 'erase':
      return 'cell';
    case 'text':
      return 'text';
    case 'resize':
      return resizeCursor(intent.angle);
    case 'rotate':
      return 'grab';
    case 'move':
      return 'move';
    case 'press':
      return 'pointer';
  }
}

/** The double arrow nearest the way a grip pulls, of the four the browser has. */
function resizeCursor(angle: number): string {
  const eighth = Math.round((angle / Math.PI) * 4);
  const turn = ((eighth % 4) + 4) % 4;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][turn]!;
}
