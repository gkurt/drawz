//! `drawz`, natively, as far as a native surface has needed it: the grid reveal
//! ([`render::grid`]), the viewport it is pinned to ([`render::viewport`]), and the ink
//! renderer ([`render::renderer`]), the only one: a native app paints with it directly and
//! every page through `drawz`, compiled to wasm. Under them is the model ([`model`]).
//! The controller, the scene and the export are TypeScript only.
//!
//! What paints is behind the `render` feature, on by default: [`render`] and [`export`]. With
//! `default-features = false` the rest builds without Skia, for a process that only reads
//! drawings or shows a toolbar.
//!
//! File for file with `src` where a counterpart exists, directory included:
//! `render/grid.rs` is `render/grid.ts`. A mirrored file may hold less than its twin (the
//! part a native surface uses); it never holds something the twin does not. Two have no
//! twin: `render/renderer.rs` and `render/mosaic.rs`'s painting, which need no TypeScript
//! versions because every page paints with this renderer, and `render/freehand.rs`, the
//! `perfect-freehand` package ported. [`toolbar`] mirrors the root `toolbar/` entry the same way.

#[cfg(feature = "render")]
pub mod export;
pub mod model;
pub mod pointer;
#[cfg(feature = "render")]
pub mod render;
pub mod sync;
pub mod toolbar;
