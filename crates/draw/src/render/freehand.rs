//! `perfect-freehand` 1.2.3, the npm package freehand ink was tessellated with when the
//! renderer was TypeScript. Ported line for line so a stroke's outline is the same polygon,
//! float for float as far as `f64` allows, down to the loops that step a float by `1 / n` (they run one more or one
//! fewer time than `n` depending on the rounding, and the port must too).
//!
//! Only the path the renderer takes is here: identity easing, the default taper easings,
//! round caps.
//!
//! perfect-freehand is MIT licensed, © 2021 Stephen Ruiz Ltd.

use std::f64::consts::PI;

const RATE_OF_PRESSURE_CHANGE: f64 = 0.275;
const FIXED_PI: f64 = PI + 0.0001;
const START_CAP_SEGMENTS: f64 = 13.0;
const END_CAP_SEGMENTS: f64 = 29.0;
const CORNER_CAP_SEGMENTS: f64 = 13.0;
const END_NOISE_THRESHOLD: f64 = 3.0;
const MIN_STREAMLINE_T: f64 = 0.15;
const STREAMLINE_T_RANGE: f64 = 0.85;
const MIN_RADIUS: f64 = 0.01;
const DEFAULT_FIRST_PRESSURE: f64 = 0.25;
const DEFAULT_PRESSURE: f64 = 0.5;

type Vec2 = [f64; 2];

/// The options `getStroke` is given, as far as the renderer sets them.
#[derive(Clone, Copy, Debug)]
pub struct StrokeOptions {
    pub size: f64,
    pub thinning: f64,
    pub smoothing: f64,
    pub streamline: f64,
    pub simulate_pressure: bool,
    /// How far from each end the outline narrows to a point, in the points' own units; 0 is
    /// no taper, and a round cap.
    pub taper_start: f64,
    pub taper_end: f64,
    /// The stroke is finished: its last point is taken as it is rather than streamlined.
    pub last: bool,
}

struct StrokePoint {
    point: Vec2,
    pressure: f64,
    vector: Vec2,
    distance: f64,
    running_length: f64,
}

fn add(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] + b[0], a[1] + b[1]]
}

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] - b[0], a[1] - b[1]]
}

fn mul(a: Vec2, n: f64) -> Vec2 {
    [a[0] * n, a[1] * n]
}

fn per(a: Vec2) -> Vec2 {
    [a[1], -a[0]]
}

fn neg(a: Vec2) -> Vec2 {
    [-a[0], -a[1]]
}

fn dpr(a: Vec2, b: Vec2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn uni(a: Vec2) -> Vec2 {
    let len = a[0].hypot(a[1]);
    [a[0] / len, a[1] / len]
}

fn dist(a: Vec2, b: Vec2) -> f64 {
    (a[1] - b[1]).hypot(a[0] - b[0])
}

fn dist2(a: Vec2, b: Vec2) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    dx * dx + dy * dy
}

fn lrp(a: Vec2, b: Vec2, t: f64) -> Vec2 {
    add(a, mul(sub(b, a), t))
}

fn prj(a: Vec2, b: Vec2, c: f64) -> Vec2 {
    add(a, mul(b, c))
}

fn rot_around(a: Vec2, c: Vec2, r: f64) -> Vec2 {
    let s = r.sin();
    let co = r.cos();
    let px = a[0] - c[0];
    let py = a[1] - c[1];
    [px * co - py * s + c[0], px * s + py * co + c[1]]
}

/// `t` from `step` while `t <= 1` (or `< 1`), stepping by a float as the original does.
fn steps(step: f64, from: f64, inclusive: bool) -> Vec<f64> {
    let mut out = Vec::new();
    let mut t = from;
    while if inclusive { t <= 1.0 } else { t < 1.0 } {
        out.push(t);
        t += step;
    }
    out
}

fn stroke_radius(size: f64, thinning: f64, pressure: f64) -> f64 {
    size * (0.5 - thinning * (0.5 - pressure))
}

fn simulate_pressure(prev: f64, distance: f64, size: f64) -> f64 {
    let sp = (distance / size).min(1.0);
    let rp = (1.0 - sp).min(1.0);
    (prev + (rp - prev) * (sp * RATE_OF_PRESSURE_CHANGE)).min(1.0)
}

/// `getStroke`: the outline polygon around `points`, each `[x, y, pressure]`.
pub fn get_stroke(points: &[[f64; 3]], options: &StrokeOptions) -> Vec<Vec2> {
    outline_points(&stroke_points(points, options), options)
}

fn stroke_points(points: &[[f64; 3]], options: &StrokeOptions) -> Vec<StrokePoint> {
    if points.is_empty() {
        return Vec::new();
    }
    let t = MIN_STREAMLINE_T + (1.0 - options.streamline) * STREAMLINE_T_RANGE;
    // Pressure is optional in the original's points, and its interpolated ones carry none.
    let mut pts: Vec<(Vec2, Option<f64>)> =
        points.iter().map(|p| ([p[0], p[1]], Some(p[2]))).collect();
    if pts.len() == 2 {
        let last = pts[1].0;
        pts.truncate(1);
        for i in 1..5 {
            pts.push((lrp(pts[0].0, last, i as f64 / 4.0), None));
        }
    }
    if pts.len() == 1 {
        pts.push((add(pts[0].0, [1.0, 1.0]), pts[0].1));
    }
    let valid = |p: Option<f64>| p.filter(|p| *p >= 0.0);
    let mut out = vec![StrokePoint {
        point: pts[0].0,
        pressure: valid(pts[0].1).unwrap_or(DEFAULT_FIRST_PRESSURE),
        vector: [1.0, 1.0],
        distance: 0.0,
        running_length: 0.0,
    }];
    let mut reached_minimum = false;
    let mut running_length = 0.0;
    let max = pts.len() - 1;
    for (i, &(at, pressure)) in pts.iter().enumerate().skip(1) {
        let prev = out.last().expect("seeded above").point;
        let point = if options.last && i == max {
            at
        } else {
            lrp(prev, at, t)
        };
        if prev == point {
            continue;
        }
        let distance = dist(point, prev);
        running_length += distance;
        if i < max && !reached_minimum {
            if running_length < options.size {
                continue;
            }
            reached_minimum = true;
        }
        out.push(StrokePoint {
            point,
            pressure: valid(pressure).unwrap_or(DEFAULT_PRESSURE),
            vector: uni(sub(prev, point)),
            distance,
            running_length,
        });
    }
    out[0].vector = out.get(1).map(|p| p.vector).unwrap_or([0.0, 0.0]);
    out
}

fn outline_points(points: &[StrokePoint], options: &StrokeOptions) -> Vec<Vec2> {
    let StrokeOptions {
        size,
        smoothing,
        thinning,
        simulate_pressure: simulate,
        taper_start,
        taper_end,
        last: finished,
        ..
    } = *options;
    if points.is_empty() || size <= 0.0 {
        return Vec::new();
    }
    let total_length = points[points.len() - 1].running_length;
    let min_distance = (size * smoothing).powi(2);
    let mut left: Vec<Vec2> = Vec::new();
    let mut right: Vec<Vec2> = Vec::new();

    let mut prev_pressure = points.iter().take(10).fold(points[0].pressure, |acc, p| {
        let pressure = if simulate {
            simulate_pressure(acc, p.distance, size)
        } else {
            p.pressure
        };
        (acc + pressure) / 2.0
    });
    let mut radius = stroke_radius(size, thinning, points[points.len() - 1].pressure);
    let mut first_radius: Option<f64> = None;
    let mut prev_vector = points[0].vector;
    let mut prev_left = points[0].point;
    let mut prev_right = prev_left;
    let mut temp_left = prev_left;
    let mut temp_right = prev_right;
    let mut prev_sharp = false;

    for (i, p) in points.iter().enumerate() {
        let mut pressure = p.pressure;
        let StrokePoint {
            point,
            vector,
            distance,
            running_length,
            ..
        } = *p;
        let is_last = i == points.len() - 1;
        if !is_last && total_length - running_length < END_NOISE_THRESHOLD {
            continue;
        }
        if thinning != 0.0 {
            if simulate {
                pressure = simulate_pressure(prev_pressure, distance, size);
            }
            radius = stroke_radius(size, thinning, pressure);
        } else {
            radius = size / 2.0;
        }
        if first_radius.is_none() {
            first_radius = Some(radius);
        }
        // How far into a taper this point is, eased: in quickly at the start, out late at the end.
        let start = if running_length < taper_start {
            let t = running_length / taper_start;
            t * (2.0 - t)
        } else {
            1.0
        };
        let end = if total_length - running_length < taper_end {
            let t = (total_length - running_length) / taper_end - 1.0;
            t * t * t + 1.0
        } else {
            1.0
        };
        radius = (radius * start.min(end)).max(MIN_RADIUS);

        let next_vector = if is_last {
            vector
        } else {
            points[i + 1].vector
        };
        let next_dpr = if is_last {
            1.0
        } else {
            dpr(vector, next_vector)
        };
        let prev_dpr = dpr(vector, prev_vector);
        let sharp = prev_dpr < 0.0 && !prev_sharp;
        let next_sharp = next_dpr < 0.0;
        if sharp || next_sharp {
            let offset = mul(per(prev_vector), radius);
            for t in steps(1.0 / CORNER_CAP_SEGMENTS, 0.0, true) {
                temp_left = rot_around(sub(point, offset), point, FIXED_PI * t);
                left.push(temp_left);
                temp_right = rot_around(add(point, offset), point, FIXED_PI * -t);
                right.push(temp_right);
            }
            prev_left = temp_left;
            prev_right = temp_right;
            if next_sharp {
                prev_sharp = true;
            }
            continue;
        }
        prev_sharp = false;
        if is_last {
            let offset = mul(per(vector), radius);
            left.push(sub(point, offset));
            right.push(add(point, offset));
            continue;
        }
        let offset = mul(per(lrp(next_vector, vector, next_dpr)), radius);
        temp_left = sub(point, offset);
        if i <= 1 || dist2(prev_left, temp_left) > min_distance {
            left.push(temp_left);
            prev_left = temp_left;
        }
        temp_right = add(point, offset);
        if i <= 1 || dist2(prev_right, temp_right) > min_distance {
            right.push(temp_right);
            prev_right = temp_right;
        }
        prev_pressure = pressure;
        prev_vector = vector;
    }

    let first = points[0].point;
    let last = if points.len() > 1 {
        points[points.len() - 1].point
    } else {
        add(points[0].point, [1.0, 1.0])
    };
    let tapered = taper_start > 0.0 || taper_end > 0.0;
    if points.len() == 1 {
        // A lone point is a dot unless a taper is still to come.
        if !tapered || finished {
            return dot(first, first_radius.unwrap_or(radius));
        }
        right.reverse();
        return left.into_iter().chain(right).collect();
    }
    // A tapered end comes to its point instead of a cap.
    let start_cap: Vec<Vec2> = if taper_start > 0.0 {
        Vec::new()
    } else {
        steps(1.0 / START_CAP_SEGMENTS, 1.0 / START_CAP_SEGMENTS, true)
            .into_iter()
            .map(|t| rot_around(right[0], first, FIXED_PI * t))
            .collect()
    };
    let end_cap: Vec<Vec2> = if taper_end > 0.0 {
        vec![last]
    } else {
        let direction = per(neg(points[points.len() - 1].vector));
        let end_start = prj(last, direction, radius);
        steps(1.0 / END_CAP_SEGMENTS, 1.0 / END_CAP_SEGMENTS, false)
            .into_iter()
            .map(|t| rot_around(end_start, last, FIXED_PI * 3.0 * t))
            .collect()
    };
    right.reverse();
    left.into_iter()
        .chain(end_cap)
        .chain(right)
        .chain(start_cap)
        .collect()
}

fn dot(center: Vec2, radius: f64) -> Vec<Vec2> {
    let offset = add(center, [1.0, 1.0]);
    let start = prj(center, uni(per(sub(center, offset))), -radius);
    steps(1.0 / START_CAP_SEGMENTS, 1.0 / START_CAP_SEGMENTS, true)
        .into_iter()
        .map(|t| rot_around(start, center, FIXED_PI * 2.0 * t))
        .collect()
}
