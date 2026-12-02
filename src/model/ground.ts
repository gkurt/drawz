/**
 * The ground a drawing is made on: what is under the ink where no picture is. A drawing over
 * a picture has none (transparent, the picture shows); a blank canvas has a colour, a pattern
 * and, optionally, a sheet: the size a new canvas suggests and an export takes, standing in a
 * ground that runs on past it.
 *
 * Only the colour is part of the picture. The pattern and the sheet's outline are guides for
 * drawing: painted on screen behind the marks, never read by a mosaic or a lens, and left out
 * of a picture made to keep.
 *
 * One record (`kind: 'ground'`), merged per field like every other, so a peer who changes the
 * paper changes it for everyone, an undo takes it back, and a saved drawing keeps it.
 */
import { hexDigits } from './color.ts';

/** How the ground is ruled. Each is drawn in the drawing's own units, so it pans and zooms
 *  with the ink. A name the renderer does not know is the page's to paint
 *  (`setGroundPainter` in `drawzee/web`). */
export type GroundPattern = 'none' | 'dots' | 'grid' | 'graph' | 'lines' | 'isometric' | (string & {});

/** The patterns every renderer draws, in the order a picker offers them. */
export const GROUND_PATTERNS = ['none', 'dots', 'grid', 'graph', 'lines', 'isometric'] as const;

/** The spacings a picker offers, in logical units. */
export const GROUND_SPACINGS = { small: 16, medium: 24, large: 40 } as const;

/** A sheet's size in logical units. */
export interface SheetSize {
  w: number;
  h: number;
}

/** The ground's fields as stored: each one merged on its own. */
export interface GroundFields {
  /** Hex, alpha allowed; `null` for none, where whatever is behind the drawing shows. */
  color?: string | null;
  pattern?: GroundPattern;
  /** Between the pattern's lines or dots, in logical units. */
  spacing?: number;
  sheet?: SheetSize | null;
}

/** Every field in a put, in a fixed order. */
export const GROUND_FIELD_KEYS: (keyof GroundFields)[] = ['color', 'pattern', 'spacing', 'sheet'];

/** The ground, every field resolved. */
export interface Ground {
  color: string | null;
  pattern: GroundPattern;
  spacing: number;
  sheet: SheetSize | null;
}

/** The ground of a drawing nobody chose one for: none, so a drawing over a picture is
 *  unchanged. A blank canvas passes its own default (`ControllerHooks.ground`). */
export const NO_GROUND: Ground = { color: null, pattern: 'none', spacing: GROUND_SPACINGS.medium, sheet: null };

/** The one id the ground record is stored under. */
export const GROUND_ID = 'ground';

const SPACING_MIN = 4;
const SPACING_MAX = 400;

/** `fields` over `base`, each field that makes no sense left as `base` has it. */
export function groundOf(fields: GroundFields | undefined, base: Ground = NO_GROUND): Ground {
  if (!fields) return base;
  return {
    color: fields.color === null ? null : fields.color !== undefined && hexDigits(fields.color) ? fields.color : base.color,
    pattern: typeof fields.pattern === 'string' && fields.pattern !== '' ? fields.pattern : base.pattern,
    spacing:
      typeof fields.spacing === 'number' && Number.isFinite(fields.spacing)
        ? Math.min(SPACING_MAX, Math.max(SPACING_MIN, fields.spacing))
        : base.spacing,
    sheet: fields.sheet === null ? null : fields.sheet && validSheet(fields.sheet) ? { w: fields.sheet.w, h: fields.sheet.h } : base.sheet,
  };
}

function validSheet(sheet: SheetSize): boolean {
  return Number.isFinite(sheet.w) && Number.isFinite(sheet.h) && sheet.w > 0 && sheet.h > 0;
}

/** Whether the ground covers what is behind the drawing: a colour with no see-through. */
export function groundIsOpaque(ground: Ground): boolean {
  if (ground.color === null) return false;
  const digits = hexDigits(ground.color);
  return !!digits && (digits.length === 6 || digits.endsWith('ff'));
}
