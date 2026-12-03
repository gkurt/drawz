//! `model/gradient.ts`: a ramp of colours, as a gradient control picks it and a bag stores it.
//! Two named ends, always present, and stops between; an angle and, for a ramp with a middle,
//! where that middle is.

use serde_json::{json, Value};

use crate::model::color::hex_digits;

#[derive(Clone, Debug, PartialEq)]
pub struct GradientStop {
    pub color: String,
    /// Where it sits between the ends, `0..1`.
    pub at: f64,
}

/// Which of a ramp's other numbers mean anything: `Linear` uses the angle, `Radial` the
/// origin, `Conic` both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GradientShape {
    Linear,
    Radial,
    Conic,
}

impl GradientShape {
    pub fn as_str(self) -> &'static str {
        match self {
            GradientShape::Linear => "linear",
            GradientShape::Radial => "radial",
            GradientShape::Conic => "conic",
        }
    }

    /// Whether the angle means anything.
    pub fn turns(self) -> bool {
        self != GradientShape::Radial
    }

    /// Whether the origin means anything.
    pub fn centred(self) -> bool {
        self != GradientShape::Linear
    }
}

/// Where a ramp with a middle starts, `0..1` of the box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GradientOrigin {
    pub x: f64,
    pub y: f64,
}

/// The middle of the box, which a ramp with no origin starts from.
pub const GRADIENT_CENTRE: GradientOrigin = GradientOrigin { x: 0.5, y: 0.5 };

#[derive(Clone, Debug, PartialEq)]
pub struct Gradient {
    pub from: String,
    pub to: String,
    /// The stops between the ends, in no particular order: [`Gradient::stops`] sorts.
    pub mid: Vec<GradientStop>,
    /// Degrees clockwise, the direction the ramp travels, as CSS measures it.
    pub angle: f64,
    pub shape: GradientShape,
    /// Absent is the middle.
    pub origin: Option<GradientOrigin>,
}

impl Gradient {
    /// Every stop, ends included, in position order.
    pub fn stops(&self) -> Vec<GradientStop> {
        let mut mid = self.mid.clone();
        mid.sort_by(|a, b| a.at.total_cmp(&b.at));
        let mut out = Vec::with_capacity(mid.len() + 2);
        out.push(GradientStop {
            color: self.from.clone(),
            at: 0.0,
        });
        out.extend(mid);
        out.push(GradientStop {
            color: self.to.clone(),
            at: 1.0,
        });
        out
    }

    /// Where the ramp's middle is: its origin, or the centre.
    pub fn origin_or_centre(&self) -> GradientOrigin {
        self.origin.unwrap_or(GRADIENT_CENTRE)
    }

    /// As a bag stores it.
    pub fn to_json(&self) -> Value {
        let mut out = json!({
            "from": self.from,
            "to": self.to,
            "mid": self.mid.iter().map(|s| json!({ "color": s.color, "at": s.at })).collect::<Vec<_>>(),
            "angle": self.angle,
            "shape": self.shape.as_str(),
        });
        if let Some(o) = self.origin {
            out["origin"] = json!({ "x": o.x, "y": o.y });
        }
        out
    }

    /// `normalizeGradient`: a stored value as a ramp, `None` for anything that is not one.
    /// Colours are hex; a stop that cannot be read is dropped; an older `radial` flag is read.
    pub fn from_json(raw: &Value) -> Option<Gradient> {
        let g = raw.as_object()?;
        let from = colour(g.get("from"))?;
        let to = colour(g.get("to"))?;
        let angle = finite(g.get("angle")).map_or(0.0, |a| js_round(a).rem_euclid(360.0));
        let mid = g
            .get("mid")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                let color = colour(entry.get("color"))?;
                let at = finite(entry.get("at"))?.clamp(0.0, 1.0);
                Some(GradientStop { color, at })
            })
            .collect();
        let shape = match g.get("shape").and_then(Value::as_str) {
            Some("linear") => GradientShape::Linear,
            Some("radial") => GradientShape::Radial,
            Some("conic") => GradientShape::Conic,
            _ if g.get("radial") == Some(&Value::Bool(true)) => GradientShape::Radial,
            _ => GradientShape::Linear,
        };
        Some(Gradient {
            from,
            to,
            mid,
            angle,
            shape,
            origin: origin(g.get("origin")),
        })
    }
}

fn finite(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// `Math.round`: halves go up, so a stored angle reads the same on both sides.
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// A colour as a ramp keeps it: hex, an opaque one in six digits.
fn colour(raw: Option<&Value>) -> Option<String> {
    let digits = hex_digits(raw?.as_str()?)?;
    Some(if digits.len() == 8 && digits.ends_with("ff") {
        format!("#{}", &digits[..6])
    } else {
        format!("#{digits}")
    })
}

/// An origin worth storing: `None` for absent, unreadable, or the middle.
fn origin(raw: Option<&Value>) -> Option<GradientOrigin> {
    let o = raw?.as_object()?;
    let (x, y) = (finite(o.get("x"))?, finite(o.get("y"))?);
    let o = GradientOrigin {
        x: x.clamp(0.0, 1.0),
        y: y.clamp(0.0, 1.0),
    };
    (o != GRADIENT_CENTRE).then_some(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_ramp_reads_as_the_typescript_reads_it() {
        let g = Gradient::from_json(&json!({
            "from": "#ABC", "to": "#112233ff", "angle": -90.5, "radial": true,
            "mid": [{ "color": "#fff", "at": 2 }, { "color": "red", "at": 0.5 }, { "at": 0.2 }],
            "origin": { "x": 0.5, "y": 0.5 },
        }))
        .expect("a ramp");
        assert_eq!(g.from, "#aabbcc");
        assert_eq!(g.to, "#112233");
        assert_eq!(g.angle, 270.0);
        assert_eq!(g.shape, GradientShape::Radial);
        assert_eq!(
            g.mid,
            vec![GradientStop {
                color: "#ffffff".into(),
                at: 1.0
            }]
        );
        assert_eq!(g.origin, None);
    }

    #[test]
    fn a_ramp_without_both_ends_is_not_one() {
        assert_eq!(Gradient::from_json(&json!({ "from": "#000" })), None);
        assert_eq!(
            Gradient::from_json(&json!({ "from": "black", "to": "#fff" })),
            None
        );
    }

    #[test]
    fn stops_run_end_to_end_in_order() {
        let g = Gradient::from_json(&json!({
            "from": "#000000", "to": "#ffffff", "angle": 0,
            "mid": [{ "color": "#222222", "at": 0.7 }, { "color": "#111111", "at": 0.3 }],
        }))
        .expect("a ramp");
        let at: Vec<f64> = g.stops().iter().map(|s| s.at).collect();
        assert_eq!(at, vec![0.0, 0.3, 0.7, 1.0]);
        assert_eq!(Gradient::from_json(&g.to_json()), Some(g));
    }
}
