//! Which way the hand is going, with nobody's character on it: the window, the circular lerp
//! and the easing a pointer that turns with its travel shares, so two such pointers never turn
//! at visibly different rates.

use drawzee::pointer::history::History;

pub const HEADING_SECS: f64 = 0.16;
pub const HEADING_EASE_SECS: f64 = 0.4;
pub const HEADING_STEPS: usize = 20;
pub const HEADING_CATCH: f64 = 0.14;
pub const RESTING_PT_S: f64 = 260.0;

pub fn angle_lerp(a: f64, b: f64, t: f64) -> f64 {
    let tau = std::f64::consts::TAU;
    let mut delta = (b - a) % tau;
    if delta > std::f64::consts::PI {
        delta -= tau;
    }
    if delta < -std::f64::consts::PI {
        delta += tau;
    }
    a + delta * t
}

/// Radians for `rotate`, zero for a hand that has never travelled. `unit` is device pixels
/// per logical point, so the resting speed means the same on every screen; `proj` is device
/// pixels per history unit along each axis, what `project` scales by.
pub fn travel_heading(history: &History, at_secs: f64, unit: f64, proj: (f64, f64)) -> f64 {
    if unit.is_nan() || unit <= 0.0 {
        return 0.0;
    }
    let step = HEADING_EASE_SECS / HEADING_STEPS as f64;
    let from = at_secs - HEADING_EASE_SECS;
    let mut angle: Option<f64> = None;
    for i in 0..=HEADING_STEPS {
        let Some(aim) = travel_at(history, from + i as f64 * step, unit, proj) else {
            continue;
        };
        angle = Some(match angle {
            None => aim,
            Some(a) => angle_lerp(a, aim, HEADING_CATCH),
        });
    }
    angle.unwrap_or(0.0)
}

fn travel_at(history: &History, at_secs: f64, unit: f64, proj: (f64, f64)) -> Option<f64> {
    let was = history.at(at_secs - HEADING_SECS)?;
    let now = history.at(at_secs)?;
    let vx = (now.x - was.x) * proj.0 / HEADING_SECS;
    let vy = (now.y - was.y) * proj.1 / HEADING_SECS;
    let speed = vx.hypot(vy) / unit;
    if speed.is_nan() || speed <= RESTING_PT_S {
        return None;
    }
    Some(vy.atan2(vx))
}
