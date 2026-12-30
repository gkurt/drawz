//! The part of `model/shapes.ts` the renderers here stand on: the shape record as the
//! document stores it (read with serde from the same JSON), and the helpers that resolve its
//! optional fields.
//!
//! `Geometry` and `Style` are each one struct of optional fields rather than an enum per
//! shape type: the TypeScript union is structural and read by casting on `type`, and a field
//! one side does not know must not make the other refuse the shape.

use serde::{Deserialize, Serialize};

use crate::model::color::{hex_digits, with_opacity};
use crate::model::cuts::OutlineCut;
use crate::model::erased::ErasedTrail;
use crate::model::palette::BONE;

/// Width of the shared logical space every view maps across its width.
pub const LOGICAL_WIDTH: f64 = 1000.0;

/// A 2×3 affine, `[a, b, c, d, tx, ty]`: `x' = a·x + c·y + tx`, `y' = b·x + d·y + ty`.
pub type Transform = [f64; 6];

pub const IDENTITY_TRANSFORM: Transform = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// A point in logical space, with optional pen pressure (strokes only).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    /// Pen pressure 0..1, where the device reported one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p: Option<f64>,
    /// Milliseconds since the stroke started, on committed freehand strokes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub t: Option<f64>,
}

impl Point {
    pub fn new(x: f64, y: f64) -> Self {
        Self {
            x,
            y,
            p: None,
            t: None,
        }
    }
}

/// A stroke's samples as a document keeps them (`StrokePoints` in `model/shapes.ts`): one
/// flat column per channel, `xy` interleaved, `p` and `t` present only when every sample has
/// them. Held here as points, since every reader walks samples.
pub mod stroke_points {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    use super::Point;

    #[derive(Serialize, Deserialize)]
    struct Columns {
        xy: Vec<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        p: Option<Vec<f64>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        t: Option<Vec<f64>>,
    }

    pub fn serialize<S: Serializer>(points: &[Point], s: S) -> Result<S::Ok, S::Error> {
        let column =
            |f: fn(&Point) -> Option<f64>| points.iter().map(f).collect::<Option<Vec<_>>>();
        let every = !points.is_empty();
        Columns {
            xy: points.iter().flat_map(|pt| [pt.x, pt.y]).collect(),
            p: column(|pt| pt.p).filter(|_| every),
            t: column(|pt| pt.t).filter(|_| every),
        }
        .serialize(s)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Point>, D::Error> {
        let Columns { xy, p, t } = Columns::deserialize(d)?;
        let at =
            |column: &Option<Vec<f64>>, i: usize| column.as_ref().and_then(|c| c.get(i).copied());
        Ok(xy
            .chunks_exact(2)
            .enumerate()
            .map(|(i, pair)| Point {
                x: pair[0],
                y: pair[1],
                p: at(&p, i),
                t: at(&t, i),
            })
            .collect())
    }
}

/// What is drawn at a segment's end or middle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Marker {
    None,
    Arrow,
    Triangle,
    Dot,
    Circle,
    Bar,
}

/// A segment's three marker slots. `a` is the tail (where the drag started), `b` the head.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SegmentMarkers {
    pub a: Marker,
    pub b: Marker,
    pub mid: Marker,
}

/// What a segment with no `markers` means: the classic arrow.
pub const DEFAULT_MARKERS: SegmentMarkers = SegmentMarkers {
    a: Marker::None,
    b: Marker::Arrow,
    mid: Marker::None,
};

/// How a `mosaic` withholds its pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MosaicEffect {
    Mosaic,
    Blur,
    Honeycomb,
}

/// What a `mosaic` shape does to its region. Read through [`mosaic_of`].
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct MosaicStyle {
    pub effect: MosaicEffect,
    pub strength: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrim: Option<f64>,
}

pub const MOSAIC_SCRIM_MIN: f64 = 0.0;
pub const MOSAIC_SCRIM_MAX: f64 = 1.0;

/// How much of [`Style::background`] a mosaic washes over its region, clamped.
pub fn mosaic_scrim(style: &Style) -> f64 {
    match mosaic_of(style).scrim {
        Some(s) if s.is_finite() => s.clamp(MOSAIC_SCRIM_MIN, MOSAIC_SCRIM_MAX),
        _ => 0.0,
    }
}

/// Visual style shared across shape types (unused fields are ignored per type).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    /// `#rrggbb` or `#rrggbbaa`: opacity is part of the colour.
    pub color: String,
    /// Stroke width / outline width in logical units.
    pub size: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markers: Option<SegmentMarkers>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mosaic: Option<MosaicStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker: Option<bool>,
    /// Read through [`dash_of`]. Words rather than an enum, so a value from a newer build
    /// reads as unbroken instead of losing the shape.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dash: Option<String>,
    /// In page units, so the corners stay round as the box is reshaped, and a lens's in its
    /// own units. Read through [`corner_radius`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    /// `elbow`, or absent for the path the geometry says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    /// Read through [`band_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub band: Option<String>,
    /// Read through [`badge_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<BadgeOptions>,
    /// Read through [`ink_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<InkOptions>,
    /// Text: read through [`text_face_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    /// Text: read through [`text_align_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    /// Text: read through [`plate_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plate: Option<String>,
    /// A picture's frame width. Read through [`border_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border: Option<f64>,
    /// Read through [`finish_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finish: Option<String>,
    /// A sticker's edge or a shadow's ink. Read through [`finish_color_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finish_color: Option<String>,
    /// A sticker's edge, a hard shadow's drop or a soft one's blur. Read through
    /// [`finish_size_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finish_size: Option<f64>,
    /// A stamp's glyph. Read through [`stamp_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
    /// A spotlight's opening. Read through [`spot_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spot: Option<String>,
    /// How far a magnifier enlarges. Read through [`zoom_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom: Option<f64>,
    /// A magnifier's lens: `ellipse` or `rect`. Read through [`lens_is_rect`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lens_shape: Option<String>,
    /// How a marker's ink lies on what is under it. Read through [`multiplies`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blend: Option<String>,
}

/// Where a callout's tail points when nobody has aimed it.
pub fn default_tail(font_size: f64, h: f64) -> Point {
    Point::new(-font_size * 1.5, h + font_size * 2.0)
}

/// A stamp's glyph.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StampGlyph {
    Check,
    Cross,
    Warning,
    Question,
}

pub fn stamp_of(style: &Style) -> StampGlyph {
    match style.stamp.as_deref() {
        Some("cross") => StampGlyph::Cross,
        Some("warning") => StampGlyph::Warning,
        Some("question") => StampGlyph::Question,
        _ => StampGlyph::Check,
    }
}

/// Whether a spotlight opens an ellipse rather than a box.
pub fn spot_is_ellipse(style: &Style) -> bool {
    style.spot.as_deref() == Some("ellipse")
}

/// How far a magnifier enlarges, its ends and what it opens at.
pub const ZOOM_MIN: f64 = 1.5;
pub const ZOOM_MAX: f64 = 6.0;
pub const DEFAULT_ZOOM: f64 = 2.5;

/// How far a magnifier enlarges, held to its range.
pub fn zoom_of(style: &Style) -> f64 {
    match style.zoom {
        Some(z) if z.is_finite() => z.clamp(ZOOM_MIN, ZOOM_MAX),
        _ => DEFAULT_ZOOM,
    }
}

/// Whether a magnifier's lens is a rectangle rather than an ellipse.
pub fn lens_is_rect(style: &Style) -> bool {
    style.lens_shape.as_deref() == Some("rect")
}

/// A magnifier's lens half-extents in its own units: half its width and half its height, the
/// same both ways until it is stretched. The detail it shows is these over the zoom.
pub fn lens_half(shape: &Shape) -> (f64, f64) {
    let g = &shape.geometry;
    let rx = g.r.unwrap_or(0.0);
    let ry = match g.ry {
        Some(ry) if ry > 0.0 => ry,
        _ => rx,
    };
    (rx, ry)
}

/// A magnifier's lens corners in its own units: `None` for an ellipse, a rectangle's corner
/// radius held to half its shorter side otherwise. The detail's are these over the zoom.
pub fn lens_corner(shape: &Shape) -> Option<f64> {
    if !lens_is_rect(&shape.style) {
        return None;
    }
    let (rx, ry) = lens_half(shape);
    Some(corner_radius(&shape.style).min(rx).min(ry))
}

/// Which face text is set in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextFont {
    Hand,
    Sans,
    Mono,
}

/// The face and weight text is set in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextFace {
    pub font: TextFont,
    pub bold: bool,
}

/// What text with no options is set in.
pub const HAND_FACE: TextFace = TextFace {
    font: TextFont::Hand,
    bold: false,
};

/// A text node's face, each missing or unknown part resolved to [`HAND_FACE`]'s.
pub fn text_face_of(style: &Style) -> TextFace {
    TextFace {
        font: match style.font.as_deref() {
            Some("sans") => TextFont::Sans,
            Some("mono") => TextFont::Mono,
            _ => TextFont::Hand,
        },
        bold: style.bold == Some(true),
    }
}

/// How a text node's lines sit in its box.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

pub fn text_align_of(style: &Style) -> TextAlign {
    match style.align.as_deref() {
        Some("center") => TextAlign::Center,
        Some("right") => TextAlign::Right,
        _ => TextAlign::Left,
    }
}

/// What text sits on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextPlate {
    None,
    Pill,
    Outline,
    Bubble,
}

pub fn plate_of(style: &Style) -> TextPlate {
    match style.plate.as_deref() {
        Some("pill") => TextPlate::Pill,
        Some("outline") => TextPlate::Outline,
        Some("bubble") => TextPlate::Bubble,
        _ => TextPlate::None,
    }
}

/// A picture's frame width, never negative.
pub fn border_of(style: &Style) -> f64 {
    match style.border {
        Some(w) if w.is_finite() && w > 0.0 => w,
        _ => 0.0,
    }
}

/// What lifts a mark off the picture under it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Finish {
    None,
    Outline,
    Sticker,
    Shadow,
    Soft,
}

pub fn finish_of(style: &Style) -> Finish {
    match style.finish.as_deref() {
        Some("outline") => Finish::Outline,
        Some("sticker") => Finish::Sticker,
        Some("shadow") => Finish::Shadow,
        Some("soft") => Finish::Soft,
        _ => Finish::None,
    }
}

pub const FINISH_SIZE_MIN: f64 = 1.0;
pub const FINISH_SIZE_MAX: f64 = 24.0;

/// Each finish's colour and size with nothing chosen, which is how every finish from before
/// these could be chosen still paints.
pub fn default_finish(finish: Finish) -> (&'static str, f64) {
    match finish {
        Finish::Outline => ("#000000", 1.0),
        Finish::Sticker => ("#FFFFFF", 4.0),
        Finish::Soft => ("#00000059", 10.0),
        Finish::Shadow | Finish::None => ("#00000073", 4.0),
    }
}

/// A finish's colour: the user's where it is a hex colour, else its kind's own.
pub fn finish_color_of(style: &Style) -> &str {
    match style.finish_color.as_deref() {
        Some(c) if hex_digits(c).is_some() => c,
        _ => default_finish(finish_of(style)).0,
    }
}

/// A finish's size in logical units, clamped, else its kind's own.
pub fn finish_size_of(style: &Style) -> f64 {
    match style.finish_size {
        Some(n) if n.is_finite() => n.clamp(FINISH_SIZE_MIN, FINISH_SIZE_MAX),
        _ => default_finish(finish_of(style)).1,
    }
}

/// Whether a shape of this type wears a finish: a redaction is never dressed up, a spotlight
/// is a dim, a lens shows what is under it where it sits, and a ruler is chrome.
pub fn takes_finish(kind: ShapeType) -> bool {
    !matches!(
        kind,
        ShapeType::Mosaic | ShapeType::Ruler | ShapeType::Spotlight | ShapeType::Magnifier
    )
}

/// Axis-aligned bounding box in logical space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

/// How an outline or a segment is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineDash {
    Solid,
    Dashed,
    Dotted,
}

/// A shape's dash, with the no-field case (and anything unknown) resolved to unbroken.
pub fn dash_of(style: &Style) -> LineDash {
    match style.dash.as_deref() {
        Some("dashed") => LineDash::Dashed,
        Some("dotted") => LineDash::Dotted,
        _ => LineDash::Solid,
    }
}

/// Whether a segment runs in right angles.
pub fn is_elbow(style: &Style) -> bool {
    style.route.as_deref() == Some("elbow")
}

/// A rectangle's, a picture's or a mosaic's corner radius, never negative.
pub fn corner_radius(style: &Style) -> f64 {
    match style.radius {
        Some(r) if r.is_finite() && r > 0.0 => r,
        _ => 0.0,
    }
}

/// Whether `(x, y)` is inside the box from the origin to `(w, h)` with its corners rounded by
/// `r`, held to half its shorter side: what a canvas's `roundRect` fills. The one rule an
/// app redacting the picture asks of a rounded mosaic's pixels, so it hides what the canvas shows hidden.
pub fn in_rounded_box(w: f64, h: f64, r: f64, x: f64, y: f64) -> bool {
    if !(0.0..=w).contains(&x) || !(0.0..=h).contains(&y) {
        return false;
    }
    let r = r.min(w / 2.0).min(h / 2.0);
    if !(r > 0.0) {
        return true;
    }
    let (cx, cy) = (x.clamp(r, w - r), y.clamp(r, h - r));
    (x - cx).powi(2) + (y - cy).powi(2) <= r * r
}

/// How a highlight marks the words it covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BandStyle {
    Marker,
    Underline,
    Strike,
    Box,
}

/// A highlight's style, with the no-field case resolved to the band it always was.
pub fn band_of(style: &Style) -> BandStyle {
    match style.band.as_deref() {
        Some("underline") => BandStyle::Underline,
        Some("strike") => BandStyle::Strike,
        Some("box") => BandStyle::Box,
        _ => BandStyle::Marker,
    }
}

/// A counter's options as written; read through [`badge_of`].
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct BadgeOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<String>,
}

/// How a counter's badge looks and what it counts in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Badge {
    pub outline: bool,
    pub square: bool,
    pub letters: bool,
}

/// A counter's options, each unknown or missing one resolved to the filled round numbered
/// badge.
pub fn badge_of(style: &Style) -> Badge {
    let b = style.badge.as_ref();
    let is = |field: Option<&String>, value: &str| field.is_some_and(|f| f == value);
    Badge {
        outline: is(b.and_then(|b| b.look.as_ref()), "outline"),
        square: is(b.and_then(|b| b.shape.as_ref()), "square"),
        letters: is(b.and_then(|b| b.count.as_ref()), "letters"),
    }
}

/// What a badge numbered `n` reads: `n` itself, or spreadsheet letters (`27` is `AA`). A
/// letter count has no zero or below, so those stay digits.
pub fn counter_label(n: f64, letters: bool) -> String {
    if !letters || n.fract() != 0.0 || n < 1.0 {
        return format!("{n}");
    }
    let mut k = n as u64;
    let mut out = Vec::new();
    while k > 0 {
        out.push(b'A' + ((k - 1) % 26) as u8);
        k = (k - 1) / 26;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// Freehand ink's options as written; read through [`ink_of`].
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct InkOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smoothing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taper: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure: Option<f64>,
}

/// How freehand ink is laid.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ink {
    pub smoothing: f64,
    pub taper: f64,
    /// How far pressure thins the line, 0..1; `0` is an even line.
    pub pressure: f64,
}

/// A stroke's ink options, each missing or unusable one resolved to the pen as it always
/// drew.
pub fn ink_of(style: &Style) -> Ink {
    let k = style.ink.as_ref();
    let unit = |v: Option<f64>, d: f64| match v {
        Some(v) if v.is_finite() => v.clamp(0.0, 1.0),
        _ => d,
    };
    Ink {
        smoothing: unit(k.and_then(|k| k.smoothing), 0.5),
        taper: unit(k.and_then(|k| k.taper), 0.0),
        pressure: unit(k.and_then(|k| k.pressure), 0.6),
    }
}

/// A shape's background colour, with the no-field case resolved to [`BONE`].
pub fn background_of(style: &Style) -> &str {
    style.background.as_deref().unwrap_or(BONE)
}

/// What the size control can be set to, in logical units: a hairline to a broad marker.
pub const SIZE_MIN: f64 = 1.0;
pub const SIZE_MAX: f64 = 32.0;

/// The ink and the size the next mark has until someone picks another.
pub const DEFAULT_COLOR: &str = "#C8102E";
pub const DEFAULT_SIZE: f64 = 4.0;

/// The strength dial's ends, and what a mosaic opens at.
pub const MOSAIC_STRENGTH_MIN: f64 = 1.0;
pub const MOSAIC_STRENGTH_MAX: f64 = 12.0;
pub const DEFAULT_MOSAIC_STRENGTH: f64 = 4.0;

/// How far a corner can be rounded, and the widest a picture's frame is set.
pub const RADIUS_MAX: f64 = 160.0;
pub const BORDER_MAX: f64 = 24.0;

/// How see-through a marker is when nobody has said otherwise.
pub const HIGHLIGHT_ALPHA: f64 = 0.35;

/// Whether a mark is multiplied with what is under it: a marker's stroke or a highlight set to.
pub fn multiplies(shape: &Shape) -> bool {
    shape.style.blend.as_deref() == Some("multiply")
        && match shape.kind {
            ShapeType::Highlight => true,
            ShapeType::Stroke => shape.style.marker == Some(true),
            _ => false,
        }
}

/// The Highlighter's ink: what was chosen for it, or the pen's colour worn thin.
pub fn highlight_of(style: &Style) -> String {
    style
        .highlight
        .clone()
        .unwrap_or_else(|| with_opacity(&style.color, HIGHLIGHT_ALPHA))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShapeType {
    Stroke,
    Arrow,
    Rect,
    Ellipse,
    Text,
    Highlight,
    Image,
    Counter,
    Mosaic,
    Ruler,
    Spotlight,
    Magnifier,
    Stamp,
}

/// Where a curved segment bows, in the frame its two ends define.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SegmentCurve {
    pub t: f64,
    pub u: f64,
}

/// Where an image shape's full pixels are.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ImageBlob {
    pub hash: String,
    pub w: f64,
    pub h: f64,
    #[serde(rename = "type")]
    pub kind: String,
}

/// A rectangle of a picture, in fractions of its own width and height.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ImageCrop {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The whole picture, which an image without a crop shows.
pub const WHOLE_PICTURE: ImageCrop = ImageCrop {
    x: 0.0,
    y: 0.0,
    w: 1.0,
    h: 1.0,
};

/// `CROP_MIN`: the smallest fraction of a picture a crop keeps on either axis.
const CROP_MIN: f64 = 1e-4;

/// `clampCrop`: a crop held inside the picture, or the whole picture for one that is absent
/// or not numbers.
pub fn clamp_crop(c: Option<ImageCrop>) -> ImageCrop {
    let Some(c) = c.filter(|c| [c.x, c.y, c.w, c.h].iter().all(|v| v.is_finite())) else {
        return WHOLE_PICTURE;
    };
    let x = c.x.clamp(0.0, 1.0 - CROP_MIN);
    let y = c.y.clamp(0.0, 1.0 - CROP_MIN);
    ImageCrop {
        x,
        y,
        w: c.w.max(CROP_MIN).min(1.0 - x),
        h: c.h.max(CROP_MIN).min(1.0 - y),
    }
}

/// An image's crop, clamped, with the no-field case resolved to the whole picture.
pub fn crop_of(g: &Geometry) -> ImageCrop {
    clamp_crop(g.crop)
}

/// Every shape type's geometry fields in one: which are read is the shape type's business,
/// as in the TypeScript union.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Geometry {
    /// `stroke`: freehand ink in local space.
    #[serde(default, skip_serializing_if = "Vec::is_empty", with = "stroke_points")]
    pub points: Vec<Point>,
    /// `arrow`: the two ends in local space.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub a: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curve: Option<SegmentCurve>,
    /// `arrow`, `rect`, `ellipse`: the spans the eraser took out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cuts: Option<Vec<OutlineCut>>,
    /// `mosaic`: the paths the eraser took out of it, in fractions of its box.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub erased: Option<Vec<ErasedTrail>>,
    /// Every box shape's local size. Absent where the shape type has none.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub w: f64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub h: f64,
    /// `text`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `text`, `image`: the box was drawn, not measured.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub constrained: Option<bool>,
    /// `highlight`: what the writing under it said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marked: Option<String>,
    /// `image`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blob: Option<ImageBlob>,
    /// `image`: the part of the picture the box shows. Read through [`crop_of`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop: Option<ImageCrop>,
    /// `counter`: the number and the badge's radius.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r: Option<f64>,
    /// `magnifier`: the lens's half-height, where it is not its half-width `r`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ry: Option<f64>,
    /// `ruler`. Read through [`ruler_unit`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// `text` under a bubble: where its tail points, in the node's own space.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tail: Option<Point>,
}

fn is_zero(v: &f64) -> bool {
    *v == 0.0
}

/// What a ruler measures in: the source's own pixels, its points (a pixel on an ordinary
/// display, two on a Retina one), or percent of the source's width ([`LOGICAL_WIDTH`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RulerUnit {
    Px,
    Pt,
    Pct,
}

impl RulerUnit {
    /// `RULER_UNIT_LABEL`: how the chip and the tick labels write a unit.
    pub fn label(self) -> &'static str {
        match self {
            RulerUnit::Px => "px",
            RulerUnit::Pt => "pt",
            RulerUnit::Pct => "%",
        }
    }
}

/// Every unit, in the order pressing the ruler's chip walks them.
pub const RULER_UNITS: [RulerUnit; 3] = [RulerUnit::Px, RulerUnit::Pt, RulerUnit::Pct];

/// A ruler's full depth (logical units): what the markings are sized against and what the
/// depth step is a quarter of.
pub const RULER_DEPTH: f64 = 44.0;

/// A ruler's unit, with the no-field case resolved to pixels: what a ruler opens marked in.
pub fn ruler_unit(geometry: &Geometry) -> RulerUnit {
    match geometry.unit.as_deref() {
        Some("pt") => RulerUnit::Pt,
        Some("pct") => RulerUnit::Pct,
        _ => RulerUnit::Px,
    }
}

/// Whether a text node wears a box the user drew rather than one measured from its writing.
pub fn is_constrained_text(shape: &Shape) -> bool {
    shape.kind == ShapeType::Text && shape.geometry.constrained == Some(true)
}

/// Whether a picture wears a box the user drew rather than one its own pixels gave it.
pub fn is_constrained_image(shape: &Shape) -> bool {
    shape.kind == ShapeType::Image && shape.geometry.constrained == Some(true)
}

/// A counter's radius for a brush size.
pub fn counter_radius(size: f64) -> f64 {
    size.max(7.0)
}

/// How tall the digits in a badge of radius `r` are drawn.
pub fn counter_digit_size(r: f64) -> f64 {
    // `Math.round`: halves go up, where Rust's `round` goes away from zero.
    (r * 1.15 + 0.5).floor()
}

/// A mosaic's options, with the no-field case resolved to blocks at the brush size.
pub fn mosaic_of(style: &Style) -> MosaicStyle {
    style.mosaic.unwrap_or(MosaicStyle {
        effect: MosaicEffect::Mosaic,
        strength: style.size,
        scrim: None,
    })
}

/// How much detail a mosaic destroys, in logical units: block edge or blur radius.
pub fn mosaic_amount(style: &Style) -> f64 {
    let MosaicStyle {
        effect, strength, ..
    } = mosaic_of(style);
    let min = if effect == MosaicEffect::Blur {
        MOSAIC_MIN_BLUR
    } else {
        MOSAIC_MIN_CELL
    };
    min.max(strength * MOSAIC_AMOUNT_FACTOR)
}

const MOSAIC_AMOUNT_FACTOR: f64 = 3.0;

/// A honeycomb cell's centre-to-vertex radius, as a fraction of the block edge the same
/// strength would give.
pub const HONEYCOMB_RADIUS_FACTOR: f64 = 0.6204;
const MOSAIC_MIN_CELL: f64 = 4.0;
const MOSAIC_MIN_BLUR: f64 = 8.0;

/// A segment's markers, with the no-field case resolved to [`DEFAULT_MARKERS`].
pub fn markers_of(style: &Style) -> SegmentMarkers {
    style.markers.unwrap_or(DEFAULT_MARKERS)
}

/// A drawing shape, as a resolved scene hands it to the renderer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Shape {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: ShapeType,
    pub transform: Transform,
    pub geometry: Geometry,
    pub style: Style,
    #[serde(default)]
    pub z: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stroke_is_read_and_written_as_columns() {
        let json = r#"{"points":{"xy":[1.0,2.0,3.0,4.0],"p":[0.5,0.6],"t":[0.0,16.0]}}"#;
        let g: Geometry = serde_json::from_str(json).unwrap();
        assert_eq!(
            g.points[1],
            Point {
                x: 3.0,
                y: 4.0,
                p: Some(0.6),
                t: Some(16.0)
            }
        );
        assert_eq!(
            serde_json::to_value(&g).unwrap(),
            serde_json::from_str::<serde_json::Value>(json).unwrap()
        );
        let bare: Geometry = serde_json::from_str(r#"{"points":{"xy":[1,2]}}"#).unwrap();
        assert_eq!(bare.points, [Point::new(1.0, 2.0)]);
    }

    #[test]
    fn a_channel_is_written_only_when_every_sample_has_it() {
        let g = Geometry {
            points: vec![
                Point {
                    p: Some(0.5),
                    ..Point::new(1.0, 2.0)
                },
                Point::new(3.0, 4.0),
            ],
            ..Geometry::default()
        };
        assert_eq!(
            serde_json::to_string(&g).unwrap(),
            r#"{"points":{"xy":[1.0,2.0,3.0,4.0]}}"#
        );
    }

    #[test]
    fn counts_in_letters_the_way_a_spreadsheet_names_its_columns() {
        let letters: Vec<String> = [1.0, 2.0, 26.0, 27.0, 52.0, 53.0]
            .iter()
            .map(|n| counter_label(*n, true))
            .collect();
        assert_eq!(letters, ["A", "B", "Z", "AA", "AZ", "BA"]);
        assert_eq!(counter_label(0.0, true), "0");
        assert_eq!(counter_label(27.0, false), "27");
    }

    #[test]
    fn reads_a_value_from_a_newer_build_as_what_the_shape_always_was() {
        let style: Style = serde_json::from_str(
            r##"{"color":"#000","size":1,"dash":"wavy","badge":{"look":"glow"}}"##,
        )
        .expect("a style with words it does not know still reads");
        assert_eq!(dash_of(&style), LineDash::Solid);
        assert!(!badge_of(&style).outline);
    }
}
