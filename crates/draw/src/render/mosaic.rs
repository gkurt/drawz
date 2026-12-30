//! `render/mosaic.ts`: a rectangle that destroys what is behind it, its pixels handed over by
//! the surface it sits on as a [`Backdrop`], with whatever ink is already painted under it.
//!
//! The one rule, as there: a mosaic never shows what it hides. It is opaque whatever its style
//! says, and a backdrop that is missing or declines to paint leaves a flat [`NEUTRAL`] ground
//! for the ink under it. [`MosaicSource::Punch`] leaves the picture to a later pass instead:
//! the ink under the region is pixelated over transparency, for the owner of the picture to
//! destroy what is under that and lay this raster over it.
//!
//! A mosaic is a mark like any other, so what it hides is what is under it in the paint
//! order: the picture, and the ink painted before it, read back from the canvas being painted.
//! A magnifier's lens enlarges the same, so a lens over a mosaic shows the mosaic.

use drawz_canvas::canvas2d::{Canvas2d, Image};
use drawz_canvas::paint::Paint;

use crate::model::color::{alpha_of, opaque_of};
use crate::model::erased::ErasedTrail;
use crate::model::matrix::multiply;
use crate::model::shapes::{
    background_of, corner_radius, mosaic_amount, mosaic_of, mosaic_scrim, MosaicEffect, Shape,
    ShapeType, Transform, HONEYCOMB_RADIUS_FACTOR,
};
use crate::render::geometry::{positive, scale_free};
use crate::render::viewport::{viewport_scale, Viewport};

/// A surface's offer of the pixels behind the ink. `paint` gets a canvas whose transform
/// matches the ink canvas's; false means no pixels, and the caller paints [`NEUTRAL`].
pub trait Backdrop {
    fn paint(&mut self, ctx: &mut Canvas2d) -> bool;
}

/// What a render target does about mosaics.
pub enum MosaicSource<'a> {
    /// A flat [`NEUTRAL`] ground: the target has no pixels to give.
    Neutral,
    /// Every mosaic region and magnifier lens left without a picture, for the picture's owner
    /// to fill: it pixelates and magnifies its own pixels and lays this raster over them.
    Punch,
    /// Mosaics as [`Self::Punch`], and magnifiers enlarging this: the picture the raster is
    /// laid over once its owner has destroyed what the mosaics hide.
    PunchOver(&'a mut dyn Backdrop),
    Backdrop(&'a mut dyn Backdrop),
}

/// The fallback block: a mid grey that reads as withheld on any content.
pub const NEUTRAL: &str = "#8A8A8A";

/// Largest low-resolution buffer per side; past this the grid coarsens, which never leaks.
const MAX_LORES: f64 = 640.0;

/// Buffer texels a blur's radius spans.
const BLUR_TEXELS: f64 = 3.0;

/// Texels read past a blurred region's edge, so its rim averages what is beyond it rather
/// than fading to the ground.
const BLUR_MARGIN: f64 = 2.0;

/// Most honeycomb cells one region may be tiled with; past this they coarsen.
const MAX_CELLS: f64 = 20_000.0;

/// Reusable scratch canvases for a surface that paints every frame, so a pass does not
/// allocate a target-sized raster per call.
#[derive(Default)]
pub struct MosaicScratch {
    full: Option<Canvas2d>,
    region: Option<Canvas2d>,
    halves: Vec<Option<Canvas2d>>,
    lores: Option<Canvas2d>,
    holes: Option<Holes>,
}

/// The two canvases a mosaic with holes is composed in before it goes onto the target: what
/// it owns, and its blocks cut to that.
struct Holes {
    mask: Canvas2d,
    blocks: Canvas2d,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Asked {
    Not,
    Failed,
    Ready,
}

/// Device pixels, `[x, y, w, h]`.
type Area = [f64; 4];

/// What a region's ink is laid on before it is pixelated or enlarged.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Ground {
    /// Nothing: the picture's owner supplies it.
    Clear,
    /// The backdrop, or [`NEUTRAL`] where it has nothing.
    Picture,
}

/// The backdrop for one frame, drawn at most once however many mosaics are on the page, and
/// the canvases each mosaic composes what is under it in. Lives for one
/// [`crate::render::renderer::draw_scene`] call: the backdrop is live.
pub struct MosaicPass<'a> {
    source: MosaicSource<'a>,
    scratch: Option<&'a mut MosaicScratch>,
    full: Option<Canvas2d>,
    full_asked: Asked,
    region: Option<Canvas2d>,
    /// The region halved again and again on its way down to [`Self::lores`], one per step.
    halves: Vec<Option<Canvas2d>>,
    lores: Option<Canvas2d>,
    holes: Option<Holes>,
    /// Whether ink painted before the next mosaic or lens may lie under it, so the canvas has
    /// to be read back for it. Set by whoever paints in order.
    pub ink_under: bool,
    /// The drawing's ground colour, laid under the ink a mosaic reads: part of the picture,
    /// painted behind the marks only after them (`render/ground.rs`).
    pub paper: Option<String>,
}

/// How one mosaic's blocks are laid: where they are read from and how coarse, in device pixels.
struct Blocks {
    read: Area,
    step: f64,
    blur: bool,
    honeycomb: bool,
    amount: f64,
    bounds: [f64; 4],
    /// Where the lattice is anchored, in device pixels.
    origin: (f64, f64),
}

impl<'a> MosaicPass<'a> {
    pub fn new(source: MosaicSource<'a>, mut scratch: Option<&'a mut MosaicScratch>) -> Self {
        let (full, region, halves, lores, holes) = match scratch.as_deref_mut() {
            Some(s) => (
                s.full.take(),
                s.region.take(),
                std::mem::take(&mut s.halves),
                s.lores.take(),
                s.holes.take(),
            ),
            None => (None, None, Vec::new(), None, None),
        };
        Self {
            source,
            scratch,
            full,
            full_asked: Asked::Not,
            region,
            halves,
            lores,
            holes,
            ink_under: false,
            paper: None,
        }
    }

    /// Whether this pass asked the surface for its backdrop, which can change with no change
    /// to the scene, so what was painted from it is only good for this frame.
    pub fn read_backdrop(&self) -> bool {
        self.full_asked != Asked::Not
            && matches!(
                self.source,
                MosaicSource::Backdrop(_) | MosaicSource::PunchOver(_)
            )
    }

    fn ground(&self, lens: bool) -> Ground {
        match self.source {
            MosaicSource::Punch => Ground::Clear,
            MosaicSource::PunchOver(_) if !lens => Ground::Clear,
            _ => Ground::Picture,
        }
    }

    /// Fill a magnifier's lens: what is under it round `from` enlarged `zoom` times into the
    /// circle of radius `r` round `to`, in the coordinates `ctx` draws in now. Under
    /// [`MosaicSource::Punch`], only the ink under it, for the picture's owner to fill.
    #[allow(clippy::too_many_arguments)]
    pub fn magnify(
        &mut self,
        ctx: &mut Canvas2d,
        from: (f64, f64),
        to: (f64, f64),
        (rx, ry): (f64, f64),
        zoom: f64,
        corner: Option<f64>,
    ) {
        let user = ctx.get_transform();
        let device = |p: (f64, f64)| {
            (
                user[0] * p.0 + user[2] * p.1 + user[4],
                user[1] * p.0 + user[3] * p.1 + user[5],
            )
        };
        let (f, t) = (device(from), device(to));
        let k = user[0].hypot(user[1]);
        let (bx, by) = (rx * k, ry * k);
        let seen = [
            f.0 - bx / zoom,
            f.1 - by / zoom,
            bx * 2.0 / zoom,
            by * 2.0 / zoom,
        ];
        let read = outward(seen, 1.0);
        let under = self.under(ctx, user, read, self.ground(true));
        ctx.save();
        ctx.begin_path();
        lens_path(ctx, to, rx, ry, corner);
        ctx.clip(None);
        ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let (ex, ey, ew, eh) = ctx.extent();
        ctx.clear_rect(ex, ey, ew, eh);
        if under {
            let image = self.region.as_mut().expect("under built it").snapshot();
            ctx.set_image_smoothing(true);
            ctx.draw_image(
                &image,
                seen[0] - read[0],
                seen[1] - read[1],
                seen[2],
                seen[3],
                t.0 - bx,
                t.1 - by,
                bx * 2.0,
                by * 2.0,
            );
        }
        ctx.restore();
    }

    /// Paint one mosaic. `ctx` must be in the state `draw_shape` hands every shape.
    pub fn draw(&mut self, ctx: &mut Canvas2d, v: &Viewport, shape: &Shape) {
        let g = &shape.geometry;
        if !positive(g.w.abs()) || !positive(g.h.abs()) {
            return;
        }
        // The surface's own transform (its DPR scale), captured before the reset.
        let user = ctx.get_transform();
        let m = multiply(v, &shape.transform);
        let effect = mosaic_of(&shape.style).effect;
        let blur = effect == MosaicEffect::Blur;
        let amount = mosaic_amount(&shape.style) * viewport_scale(v) * user[0];
        let bounds = device_box(&user, &m, g.w, g.h);
        let wanted = (if blur { amount / BLUR_TEXELS } else { amount })
            .round()
            .max(1.0);
        let reach = if blur { wanted * BLUR_MARGIN } else { 0.0 };
        // Only what can show: a mosaic zoomed far past the canvas reads the canvas, not itself.
        let (ex, ey, ew, eh) = ctx.extent();
        let x0 = (bounds[0] - reach).max(ex - reach);
        let y0 = (bounds[1] - reach).max(ey - reach);
        let x1 = (bounds[2] + reach).min(ex + ew + reach);
        let y1 = (bounds[3] + reach).min(ey + eh + reach);
        let area = [x0, y0, x1 - x0, y1 - y0];
        // Coarser past the buffer's cap, never finer.
        let step = wanted
            .max((area[2] / MAX_LORES).ceil())
            .max((area[3] / MAX_LORES).ceil());
        // The lattice is the drawing's, anchored at its origin on whole pixels, not the
        // canvas's: blocks fall in the same place on every canvas the drawing is painted on,
        // and pan with it rather than slide over what they hide, sampling it afresh each step.
        let origin = (
            (user[0] * v[4] + user[2] * v[5] + user[4]).round(),
            (user[1] * v[4] + user[3] * v[5] + user[5]).round(),
        );
        let read = on_lattice(area, step, origin);
        let under = self.under(ctx, user, read, self.ground(false));
        let blocks = Blocks {
            origin,
            read,
            step,
            blur,
            honeycomb: effect == MosaicEffect::Honeycomb,
            amount,
            bounds,
        };
        let erased: Vec<&ErasedTrail> = g
            .erased
            .iter()
            .flatten()
            .filter(|t| t.measurable() && !t.points.is_empty())
            .collect();
        if !erased.is_empty() {
            self.draw_holed(ctx, user, v, shape, &blocks, under, &erased);
            return;
        }

        ctx.save();
        // Everything about the region, the erase included, happens inside this clip.
        region_path(ctx, v, shape);
        ctx.clip(None);
        ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let (ex, ey, ew, eh) = ctx.extent();
        ctx.clear_rect(ex, ey, ew, eh);
        if under {
            let size = ctx.size();
            self.paint_blocks(ctx, size, shape, &blocks);
        }
        ctx.restore();
    }

    /// Lay one mosaic's blocks, honeycomb and scrim on `target`, whose transform takes the
    /// device pixels of a canvas of `size` to its own. Reads [`Self::region`], which
    /// [`Self::under`] filled.
    fn paint_blocks(&mut self, target: &mut Canvas2d, size: (i32, i32), shape: &Shape, b: &Blocks) {
        let read = b.read;
        target.set_global_alpha(1.0);
        target.set_composite("source-over");
        let (lw, lh) = (read[2] / b.step, read[3] / b.step);
        let image = self.reduced(lw as i32, lh as i32);
        target.set_image_smoothing(b.blur);
        target.draw_image(&image, 0.0, 0.0, lw, lh, read[0], read[1], read[2], read[3]);
        if b.honeycomb {
            self.honeycomb(target, size, b, read);
        }
        let scrim = mosaic_scrim(&shape.style);
        // A wash over a punched region would hide the picture its owner puts there.
        if scrim > 0.0 && self.ground(false) == Ground::Picture {
            target.set_global_alpha(scrim);
            target.set_fill_color(background_of(&shape.style));
            target.fill_rect(read[0], read[1], read[2], read[3]);
            target.set_global_alpha(1.0);
        }
    }

    /// Paint a mosaic the eraser has been through: its blocks only where it still owns the
    /// picture, and the ink under it left as it is in the holes. Composed off to the side, in
    /// what the mosaic owns (its quad less the trails) and its blocks cut to that, since the
    /// target's ink has to be cleared under the one and covered by the other.
    #[allow(clippy::too_many_arguments)]
    fn draw_holed(
        &mut self,
        ctx: &mut Canvas2d,
        user: Transform,
        v: &Viewport,
        shape: &Shape,
        blocks: &Blocks,
        under: bool,
        erased: &[&ErasedTrail],
    ) {
        let g = &shape.geometry;
        let m = &multiply(v, &shape.transform);
        let (ex, ey, ew, eh) = ctx.extent();
        let x0 = blocks.bounds[0].max(ex).floor();
        let y0 = blocks.bounds[1].max(ey).floor();
        let x1 = blocks.bounds[2].min(ex + ew).ceil();
        let y1 = blocks.bounds[3].min(ey + eh).ceil();
        if !positive(x1 - x0) || !positive(y1 - y0) {
            return;
        }
        let (w, h) = (x1 - x0, y1 - y0);
        let shift = [1.0, 0.0, 0.0, 1.0, -x0, -y0];
        let (mask, layer) = match self.holes.take() {
            Some(Holes { mask, blocks }) => (mask, blocks),
            None => (Canvas2d::new(1, 1), Canvas2d::new(1, 1)),
        };
        let mut mask = sized(Some(mask), w as i32, h as i32);
        let mut layer = sized(Some(layer), w as i32, h as i32);

        mask.set_transform(multiply(&shift, &user));
        region_path(&mut mask, v, shape);
        mask.set_fill_color("#000");
        mask.fill(None);
        // Each trail drawn where its disc is the unit circle: the box scaled by its radii.
        mask.set_composite("destination-out");
        mask.set_line_cap("round");
        mask.set_line_join("round");
        mask.set_line_width(2.0);
        for trail in erased {
            let disc = [g.w * trail.rx, 0.0, 0.0, g.h * trail.ry, 0.0, 0.0];
            mask.set_transform(multiply(&multiply(&shift, &user), &multiply(m, &disc)));
            let at = |p: [f64; 2]| (p[0] / trail.rx, p[1] / trail.ry);
            mask.begin_path();
            let (sx, sy) = at(trail.points[0]);
            if trail.points.len() == 1 {
                mask.arc(sx, sy, 1.0, 0.0, std::f64::consts::TAU);
                mask.fill(None);
                continue;
            }
            mask.move_to(sx, sy);
            for p in &trail.points[1..] {
                let (px, py) = at(*p);
                mask.line_to(px, py);
            }
            mask.stroke();
        }
        let owned = mask.snapshot();

        let size = ctx.size();
        if under {
            layer.set_transform(shift);
            self.paint_blocks(&mut layer, size, shape, blocks);
            layer.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
            layer.set_composite("destination-in");
            layer.draw_image(&owned, 0.0, 0.0, w, h, 0.0, 0.0, w, h);
        }

        ctx.save();
        ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        ctx.set_global_alpha(1.0);
        ctx.set_composite("destination-out");
        ctx.draw_image(&owned, 0.0, 0.0, w, h, x0, y0, w, h);
        if under {
            // Added rather than laid over: at an antialiased edge the ink kept `1 - a` of
            // itself and the blocks bring `a` of theirs, so the edge is whole. Over would
            // leave it part see-through, a seam round every hole.
            let cut = layer.snapshot();
            ctx.set_composite("lighter");
            ctx.draw_image(&cut, 0.0, 0.0, w, h, x0, y0, w, h);
        }
        ctx.restore();
        self.holes = Some(Holes {
            mask,
            blocks: layer,
        });
    }

    /// Tile one region with hexagons, each the colour the block pass gave its middle, anchored
    /// where the blocks are.
    fn honeycomb(&mut self, ctx: &mut Canvas2d, (cw, ch): (i32, i32), b: &Blocks, read: Area) {
        let (amount, bx, step, (ox, oy)) = (b.amount, b.bounds, b.step, b.origin);
        let lores = self
            .lores
            .as_mut()
            .expect("the blocks were painted from it");
        let (lw, lh) = lores.size();
        let data = lores.pixels();
        let min_x = bx[0].max(0.0).max(read[0]);
        let min_y = bx[1].max(0.0).max(read[1]);
        let max_x = bx[2].min(cw as f64).min(read[0] + read[2]);
        let max_y = bx[3].min(ch as f64).min(read[1] + read[3]);
        if !positive(max_x - min_x) || !positive(max_y - min_y) {
            return;
        }
        let mut r = (amount * HONEYCOMB_RADIUS_FACTOR).max(1.0);
        let cells = ((max_x - min_x) / (1.5 * r)) * ((max_y - min_y) / (3f64.sqrt() * r));
        if cells > MAX_CELLS {
            r *= (cells / MAX_CELLS).sqrt();
        }
        let dx = 1.5 * r;
        let dy = 3f64.sqrt() * r;
        let fill = r * 1.02;
        // Every cell's corners and colour, filled in one go.
        let (mut xy, mut rgba) = (Vec::new(), Vec::new());
        let mut col = ((min_x - ox) / dx).floor() - 1.0;
        while ox + col * dx <= max_x + dx {
            let cx = ox + col * dx;
            let offset = oy + (((col % 2.0) + 2.0) % 2.0) * (dy / 2.0);
            let mut row = ((min_y - offset) / dy).floor() - 1.0;
            while row * dy + offset <= max_y + dy {
                let cy = row * dy + offset;
                let lx = ((((cx - read[0]) / step).floor().max(0.0)) as i32).min(lw - 1);
                let ly = ((((cy - read[1]) / step).floor().max(0.0)) as i32).min(lh - 1);
                let i = ((ly * lw + lx) * 4) as usize;
                // BGRA, where an `ImageData` is RGBA. Clear only over a punched ground.
                if data[i + 3] == 0 {
                    row += 1.0;
                    continue;
                }
                rgba.extend([data[i + 2], data[i + 1], data[i], data[i + 3]]);
                for k in 0..6 {
                    let a = k as f64 * std::f64::consts::PI / 3.0;
                    xy.extend([cx + fill * a.cos(), cy + fill * a.sin()]);
                }
                row += 1.0;
            }
            col += 1.0;
        }
        ctx.fill_polygons(6, &xy, &rgba);
    }

    /// What shows under `area` of `ctx`, opaque, for ink multiplied with it. `None` where that is
    /// the canvas's own ink over nothing known, or over white, which multiplies to itself: the
    /// canvas's own compositing is then right, and keeps the ground's guides showing through.
    pub(crate) fn behind(&mut self, ctx: &mut Canvas2d, area: Area) -> Option<Image> {
        let user = ctx.get_transform();
        let paper = self.paper.as_deref().filter(|p| alpha_of(p) >= 1.0);
        let white = paper.is_some_and(|p| opaque_of(p).eq_ignore_ascii_case("#ffffff"));
        let (w, h) = ctx.size();
        let known = match paper {
            Some(_) => !white,
            // Not where mosaics are left for the picture's owner: read there, the picture would
            // show through the ink what they hide.
            None => {
                matches!(self.source, MosaicSource::Backdrop(_))
                    && self.snapshot((f64::from(w), f64::from(h)), user)
            }
        };
        (known && self.under(ctx, user, area, Ground::Picture))
            .then(|| self.region.as_mut().expect("under built it").snapshot())
    }

    /// What is under `area` of `ctx` as a mosaic sees it, into [`Self::region`]: the ink painted
    /// so far over `ground`. A picture ground is opaque all through, so a block can never be
    /// partly the picture beside it. False when there is nothing to show: no area, or a clear
    /// ground with no ink under it.
    fn under(&mut self, ctx: &mut Canvas2d, user: Transform, area: Area, ground: Ground) -> bool {
        let [x, y, w, h] = area;
        if !positive(w)
            || !positive(h)
            || (ground == Ground::Clear && !self.ink_under && self.paper.is_none())
        {
            return false;
        }
        let mut region = sized(self.region.take(), w as i32, h as i32);
        if ground == Ground::Picture {
            let (cw, ch) = ctx.size();
            let backdrop = self.snapshot((cw as f64, ch as f64), user);
            region.set_fill_color(NEUTRAL);
            region.fill_rect(0.0, 0.0, w, h);
            if backdrop {
                let image = self
                    .full
                    .as_mut()
                    .expect("the snapshot is ready")
                    .snapshot();
                region.draw_image(&image, x, y, w, h, 0.0, 0.0, w, h);
            }
        }
        if let Some(paper) = &self.paper {
            region.set_fill_color(paper);
            region.fill_rect(0.0, 0.0, w, h);
        }
        if self.ink_under {
            // A raster kept round its drawing space starts at its extent, not at zero. Let go
            // of the snapshot before `ctx` is drawn on again, or a page's canvas copies itself
            // out whole to keep it.
            let (ox, oy, _, _) = ctx.extent();
            let ink = ctx.snapshot();
            region.draw_image(&ink, x - ox, y - oy, w, h, 0.0, 0.0, w, h);
            drop(ink);
        }
        self.region = Some(region);
        true
    }

    /// [`Self::region`] at `w` by `h` texels, each the average of its area. A smoothed draw
    /// down to it samples a few texels round each block's middle and weighs the rest by where
    /// they fall, so a line thinner than a block can land between the samples and leave its
    /// block the ground: what was under the mosaic vanishes rather than blurs. Only a 2:1 draw
    /// averages every texel evenly, so the region is halved that way while the blocks are an
    /// even number of texels across, and what is left, an odd number, is averaged here.
    fn reduced(&mut self, w: i32, h: i32) -> drawz_canvas::canvas2d::Image {
        let (w, h) = (w.max(1), h.max(1));
        let region = self.region.as_mut().expect("under built it");
        let (mut cw, mut ch) = region.size();
        let mut image = region.snapshot();
        let mut level = 0;
        // The region is whole blocks, so halving it halves every block alike.
        while cw % (w * 2) == 0 && ch % (h * 2) == 0 {
            let (nw, nh) = (cw / 2, ch / 2);
            if self.halves.len() == level {
                self.halves.push(None);
            }
            let mut half = sized(self.halves[level].take(), nw, nh);
            half.set_image_smoothing(true);
            half.draw_image(
                &image, 0.0, 0.0, cw as f64, ch as f64, 0.0, 0.0, nw as f64, nh as f64,
            );
            image = half.snapshot();
            self.halves[level] = Some(half);
            (cw, ch) = (nw, nh);
            level += 1;
        }
        if (cw, ch) != (w, h) {
            let rest = match level {
                0 => self.region.as_mut(),
                _ => self.halves[level - 1].as_mut(),
            };
            let pixels = rest.expect("drawn above").pixels();
            let averaged = box_average(&pixels, (cw, ch), (w, h));
            if let Some(blocks) =
                drawz_canvas::canvas2d::image_from_rgba(w as u32, h as u32, &averaged, true)
            {
                image = blocks;
                (cw, ch) = (w, h);
            }
        }
        let mut small = sized(self.lores.take(), w, h);
        small.set_image_smoothing(true);
        small.draw_image(
            &image, 0.0, 0.0, cw as f64, ch as f64, 0.0, 0.0, w as f64, h as f64,
        );
        drop(image);
        let out = small.snapshot();
        self.lores = Some(small);
        out
    }

    /// The backdrop drawn once into an offscreen canvas at backing-store size.
    fn snapshot(&mut self, (w, h): (f64, f64), user: Transform) -> bool {
        if self.full_asked != Asked::Not {
            return self.full_asked == Asked::Ready;
        }
        self.full_asked = Asked::Failed;
        let (MosaicSource::Backdrop(source) | MosaicSource::PunchOver(source)) = &mut self.source
        else {
            return false;
        };
        if !positive(w) || !positive(h) {
            return false;
        }
        let mut off = sized(self.full.take(), w as i32, h as i32);
        off.set_transform(user);
        let painted = source.paint(&mut off);
        self.full = Some(off);
        if painted {
            self.full_asked = Asked::Ready;
        }
        painted
    }
}

impl Drop for MosaicPass<'_> {
    fn drop(&mut self) {
        if let Some(scratch) = self.scratch.as_deref_mut() {
            scratch.full = self.full.take();
            scratch.region = self.region.take();
            scratch.halves = std::mem::take(&mut self.halves);
            scratch.lores = self.lores.take();
            scratch.holes = self.holes.take();
        }
    }
}

/// `area` grown to whole blocks of `step` on the lattice anchored at `origin`, so a block falls
/// in the same place whichever mosaic reads it.
fn on_lattice([x, y, w, h]: Area, step: f64, (ox, oy): (f64, f64)) -> Area {
    let x0 = ((x - ox) / step).floor() * step + ox;
    let y0 = ((y - oy) / step).floor() * step + oy;
    let x1 = ((x + w - ox) / step).ceil() * step + ox;
    let y1 = ((y + h - oy) / step).ceil() * step + oy;
    [x0, y0, (x1 - x0).max(step), (y1 - y0).max(step)]
}

/// `area` grown by `by` and out to whole pixels.
fn outward([x, y, w, h]: Area, by: f64) -> Area {
    let x0 = (x - by).floor();
    let y0 = (y - by).floor();
    [x0, y0, (x + w + by).ceil() - x0, (y + h + by).ceil() - y0]
}

/// Straight-alpha BGRA `pixels` of `from` averaged into `to`, premultiplied RGBA: each texel
/// the mean of the block of texels it covers, weighted by their alpha, so a clear texel adds
/// no colour. A side that does not divide gives its last block what is left.
fn box_average(pixels: &[u8], from: (i32, i32), to: (i32, i32)) -> Vec<u8> {
    let (fw, fh) = (from.0 as usize, from.1 as usize);
    let (tw, th) = (to.0 as usize, to.1 as usize);
    let span = |i: usize, f: usize, t: usize| (i * f / t, ((i + 1) * f / t).max(i * f / t + 1));
    let mut out = vec![0u8; tw * th * 4];
    for ty in 0..th {
        let (y0, y1) = span(ty, fh, th);
        for tx in 0..tw {
            let (x0, x1) = span(tx, fw, tw);
            let mut sum = [0u64; 4];
            for y in y0..y1.min(fh) {
                for x in x0..x1.min(fw) {
                    let p = &pixels[(y * fw + x) * 4..][..4];
                    let a = u64::from(p[3]);
                    // BGRA in, premultiplied by the texel's own alpha.
                    sum[0] += u64::from(p[2]) * a;
                    sum[1] += u64::from(p[1]) * a;
                    sum[2] += u64::from(p[0]) * a;
                    sum[3] += a;
                }
            }
            let n = ((y1.min(fh) - y0) * (x1.min(fw) - x0)).max(1) as u64;
            let o = &mut out[(ty * tw + tx) * 4..][..4];
            for c in 0..3 {
                o[c] = ((sum[c] + n * 255 / 2) / (n * 255)) as u8;
            }
            o[3] = ((sum[3] + n / 2) / n) as u8;
        }
    }
    out
}

/// A fresh canvas `w` by `h`, reusing `canvas` when it is already that size: what assigning
/// a canvas element's size does, clear included.
fn sized(canvas: Option<Canvas2d>, w: i32, h: i32) -> Canvas2d {
    match canvas {
        Some(mut c) if c.size() == (w, h) => {
            c.reset();
            c
        }
        _ => Canvas2d::new(w, h),
    }
}

/// Whether a scene needs a mosaic pass at all.
pub fn has_mosaic<'s>(shapes: impl IntoIterator<Item = &'s Shape>) -> bool {
    // A magnifier shows the same pixels a mosaic hides, so it asks for the same backdrop.
    shapes
        .into_iter()
        .any(|s| matches!(s.kind, ShapeType::Mosaic | ShapeType::Magnifier))
}

/// The region a mosaic owns as the current path, in the coordinates `ctx` draws in now: its
/// quad, or with its corners rounded, the rounded box laid out along its own sides with their
/// scale taken out, as a rectangle's is, so the corners stay round however it is stretched.
pub(crate) fn region_path(ctx: &mut impl Paint, v: &Viewport, shape: &Shape) {
    let g = &shape.geometry;
    ctx.begin_path();
    let r = corner_radius(&shape.style);
    if r > 0.0 {
        let (pose, sx, sy) = scale_free(&shape.transform);
        let (w, h) = (g.w * sx, g.h * sy);
        let r = r.min(w.abs() / 2.0).min(h.abs() / 2.0);
        // A path is fixed where it is added, so the frame it is laid out in goes again after.
        let user = ctx.get_transform();
        ctx.set_transform(multiply(&user, &multiply(v, &pose)));
        ctx.round_rect(w.min(0.0), h.min(0.0), w.abs(), h.abs(), r);
        ctx.set_transform(user);
        return;
    }
    let [a, b, c, d] = corners(&multiply(v, &shape.transform), g.w, g.h);
    ctx.move_to(a.0, a.1);
    ctx.line_to(b.0, b.1);
    ctx.line_to(c.0, c.1);
    ctx.line_to(d.0, d.1);
    ctx.close_path();
}

/// The four local corners through the composed viewport and transform matrix.
fn corners(m: &Transform, w: f64, h: f64) -> [(f64, f64); 4] {
    [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)]
        .map(|(x, y)| (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]))
}

/// The region's device-pixel bounds as `[min_x, min_y, max_x, max_y]`.
fn device_box(user: &Transform, m: &Transform, w: f64, h: f64) -> [f64; 4] {
    let mut out = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for (px, py) in corners(m, w, h) {
        let x = user[0] * px + user[2] * py + user[4];
        let y = user[1] * px + user[3] * py + user[5];
        out = [out[0].min(x), out[1].min(y), out[2].max(x), out[3].max(y)];
    }
    out
}

/// A lens's outline as the current path's next subpath: an ellipse where `corner` is `None`,
/// a rectangle with corners of that radius otherwise.
pub fn lens_path(ctx: &mut impl Paint, c: (f64, f64), rx: f64, ry: f64, corner: Option<f64>) {
    match corner {
        None => ctx.ellipse(c.0, c.1, rx, ry, 0.0, 0.0, std::f64::consts::TAU),
        // Square corners stay mitred: a round rect of no radius rounds its joins.
        Some(r) if r > 0.0 => {
            ctx.round_rect(c.0 - rx, c.1 - ry, rx * 2.0, ry * 2.0, r.min(rx).min(ry))
        }
        Some(_) => ctx.rect(c.0 - rx, c.1 - ry, rx * 2.0, ry * 2.0),
    }
}

/// How far a lens's edge is from its middle along the unit direction `(ux, uy)`; `corner` as
/// [`lens_path`] takes it.
pub fn lens_edge(rx: f64, ry: f64, ux: f64, uy: f64, corner: Option<f64>) -> f64 {
    let Some(corner) = corner else {
        return 1.0 / (ux / rx).hypot(uy / ry);
    };
    let (x, y) = (ux.abs(), uy.abs());
    let across = |r: f64, u: f64| if u == 0.0 { f64::INFINITY } else { r / u };
    let t = across(rx, x).min(across(ry, y));
    let c = corner.max(0.0).min(rx).min(ry);
    let (cx, cy) = (rx - c, ry - c);
    // Past where a rounded corner starts, the edge is that corner's circle.
    if c <= 0.0 || x * t <= cx || y * t <= cy {
        return t;
    }
    let along = x * cx + y * cy;
    along
        + (along * along - (cx * cx + cy * cy - c * c))
            .max(0.0)
            .sqrt()
}
