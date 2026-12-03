//! A [`Gradient`] painted over a box on a [`Canvas2d`]: across at its angle, outward from its
//! origin, or around it. What a CSS preview of the same ramp (`gradientCss`) draws.

use std::cell::Cell;

use drawzee_canvas::canvas2d::Canvas2d;

use crate::model::gradient::{Gradient, GradientOrigin, GradientShape, GRADIENT_CENTRE};

/// The box a ramp is laid over.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RampBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

thread_local! {
    static NEXT: Cell<u32> = const { Cell::new(0) };
}

/// Clear of the handles a caller mints for its own gradients, so a ramp painted onto a canvas
/// something else drew into cannot overwrite that one's gradient.
pub const RAMP_BASE: u32 = 0x7f00_0000;

/// A ring rather than a count: a canvas keeps every gradient it was handed, and a ramp
/// repainted every frame of an export would otherwise grow that map for its length.
const RAMPS: u32 = 64;

/// A canvas gradient, known by its handle, the way a canvas returns one.
#[derive(Clone, Copy, Debug)]
pub struct Ramp(pub u32);

impl Ramp {
    fn new(ctx: &mut Canvas2d, kind: u32, args: Vec<f64>) -> Ramp {
        let handle = NEXT.with(|n| {
            let h = n.get();
            n.set((h + 1) % RAMPS);
            RAMP_BASE + h
        });
        ctx.create_gradient(handle, kind, args);
        Ramp(handle)
    }

    pub fn linear(ctx: &mut Canvas2d, x0: f64, y0: f64, x1: f64, y1: f64) -> Ramp {
        Ramp::new(ctx, 0, vec![x0, y0, x1, y1])
    }

    #[allow(clippy::too_many_arguments)]
    pub fn radial(
        ctx: &mut Canvas2d,
        x0: f64,
        y0: f64,
        r0: f64,
        x1: f64,
        y1: f64,
        r1: f64,
    ) -> Ramp {
        Ramp::new(ctx, 1, vec![x0, y0, r0, x1, y1, r1])
    }

    pub fn conic(ctx: &mut Canvas2d, angle: f64, x: f64, y: f64) -> Ramp {
        Ramp::new(ctx, 2, vec![angle, x, y])
    }

    pub fn stop(self, ctx: &mut Canvas2d, at: f64, color: &str) -> Ramp {
        ctx.add_color_stop(self.0, at, color);
        self
    }

    /// Fill with this ramp from now on.
    pub fn fill(self, ctx: &mut Canvas2d) {
        ctx.set_fill_gradient(self.0);
    }
}

/// A linear ramp across `rect` at `angle` degrees clockwise from straight down, with no stops yet.
pub fn ramp_across(ctx: &mut Canvas2d, rect: RampBox, angle: f64) -> Ramp {
    let cx = rect.x + rect.width / 2.0;
    let cy = rect.y + rect.height / 2.0;
    let reach = rect.width.hypot(rect.height) / 2.0;
    let radians = (angle - 90.0).to_radians();
    Ramp::linear(
        ctx,
        cx - radians.cos() * reach,
        cy - radians.sin() * reach,
        cx + radians.cos() * reach,
        cy + radians.sin() * reach,
    )
}

/// Where in the box a ramp with a middle starts, clamped to the box.
fn centre_of(rect: RampBox, origin: Option<GradientOrigin>) -> (f64, f64) {
    let o = origin.unwrap_or(GRADIENT_CENTRE);
    (
        rect.x + rect.width * o.x.clamp(0.0, 1.0),
        rect.y + rect.height * o.y.clamp(0.0, 1.0),
    )
}

/// A ramp outward from its origin reaching the box's farthest corner, as
/// `radial-gradient(circle at x y, …)` draws one.
fn radial_ramp(ctx: &mut Canvas2d, rect: RampBox, origin: Option<GradientOrigin>) -> Ramp {
    let (x, y) = centre_of(rect, origin);
    let (l, t) = (rect.x, rect.y);
    let (r, b) = (rect.x + rect.width, rect.y + rect.height);
    let reach = (x - l)
        .hypot(y - t)
        .max((r - x).hypot(y - t))
        .max((x - l).hypot(b - y))
        .max((r - x).hypot(b - y));
    Ramp::radial(ctx, x, y, 0.0, x, y, reach)
}

/// A ramp around its origin. CSS measures a conic's `from` from straight up, a canvas from
/// the positive x axis, hence the quarter turn.
fn conic_ramp(
    ctx: &mut Canvas2d,
    rect: RampBox,
    angle: f64,
    origin: Option<GradientOrigin>,
) -> Ramp {
    let (x, y) = centre_of(rect, origin);
    Ramp::conic(ctx, (angle - 90.0).to_radians(), x, y)
}

/// A whole ramp over `rect`, stops and all. Fill with it by [`Ramp::fill`].
pub fn ramp_for(ctx: &mut Canvas2d, rect: RampBox, gradient: &Gradient) -> Ramp {
    let ramp = match gradient.shape {
        GradientShape::Radial => radial_ramp(ctx, rect, gradient.origin),
        GradientShape::Conic => conic_ramp(ctx, rect, gradient.angle, gradient.origin),
        GradientShape::Linear => ramp_across(ctx, rect, gradient.angle),
    };
    for stop in gradient.stops() {
        ramp.stop(ctx, stop.at.clamp(0.0, 1.0), &stop.color);
    }
    ramp
}
