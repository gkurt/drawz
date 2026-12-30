//! `src/render`: what puts the model on a surface.

pub mod erase;
pub mod fonts;
/// No counterpart: `perfect-freehand`, a dependency on the TypeScript side.
pub mod freehand;
pub mod geometry;
#[cfg(test)]
mod golden;
pub mod grid;
pub mod ground;
pub mod handoff;
pub mod look;
pub mod measure;
pub mod mosaic;
#[cfg(test)]
mod parity;
/// No counterpart: a mark as plain paths, for a surface with no canvas.
pub mod paths;
pub mod ramp;
pub mod renderer;
pub mod ruler;
/// No counterpart: the TypeScript side asks the module for an SVG.
pub mod svg;
pub mod viewport;
