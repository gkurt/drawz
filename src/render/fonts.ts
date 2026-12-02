import type { TextFont } from "../model/shapes.ts";

/**
 * Fonts for on-canvas text. Patrick Hand ships with this package (`fonts/`) so the text shape
 * looks the same on every machine, once the page loads it; the rest are fallbacks.
 */
export const TEXT_FONT_FAMILY =
  '"Patrick Hand", "Comic Sans MS", "Comic Neue", "Chalkboard SE", "Comic Relief", cursive';

/** Each face text can be set in, as a font stack: the handwriting, the platform's UI sans,
 *  and the platform's mono. */
export const TEXT_FONT_FAMILIES: Record<TextFont, string> = {
  hand: TEXT_FONT_FAMILY,
  sans: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
  mono: "ui-monospace, Menlo, Consolas, 'Cascadia Mono', monospace",
};

let pending: Promise<void> | null = null;

/**
 * Ensure the bundled face is loaded before it's painted. Canvas 2D does not trigger a webfont
 * load: `fillText` before the face is ready silently falls back and never updates. Idempotent
 * and a no-op outside a DOM.
 */
export function loadTextFont(): Promise<void> {
  if (pending) return pending;
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  if (!fonts?.load) return (pending = Promise.resolve());
  pending = fonts
    .load('24px "Patrick Hand"')
    .then(() => undefined)
    .catch(() => undefined);
  return pending;
}

/** The names a stylesheet asks for the platform's UI face by, which WebKit draws in SF. */
const SYSTEM_UI_FAMILIES = ["system-ui", "-apple-system", "BlinkMacSystemFont", "ui-sans-serif"];

/** SF as `@napi-rs/canvas` lists it on macOS. It knows none of the CSS names above and
 *  answers each with its own default face, one that has neither ⌥ nor ↩. */
const SYSTEM_UI_FACE = "System Font";

/**
 * Make a Skia outside the browser draw the CSS system UI names in the platform's UI face, as
 * WebKit does and `crates/canvas`'s `css::font` does. Takes `@napi-rs/canvas`'s `GlobalFonts`,
 * which is process-wide. False where there is no such face, and the names fall through.
 */
export function aliasSystemUiFace(fonts: {
  setAlias(fontName: string, alias: string): boolean;
}): boolean {
  return SYSTEM_UI_FAMILIES.every((alias) => fonts.setAlias(SYSTEM_UI_FACE, alias));
}
