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
        serde_json::json!({ "points": { "xy": [0, 0, 60, 20, 90, 70] } }),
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

fn mosaic_over(x: f64, y: f64) -> Shape {
    let mut m = shape(
        "mosaic",
        serde_json::json!({ "w": 200, "h": 120 }),
        serde_json::json!({ "color": "#000000", "size": 0 }),
    );
    m.id = "m".into();
    m.transform = [1.0, 0.0, 0.0, 1.0, x, y];
    m
}

#[test]
fn nothing_a_mosaic_hides_is_written_as_paths_or_text() {
    let ink = shape(
        "stroke",
        serde_json::json!({ "points": { "xy": [10, 10, 90, 40] } }),
        serde_json::json!({ "color": "#1A73E8", "size": 6 }),
    );
    let mut secret = shape(
        "text",
        serde_json::json!({ "w": 120, "h": 30, "text": "secret" }),
        serde_json::json!({ "color": "#2B8A3E", "size": 2, "fontSize": 24 }),
    );
    secret.id = "secret".into();
    let mut above = shape(
        "text",
        serde_json::json!({ "w": 120, "h": 30, "text": "shown" }),
        serde_json::json!({ "color": "#E8590C", "size": 2, "fontSize": 24 }),
    );
    above.id = "above".into();
    let out = written(&[ink, secret, mosaic_over(20.0, 20.0), above], None);
    assert!(!out.contains("secret"), "{out}");
    assert!(!out.to_lowercase().contains("1a73e8"), "{out}");
    assert!(!out.to_lowercase().contains("2b8a3e"), "{out}");
    // Painted over the mosaic, so nothing of it is hidden and it stays text.
    assert!(out.contains(">shown</text>"), "{out}");
}

#[test]
fn a_mosaic_is_cut_out_of_a_picture_laid_under_it() {
    let v = viewport_for_rect(0.0, 0.0, 400.0);
    let m = mosaic_over(100.0, 100.0);
    let hider = Hider {
        at: 0,
        shape: &m,
        clip: None,
    };
    let mut layer = Canvas2d::new(400, 300);
    layer.set_fill_color("#ff0000");
    layer.fill_rect(0.0, 0.0, 400.0, 300.0);
    punch(&mut layer, &v, &[&hider]);
    let px = layer.pixels();
    let alpha = |x: f64, y: f64| px[(y as usize * 400 + x as usize) * 4 + 3];
    let (cx, cy) = to_screen(&v, 200.0, 160.0);
    assert_eq!(alpha(cx, cy), 0, "inside the mosaic");
    assert_eq!(alpha(5.0, 5.0), 255, "outside it");
}

#[test]
fn a_mark_beside_a_mosaic_stays_paths() {
    let mut beside = red_box(None);
    beside.transform = [1.0, 0.0, 0.0, 1.0, 240.0, 20.0];
    let out = written(&[beside, mosaic_over(20.0, 20.0)], None);
    assert!(out.to_lowercase().contains("#c8102e"), "{out}");
}

#[test]
fn a_multiplied_highlight_is_multiplied_by_the_file_and_stays_a_path() {
    let style = serde_json::json!({ "color": "#FFD400", "size": 4, "blend": "multiply" });
    let band = shape("highlight", serde_json::json!({ "w": 120, "h": 30 }), style);
    let blended = "mix-blend-mode:multiply";
    // Beside a mosaic too, where every mark is also painted onto pixels.
    for shapes in [
        vec![red_box(None), band.clone()],
        vec![band.clone(), mosaic_over(240.0, 150.0)],
    ] {
        let out = written(&shapes, Some("#ffffff"));
        assert_eq!(out.matches(blended).count(), 1, "{out}");
        assert!(out.to_lowercase().contains("#ffd400"), "{out}");
        assert_eq!(out.matches("<g").count(), out.matches("</g>").count());
    }
    let plain = written(&[red_box(None)], None);
    assert!(!plain.contains(blended));
}
