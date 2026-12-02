//! drawzee's pointers, drawn natively: the built-in bodies ([`renderers::Builtin`]: `os`,
//! `aim`, `laser`, `arrowhead`), the gesture [`alphabet`] around them (a ripple for a press, a
//! caret for the wheel, a halo for a modifier), and [`live::paint_live`], which paints them in
//! the live layer. A pointer is drawn from its `drawzee::pointer::history::History` at an
//! instant, nothing derived kept, so the same code plays a live surface forward and scrubs a
//! recording back.
//!
//! The page module (`drawzee-web`) paints these by default. An app's own module over it calls
//! `paint_pointers_with` with a painter of its own that hands these kinds to
//! [`live::paint_live`]; a native surface passes `paint_live` to `draw_live`.

pub mod alphabet;
pub mod arrowhead;
pub mod comet;
pub mod heading;
pub mod live;
pub mod renderers;
