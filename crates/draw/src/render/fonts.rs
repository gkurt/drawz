//! `render/fonts.ts`: the face on-canvas text is written in. Patrick Hand is bundled
//! (`crates/draw/fonts/`) so the text shape looks the same on every machine; the rest are fallbacks.

use std::sync::OnceLock;

use base64::Engine as _;

pub const TEXT_FONT_FAMILY: &str =
    "\"Patrick Hand\", \"Comic Sans MS\", \"Comic Neue\", \"Chalkboard SE\", \"Comic Relief\", cursive";

/// The platform's UI sans, as a font stack.
pub const SANS_FONT_FAMILY: &str =
    "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";

/// The platform's mono, as a font stack.
pub const MONO_FONT_FAMILY: &str = "ui-monospace, Menlo, Consolas, 'Cascadia Mono', monospace";

/// The bundled face, the same file a page's `@font-face` loads.
const PATRICK_HAND: &[u8] = include_bytes!("../../fonts/PatrickHand-Regular.woff2");

/// Make the bundled face answer to its family on every canvas made from now on. A canvas
/// asked for it before this falls back, as a browser's does before the webfont lands.
/// Idempotent; false when the platform cannot read the face.
pub fn load_text_font() -> bool {
    static LOADED: OnceLock<bool> = OnceLock::new();
    *LOADED.get_or_init(|| drawzee_canvas::canvas2d::register_font(PATRICK_HAND, "Patrick Hand"))
}

/// The bundled face as a stylesheet rule, for a file read where the face is not installed:
/// an SVG of the drawing set in it.
pub fn text_font_face_css() -> String {
    format!(
        "@font-face{{font-family:\"Patrick Hand\";src:url(data:font/woff2;base64,{}) format(\"woff2\")}}",
        base64::engine::general_purpose::STANDARD.encode(PATRICK_HAND)
    )
}
