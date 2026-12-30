//! The paths handed out painted back on a canvas are the picture the renderer paints.

use super::*;
use crate::render::renderer::draw_scene;

fn shape(kind: &str, geometry: serde_json::Value, style: serde_json::Value) -> Shape {
    let (sin, cos) = 0.3f64.sin_cos();
    let turned = [cos * 1.5, sin * 1.5, -sin, cos, 60.0, 30.0];
    serde_json::from_value(serde_json::json!({
        "id": "s", "type": kind,
        "transform": if kind == "arrow" { IDENTITY } else { turned },
        "geometry": geometry, "style": style,
        "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a shape")
}

/// Every kind that is paths, in each way it can be drawn.
fn marks() -> Vec<Shape> {
    let ends = serde_json::json!({ "a": { "x": 40, "y": 40 }, "b": { "x": 220, "y": 150 } });
    let with_cuts = |g: &serde_json::Value| {
        let mut g = g.clone();
        g["cuts"] = serde_json::json!([[0.3, 0.5]]);
        g
    };
    let boxed = serde_json::json!({ "w": 120, "h": 80 });
    let mut out = vec![shape(
        "stroke",
        serde_json::json!({ "points": { "xy": [0, 0, 30, 25, 70, 10, 110, 60], "p": [0.2, 0.7, 0.9, 0.4] } }),
        serde_json::json!({ "color": "#C8102E80", "size": 9 }),
    )];
    for (a, b, mid) in [
        ("none", "none", "none"),
        ("dot", "arrow", "bar"),
        ("circle", "triangle", "none"),
    ] {
        let style = serde_json::json!({
            "color": "#2E7DEE", "size": 5, "dash": "dashed",
            "markers": { "a": a, "b": b, "mid": mid }
        });
        out.push(shape("arrow", ends.clone(), style.clone()));
        out.push(shape("arrow", with_cuts(&ends), style));
    }
    for style in [
        serde_json::json!({ "color": "#111111", "size": 4, "fill": "#FFD40080" }),
        serde_json::json!({ "color": "#111111", "size": 4, "fill": "#FFD400", "radius": 20 }),
    ] {
        out.push(shape("rect", boxed.clone(), style.clone()));
        out.push(shape("rect", with_cuts(&boxed), style.clone()));
        out.push(shape("ellipse", boxed.clone(), style));
    }
    out
}

fn replay(ctx: &mut Canvas2d, paths: &[MarkPath]) {
    for path in paths {
        ctx.save();
        ctx.begin_path();
        for seg in &path.segs {
            match *seg {
                Seg::Move(x, y) => ctx.move_to(x, y),
                Seg::Line(x, y) => ctx.line_to(x, y),
                Seg::Quad(cx, cy, x, y) => ctx.quadratic_curve_to(cx, cy, x, y),
                Seg::Cubic(ax, ay, bx, by, x, y) => ctx.bezier_curve_to(ax, ay, bx, by, x, y),
                Seg::Close => ctx.close_path(),
            }
        }
        match &path.pen {
            Pen::Fill => {
                ctx.set_fill_color(&path.color);
                ctx.fill(None);
            }
            Pen::Stroke(line) => {
                ctx.set_stroke_color(&path.color);
                ctx.set_line_width(line.width);
                ctx.set_line_cap(match line.cap {
                    Cap::Butt => "butt",
                    Cap::Round => "round",
                    Cap::Square => "square",
                });
                ctx.set_line_join(match line.join {
                    Join::Miter => "miter",
                    Join::Round => "round",
                    Join::Bevel => "bevel",
                });
                ctx.set_miter_limit(line.miter_limit);
                ctx.set_line_dash(&line.dash);
                ctx.stroke();
            }
        }
        ctx.restore();
    }
}

#[test]
fn the_paths_painted_are_the_mark_painted() {
    for mark in marks() {
        let paths = mark_paths(&mark).expect("a mark of paths");
        assert!(!paths.is_empty());
        let mut ours = Canvas2d::new(300, 220);
        replay(&mut ours, &paths);
        let mut theirs = Canvas2d::new(300, 220);
        let one = std::slice::from_ref(&mark);
        draw_scene(
            &mut theirs,
            &IDENTITY,
            one,
            None,
            MosaicSource::Neutral,
            None,
            None,
            None,
        );
        let off = ours
            .pixels_premul()
            .iter()
            .zip(theirs.pixels_premul())
            .filter(|(a, b)| a.abs_diff(*b) > 24)
            .count();
        assert!(off < 12, "{:?} differs in {off} samples", mark.kind);
    }
}

#[test]
fn a_mark_that_is_more_than_paths_has_none() {
    let text = shape(
        "text",
        serde_json::json!({ "text": "hi", "w": 60, "h": 48 }),
        serde_json::json!({ "color": "#C8102E", "size": 4 }),
    );
    assert_eq!(mark_paths(&text), None);
}
