//! A comet: the fading streak a pointer can leave behind a drag, tapered and faded by age, not by index, so a pointer that
//! paused mid-drag keeps its bright end at the head.

use drawzee_canvas::canvas2d::Canvas2d;

pub struct CometPoint {
    pub x: f64,
    pub y: f64,
    pub age: f64,
    pub pressure: Option<f64>,
}

pub struct CometStyle<'a> {
    pub color: &'a str,
    pub head_pt: f64,
    pub tail_pt: f64,
    pub min_alpha: f64,
    pub max_alpha: f64,
    pub glow_pt: f64,
    pub pressure: f64,
    pub pressure_default: f64,
}

fn presence(age: f64, life: f64) -> f64 {
    if life <= 0.0 || life.is_nan() {
        return 1.0;
    }
    (1.0 - age / life).clamp(0.0, 1.0)
}

fn width_at(style: &CometStyle, frac: f64, pressure: f64) -> f64 {
    let base = style.tail_pt + (style.head_pt - style.tail_pt) * frac;
    let lean = 1.0 + style.pressure * (pressure - style.pressure_default) * 2.0;
    base * lean.max(0.15)
}

pub fn draw_comet(
    ctx: &mut Canvas2d,
    points: &[CometPoint],
    unit: f64,
    life: f64,
    style: &CometStyle,
) {
    if points.len() < 2 {
        return;
    }
    let unit = if unit > 0.0 { unit } else { 1.0 };
    ctx.save();
    ctx.set_line_cap("round");
    ctx.set_line_join("round");
    ctx.set_stroke_color(style.color);
    if style.glow_pt > 0.0 {
        ctx.set_shadow_color(style.color);
        ctx.set_shadow_blur(style.glow_pt * unit);
    }
    for pair in points.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        // The younger end decides how present the segment is, so the head stays lit.
        let frac = presence(b.age, life);
        let pressure = (a.pressure.unwrap_or(style.pressure_default)
            + b.pressure.unwrap_or(style.pressure_default))
            / 2.0;
        ctx.set_global_alpha(style.min_alpha + (style.max_alpha - style.min_alpha) * frac);
        ctx.set_line_width((width_at(style, frac, pressure) * unit).max(0.5));
        ctx.begin_path();
        ctx.move_to(a.x, a.y);
        ctx.line_to(b.x, b.y);
        ctx.stroke();
    }
    ctx.restore();
}
