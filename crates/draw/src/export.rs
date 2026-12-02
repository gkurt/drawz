//! `export.ts`, the part burning marks into a video asks every frame: where each mosaic showing
//! is, so the owner of the picture under it destroys those pixels, and where each magnifier's
//! lens is, so it enlarges them. The annotations themselves are the TypeScript export's alone.

use serde::Serialize;

use crate::model::erased::ErasedTrail;
use crate::model::shapes::{
    background_of, corner_radius, lens_corner, lens_half, mosaic_amount, mosaic_of, mosaic_scrim,
    zoom_of, MosaicEffect, Shape, ShapeType,
};
use crate::render::geometry::{apply_transform, page_points, scale_free};

/// One mosaic's exact placement in logical space, as `CaptureMosaic` is on the wire.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CaptureMosaic {
    pub id: String,
    /// Corners TL, TR, BR, BL: exact under rotation, scale and shear.
    pub quad: [[f64; 2]; 4],
    /// How much detail to destroy, in logical units.
    pub cell: f64,
    /// Absent means blocks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effect: Option<MosaicEffect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scrim: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// How far its corners are rounded, in logical units along its own sides, already held to
    /// half its shorter side. Absent means square.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    /// Where the eraser opened the region, in fractions of the quad: TL is `[0, 0]`, TR
    /// `[1, 0]`, BL `[0, 1]`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub erased: Vec<ErasedTrail>,
}

/// One shape's redaction geometry, or `None` when it isn't a mosaic.
pub fn mosaic_region_of(shape: &Shape, id: &str) -> Option<CaptureMosaic> {
    if shape.kind != ShapeType::Mosaic {
        return None;
    }
    let (w, h) = (shape.geometry.w, shape.geometry.h);
    let t = &shape.transform;
    let quad = [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)].map(|(x, y)| {
        let p = apply_transform(t, x, y);
        [p.x, p.y]
    });
    let effect = mosaic_of(&shape.style).effect;
    let scrim = mosaic_scrim(&shape.style);
    // Laid out where the canvas lays it, along the box's own sides with their scale taken out.
    let (_, sx, sy) = scale_free(t);
    let radius = corner_radius(&shape.style)
        .min((w * sx).abs() / 2.0)
        .min((h * sy).abs() / 2.0);
    Some(CaptureMosaic {
        id: id.to_string(),
        quad,
        cell: mosaic_amount(&shape.style),
        effect: (effect != MosaicEffect::Mosaic).then_some(effect),
        scrim: (scrim > 0.0).then_some(scrim),
        color: (scrim > 0.0).then(|| background_of(&shape.style).to_string()),
        radius: (radius > 0.0).then_some(radius),
        erased: shape
            .geometry
            .erased
            .iter()
            .flatten()
            .filter(|t| !t.points.is_empty())
            .cloned()
            .collect(),
    })
}

/// One magnifier's lens in logical space: the picture round `from` enlarged `zoom` times into
/// the circle of `radius` round `to`. Not a redaction, so it stays out of [`CaptureMosaic`].
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureLens {
    pub from: [f64; 2],
    pub to: [f64; 2],
    /// The lens's half-width.
    pub radius: f64,
    /// The lens's half-height.
    pub radius_y: f64,
    /// `None` for an elliptical lens, a rectangle's corner radius otherwise.
    pub corner: Option<f64>,
    pub zoom: f64,
}

/// One shape's lens, or `None` when it isn't a magnifier.
pub fn lens_of(shape: &Shape) -> Option<CaptureLens> {
    if shape.kind != ShapeType::Magnifier {
        return None;
    }
    let pts = page_points(shape);
    let (a, b) = (pts.first()?, pts.get(1)?);
    let t = &shape.transform;
    let scale = t[0].hypot(t[1]);
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let (rx, ry) = lens_half(shape);
    Some(CaptureLens {
        from: [a.x, a.y],
        to: [b.x, b.y],
        radius: rx * scale,
        radius_y: ry * scale,
        corner: lens_corner(shape).map(|c| c * scale),
        zoom: zoom_of(&shape.style),
    })
}
