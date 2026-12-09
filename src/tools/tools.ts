/**
 * Tools translate pointer gestures into shapes. A tool is an id plus, for the drawing
 * tools, how it seeds a new shape's type and style from the palette. `select` is declared
 * so the palette and controller account for it; its gesture handling is future work.
 */
import { BARE_MARKERS, BRUSH_INK, highlightOf, mosaicOf, type ShapeType, SPOTLIGHT_DIM, type Style } from '#src/model/shapes.ts';

export type ToolId =
  // The "nothing" tool, the default: the surface is idle (and, over other apps, lets clicks through).
  | 'none'
  | 'pen'
  // The pen with the width following the hand: pressure, or speed where there is none.
  | 'brush'
  | 'highlighter'
  // A line is an arrow with nothing on its ends, so both tools make one `arrow` shape and differ only in markers (see `styleFor`).
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'image'
  | 'counter'
  // Drag a rectangle that pixelates what is behind it. Its appearance is not its own: it
  // needs the surface's backdrop pixels (`render/mosaic.ts`), and shows a neutral block where it can't get them.
  | 'mosaic'
  // Takes ink away where it passes: a stroke is split, an outline is cut, a word loses letters.
  | 'eraser'
  // Takes away whatever it touches, whole.
  | 'deleter'
  // Drag out a straightedge marked in a unit of its own. It is not ink: it belongs to the
  // one device that placed it and joins no document ({@link isTransientType}).
  | 'ruler'
  // A box the rest of the picture is dimmed round.
  | 'spotlight'
  // Text in a speech bubble with a tail: a `text` shape wearing the bubble.
  | 'callout'
  // A lens showing a detail enlarged: dragged from the detail to where the lens goes.
  | 'magnifier'
  // A tick, cross, warning or question, put down with a tap.
  | 'stamp'
  // A comment thread pinned where it is pressed. Places no ink: the surface opens a composer
  // ({@link ControllerHooks.placeComment}) and the thread is a record of its own (`model/threads.ts`).
  | 'comment'
  | 'select';

/** All tool ids, in declaration order: the runtime companion to `ToolId`, for values that cross a stringly-typed boundary. */
export const TOOL_IDS = [
  'none',
  'pen',
  'brush',
  'highlighter',
  'line',
  'arrow',
  'rect',
  'ellipse',
  'text',
  'image',
  'counter',
  'mosaic',
  'eraser',
  'deleter',
  'ruler',
  'spotlight',
  'callout',
  'magnifier',
  'stamp',
  'comment',
  'select',
] as const satisfies readonly ToolId[];

export function isToolId(v: unknown): v is ToolId {
  return typeof v === 'string' && (TOOL_IDS as readonly string[]).includes(v);
}

/** Whether the tool commits a shape by dragging a start-to-end box or segment. */
export function isDragShape(tool: ToolId): boolean {
  return (
    tool === 'line' ||
    tool === 'arrow' ||
    tool === 'rect' ||
    tool === 'ellipse' ||
    tool === 'mosaic' ||
    tool === 'ruler' ||
    tool === 'spotlight' ||
    tool === 'magnifier'
  );
}

export function isFreehand(tool: ToolId): boolean {
  return tool === 'pen' || tool === 'brush' || tool === 'highlighter';
}

/** The freehand tool whose strokes are writing: letters that run together into a word and
 *  a stroke that continues the run before it. The Highlighter's are marks over words, not
 *  words, so a marker stroke stands alone ({@link Style.marker}). */
export function writes(tool: ToolId): boolean {
  return tool === 'pen';
}

/** The two tools that take ink away under a drag: the Eraser in part, the Deleter whole. */
export function erases(tool: ToolId): boolean {
  return tool === 'eraser' || tool === 'deleter';
}

/**
 * Whether a selection's frame takes a press with this tool in hand. A placed shape is
 * selected the moment it lands, so its handles are live under the tool that placed it, and
 * they carry over to the next tool reached for — but a freehand tool and the erasing tools
 * mark continuously, and a handle left standing over the canvas would eat the stroke
 * instead of drawing it. Their frame is an outline and nothing more.
 */
export function grabsSelection(tool: ToolId): boolean {
  return !isFreehand(tool) && !erases(tool);
}

/**
 * Whether a bare tap places something: a counter badge, a text box measured by what gets
 * written in it, a picture at its own size. What one places is held without its bar, and a
 * press past it places the next, so a run is a tap each; a press past a selection whose bar
 * is open only puts it away.
 *
 * Text and Image also place on a drag, which marks out a box what goes in it is fitted to
 * instead ({@link isBoxPlace}). What fills either is the surface's to ask for — an editor
 * ({@link ControllerHooks.openTextEditor}), a file picker
 * ({@link ControllerHooks.pickImage}) — and the placement is here, so it happens in every
 * window.
 */
export function isTapPlace(tool: ToolId): boolean {
  return tool === 'counter' || tool === 'stamp' || tool === 'text' || tool === 'callout' || tool === 'image';
}

/** Whether the tool's two ways of placing are a tap and a drawn box, the drag marking out
 *  an area rather than drawing the thing itself ({@link isTapPlace}). */
export function isBoxPlace(tool: ToolId): boolean {
  return tool === 'text' || tool === 'callout' || tool === 'image';
}

/** Whether the tool writes: a text node, plain or in a bubble. */
export function isTextTool(tool: ToolId): boolean {
  return tool === 'text' || tool === 'callout';
}

/**
 * What a press takes hold of instead of drawing, or `null` where a press only ever draws.
 * The Select tool takes any ink; the tools whose mark is a single placed object take that
 * kind — the one thing they make — so placing one and coming back to adjust it are the
 * same tool. A mosaic is one kind whichever effect it wears, so the tool takes a blur it
 * did not place. A press that takes nothing falls through to whatever the tool does
 * ({@link isTapPlace}). Drawing a fresh one over an existing one is what empty space is for.
 */
export function picksUp(tool: ToolId): 'any' | ShapeType | null {
  if (tool === 'select') return 'any';
  // The Comment tool takes hold of the notes it puts down, as the Text tool takes its boxes.
  if (tool === 'comment') return 'note';
  const made = shapeTypeFor(tool);
  return made === 'text' ||
    made === 'image' ||
    made === 'mosaic' ||
    made === 'counter' ||
    made === 'ruler' ||
    made === 'spotlight' ||
    made === 'magnifier' ||
    made === 'stamp'
    ? made
    : null;
}

/** The shape type a drawing tool creates (undefined for non-drawing tools). */
export function shapeTypeFor(tool: ToolId): ShapeType | undefined {
  switch (tool) {
    case 'pen':
    case 'brush':
    case 'highlighter':
      return 'stroke';
    case 'line':
    case 'arrow':
      return 'arrow';
    case 'rect':
      return 'rect';
    case 'ellipse':
      return 'ellipse';
    case 'text':
    case 'callout':
      return 'text';
    case 'spotlight':
      return 'spotlight';
    case 'magnifier':
      return 'magnifier';
    case 'stamp':
      return 'stamp';
    case 'image':
      return 'image';
    case 'counter':
      return 'counter';
    case 'mosaic':
      return 'mosaic';
    case 'ruler':
      return 'ruler';
    case 'none':
    case 'select':
    case 'eraser':
    case 'deleter':
    case 'comment':
    default:
      return undefined;
  }
}

/** Style for a new shape: the palette, with the highlighter's translucent, wide preset folded in, and a mosaic forced opaque. */
export function styleFor(tool: ToolId, palette: Style): Style {
  if (tool === 'line') {
    // An arrow wearing nothing. The Arrow tool takes the default (a head at `b`), so an arrow's style stays what it was before markers existed.
    return { ...palette, markers: { ...BARE_MARKERS } };
  }
  if (tool === 'highlighter') {
    // The marker's own ink ({@link highlightOf}), which is see-through by default and the
    // user's to take all the way to opaque — where a band over writing is a redaction.
    return {
      ...palette,
      color: highlightOf(palette),
      size: Math.max(palette.size * 4, 18),
      fill: null,
      marker: true,
    };
  }
  if (tool === 'brush') return { ...palette, ink: { ...BRUSH_INK } };
  if (tool === 'ruler') {
    // A straightedge is chrome, not ink: its markings are drawn at a fixed weight
    // ({@link drawRuler}), so the pen's width and its fill would both go unread.
    return { ...palette, fill: null };
  }
  if (tool === 'spotlight') {
    // The dim is the spotlight's colour: a wash, never the pen's ink, and nothing inside.
    return { ...palette, color: SPOTLIGHT_DIM, fill: null };
  }
  // Text starts outlined so it reads over any picture; a callout's bubble is what it reads against.
  if (tool === 'text') return { ...palette, finish: 'outline' };
  if (tool === 'callout') return { ...palette, plate: 'bubble' };

  if (tool === 'magnifier') {
    // A thin ring: the lens is what is looked at, not its rim.
    return { ...palette, fill: null, size: Math.min(palette.size, 4) };
  }
  if (tool === 'mosaic') {
    // Opaque: a translucent mosaic shows the content it hides. A mosaic's pixels come from
    // the surface rather than `color` (`render/mosaic.ts` paints at full alpha); the
    // palette's opacity control moves the scrim below, which only ever hides more. Its own
    // options travel with the shape, like an arrow's markers.
    return { ...palette, fill: null, mosaic: { ...mosaicOf(palette) } };
  }
  return { ...palette };
}
