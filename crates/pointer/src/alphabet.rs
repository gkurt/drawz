//! The gesture alphabet. What the mouse did, as letters derived from the history at an instant, and the
//! generic rendering of those letters around any pointer: arcs for a press (west primary,
//! east secondary), carets for the wheel, a dashed halo for modifiers. Nothing is filled and
//! every mark is stroked twice, dark under light, so it reads over any screen content.

use std::collections::HashSet;

use drawzee::pointer::history::{Event, History};
use drawzee_canvas::canvas2d::Canvas2d;

/// One letter, the unit a pointer declares coverage of.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Gesture {
    PressPrimary,
    PressSecondary,
    PressMiddle,
    Scroll,
    Modifier,
}

impl Gesture {
    pub fn parse(s: &str) -> Option<Gesture> {
        Some(match s {
            "press.primary" => Gesture::PressPrimary,
            "press.secondary" => Gesture::PressSecondary,
            "press.middle" => Gesture::PressMiddle,
            "scroll" => Gesture::Scroll,
            "modifier" => Gesture::Modifier,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MarkKind {
    Press,
    Wheel,
    Scroll,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Out,
    Held,
    Release,
    Burst,
}

/// One mark to draw, its life resolved. A value derived from the history, never carried frame to frame.
#[derive(Clone, Debug)]
pub struct Mark {
    pub kind: MarkKind,
    pub phase: Phase,
    pub progress: f64,
    pub x: f64,
    pub y: f64,
    pub button: Option<String>,
    pub clicks: i64,
    pub dx: f64,
    pub dy: f64,
    pub mods: Vec<String>,
    /// Done by another party's hand: drawn dashed rather than tinted, since a hue can vanish
    /// over unknown content and this must survive greyscale.
    pub client: bool,
}

pub const RIPPLE_SECS: f64 = 0.42;
pub const RELEASE_SECS: f64 = 0.3;
pub const BURST_SECS: f64 = 0.5;
pub const BURST_GAP_SECS: f64 = 0.15;
/// The longer of a ripple plus its release (0.72) and a burst plus its gap (0.65).
pub const MARKS_SECS: f64 = RIPPLE_SECS + RELEASE_SECS;

pub fn gesture_of(mark: &Mark) -> Gesture {
    match mark.kind {
        MarkKind::Scroll => Gesture::Scroll,
        MarkKind::Wheel => Gesture::PressMiddle,
        MarkKind::Press => match mark.button.as_deref() {
            Some("secondary") => Gesture::PressSecondary,
            Some("middle") => Gesture::PressMiddle,
            // A fourth-or-beyond button has no sector; it draws as the closed ring and belongs to the primary letter.
            _ => Gesture::PressPrimary,
        },
    }
}

/// How much room the pointer takes up, so a mark can clear it. One scalar: a mark is radially symmetric.
#[derive(Clone, Copy, Debug)]
pub struct Footprint {
    pub clearance: f64,
}

pub const ARROW_CLEARANCE_PT: f64 = 13.0;
pub const NOMINAL_GLYPH_PT: f64 = 20.0;

/// The footprint of a pointer from its reach in glyph-height units (`None` is the arrow's, 1)
/// and the glyph height it is drawn at. Floored at the arrow's clearance.
pub fn clearance_of(reach: Option<f64>, glyph_pt: f64) -> Footprint {
    clearance_against(reach, glyph_pt, NOMINAL_GLYPH_PT)
}

/// [`clearance_of`] against a nominal glyph height of `nominal_pt` rather than the arrow's:
/// for a pointer drawn from a picture of its own, whose glyph is another size.
pub fn clearance_against(reach: Option<f64>, glyph_pt: f64, nominal_pt: f64) -> Footprint {
    if glyph_pt.is_nan() || glyph_pt <= 0.0 || nominal_pt.is_nan() || nominal_pt <= 0.0 {
        return Footprint {
            clearance: ARROW_CLEARANCE_PT,
        };
    }
    let drawn = reach.unwrap_or(1.0) * glyph_pt;
    Footprint {
        clearance: ARROW_CLEARANCE_PT * (drawn / nominal_pt).max(1.0),
    }
}

/// How far a sprite reaches from its hotspot, in glyph heights: `reachOf`. `box` is in glyph
/// heights and `hotspot` a fraction of it; `None` for an empty box.
pub fn reach_of(bx: [f64; 2], hotspot: [f64; 2]) -> Option<f64> {
    let [bw, bh] = bx;
    if bw.is_nan() || bw <= 0.0 || bh.is_nan() || bh <= 0.0 {
        return None;
    }
    let (px, py) = (hotspot[0] * bw, hotspot[1] * bh);
    Some(px.max(bw - px).max(py).max(bh - py))
}

pub struct Radii {
    pub start: f64,
    pub park: f64,
    pub released: f64,
    pub wheel: f64,
    pub halo: f64,
}

pub fn radii_for(footprint: Footprint) -> Radii {
    let c = footprint.clearance;
    Radii {
        start: c,
        park: c + 7.0,
        released: c + 17.0,
        wheel: c + 11.0,
        halo: c + 23.0,
    }
}

/// Which way a press's arc faces: west primary, east secondary, a closed ring otherwise.
pub fn sector_of(mark: &Mark) -> Option<f64> {
    match mark.button.as_deref() {
        Some("primary") => Some(std::f64::consts::PI),
        Some("secondary") => Some(0.0),
        _ => None,
    }
}

pub const SPAN_RAD: f64 = 140.0 * std::f64::consts::PI / 180.0;

/// The marks alive at `at_secs`, oldest first. `not_before` is the pointer's horizon.
pub fn marks_at(history: &History, at_secs: f64, not_before: f64) -> Vec<Mark> {
    let mut found: Vec<(f64, Mark)> = Vec::new();

    for press in history.presses(at_secs - RIPPLE_SECS - RELEASE_SECS, at_secs) {
        if at_secs < press.at || press.at < not_before {
            continue;
        }
        let base = |phase, progress, x, y| Mark {
            kind: MarkKind::Press,
            phase,
            progress,
            x,
            y,
            button: Some(press.button.clone()),
            clicks: press.clicks,
            dx: 0.0,
            dy: 0.0,
            mods: press.mods.clone(),
            client: press.client,
        };
        if let Some(until) = press.until.filter(|u| at_secs >= *u) {
            let since = at_secs - until;
            if since >= RELEASE_SECS {
                continue;
            }
            found.push((
                until,
                base(Phase::Release, since / RELEASE_SECS, press.up_x, press.up_y),
            ));
            continue;
        }
        let out = (at_secs - press.at) / RIPPLE_SECS;
        found.push((
            press.at,
            base(
                if out < 1.0 { Phase::Out } else { Phase::Held },
                out.min(1.0),
                press.x,
                press.y,
            ),
        ));
    }

    for burst in history.bursts(at_secs - BURST_SECS, at_secs, BURST_GAP_SECS) {
        let since = at_secs - burst.at;
        if !(0.0..BURST_SECS).contains(&since) || burst.at < not_before {
            continue;
        }
        found.push((
            burst.at,
            Mark {
                kind: MarkKind::Scroll,
                phase: Phase::Burst,
                progress: since / BURST_SECS,
                x: burst.x,
                y: burst.y,
                button: None,
                clicks: 1,
                dx: burst.dx.unwrap_or(0.0),
                dy: burst.dy.unwrap_or(0.0),
                mods: burst.mods.clone(),
                client: burst.client,
            },
        ));
    }

    // The wheel pressed: a one-shot on the wheel's layer, left out of the pairing.
    for event in history.between(at_secs - RIPPLE_SECS, at_secs) {
        if !is_wheel_down(event) {
            continue;
        }
        let since = at_secs - event.at;
        if !(0.0..RIPPLE_SECS).contains(&since) || event.at < not_before {
            continue;
        }
        found.push((
            event.at,
            Mark {
                kind: MarkKind::Wheel,
                phase: Phase::Out,
                progress: since / RIPPLE_SECS,
                x: event.x,
                y: event.y,
                button: Some("middle".into()),
                clicks: 1,
                dx: 0.0,
                dy: 0.0,
                mods: event.mods.clone(),
                client: event.client,
            },
        ));
    }

    found.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    found.into_iter().map(|(_, m)| m).collect()
}

pub fn is_wheel_down(event: &Event) -> bool {
    event.kind == "down" && event.button.as_deref() == Some("middle")
}

pub fn ease_out(p: f64) -> f64 {
    let t = p.clamp(0.0, 1.0);
    1.0 - (1.0 - t) * (1.0 - t)
}

/// How present a mark is. A press still down is still true, so only the release fades.
fn fade_of(mark: &Mark) -> f64 {
    if mark.kind != MarkKind::Press {
        return 1.0 - mark.progress;
    }
    match mark.phase {
        Phase::Release => 1.0 - mark.progress,
        Phase::Held => 1.0,
        _ => (mark.progress / 0.15).min(1.0),
    }
}

const WHEEL_TRAVEL_PT: f64 = 18.0;

/// Draw one mark at `at` (surface pixels). The halo is decided apart from the body, so a
/// pointer taking over the button's letter keeps the modifier ring.
pub fn draw_mouse_mark(
    ctx: &mut Canvas2d,
    mark: &Mark,
    at: (f64, f64),
    unit: f64,
    footprint: Footprint,
    articulated: &HashSet<Gesture>,
) {
    let radii = radii_for(footprint);
    let alpha = fade_of(mark);
    let dashed = mark.client;
    if !articulated.contains(&gesture_of(mark)) {
        match mark.kind {
            MarkKind::Scroll => draw_scroll(ctx, mark, at, unit, radii.wheel, dashed),
            MarkKind::Wheel => {
                let travel = ease_out(mark.progress) * WHEEL_TRAVEL_PT * unit;
                caret(
                    ctx,
                    at,
                    unit,
                    radii.wheel * unit + travel,
                    Towards::Up,
                    alpha,
                    dashed,
                );
                caret(
                    ctx,
                    at,
                    unit,
                    radii.wheel * unit + travel,
                    Towards::Down,
                    alpha,
                    dashed,
                );
            }
            MarkKind::Press => draw_press(ctx, mark, at, unit, &radii, alpha, dashed),
        }
    }
    if !articulated.contains(&Gesture::Modifier) {
        halo(ctx, mark, at, unit, alpha, dashed, radii.halo);
    }
}

fn draw_press(
    ctx: &mut Canvas2d,
    mark: &Mark,
    at: (f64, f64),
    unit: f64,
    radii: &Radii,
    alpha: f64,
    dashed: bool,
) {
    let angle = sector_of(mark);
    let radius = match mark.phase {
        Phase::Release => {
            (radii.park + (radii.released - radii.park) * ease_out(mark.progress)) * unit
        }
        Phase::Held => radii.park * unit,
        _ => (radii.start + (radii.park - radii.start) * ease_out(mark.progress)) * unit,
    };
    let Some(angle) = angle else {
        stroke(ctx, alpha, unit, dashed, |c| {
            c.arc(at.0, at.1, radius, 0.0, std::f64::consts::TAU)
        });
        return;
    };
    stroke(ctx, alpha, unit, dashed, |c| {
        c.arc(
            at.0,
            at.1,
            radius,
            angle - SPAN_RAD / 2.0,
            angle + SPAN_RAD / 2.0,
        )
    });
    // A double or triple draws its extra edge just inside the first.
    for n in 1..mark.clicks.clamp(1, 3) {
        let r = (radius - n as f64 * 4.0 * unit).max(1.0);
        stroke(ctx, alpha * 0.8, unit, dashed, |c| {
            c.arc(
                at.0,
                at.1,
                r,
                angle - SPAN_RAD / 2.0,
                angle + SPAN_RAD / 2.0,
            )
        });
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Towards {
    Up,
    Down,
    Left,
    Right,
}

fn draw_scroll(
    ctx: &mut Canvas2d,
    mark: &Mark,
    at: (f64, f64),
    unit: f64,
    wheel_pt: f64,
    dashed: bool,
) {
    // Whichever axis moved further is drawn: two crossed pairs would read as two gestures.
    let towards = if mark.dx.abs() > mark.dy.abs() {
        if mark.dx > 0.0 {
            Towards::Right
        } else {
            Towards::Left
        }
    } else if mark.dy > 0.0 {
        Towards::Down
    } else {
        Towards::Up
    };
    // Three carets on a stagger, so the burst reads as flow.
    for i in 0..3 {
        let local = (mark.progress - i as f64 * 0.16) / 0.5;
        if local <= 0.0 || local >= 1.0 {
            continue;
        }
        caret(
            ctx,
            at,
            unit,
            wheel_pt * unit + ease_out(local) * WHEEL_TRAVEL_PT * unit,
            towards,
            1.0 - local,
            dashed,
        );
    }
}

/// One chevron at `distance` from the point, pointing away, at constant size.
fn caret(
    ctx: &mut Canvas2d,
    at: (f64, f64),
    unit: f64,
    distance: f64,
    towards: Towards,
    alpha: f64,
    dashed: bool,
) {
    let half = 7.0 * unit;
    let depth = 6.0 * unit;
    let vertical = matches!(towards, Towards::Up | Towards::Down);
    let sign = if matches!(towards, Towards::Up | Towards::Left) {
        -1.0
    } else {
        1.0
    };
    stroke(ctx, alpha, unit, dashed, |c| {
        if vertical {
            let y = at.1 + sign * distance;
            c.move_to(at.0 - half, y - sign * depth);
            c.line_to(at.0, y);
            c.line_to(at.0 + half, y - sign * depth);
        } else {
            let x = at.0 + sign * distance;
            c.move_to(x - sign * depth, at.1 - half);
            c.line_to(x, at.1);
            c.line_to(x - sign * depth, at.1 + half);
        }
    });
}

/// The modifier halo: static, outermost, up for as long as the mark is.
fn halo(
    ctx: &mut Canvas2d,
    mark: &Mark,
    at: (f64, f64),
    unit: f64,
    alpha: f64,
    dashed: bool,
    halo_pt: f64,
) {
    if mark.mods.is_empty() {
        return;
    }
    ctx.save();
    ctx.set_line_dash(&[3.0 * unit, 4.0 * unit]);
    stroke(ctx, alpha * 0.65, unit, dashed, |c| {
        c.arc(at.0, at.1, halo_pt * unit, 0.0, std::f64::consts::TAU)
    });
    ctx.restore();
}

/// Stroke one path twice: a dark, wider underlay and then the light line.
fn stroke(
    ctx: &mut Canvas2d,
    alpha: f64,
    unit: f64,
    dashed: bool,
    path: impl FnOnce(&mut Canvas2d),
) {
    let a = alpha.clamp(0.0, 1.0);
    if a <= 0.01 {
        return;
    }
    let width = (2.2 * unit).max(1.4);
    ctx.save();
    if dashed {
        ctx.set_line_dash(&[5.0 * unit, 4.0 * unit]);
    }
    ctx.set_line_cap("butt");
    ctx.set_line_join("round");
    ctx.begin_path();
    path(ctx);
    ctx.set_stroke_rgba(0.0, 0.0, 0.0, a * 0.45);
    ctx.set_line_width(width + (unit * 1.6).max(1.2));
    ctx.stroke();
    ctx.set_stroke_rgba(255.0, 255.0, 255.0, a);
    ctx.set_line_width(width);
    ctx.stroke();
    ctx.restore();
}
