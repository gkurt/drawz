import { look } from './look.ts';

let pending: Promise<void> | null = null;
/** The faces {@link pending} is loading. */
let pendingFor = '';

/**
 * Ensure the look's faces are loaded before they are painted. Canvas 2D does not trigger a
 * webfont load: `fillText` before the face is ready silently falls back and never updates.
 * Once per set of faces, again after the look names others; a no-op outside a DOM.
 */
export function loadTextFont(): Promise<void> {
  const stacks = Object.values(look().fonts);
  const key = stacks.join('|');
  if (pending && pendingFor === key) return pending;
  pendingFor = key;
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  if (!fonts?.load) return (pending = Promise.resolve());
  pending = Promise.all(stacks.map((stack) => fonts.load(`24px ${stack}`).catch(() => [])))
    .then(() => undefined)
    .catch(() => undefined);
  return pending;
}

/** The names a stylesheet asks for the platform's UI face by, which WebKit draws in SF. */
const SYSTEM_UI_FAMILIES = ['system-ui', '-apple-system', 'BlinkMacSystemFont', 'ui-sans-serif'];

/** SF as `@napi-rs/canvas` lists it on macOS. It knows none of the CSS names above and
 *  answers each with its own default face, one that has neither ⌥ nor ↩. */
const SYSTEM_UI_FACE = 'System Font';

/**
 * Make a Skia outside the browser draw the CSS system UI names in the platform's UI face, as
 * WebKit does and `crates/canvas`'s `css::font` does. Takes `@napi-rs/canvas`'s `GlobalFonts`,
 * which is process-wide. False where there is no such face, and the names fall through.
 */
export function aliasSystemUiFace(fonts: { setAlias(fontName: string, alias: string): boolean }): boolean {
  return SYSTEM_UI_FAMILIES.every((alias) => fonts.setAlias(SYSTEM_UI_FACE, alias));
}
