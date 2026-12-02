//! `render/grid.ts`: the grid reveal, a graph-paper grid uncovered by the
//! cursor like wiping fog off glass. Each frame the cursor stamps a soft blob into a
//! persistent screen-space mask that decays with a fixed half-life. Screen-space on
//! purpose: the fog lives on the glass while the grid, pinned to logical space, slides
//! underneath. The grid also says what is armed: while an attachment is in effect the
//! reveal is confined to the target's box ([`GridReveal::set_scope`]), fine and faint where small.
//!
//! One frame here is two calls where the TypeScript `paint` is one: [`GridReveal::step`]
//! decays and stamps the mask and answers the box the frame paints, so a surface can size a
//! tile to it, and [`GridReveal::paint`] draws that box. A page paints its whole canvas
//! and lets the compositor find the dirty part; a native surface uploads what it draws.

use drawzee_canvas::canvas2d::Canvas2d;

use crate::render::viewport::{to_screen, viewport_scale, Viewport};

/// The one accent everything drawn over the screen wears, Heather: the grid, the edge
/// frame, the attachment outline and any outline the app draws round a region it is working
/// on. See `grid.ts`.
pub const GRID_ACCENT: &str = "#8369B8";
/// The same as `(r, g, b)`, for rgba fills.
pub const GRID_ACCENT_RGB: (f64, f64, f64) = (131.0, 105.0, 184.0);
/// Ink on a fill of [`GRID_ACCENT`]: the lit rung and the scroll arrow.
pub const GRID_ACCENT_INK: (f64, f64, f64) = (255.0, 255.0, 255.0);

/// Screen-px radius of the reveal blob, before per-stamp size jitter.
const REVEAL_RADIUS: f64 = 120.0;
/// Minor grid spacing in logical units; scales with zoom.
const GRID_LOGICAL: f64 = 32.0;
/// Every Nth line is a brighter major line, for the graph-paper hierarchy.
const MAJOR_EVERY: i64 = 4;
/// Fraction of the blob radius fully lit before the falloff. Small: a hard plateau reads
/// as a stencil glued to the cursor.
const SOLID_FRACTION: f64 = 0.25;
/// Half-life of the revealed trail, ms.
const TRAIL_HALF_LIFE: f64 = 420.0;
/// Gap between stamps along the cursor's path, so fast flicks leave a continuous wake.
const STAMP_SPACING: f64 = REVEAL_RADIUS / 3.0;
/// Cap on stamps per frame, so a huge flick smears rather than stalls.
const MAX_STAMPS: usize = 32;
/// Distinct ragged-blob sprites to stamp with.
const STAMP_VARIANTS: usize = 4;
/// How long after the last move the trail keeps animating: ~6 half-lives, under 2% residue.
const SETTLE_MS: f64 = 2400.0;
/// Slices the wake's box is kept in, so it can shrink as the trail decays: a stamp joins the
/// newest, and a slice older than [`SETTLE_MS`] holds nothing the mask can still show and is
/// dropped. Four is enough that the box is never more than [`SETTLE_MS`]/4 stale, and few
/// enough that the union is trivial. Without this the box only ever grew, and a cursor swept
/// across a display made every later frame decay, stroke and composite the whole screen
/// (measured: `lab/gpuilab/README.md`).
const WAKE_SLICES: usize = 4;
/// Below this many cells across its shorter side a scoped grid switches to the fine mode:
/// one or two lines inside a button read as a stray mark.
const DENSE_UNDER_CELLS: f64 = 6.0;
/// Floor on the fine mode's spacing (screen px), so it stops at a texture and never a wash.
const MIN_DENSE_STEP: f64 = 6.0;
/// Line strengths, coarse and fine. The fine mode is fainter: four times the lines would
/// be four times the wash over something small.
const COARSE_INK: GridInk = GridInk {
    minor: 0.35,
    major: 0.75,
    under: 0.1,
};
const FINE_INK: GridInk = GridInk {
    minor: 0.16,
    major: 0.42,
    under: 0.06,
};

/// A box the grid is confined to, in the paint canvas's own CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GridScope {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// How faint the two line weights and their under-stroke are drawn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GridInk {
    pub minor: f64,
    pub major: f64,
    pub under: f64,
}

/// A screen-px box, `x0 <= x1`, `y0 <= y1`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Bounds {
    fn union(self, o: Bounds) -> Bounds {
        Bounds {
            x0: self.x0.min(o.x0),
            y0: self.y0.min(o.y0),
            x1: self.x1.max(o.x1),
            y1: self.y1.max(o.y1),
        }
    }

    /// The parts of `self` that `inner` does not cover, as up to four rectangles: what to
    /// wipe from the mask when the wake's box shrinks. `pub(crate)` for the cross-language
    /// fixture in [`super::parity`]; nothing outside this file calls it.
    pub(crate) fn minus(self, inner: Bounds) -> Vec<Bounds> {
        let mut out = Vec::new();
        let mut push = |x0: f64, y0: f64, x1: f64, y1: f64| {
            if x1 > x0 && y1 > y0 {
                out.push(Bounds { x0, y0, x1, y1 });
            }
        };
        // Above, below, then the two sides of the band `inner` sits in.
        push(
            self.x0,
            self.y0,
            self.x1,
            inner.y0.max(self.y0).min(self.y1),
        );
        push(
            self.x0,
            inner.y1.max(self.y0).min(self.y1),
            self.x1,
            self.y1,
        );
        let band0 = inner.y0.max(self.y0).min(self.y1);
        let band1 = inner.y1.max(self.y0).min(self.y1);
        push(self.x0, band0, inner.x0.max(self.x0).min(self.x1), band1);
        push(inner.x1.max(self.x0).min(self.x1), band0, self.x1, band1);
        out
    }
}

/// Everything a frame needs to rasterize the grid.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GridPlan {
    pub step: f64,
    pub ink: GridInk,
    /// The point line 0 passes through: the viewport's logical origin, or the scope's corner.
    pub ox: f64,
    pub oy: f64,
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

/// Decide what this frame draws, in CSS pixels. Pure, so the two rules are testable: a
/// scoped grid never paints outside its box, and a box too small for
/// [`DENSE_UNDER_CELLS`] cells is subdivided and faded. `None` when nothing to draw.
///
/// `step` is the coarse spacing in screen px ([`GRID_LOGICAL`] through the viewport's
/// scale); `origin` the viewport's logical origin in screen px, used when nothing is
/// scoped; `bounds` the box the reveal mask can currently show; `canvas` the canvas in CSS
/// px, the outer clamp when nothing is scoped.
pub fn grid_plan(
    step: f64,
    origin: (f64, f64),
    scope: Option<&GridScope>,
    bounds: &Bounds,
    canvas: (f64, f64),
) -> Option<GridPlan> {
    let mut step = step;
    // Written this way round so a NaN step draws nothing too.
    if step.is_nan() || step <= 0.0 {
        return None;
    }
    let mut ink = COARSE_INK;
    if let Some(s) = scope {
        if s.w.min(s.h) < step * DENSE_UNDER_CELLS {
            step = (step / MAJOR_EVERY as f64).max(MIN_DENSE_STEP);
            ink = FINE_INK;
        }
    }
    let x0 = scope.map_or(0.0, |s| s.x).max(bounds.x0);
    let y0 = scope.map_or(0.0, |s| s.y).max(bounds.y0);
    let x1 = scope.map_or(canvas.0, |s| s.x + s.w).min(bounds.x1);
    let y1 = scope.map_or(canvas.1, |s| s.y + s.h).min(bounds.y1);
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    // Scoped, the grid counts from the box's corner, so its first line is the target's edge
    // and the grid travels with the target.
    let (ox, oy) = scope.map_or(origin, |s| (s.x, s.y));
    Some(GridPlan {
        step,
        ink,
        ox,
        oy,
        x0,
        y0,
        x1,
        y1,
    })
}

/// A part of the surface to draw, `(x, y, w, h)` in screen px: what [`GridPlan::tile`] sizes
/// and [`GridReveal::paint`] draws.
pub type Tile = (f64, f64, f64, f64);

/// A tile's size in device px, the size of the raster it needs and of the image it uploads.
pub fn tile_px(tile: Tile, dpr: f64) -> (i32, i32) {
    (
        ((tile.2 * dpr).round() as i32).max(0),
        ((tile.3 * dpr).round() as i32).max(0),
    )
}

impl GridPlan {
    /// The tile to draw this plan into: its box snapped out to whole screen pixels and
    /// clipped to a `canvas`-sized surface, as `(x, y, w, h)` in screen px. `None` when
    /// nothing of it is on the surface.
    ///
    /// Part of the same Rust-side split as [`GridReveal::step`] and [`GridReveal::paint`]:
    /// a page paints its whole canvas and lets the compositor find the dirty part, so its
    /// twin has nothing to size. The raster drawn into may be larger than this
    /// (`drawzee_canvas::canvas2d::grow_for`); the tile is what is drawn and uploaded.
    pub fn tile(&self, canvas: (f64, f64)) -> Option<Tile> {
        let x0 = self.x0.floor().max(0.0);
        let y0 = self.y0.floor().max(0.0);
        let x1 = self.x1.ceil().min(canvas.0);
        let y1 = self.y1.ceil().min(canvas.1);
        (x1 > x0 && y1 > y0).then_some((x0, y0, x1 - x0, y1 - y0))
    }
}

/// The numbers `src/render/grid.ts`'s `GRID_CONSTANTS` also holds. The pure
/// functions here carry the rest of the parity fixture; these are the ones only the reveal's
/// state machine reads, which a fixture cannot reach through a call. Named so that a constant
/// added on one side and not the other is a failure rather than a silence.
#[cfg(test)]
pub(crate) const PARITY_CONSTANTS: &[(&str, f64)] = &[
    ("REVEAL_RADIUS", REVEAL_RADIUS),
    ("GRID_LOGICAL", GRID_LOGICAL),
    ("MAJOR_EVERY", MAJOR_EVERY as f64),
    ("SOLID_FRACTION", SOLID_FRACTION),
    ("TRAIL_HALF_LIFE", TRAIL_HALF_LIFE),
    ("STAMP_SPACING", STAMP_SPACING),
    ("MAX_STAMPS", MAX_STAMPS as f64),
    ("STAMP_VARIANTS", STAMP_VARIANTS as f64),
    ("SETTLE_MS", SETTLE_MS),
    ("WAKE_SLICES", WAKE_SLICES as f64),
    ("DENSE_UNDER_CELLS", DENSE_UNDER_CELLS),
    ("MIN_DENSE_STEP", MIN_DENSE_STEP),
];

/// Position-seeded pseudo-random in [0,1): a resting cursor restamps identically every
/// frame (no shimmer) while a moving one tears the fog open irregularly.
fn jitter(x: f64, y: f64, k: f64) -> f64 {
    let s = (x * 12.9898 + y * 78.233 + k * 37.719).sin() * 43758.5453;
    s - s.floor()
}

/// Tiny deterministic PRNG for baking the sprite variants.
fn lcg(seed: u32) -> impl FnMut() -> f64 {
    let mut s = seed;
    move || {
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        s as f64 / 4294967296.0
    }
}

/// Tracks the cursor, owns the reveal mask, eases the enter/leave fade. Call [`Self::move_to`]
/// on pointer move, [`Self::hide`] on leave, and [`Self::step`] then [`Self::paint`] per
/// frame while [`Self::advance`] reports animation.
#[derive(Default)]
pub struct GridReveal {
    px: f64,
    py: f64,
    alpha: f64,
    target: f64,
    /// The instant of the last advance, ms; 0 before the first.
    last: f64,
    /// Elapsed ms of the latest advance, consumed by the next step's decay pass.
    dt: f64,
    moved: bool,
    /// When a motionless trail has fully dissolved and the frame loop may stop.
    settle_at: f64,

    mask: Option<Canvas2d>,
    stamp_sprites: Vec<Canvas2d>,
    stamp_size: i32,
    /// Screen position (CSS px) of the last stamp, to interpolate the wake.
    last_x: f64,
    last_y: f64,
    has_last: bool,
    /// The wake's box in [`WAKE_SLICES`] slices, newest first, bounding everything the mask
    /// may still reveal, so a frame decays, strokes and composites only where it can show.
    /// Sliced so it shrinks again as the trail dies; see [`WAKE_SLICES`].
    slices: [Option<Bounds>; WAKE_SLICES],
    /// When the newest slice began, ms.
    slice_at: f64,
    /// The density the mask was made at, so a wipe in screen px can reach its pixels.
    mask_dpr: f64,
    /// The box the grid is confined to, or `None` for the whole canvas.
    scope: Option<GridScope>,
}

impl GridReveal {
    pub fn new() -> Self {
        Self::default()
    }

    /// Confine the grid to the box the ink will belong to, or `None` for the whole surface:
    /// graph paper filling a button is the same sentence as the attachment outline, where
    /// the user is already looking. Lines anchor to the box while it holds. A box too
    /// small for a few cells switches to a finer, fainter grid ([`DENSE_UNDER_CELLS`]).
    pub fn set_scope(&mut self, scope: Option<GridScope>) {
        self.scope = scope.filter(|s| s.w > 0.0 && s.h > 0.0);
    }

    /// Reveal (or move) the pool to a logical point.
    pub fn move_to(&mut self, x: f64, y: f64) {
        self.px = x;
        self.py = y;
        self.target = 1.0;
        self.moved = true;
    }

    /// Fade the pool out. The next reveal starts a fresh blob rather than a wake from the exit.
    pub fn hide(&mut self) {
        self.target = 0.0;
        self.has_last = false;
    }

    /// Whether anything shows: false once a leave fade has completed.
    pub fn visible(&self) -> bool {
        self.alpha > 0.001
    }

    /// Step the fades; true while anything is still animating. `now` in ms.
    pub fn advance(&mut self, now: f64) -> bool {
        if self.last == 0.0 {
            self.last = now;
        }
        self.dt = (now - self.last).min(64.0);
        self.last = now;
        let k = 1.0 - 0.0001f64.powf(self.dt / 1000.0);
        self.alpha += (self.target - self.alpha) * k;
        if (self.target - self.alpha).abs() < 0.005 {
            self.alpha = self.target;
        }
        if self.moved {
            self.moved = false;
            self.settle_at = now + SETTLE_MS;
        }
        if self.alpha <= 0.001 && self.target == 0.0 {
            self.reset();
        }
        self.roll(now);
        self.alpha != self.target || (self.alpha > 0.001 && now < self.settle_at)
    }

    /// Decay the mask and stamp the path since the last frame, then say what this frame
    /// draws: the box the mask can reveal, inside the scope while one holds. `canvas` is the
    /// surface in CSS px, `dpr` its device pixels per CSS px. `None` when nothing to draw.
    pub fn step(&mut self, v: &Viewport, dpr: f64, canvas: (f64, f64)) -> Option<GridPlan> {
        if self.alpha <= 0.001 {
            return None;
        }
        let scale = viewport_scale(v);
        if scale.is_nan() || scale <= 0.0 {
            return None;
        }
        let pw = ((canvas.0 * dpr).round() as i32).max(1);
        let ph = ((canvas.1 * dpr).round() as i32).max(1);
        self.ensure_mask(pw, ph, dpr);
        self.ensure_stamps(dpr);

        // Half-life decay over the frame's dt. Only across the box the mask may hold
        // anything: outside it the mask is already clear, so this is the whole-mask wipe a
        // page does, minus the bandwidth.
        if self.dt > 0.0 {
            let wake = self.wake();
            if let (Some(mask), Some(b)) = (self.mask.as_mut(), wake) {
                mask.save();
                mask.set_composite("destination-out");
                mask.set_fill_rgba(0.0, 0.0, 0.0, 1.0 - 0.5f64.powf(self.dt / TRAIL_HALF_LIFE));
                mask.fill_rect(
                    (b.x0 * dpr).floor(),
                    (b.y0 * dpr).floor(),
                    ((b.x1 - b.x0) * dpr).ceil() + 1.0,
                    ((b.y1 - b.y0) * dpr).ceil() + 1.0,
                );
                mask.restore();
            }
            self.dt = 0.0;
        }

        // Re-stamp along the cursor's path. A resting cursor restamps in place (see `jitter`),
        // holding its pool against the decay.
        let (cx, cy) = to_screen(v, self.px, self.py);
        let dist = if self.has_last {
            (cx - self.last_x).hypot(cy - self.last_y)
        } else {
            0.0
        };
        if dist > STAMP_SPACING {
            let steps = ((dist / STAMP_SPACING).ceil() as usize).min(MAX_STAMPS);
            for i in 1..=steps {
                let t = i as f64 / steps as f64;
                self.stamp(
                    dpr,
                    self.last_x + (cx - self.last_x) * t,
                    self.last_y + (cy - self.last_y) * t,
                );
            }
        } else {
            self.stamp(dpr, cx, cy);
        }
        self.last_x = cx;
        self.last_y = cy;
        self.has_last = true;

        // Only across the box the mask can reveal, and the target's box while scoped: a wake
        // wandering off a scoped target paints nothing.
        let bounds = self.wake()?;
        grid_plan(
            GRID_LOGICAL * viewport_scale(v),
            // The viewport's logical-origin offset is `(v[4], v[5])`.
            (v[4], v[5]),
            self.scope.as_ref(),
            &bounds,
            canvas,
        )
    }

    /// Paint one frame's `plan` into `tile` of `ctx`, a canvas at `dpr`: the grid across the
    /// plan's box, shaped through the mask and the fade. The tile is drawn at the canvas's
    /// top-left whatever its place on the surface, so a canvas larger than the tile is fine
    /// and expected; the tile's own area is cleared first, the rest is left alone.
    pub fn paint(&mut self, ctx: &mut Canvas2d, dpr: f64, plan: &GridPlan, tile: Tile) {
        let origin = (tile.0, tile.1);
        let (pw, ph) = tile_px(tile, dpr);
        // Only the tile, not the whole raster: the raster is sized to the largest tile this
        // surface has needed so far, so that it is not reallocated on every frame of a
        // growing wake, and everything past the tile is neither drawn nor read back.
        ctx.reset_rect(0, 0, pw, ph);
        let Some(mask) = self.mask.as_mut() else {
            return;
        };
        let GridPlan {
            step,
            ink,
            ox,
            oy,
            x0,
            y0,
            x1,
            y1,
        } = *plan;

        ctx.save();
        // To the tile: a scoped plan may reach past the surface, where the tile is clipped and
        // the plan's own box is not, and the raster behind the tile is larger than the tile.
        // Unclipped, those lines would land in raster this frame never clears and show up
        // inside a later, larger tile.
        ctx.begin_path();
        ctx.rect(0.0, 0.0, pw as f64, ph as f64);
        ctx.clip(None);
        ctx.scale(dpr, dpr);
        ctx.translate(-origin.0, -origin.1);

        // Lines counted from the plan's anchor, minors and majors (every `MAJOR_EVERY`th). The
        // half-pixel offset keeps hairlines crisp; n = 0 is a major, so a scoped grid puts one
        // on the target's edge.
        let lines = |ctx: &mut Canvas2d, major: bool| {
            ctx.begin_path();
            let mut n = ((x0 - ox) / step).ceil() as i64;
            while ox + n as f64 * step <= x1 {
                if (n.rem_euclid(MAJOR_EVERY) == 0) == major {
                    let x = (ox + n as f64 * step).round() + 0.5;
                    ctx.move_to(x, y0);
                    ctx.line_to(x, y1);
                }
                n += 1;
            }
            let mut n = ((y0 - oy) / step).ceil() as i64;
            while oy + n as f64 * step <= y1 {
                if (n.rem_euclid(MAJOR_EVERY) == 0) == major {
                    let y = (oy + n as f64 * step).round() + 0.5;
                    ctx.move_to(x0, y);
                    ctx.line_to(x1, y);
                }
                n += 1;
            }
        };
        let (r, g, b) = GRID_ACCENT_RGB;
        // A dark under-stroke so the grid reads over bright content. An extra stroke, not
        // shadowBlur: this restrokes every frame across most of the screen.
        ctx.set_line_width(2.0);
        ctx.set_stroke_rgba(0.0, 0.0, 0.0, ink.under);
        lines(ctx, false);
        ctx.stroke();
        lines(ctx, true);
        ctx.stroke();
        ctx.set_line_width(1.0);
        ctx.set_stroke_rgba(r, g, b, ink.minor);
        lines(ctx, false);
        ctx.stroke();
        ctx.set_stroke_rgba(r, g, b, ink.major);
        lines(ctx, true);
        ctx.stroke();
        ctx.restore();

        // destination-in multiplies alpha by mask × fade in one pass.
        ctx.save();
        ctx.set_composite("destination-in");
        ctx.set_global_alpha(self.alpha);
        let image = mask.snapshot();
        ctx.draw_image(
            &image,
            (origin.0 * dpr).round(),
            (origin.1 * dpr).round(),
            pw as f64,
            ph as f64,
            0.0,
            0.0,
            pw as f64,
            ph as f64,
        );
        ctx.restore();
    }

    /// The box the mask may still reveal: the union of the slices that have not aged out.
    fn wake(&self) -> Option<Bounds> {
        self.slices.iter().flatten().copied().reduce(Bounds::union)
    }

    /// Age the wake's slices. When the oldest is dropped the box can shrink, and whatever the
    /// mask still held out there is wiped: a multiplicative decay never reaches zero in eight
    /// bits, so a region that stopped being decayed would keep a faint permanent residue.
    fn roll(&mut self, now: f64) {
        if self.slice_at == 0.0 {
            self.slice_at = now;
            return;
        }
        if now - self.slice_at < SETTLE_MS / WAKE_SLICES as f64 {
            return;
        }
        self.slice_at = now;
        let before = self.wake();
        self.slices.rotate_right(1);
        self.slices[0] = None;
        let after = self.wake();
        let (Some(before), Some(mask)) = (before, self.mask.as_mut()) else {
            return;
        };
        let dpr = self.mask_dpr;
        let gone = match after {
            Some(after) => before.minus(after),
            None => vec![before],
        };
        if gone.is_empty() {
            return;
        }
        mask.save();
        mask.set_composite("destination-out");
        mask.set_fill_rgba(0.0, 0.0, 0.0, 1.0);
        for b in gone {
            mask.fill_rect(
                (b.x0 * dpr).floor(),
                (b.y0 * dpr).floor(),
                ((b.x1 - b.x0) * dpr).ceil() + 1.0,
                ((b.y1 - b.y0) * dpr).ceil() + 1.0,
            );
        }
        mask.restore();
    }

    /// Stamp one ragged blob into the mask, with variant, size, spin and strength seeded from the point.
    fn stamp(&mut self, dpr: f64, x: f64, y: f64) {
        let Some(mask) = self.mask.as_mut() else {
            return;
        };
        let count = self.stamp_sprites.len();
        let Some(sprite) = self
            .stamp_sprites
            .get_mut((jitter(x, y, 1.0) * count as f64).floor() as usize)
        else {
            return;
        };
        let r = REVEAL_RADIUS * (0.8 + jitter(x, y, 2.0) * 0.35);
        let size = self.stamp_size as f64;
        let image = sprite.snapshot();
        mask.save();
        mask.set_composite("source-over");
        mask.set_global_alpha(0.8 + jitter(x, y, 3.0) * 0.2);
        mask.scale(dpr, dpr);
        mask.translate(x, y);
        mask.rotate(jitter(x, y, 4.0) * std::f64::consts::TAU);
        mask.draw_image(&image, 0.0, 0.0, size, size, -r, -r, r * 2.0, r * 2.0);
        mask.restore();

        let pad = REVEAL_RADIUS * 1.15 + 4.0;
        let box_ = Bounds {
            x0: x - pad,
            y0: y - pad,
            x1: x + pad,
            y1: y + pad,
        };
        self.slices[0] = Some(match self.slices[0] {
            Some(b) => b.union(box_),
            None => box_,
        });
    }

    /// The reveal mask at the target's device pixels. Resizing clears it.
    fn ensure_mask(&mut self, pw: i32, ph: i32, dpr: f64) {
        self.mask_dpr = dpr;
        if self.mask.as_ref().is_some_and(|m| m.size() == (pw, ph)) {
            return;
        }
        self.mask = Some(Canvas2d::new(pw, ph));
        self.has_last = false;
        self.slices = [None; WAKE_SLICES];
    }

    /// The pre-rendered blobs at device resolution, rebuilt when the DPR changes: a soft
    /// falloff with bites out of the rim and dimples inside, so accumulated stamps read as
    /// unevenly wiped fog. Repeated stamping fills the dimples in.
    fn ensure_stamps(&mut self, dpr: f64) {
        let size = ((REVEAL_RADIUS * 2.0 * dpr).round() as i32).max(2);
        if self.stamp_size == size && !self.stamp_sprites.is_empty() {
            return;
        }
        self.stamp_size = size;
        self.stamp_sprites.clear();
        for i in 0..STAMP_VARIANTS {
            let mut g = Canvas2d::new(size, size);
            // The seeds the TypeScript computes in doubles and wraps with `>>> 0`.
            let mut rnd = lcg((0x9e37_79b9u64 + i as u64 * 0x85eb_ca6bu64) as u32);
            let r = size as f64 / 2.0;
            let side = size as f64;
            g.create_gradient(0, 1, vec![r, r, 0.0, r, r, r]);
            g.add_color_stop(0, 0.0, "rgba(255,255,255,1)");
            g.add_color_stop(0, SOLID_FRACTION, "rgba(255,255,255,1)");
            g.add_color_stop(0, 0.65, "rgba(255,255,255,0.55)");
            g.add_color_stop(0, 1.0, "rgba(255,255,255,0)");
            g.set_fill_gradient(0);
            g.fill_rect(0.0, 0.0, side, side);
            g.set_composite("destination-out");
            let mut handle = 1u32;
            let mut bite = |g: &mut Canvas2d, dist: f64, radius: f64, strength: f64, a: f64| {
                let a = a * std::f64::consts::TAU;
                let bx = r + a.cos() * dist;
                let by = r + a.sin() * dist;
                g.create_gradient(handle, 1, vec![bx, by, 0.0, bx, by, radius]);
                g.add_color_stop(handle, 0.0, &format!("rgba(0,0,0,{strength})"));
                g.add_color_stop(handle, 1.0, "rgba(0,0,0,0)");
                g.set_fill_gradient(handle);
                g.fill_rect(bx - radius, by - radius, radius * 2.0, radius * 2.0);
                handle += 1;
            };
            // Ragged rim… The draws of `rnd` happen in the twin's order: count, then each
            // bite's distance, radius, angle.
            let rim_bites = 5 + (rnd() * 3.0).floor() as usize;
            for _ in 0..rim_bites {
                let dist = r * (0.62 + rnd() * 0.42);
                let radius = r * (0.16 + rnd() * 0.22);
                let a = rnd();
                bite(&mut g, dist, radius, 0.9, a);
            }
            // …and a mottled interior.
            for _ in 0..3 {
                let dist = r * (0.15 + rnd() * 0.4);
                let radius = r * (0.18 + rnd() * 0.2);
                let a = rnd();
                bite(&mut g, dist, radius, 0.35, a);
            }
            self.stamp_sprites.push(g);
        }
    }

    /// Wipe the mask once the leave fade completes.
    fn reset(&mut self) {
        self.has_last = false;
        self.slices = [None; WAKE_SLICES];
        self.slice_at = 0.0;
        if let Some(mask) = self.mask.as_mut() {
            mask.reset();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::viewport::viewport_for_rect;

    fn wide() -> Bounds {
        Bounds {
            x0: -1e9,
            y0: -1e9,
            x1: 1e9,
            y1: 1e9,
        }
    }

    #[test]
    fn a_scoped_grid_stays_in_its_box_and_counts_from_its_corner() {
        let scope = GridScope {
            x: 100.0,
            y: 50.0,
            w: 400.0,
            h: 300.0,
        };
        let plan = grid_plan(32.0, (0.0, 0.0), Some(&scope), &wide(), (1000.0, 800.0)).unwrap();
        assert_eq!(
            (plan.x0, plan.y0, plan.x1, plan.y1),
            (100.0, 50.0, 500.0, 350.0)
        );
        assert_eq!((plan.ox, plan.oy), (100.0, 50.0));
        assert_eq!(plan.ink, COARSE_INK);
    }

    #[test]
    fn a_small_box_gets_the_fine_grid() {
        let scope = GridScope {
            x: 0.0,
            y: 0.0,
            w: 90.0,
            h: 40.0,
        };
        let plan = grid_plan(32.0, (0.0, 0.0), Some(&scope), &wide(), (1000.0, 800.0)).unwrap();
        assert_eq!(plan.step, 8.0);
        assert_eq!(plan.ink, FINE_INK);
    }

    #[test]
    fn a_tile_is_the_wake_in_whole_pixels_and_never_leaves_the_surface() {
        let plan = |x1: f64| GridPlan {
            step: 48.0,
            ink: COARSE_INK,
            ox: 0.0,
            oy: 0.0,
            x0: 300.0,
            y0: 300.0,
            x1,
            y1: 400.0,
        };
        let canvas = (1512.0, 982.0);
        // Exactly the wake, snapped out to whole pixels: the raster it is drawn into is sized
        // separately and may be larger, so there is nothing to gain by rounding the tile up.
        assert_eq!(
            plan(700.0).tile(canvas).unwrap(),
            (300.0, 300.0, 400.0, 100.0)
        );
        assert_eq!(
            plan(700.4).tile(canvas).unwrap(),
            (300.0, 300.0, 401.0, 100.0)
        );
        // Never off the surface.
        let wide = plan(5000.0).tile(canvas).unwrap();
        assert!(wide.0 + wide.2 <= canvas.0);
        // Nothing to draw once the wake is past the far edge.
        let mut off = plan(1000.0);
        off.x0 = 2000.0;
        assert!(off.tile(canvas).is_none());
    }

    #[test]
    fn the_wake_shrinks_again_once_the_trail_has_died() {
        let v = viewport_for_rect(0.0, 0.0, 1000.0);
        let mut reveal = GridReveal::new();
        let mut now = 0.0;
        // Sweep right across the page, a frame every 16ms.
        for i in 0..40 {
            reveal.move_to(100.0 + i as f64 * 20.0, 300.0);
            now += 16.0;
            reveal.advance(now);
            reveal.step(&v, 2.0, (1000.0, 800.0));
        }
        let swept = reveal.wake().expect("a wake after a sweep");
        // Then hold still at the far end for longer than the trail lives.
        for _ in 0..200 {
            reveal.move_to(880.0, 300.0);
            now += 16.0;
            reveal.advance(now);
            reveal.step(&v, 2.0, (1000.0, 800.0));
        }
        let held = reveal.wake().expect("a wake under a still cursor");
        assert!(
            held.x1 - held.x0 < (swept.x1 - swept.x0) / 2.0,
            "the box follows the living trail, not everywhere the cursor has been: {held:?} against {swept:?}"
        );
    }

    #[test]
    fn a_frame_paints_a_tile_around_the_cursor_and_settles_after_a_leave() {
        let v = viewport_for_rect(0.0, 0.0, 1000.0);
        let mut reveal = GridReveal::new();
        reveal.move_to(500.0, 300.0);
        // The first advance only starts the clock; the fade begins on the next.
        assert!(reveal.advance(16.0));
        assert!(reveal.advance(32.0));
        let plan = reveal
            .step(&v, 2.0, (1000.0, 800.0))
            .expect("a box to paint");
        assert!(plan.x0 < 500.0 && plan.x1 > 500.0 && plan.y0 < 300.0 && plan.y1 > 300.0);
        let tile = plan.tile((1000.0, 800.0)).expect("a tile on the surface");
        let (pw, ph) = tile_px(tile, 2.0);
        // Deliberately larger than the tile, the way a surface holding its raster across
        // frames would be: only the tile is drawn, and only the tile is read back.
        let mut ctx = Canvas2d::new(pw + 64, ph + 64);
        reveal.paint(&mut ctx, 2.0, &plan, tile);
        let px = ctx.pixels_premul_rect(0, 0, pw, ph);
        assert!(px.chunks(4).any(|p| p[3] > 0), "something was revealed");
        let past = ctx.pixels_premul_rect(pw, ph, 64, 64);
        assert!(
            past.iter().all(|&b| b == 0),
            "nothing is drawn past the tile"
        );

        // A plan reaching past the surface: the tile is clipped to the surface and the plan's
        // own box is not, so the lines must still stop at the tile.
        let mut over = plan;
        over.x1 = 5000.0;
        over.y1 = 5000.0;
        let wide = over.tile((1000.0, 800.0)).expect("a tile on the surface");
        let (ww, wh) = tile_px(wide, 2.0);
        let mut ctx = Canvas2d::new(ww + 64, wh + 64);
        reveal.paint(&mut ctx, 2.0, &over, wide);
        let past = ctx.pixels_premul_rect(ww, wh, 64, 64);
        assert!(past.iter().all(|&b| b == 0), "the lines stop at the tile");

        reveal.hide();
        let mut now = 48.0;
        while reveal.advance(now) {
            now += 16.0;
            assert!(now < 20_000.0, "the leave fade ends");
        }
        assert!(!reveal.visible());
        assert!(reveal.step(&v, 2.0, (1000.0, 800.0)).is_none());
    }
}
