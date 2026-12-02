//! `render/ruler.ts`: what a ruler is, geometrically. The frame its scale runs in, how big
//! its markings are for the depth it has been given, the ticks that scale wants, where their
//! numbers can actually go, and the tag that names its unit. Pure, so the renderer only paints
//! what is worked out here.
//!
//! Nothing about a reading is stored: a ruler's length is measured off its page-space edge
//! every frame, so scaling one re-marks it instead of stretching a stale scale.

use serde::Deserialize;

use crate::model::shapes::{Point, RulerUnit, Shape, LOGICAL_WIDTH, RULER_DEPTH, RULER_UNITS};
use crate::render::geometry::{obb_corners, positive};

/// How a surface's own pixels relate to the logical page: `per_unit` is how many of the
/// source's device pixels one logical unit is worth, `scale` how many of those go to one
/// logical point. Answered by the surface, since the logical page carries no source size.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourcePixels {
    pub per_unit: f64,
    /// 1 on an ordinary display, 2 on a Retina one. Where it is 1 a ruler offers no `pt`.
    pub scale: f64,
}

/// The frame a ruler's markings are laid out in: its measuring edge as an origin, a direction
/// and a length, plus how deep the body runs off it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RulerFrame {
    /// Where the scale reads zero: the measuring edge's start, in page space.
    pub at: Point,
    /// Unit vector along the measuring edge (page space).
    pub along: Point,
    /// Unit vector from the edge into the body (page space).
    pub down: Point,
    /// The edge's page-space length, which is the length being measured (logical units).
    pub len: f64,
    /// How far the body runs off the edge (logical units, always positive).
    pub depth: f64,
    /// The edge's heading, for markings laid along it.
    pub angle: f64,
    /// `1` where the body lies clockwise of the edge, `-1` where a mirrored transform put it
    /// counter-clockwise. The renderer multiplies its own `y` by this instead of mirroring
    /// the canvas, which would mirror the numbers too.
    pub side: f64,
}

/// A ruler's frame, or `None` for one with no length to measure.
pub fn ruler_frame(shape: &Shape) -> Option<RulerFrame> {
    let [tl, tr, _, bl] = obb_corners(shape);
    let (ex, ey) = (tr.x - tl.x, tr.y - tl.y);
    let len = ex.hypot(ey);
    let (dx, dy) = (bl.x - tl.x, bl.y - tl.y);
    let depth = dx.hypot(dy);
    if !positive(len) || !positive(depth) {
        return None;
    }
    let along = Point::new(ex / len, ey / len);
    let down = Point::new(dx / depth, dy / depth);
    Some(RulerFrame {
        at: tl,
        along,
        down,
        len,
        depth,
        angle: along.y.atan2(along.x),
        side: if along.x * down.y - along.y * down.x >= 0.0 {
            1.0
        } else {
            -1.0
        },
    })
}

/// A point of a ruler's frame, from coordinates along the edge and into the body.
pub fn ruler_point(f: &RulerFrame, along: f64, into: f64) -> Point {
    Point::new(
        f.at.x + f.along.x * along + f.down.x * into,
        f.at.y + f.along.y * along + f.down.y * into,
    )
}

/// How far each rank of tick reaches into the body, as a fraction of the sizing depth: a
/// ruler pulled thin gets finer markings instead of markings that no longer fit.
const TICK_REACH: [f64; 3] = [0.16, 0.25, 0.36];

/// The same on a ruler too thin for numbers, where the scale takes almost all of the body.
/// Measured off the true depth rather than the stepped one, since taking the room it actually
/// has is the point; the longest still stops short of the far edge.
const BARE_REACH: [f64; 3] = [0.4, 0.6, 0.82];

/// Tick widths, as a fraction of the sizing depth, with [`HAIRLINE`] as the floor.
const TICK_WIDTH: [f64; 3] = [0.02, 0.027, 0.036];
const HAIRLINE: f64 = 0.5;

/// Where the numbers sit, and how big they are, as fractions of the sizing depth.
const LABEL_AT: f64 = 0.57;
const LABEL_SIZE: f64 = 0.3;

/// How thin a ruler goes before its numbers come off (logical units). The ticks stay.
const MIN_LABEL_DEPTH: f64 = 12.0;

/// The unit's writing and its chevrons, as multiples of the label size. The writing's width
/// is taken as given rather than measured, so the tag never resizes under a press.
const UNIT_TEXT: f64 = 1.25;
const UNIT_CHEVRON: f64 = 1.2;
const UNIT_GAP: f64 = 0.26;

/// Phosphor's `CaretUpDown` off its own 256 grid, as fractions of the glyph's size: the same
/// icon every other select control in the app wears.
const CARET_W: f64 = 96.0 / 256.0;
const CARET_ARM: f64 = 42.35 / 256.0;
const CARET_APEX: f64 = 84.69 / 256.0;
const CARET_STROKE: f64 = 8.0 / 256.0;

/// How tall the tag is, as a multiple of the label size: the writing's line box alone.
const UNIT_LINE: f64 = 1.0;

/// Where the tag starts along the edge, as a multiple of the label size: clear of the zero tick.
const UNIT_FROM_ZERO: f64 = 0.3;

/// How big the tag's press target is, at least (logical units): a transform handle's
/// tolerance. It grows only into the ruler's own body.
const UNIT_PRESS: f64 = 28.0;

/// How much clear space two numbers keep between them, as a multiple of the writing's size.
const LABEL_GAP: f64 = 0.6;

/// The unit tag's box, and how far along the edge it starts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RulerTagBox {
    pub w: f64,
    pub h: f64,
    pub from: f64,
}

/// Every size a ruler's markings are drawn at, worked out from the depth it has been given.
/// One computation, so what is measured for the layout is what is painted.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RulerMetrics {
    /// The depth the markings are sized for ([`sizing_depth`]).
    pub depth: f64,
    /// How far each rank of tick reaches in (logical units), indexed by [`RulerTick::rank`].
    pub reach: [f64; 3],
    /// Each rank's stroke width.
    pub width: [f64; 3],
    /// How far in the numbers' middles sit.
    pub label_at: f64,
    /// The writing's size.
    pub label_size: f64,
    /// Whether there is room to number the scale at all.
    pub labels: bool,
    pub tag: RulerTagBox,
}

/// The depth a ruler's markings are sized for: its own, rounded to the nearest
/// [`RULER_DEPTH_STEP`], so a resize restyles the scale at a handful of sizes rather than
/// every pixel, and at the very sizes a Shift-resize snaps to.
pub fn sizing_depth(depth: f64) -> f64 {
    let d = depth.max(0.0);
    // `Math.round`; the same as Rust's for the non-negative.
    RULER_DEPTH_STEP.max((d / RULER_DEPTH_STEP).round() * RULER_DEPTH_STEP)
}

pub fn ruler_metrics(depth: f64) -> RulerMetrics {
    let d = sizing_depth(depth);
    let label_size = d * LABEL_SIZE;
    let labels = d >= MIN_LABEL_DEPTH;
    let bare = depth.max(0.0);
    let reach = if labels {
        TICK_REACH.map(|r| d * r)
    } else {
        BARE_REACH.map(|r| bare * r)
    };
    RulerMetrics {
        depth: d,
        reach,
        width: TICK_WIDTH.map(|w| HAIRLINE.max(d * w)),
        label_at: d * LABEL_AT,
        label_size,
        labels,
        tag: RulerTagBox {
            w: label_size * (UNIT_TEXT + UNIT_GAP + UNIT_CHEVRON * CARET_W),
            h: label_size * UNIT_LINE,
            from: label_size * UNIT_FROM_ZERO,
        },
    }
}

/// The `CaretUpDown` beside the unit, in the ruler's frame: `dx` from the writing's middle,
/// then the glyph's own measurements about its centre.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RulerCaret {
    pub dx: f64,
    pub half_w: f64,
    pub arm: f64,
    pub apex: f64,
    pub stroke: f64,
}

/// The unit tag in both spaces at once: the writing the renderer paints in the ruler's frame,
/// and the page-space quad a press is tested against. One computation, so what is pressable is
/// where the unit is written.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RulerUnitTag {
    /// The writing's box, in the ruler's own frame: along the edge, then into the body.
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// Where the unit itself is centred, along the edge from the writing's middle. An offset,
    /// so the renderer turns the unit and its caret as one group on a leftward ruler.
    pub text_dx: f64,
    pub caret: RulerCaret,
    /// The press target: the writing's ground, grown to what a pen or a finger can hit.
    pub corners: [Point; 4],
}

/// The tag naming the unit, written like a number in the numbers' lane at the zero end:
/// `None` on a ruler too thin to number, there being nothing to name a unit for. The numbers
/// keep clear of the writing ([`ruler_labels`]), not of the larger press target.
pub fn ruler_unit_tag(f: &RulerFrame, m: &RulerMetrics) -> Option<RulerUnitTag> {
    if !m.labels {
        return None;
    }
    let w = m.tag.w.min(f.len);
    let h = m.tag.h.min(f.depth);
    let x = 0.0_f64.max(m.tag.from.min(f.len - w));
    // In the numbers' own lane, nudged back inside on a ruler too thin to hold it there.
    let y = 0.0_f64.max(m.label_at - h / 2.0).min(f.depth - h);
    let glyph = m.label_size * UNIT_CHEVRON;
    let text_w = w - UNIT_GAP * m.label_size - glyph * CARET_W;
    let grow = |span: f64, limit: f64| 0.0_f64.max(UNIT_PRESS.min(limit) - span) / 2.0;
    let gx = grow(w, f.len);
    let gy = grow(h, f.depth);
    let px0 = 0.0_f64.max((x - gx).min(f.len - w - 2.0 * gx));
    let py0 = 0.0_f64.max((y - gy).min(f.depth - h - 2.0 * gy));
    let pw = w + 2.0 * gx;
    let ph = h + 2.0 * gy;
    Some(RulerUnitTag {
        x,
        y,
        w,
        h,
        text_dx: (text_w - w) / 2.0,
        caret: RulerCaret {
            dx: (w - glyph * CARET_W) / 2.0,
            half_w: glyph * CARET_W / 2.0,
            arm: glyph * CARET_ARM,
            apex: glyph * CARET_APEX,
            stroke: glyph * CARET_STROKE,
        },
        corners: [
            ruler_point(f, px0, py0),
            ruler_point(f, px0 + pw, py0),
            ruler_point(f, px0 + pw, py0 + ph),
            ruler_point(f, px0, py0 + ph),
        ],
    })
}

/// One marking on the scale: where along the edge it stands (logical units), what it reads in
/// the ruler's unit, and its rank: 2 for a numbered tick, 1 for the halfway one, 0 the rest.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RulerTick {
    pub at: f64,
    pub value: f64,
    pub rank: u8,
}

/// A ruler's markings: what its edge reads end to end, and the ticks along it.
#[derive(Clone, Debug, PartialEq)]
pub struct RulerScale {
    pub unit: RulerUnit,
    /// The whole edge's reading, in `unit`.
    pub total: f64,
    /// How much one numbered tick is worth.
    pub step: f64,
    /// Logical units per one of `unit`'s units: what turns a reading into a position.
    pub per: f64,
    pub ticks: Vec<RulerTick>,
    /// How many decimals the numbers need at this step.
    pub decimals: usize,
}

/// Tenths between one number and the next, the middle one drawn taller.
const SUBDIVISION: usize = 10;

/// How close together the unnumbered ticks may get (logical units).
const MINOR_MIN: f64 = 5.0;

/// How far apart numbered ticks are asked to be, at least: ten minor ticks, so choosing the
/// step chooses the spacing and the tenths can never crowd.
const MAJOR_MIN: f64 = MINOR_MIN * SUBDIVISION as f64;

/// A cap on the ticks one ruler draws, so one dragged over the whole page under a fine unit
/// cannot cost a frame.
const TICK_LIMIT: f64 = 400.0;

/// One percent of the source's width, in logical units: the logical page spans it exactly.
const LOGICAL_PER_PERCENT: f64 = LOGICAL_WIDTH / 100.0;

/// How many logical units one of `unit`'s units is worth, or `None` where this surface cannot
/// say. Percent needs nothing; the pixel units need the surface's [`SourcePixels`].
pub fn logical_per(unit: RulerUnit, source: Option<SourcePixels>) -> Option<f64> {
    if unit == RulerUnit::Pct {
        return Some(LOGICAL_PER_PERCENT);
    }
    let source = source.filter(|s| s.per_unit > 0.0 && s.scale > 0.0)?;
    // A point is `scale` device pixels, so it takes `scale` times as many logical units.
    Some(match unit {
        RulerUnit::Px => 1.0 / source.per_unit,
        _ => source.scale / source.per_unit,
    })
}

/// Which units a ruler on this surface offers, in the order its tag walks them: percent
/// always, the pixel units where the surface can put a number to them, and `pt` only where it
/// differs from `px`, since two units reading the same number is a control that does nothing.
pub fn offered_units(source: Option<SourcePixels>) -> Vec<RulerUnit> {
    RULER_UNITS
        .into_iter()
        .filter(|&unit| {
            !(unit == RulerUnit::Pt && source.is_some_and(|s| s.scale == 1.0))
                && logical_per(unit, source).is_some()
        })
        .collect()
}

/// `raw` rounded up to the next 1, 2 or 5 times a power of ten: the steps a scale is readable
/// at without arithmetic.
pub fn nice_step(raw: f64) -> f64 {
    if !positive(raw) || !raw.is_finite() {
        return 1.0;
    }
    let decade = 10f64.powf(raw.log10().floor());
    for m in [1.0, 2.0, 5.0] {
        if raw <= m * decade {
            return m * decade;
        }
    }
    10.0 * decade
}

/// The markings for an edge of page-space length `len` read at `per` logical units per unit
/// ([`logical_per`]).
pub fn ruler_scale(len: f64, unit: RulerUnit, per: f64) -> RulerScale {
    let total = len / per;
    let step = nice_step(MAJOR_MIN / per);
    let minor = step / SUBDIVISION as f64;
    // `Math.min`, which keeps a NaN where `f64::min` would drop it: no count, no ticks.
    let count = (total / minor).floor();
    let count = if count > TICK_LIMIT {
        TICK_LIMIT
    } else {
        count
    };
    let mut ticks = Vec::new();
    let mut i = 0;
    while i as f64 <= count {
        let value = i as f64 * minor;
        let rank = match i % SUBDIVISION {
            0 => 2,
            r if r == SUBDIVISION / 2 => 1,
            _ => 0,
        };
        ticks.push(RulerTick {
            at: value * per,
            value,
            rank,
        });
        i += 1;
    }
    RulerScale {
        unit,
        total,
        step,
        per,
        ticks,
        decimals: decimals_for(step),
    }
}

/// How many decimals a step needs to be written without two ticks reading alike.
fn decimals_for(step: f64) -> usize {
    if step >= 1.0 {
        return 0;
    }
    (-step.log10()).ceil().min(2.0) as usize
}

/// One number, placed: which tick it belongs to, and where its middle goes.
#[derive(Clone, Debug, PartialEq)]
pub struct RulerLabel {
    /// The tick this reads, along the edge.
    pub at: f64,
    /// Where the writing's middle goes: `at`, moved in only as far as staying on the ruler
    /// needs.
    pub x: f64,
    /// How wide the writing is.
    pub w: f64,
    pub text: String,
}

/// What a ruler offers to number: its numbered ticks, or, on one too short to have two of
/// them, its own length written at the end it measures to, a lone `0` telling nobody anything.
fn label_candidates(f: &RulerFrame, scale: &RulerScale) -> Vec<RulerTick> {
    let numbered: Vec<RulerTick> = scale
        .ticks
        .iter()
        .filter(|t| t.rank == 2)
        .copied()
        .collect();
    if numbered.len() >= 2 {
        return numbered;
    }
    vec![RulerTick {
        at: f.len,
        value: scale.total,
        rank: 2,
    }]
}

/// The numbers a ruler can actually show, in the order they were placed. None is written off
/// the ruler (an overhanging one is pushed in, which sits the ends flush); one that would touch
/// a number already placed is dropped rather than shifted beside the wrong tick; and the ends
/// go first, the far one before the zero. Everything is placed round the unit tag.
///
/// `measure` is the surface's text measurement at [`RulerMetrics::label_size`], so the layout
/// is decided against the writing that will actually be painted.
pub fn ruler_labels(
    f: &RulerFrame,
    scale: &RulerScale,
    m: &RulerMetrics,
    measure: &mut dyn FnMut(&str) -> f64,
) -> Vec<RulerLabel> {
    if !m.labels {
        return Vec::new();
    }
    let gap = m.label_size * LABEL_GAP;
    let candidates: Vec<RulerLabel> = label_candidates(f, scale)
        .into_iter()
        .map(|tick| {
            let text = ruler_label(tick.value, scale.decimals);
            let w = measure(&text);
            let half = w / 2.0;
            let x = tick.at.max(half).min(half.max(f.len - half));
            RulerLabel {
                at: tick.at,
                x,
                w,
                text,
            }
        })
        .collect();
    let last = candidates.len() - 1;
    let ends = if last > 0 { vec![last, 0] } else { vec![0] };
    let mut taken: Vec<(f64, f64)> = ruler_unit_tag(f, m)
        .map(|tag| (tag.x + tag.w / 2.0, tag.w))
        .into_iter()
        .collect();
    let mut placed = Vec::new();
    for i in ends.into_iter().chain(1..last) {
        let c = &candidates[i];
        if !taken
            .iter()
            .all(|&(x, w)| (x - c.x).abs() >= (w + c.w) / 2.0 + gap)
        {
            continue;
        }
        taken.push((c.x, c.w));
        placed.push(c.clone());
    }
    placed
}

/// A tick's number as the ruler writes it: JavaScript's `value.toFixed(decimals)`, digit for
/// digit, since both renderers have to write the same numbers.
pub fn ruler_label(value: f64, decimals: usize) -> String {
    to_fixed(value, decimals)
}

/// `Number.prototype.toFixed` for `decimals` up to 20. Rust's own fixed formatting is exactly
/// rounded too, but breaks an exact tie to even where JavaScript goes away from zero, and
/// writes a sign on negative zero.
fn to_fixed(value: f64, decimals: usize) -> String {
    debug_assert!(decimals <= 20, "toFixed's own range");
    if value.is_nan() {
        return "NaN".into();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let a = value.abs();
    if a >= 1e21 {
        return format!("{sign}{}", js_exponential(a));
    }
    // A tie is exact, so `a` has at most `decimals + 1` binary places: doubling that many
    // times leaves a whole number, and nothing at or past 2^52 has a fraction at all.
    let doubled = a * 2f64.powi(decimals as i32 + 1);
    if a < 4_503_599_627_370_496.0 && doubled.fract() == 0.0 {
        let tenths = doubled as u128 * 5u128.pow(decimals as u32 + 1);
        if tenths % 10 == 5 {
            let n = tenths / 10 + 1;
            let unit = 10u128.pow(decimals as u32);
            return match decimals {
                0 => format!("{sign}{n}"),
                _ => format!("{sign}{}.{:0decimals$}", n / unit, n % unit),
            };
        }
    }
    format!("{sign}{a:.decimals$}")
}

/// `String(a)` for a finite `a` at or past 1e21, where JavaScript writes an exponent.
fn js_exponential(a: f64) -> String {
    if a.is_infinite() {
        return "Infinity".into();
    }
    format!("{a:e}").replacen('e', "e+", 1)
}

/// What the tag says: the unit alone. The length is already written along the edge.
pub fn ruler_unit_label(unit: RulerUnit) -> &'static str {
    unit.label()
}

/// Whether the measuring edge heads leftward, so the numbers along it have to be turned to
/// read upright. A screen ruler is read, not held.
pub fn ruler_flipped(f: &RulerFrame) -> bool {
    f.angle.cos() < 0.0
}

/// How far apart the depths a Shift-resize lands on are (logical units): a quarter of a
/// ruler's full depth.
pub const RULER_DEPTH_STEP: f64 = RULER_DEPTH / 4.0;

#[cfg(test)]
mod tests;
