//! A pointer in drawzee's live layer, painted natively: its body if it is one of
//! [`Builtin`]'s, and the gesture alphabet around it where its style asks for the marks
//! (`PointerStyle.marks`). A drawing surface usually does not: ripples on every pen stroke.

use drawzee::render::renderer::PointerFrame;
use drawzee_canvas::canvas2d::Canvas2d;

use crate::renderers::{draw_marks, Builtin, Frame, Over};

/// Paint `frame`'s pointer if it is one of the built-in kinds, answering whether it did: an
/// app's own kind is left to the app's painter, and one nobody paints to the plain dot. Its
/// marks are drawn either way, where asked for.
pub fn paint_live(ctx: &mut Canvas2d, frame: &PointerFrame) -> bool {
    let body = Builtin::of(frame.kind);
    let (x, y, w, h) = frame.over;
    let at = Frame {
        history: frame.history,
        at_secs: frame.at_secs,
        at: frame.at,
        origin: frame.origin,
        unit: 1.0,
        proj: frame.proj,
        color: Some(frame.color),
        alpha: 1.0,
        over: Over { x, y, w, h },
    };
    if let Some(body) = body {
        body.draw(ctx, &at);
    }
    if frame.marks {
        let (footprint, articulated) = match body {
            Some(body) => (body.footprint(), body.articulated()),
            None => (None, Default::default()),
        };
        draw_marks(ctx, &at, footprint, &articulated);
    }
    body.is_some()
}
