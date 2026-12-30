/**
 * What `crates/draw/src/toolbar/tools.rs` and `layout.rs` must say of the tools, read off this side: gathered
 * once, for the generator of `parity.fixtures.json` and the test that holds this side to it.
 */
import { brushControls, brushDefaults, brushPresets } from '#src/controller/brush.ts';
import { fontSizeFor } from '#src/controller/place.ts';
import { DEFAULT_BINDINGS } from '#src/input/bindings.ts';
import { DEFAULT_PALETTE } from '#src/model/palette.ts';
import {
  BORDER_MAX,
  DEFAULT_MOSAIC,
  DEFAULT_STYLE,
  DEFAULT_ZOOM,
  FINISH_SIZE_MAX,
  FINISH_SIZE_MIN,
  RADIUS_MAX,
  ZOOM_MAX,
  ZOOM_MIN,
} from '#src/model/shapes.ts';
import { TOOL_IDS, type ToolId } from '#src/tools/tools.ts';
import { HISTORY_GLYPHS, SIZE_GLYPHS, TOOL_GLYPHS, toolSvg } from './glyphs.ts';
import { HISTORY_LABELS, TOOL_LABELS } from './labels.ts';
import { DEFAULT_TOOLS, wornTool } from './layout.ts';

/** Either side of where a counter's badge stops shrinking, and one that rounds. */
const SIZES = [1, 4, 6.5, 7, 12.3, 32];

const STACK: readonly ToolId[] = ['brush', 'pen', 'highlighter'];
/** The tool in hand and the last of the stack in hand: each of the three ways a key is worn. */
const WORN: readonly (readonly [ToolId | null, ToolId | null])[] = [
  ['pen', 'highlighter'],
  ['rect', 'highlighter'],
  [null, 'pen'],
  ['rect', null],
  [null, 'rect'],
];

export function toolFacts() {
  return {
    palette: DEFAULT_PALETTE,
    defaults: { color: DEFAULT_STYLE.color, size: DEFAULT_STYLE.size, strength: DEFAULT_MOSAIC.strength, zoom: DEFAULT_ZOOM },
    ranges: {
      radius: [0, RADIUS_MAX],
      border: [0, BORDER_MAX],
      zoom: [ZOOM_MIN, ZOOM_MAX],
      finish: [FINISH_SIZE_MIN, FINISH_SIZE_MAX],
    },
    tools: TOOL_IDS.map((id) => {
      const brush = brushControls(id, DEFAULT_STYLE, null);
      return {
        id,
        name: TOOL_LABELS[id],
        keys: DEFAULT_BINDINGS[`tool.${id}`],
        glyph: TOOL_GLYPHS[id],
        color: brush.colorRole,
        presets: brushPresets(brush, DEFAULT_PALETTE),
        defaults: brushDefaults(brush),
        size: brush.sizeMeaning,
        sizeGlyph: SIZE_GLYPHS[brush.sizeMeaning],
        range: [brush.sizeRange.min, brush.sizeRange.max],
        fontSizes: SIZES.map((size) => ({ size, font: fontSizeFor(id, size) })),
      };
    }),
    history: (['undo', 'redo', 'clear'] as const).map((id) => ({
      id,
      name: HISTORY_LABELS[id],
      keys: DEFAULT_BINDINGS[`edit.${id}`],
      glyph: HISTORY_GLYPHS[id],
    })),
    layout: DEFAULT_TOOLS.map((group) => group.map((entry) => (typeof entry === 'string' ? [entry] : entry))),
    worn: WORN.map(([inHand, last]) => ({ inHand, last, worn: wornTool(STACK, inHand, last) })),
    svg: { tool: 'pen', color: '#2E7DEE', file: toolSvg('pen', '#2E7DEE') },
  };
}
