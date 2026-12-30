/**
 * What `crates/draw/src/toolbar/tools.rs` must say of the tools, read off this side: gathered
 * once, for the generator of `parity.fixtures.json` and the test that holds this side to it.
 */
import { brushControls, brushPresets } from '#src/controller/brush.ts';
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
import { TOOL_IDS } from '#src/tools/tools.ts';
import { TOOL_GLYPHS, toolSvg } from './glyphs.ts';
import { TOOL_LABELS } from './labels.ts';

/** Either side of where a counter's badge stops shrinking, and one that rounds. */
const SIZES = [1, 4, 6.5, 7, 12.3, 32];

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
        size: brush.sizeMeaning,
        range: [brush.sizeRange.min, brush.sizeRange.max],
        fontSizes: SIZES.map((size) => ({ size, font: fontSizeFor(id, size) })),
      };
    }),
    svg: { tool: 'pen', color: '#2E7DEE', file: toolSvg('pen', '#2E7DEE') },
  };
}
