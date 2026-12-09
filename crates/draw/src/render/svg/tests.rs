use super::*;
use crate::render::viewport::viewport_for_rect;

fn shape(kind: &str, geometry: serde_json::Value, style: serde_json::Value) -> Shape {
    serde_json::from_value(serde_json::json!({
        "id": kind, "type": kind, "transform": [1, 0, 0, 1, 40, 30],
        "geometry": geometry, "style": style,
        "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a shape")
}

fn written(shapes: &[Shape], paper: Option<&str>) -> String {
    let v = viewport_for_rect(0.0, 0.0, 400.0);
    scene_svg(
        &v,
        shapes,
        SvgScene {
            width: 400.0,
            height: 300.0,
            raster_scale: 1.0,
            under: None,
            paper,
        },
        None,
        MosaicSource::Neutral,
        None,
    )
}

fn red_box(finish: Option<&str>) -> Shape {
    let mut style = serde_json::json!({ "color": "#C8102E", "size": 4 });
    if let Some(finish) = finish {
        style["finish"] = finish.into();
    }
    shape("rect", serde_json::json!({ "w": 120, "h": 80 }), style)
}

#[test]
fn ink_is_written_as_paths_with_no_picture() {
    let stroke = shape(
        "stroke",
        serde_json::json!({ "points": [{ "x": 0, "y": 0 }, { "x": 60, "y": 20 }, { "x": 90, "y": 70 }] }),
        serde_json::json!({ "color": "#1A73E8", "size": 6 }),
    );
    let out = written(&[stroke, red_box(None)], None);
    assert!(out.contains("<path"), "{out}");
    assert!(!out.contains("<image"), "{out}");
}

#[test]
fn the_ground_colour_is_under_every_mark() {
    let out = written(&[red_box(None)], Some("#fafafa"));
    let ground = out.find("#fafafa").expect("the ground is written");
    let mark = out
        .find("#c8102e")
        .or_else(|| out.find("#C8102E"))
        .expect("the mark is written");
    assert!(ground < mark);
}

#[test]
fn a_finish_casts_a_picture_under_the_mark_in_paths() {
    let out = written(&[red_box(Some("shadow"))], None);
    let cast = out
        .find("<image")
        .expect("the shadow is laid in as a picture");
    let mark = out.rfind("<path").expect("the mark is a path");
    assert!(cast < mark, "{out}");
}

#[test]
fn a_mosaic_is_a_picture_clipped_to_its_region() {
    let mosaic = shape(
        "mosaic",
        serde_json::json!({ "w": 100, "h": 60 }),
        serde_json::json!({ "color": "#000000", "size": 0 }),
    );
    let out = written(&[red_box(None), mosaic], None);
    let clip = out.find("<g clip-path").expect("clipped to its region");
    let picture = out[clip..]
        .find("<image")
        .expect("the blocks are a picture");
    assert!(out[clip + picture..].contains("</g>"), "{out}");
}

#[test]
fn text_in_the_bundled_face_carries_the_face() {
    let text = shape(
        "text",
        serde_json::json!({ "w": 80, "h": 30, "text": "hello" }),
        serde_json::json!({ "color": "#111111", "size": 2, "fontSize": 24 }),
    );
    let out = written(&[text], None);
    assert!(out.contains("@font-face"), "{out}");
    assert!(out.contains(">hello</text>"), "{out}");
}
