//! Canvas 2D semantics on a Skia raster surface: the target the plugin replayer and the
//! built-in renderers paint onto, so a cursor drawn here and one drawn by a browser's
//! canvas differ in nothing but the rasterizer. The crate root is a table of contents;
//! every module is reached by its own name.

#[cfg(not(target_arch = "wasm32"))]
pub mod canvas2d;
/// In a browser, the same API over the page's own canvas: what `crates/draw` paints with there.
#[cfg(target_arch = "wasm32")]
#[path = "web/canvas2d.rs"]
pub mod canvas2d;
#[cfg(not(target_arch = "wasm32"))]
pub mod css;
#[cfg(feature = "gpu")]
pub mod gpu;
/// The part of Canvas 2D a mark is painted with, over pixels or a file of paths.
pub mod paint;
/// A path as moves, lines and curves, and as SVG path data.
pub mod path;
/// The Skia this crate paints with, for a caller that names its types: two versions of
/// `skia-safe` in one build share none.
#[cfg(not(target_arch = "wasm32"))]
pub use skia_safe;
/// Canvas 2D recorded as an SVG document.
pub mod svg;
