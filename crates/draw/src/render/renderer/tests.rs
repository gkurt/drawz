//! The renderer's own checks: a finish laid as the canvas casts it, in its default and
//! chosen colours and sizes, the live layer read as the page writes it, and a cropped
//! picture painted and veiled. The pictures themselves are held to `golden.rs`.

use super::*;
use crate::render::ground::{Ground, GroundPaint};
use crate::render::viewport::viewport_for_rect;

thread_local! {
    /// How many finished layers this thread's paints made rather than took from [`LAID`].
    pub(super) static LAYERS_MADE: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// A finished shape laid as the canvas lays it, its shadow cast by the canvas's own drawing:
/// what [`laid`] must paint byte for byte.
fn laid_directly(ctx: &mut Canvas2d, layer: Layer, style: &Style) {
    let Layer {
        canvas: mut layer,
        x,
        y,
        unit,
    } = layer;
    let (w, h) = layer.size();
    let (w, h) = (w as f64, h as f64);
    let image = layer.snapshot();
    ctx.save();
    ctx.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    let ink = finish_ink(style);
    if matches!(finish_of(style), Finish::Sticker | Finish::Outline) {
        let r = (finish_size_of(style) * unit).round().max(1.0) as i32;
        ctx.draw_image(&grown(&image, r, ink), 0.0, 0.0, w, h, x, y, w, h);
    } else {
        let (dx, dy, blur) = shadow_cast(style, unit);
        ctx.set_shadow_color(ink);
        ctx.set_shadow_offset_x(dx);
        ctx.set_shadow_offset_y(dy);
        ctx.set_shadow_blur(blur);
    }
    ctx.draw_image(&image, 0.0, 0.0, w, h, x, y, w, h);
    ctx.restore();
}

/// A red box with `finish` and whatever else of a finish `extra` sets on its style.
fn finished_box(finish: &str, extra: serde_json::Value) -> Shape {
    let mut style = serde_json::json!({ "color": "#C8102E", "size": 6, "finish": finish });
    style
        .as_object_mut()
        .expect("a style")
        .extend(extra.as_object().expect("style fields").clone());
    serde_json::from_value(serde_json::json!({
        "id": "r", "type": "rect", "transform": [1, 0, 0, 1, 120.5, 90.25],
        "geometry": { "w": 220, "h": 140 }, "style": style,
        "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a shape")
}

/// `shape` painted on a canvas of 600×390 logical px at `dpr`, laid as [`draw_shape`] lays it
/// or, with `direct`, as the canvas casts it.
fn painted(shape: &Shape, dpr: f64, direct: bool) -> Vec<u8> {
    let v = viewport_for_rect(0.0, 0.0, 600.0);
    let mut ctx = Canvas2d::new((600.0 * dpr) as i32, (390.0 * dpr) as i32);
    ctx.scale(dpr, dpr);
    let mut layer = finish_layer(&ctx, &v, shape).expect("on the canvas");
    let mut pass = MosaicPass::new(MosaicSource::Neutral, None);
    paint_shape(&mut layer.canvas, &v, shape, &mut pass, &mut None);
    match direct {
        true => laid_directly(&mut ctx, layer, &shape.style),
        false => laid(layer, &shape.style).lay(&mut ctx),
    }
    ctx.pixels_premul()
}

/// The leftmost, topmost, rightmost and bottommost painted pixel of a 600-wide picture.
fn extent(pixels: &[u8]) -> (usize, usize, usize, usize) {
    let mut out = (usize::MAX, usize::MAX, 0, 0);
    for (i, p) in pixels.chunks(4).enumerate() {
        if p[3] == 0 {
            continue;
        }
        let (x, y) = (i % 600, i / 600);
        out = (out.0.min(x), out.1.min(y), out.2.max(x), out.3.max(y));
    }
    out
}

#[test]
fn a_laid_finish_is_what_the_canvas_casts() {
    for dpr in [1.0, 2.0, 2.5] {
        for finish in ["outline", "sticker", "shadow", "soft"] {
            for extra in [
                serde_json::json!({}),
                serde_json::json!({ "finishColor": "#2563eb80", "finishSize": 24 }),
            ] {
                let shape = finished_box(finish, extra);
                assert!(
                    painted(&shape, dpr, true) == painted(&shape, dpr, false),
                    "{finish} at {dpr}x is laid as cast"
                );
            }
        }
    }
}

#[test]
fn writing_outlines_itself_and_any_other_mark_is_edged_from_a_layer() {
    let text: Shape = serde_json::from_value(serde_json::json!({
        "id": "t", "type": "text", "transform": [1, 0, 0, 1, 40, 40],
        "geometry": { "text": "hi", "w": 60, "h": 48 },
        "style": { "color": "#C8102E", "size": 4, "fontSize": 40, "finish": "outline" },
        "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a shape");
    assert!(!layered_finish(&text), "writing strokes its own outline");
    assert!(layered_finish(&finished_box(
        "outline",
        serde_json::json!({})
    )));
    assert!(!layered_finish(&finished_box(
        "none",
        serde_json::json!({})
    )));
}

#[test]
fn a_coloured_sticker_is_edged_in_its_colour() {
    let white = |p: &[u8]| p[3] == 255 && p[0] > 240 && p[1] > 240 && p[2] > 240;
    let green = |p: &[u8]| p[3] == 255 && p[1] > 200 && p[0] < 40 && p[2] < 40;
    let plain = painted(&finished_box("sticker", serde_json::json!({})), 1.0, false);
    assert!(plain.chunks(4).any(white) && !plain.chunks(4).any(green));
    let shape = finished_box("sticker", serde_json::json!({ "finishColor": "#00ff00" }));
    let edged = painted(&shape, 1.0, false);
    assert!(
        edged.chunks(4).any(green) && !edged.chunks(4).any(white),
        "the edge is green, and nothing of it white"
    );
}

#[test]
fn a_larger_finish_reaches_further_and_whole() {
    // 600 px over 1000 logical units: 20 more units is 12 more pixels. A hairline leaves the
    // layer no room of its own, so the edge has only the finish's reach to grow into.
    let reach = |finish: &str, size: f64| {
        let shape = finished_box(finish, serde_json::json!({ "finishSize": size, "size": 1 }));
        extent(&painted(&shape, 1.0, false))
    };
    let (small, big) = (reach("sticker", 4.0), reach("sticker", 24.0));
    assert!((small.0 - big.0).abs_diff(12) <= 1, "{small:?} → {big:?}");
    assert!((big.3 - small.3).abs_diff(12) <= 1, "{small:?} → {big:?}");
    let (small, big) = (reach("shadow", 4.0), reach("shadow", 24.0));
    assert_eq!(small.0, big.0, "a hard shadow drops right and down only");
    assert!((big.2 - small.2).abs_diff(12) <= 1, "{small:?} → {big:?}");
    assert!((big.3 - small.3).abs_diff(12) <= 1, "{small:?} → {big:?}");
    let (small, big) = (reach("soft", 4.0), reach("soft", 24.0));
    assert!(
        big.3 > small.3 + 12 && big.0 < small.0,
        "{small:?} → {big:?}"
    );
}

/// A live layer as the controller writes one, every field set; pointers ride along unread.
const LIVE: &str = r##"{
    "draft": null, "drafts": [], "pointers": [{"x": 1, "y": 2, "color": ""}],
    "provisional": [{"id": "s", "author": "a", "points": {"xy": [10, 10, 90, 40]},
        "color": "#C8102E", "size": 6, "opacity": 0.5}],
    "eraser": {"x": 300, "y": 120, "r": 30},
    "selection": {"corners": [{"x": 100, "y": 100}, {"x": 400, "y": 100}, {"x": 400, "y": 300},
        {"x": 100, "y": 300}], "handles": true, "sides": true, "del": {"x": 420, "y": 80},
        "outlines": [], "ends": null, "hot": "corner1", "held": false, "grown": {"corner1": 0.5},
        "pivot": {"x": 250, "y": 200}, "pivotGrab": true, "tail": null, "line": null,
        "knobs": null, "inner": null, "round": null,
        "spin": {"r": 220, "at": -1.2, "half": 0.3, "full": false, "reveal": 0.4},
        "pinned": null},
    "hover": [], "bandAim": null, "marquee": {"x": 500, "y": 400, "w": 100, "h": 80},
    "guides": {"x": 250, "y": null},
    "marked": null, "rulers": [], "rulerSource": null, "crop": null
}"##;

#[test]
fn a_snap_guide_runs_the_whole_surface_on_the_axis_that_caught() {
    let live: LiveLayer =
        serde_json::from_str(r#"{"guides": {"x": 300, "y": null}}"#).expect("a live layer");
    let v = viewport_for_rect(0.0, 0.0, 600.0);
    let mut ctx = Canvas2d::new(600, 390);
    draw_live(
        &mut ctx,
        &v,
        &live,
        &[],
        None,
        None,
        MosaicSource::Neutral,
        None,
    );
    let painted = ctx.pixels_premul();
    let alpha = |x: usize, y: usize| painted[(y * 600 + x) * 4 + 3];
    let at = crate::render::viewport::to_screen(&v, 300.0, 0.0).0;
    let column = (0..600)
        .find(|&x| alpha(x, 5) != 0)
        .expect("a line near the top");
    assert!(
        (column as f64 - at).abs() <= 1.0,
        "at the snapped x ({at}), got {column}"
    );
    assert!(alpha(column, 385) != 0, "and down to the bottom");
    assert!(
        (0..390).all(|y| alpha(5, y) == 0),
        "nothing on the axis that did not snap"
    );
}

#[test]
fn a_live_layer_reads_as_the_page_writes_it_and_paints_over_the_last() {
    let live: LiveLayer = serde_json::from_str(LIVE).expect("a live layer");
    let selection = live.selection.as_ref().expect("a selection");
    assert!(selection.pivot_grab && selection.spin.is_some());
    let v = viewport_for_rect(0.0, 0.0, 600.0);
    let mut ctx = Canvas2d::new(600, 390);
    ctx.set_fill_color("#000");
    ctx.fill_rect(0.0, 0.0, 600.0, 390.0);
    draw_live(
        &mut ctx,
        &v,
        &live,
        &[],
        None,
        None,
        MosaicSource::Neutral,
        None,
    );
    let painted = ctx.pixels_premul();
    assert!(
        painted.chunks(4).any(|p| p[3] != 0),
        "the selection, eraser and marquee paint"
    );
    draw_live(
        &mut ctx,
        &v,
        &LiveLayer::default(),
        &[],
        None,
        None,
        MosaicSource::Neutral,
        None,
    );
    assert!(
        ctx.pixels_premul().iter().all(|&b| b == 0),
        "and an empty layer clears what the last one painted"
    );
}

/// A 200x100 picture, red on its left half and blue on its right.
fn halves() -> Image {
    let mut ctx = Canvas2d::new(200, 100);
    ctx.set_fill_color("#ff0000");
    ctx.fill_rect(0.0, 0.0, 100.0, 100.0);
    ctx.set_fill_color("#0000ff");
    ctx.fill_rect(100.0, 0.0, 100.0, 100.0);
    ctx.snapshot()
}

fn picture(geometry: serde_json::Value) -> Shape {
    serde_json::from_value(serde_json::json!({
        "id": "p", "type": "image", "transform": [1, 0, 0, 1, 0, 0], "geometry": geometry,
        "style": { "color": "#C8102E", "size": 4 }, "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a picture")
}

/// One device pixel as the canvas reads it back: premultiplied BGRA.
fn at(px: &[u8], width: usize, x: usize, y: usize) -> &[u8] {
    &px[(y * width + x) * 4..(y * width + x) * 4 + 4]
}

#[test]
fn a_cropped_picture_paints_only_the_part_it_keeps() {
    let img = halves();
    let shape = picture(serde_json::json!({
        "src": "p.png", "w": 100, "h": 100, "crop": { "x": 0.5, "y": 0, "w": 0.5, "h": 1 }
    }));
    let v = viewport_for_rect(0.0, 0.0, 1000.0);
    let mut ctx = Canvas2d::new(120, 120);
    let mut pass = MosaicPass::new(MosaicSource::Neutral, None);
    let mut pictures = |_: &Geometry| Some(img.clone());
    paint_shape(&mut ctx, &v, &shape, &mut pass, &mut Some(&mut pictures));
    let px = ctx.pixels_premul();
    assert_eq!(
        at(&px, 120, 50, 50),
        [255, 0, 0, 255],
        "the kept half fills the box"
    );
    assert!(
        px.chunks(4).all(|p| p[2] == 0),
        "and nothing of the half it leaves out"
    );
    assert_eq!(at(&px, 120, 110, 50)[3], 0, "inside the box alone");
}

#[test]
fn a_crop_veils_what_it_leaves_out_and_not_what_it_keeps() {
    let img = halves();
    let whole = picture(serde_json::json!({ "src": "p.png", "w": 200, "h": 100 }));
    let kept =
        [(50.0, 0.0), (150.0, 0.0), (150.0, 100.0), (50.0, 100.0)].map(|(x, y)| Point::new(x, y));
    let live = LiveLayer {
        crop: Some(CropGhost {
            picture: whole,
            kept,
        }),
        ..LiveLayer::default()
    };
    let v = viewport_for_rect(0.0, 0.0, 1000.0);
    let mut ctx = Canvas2d::new(220, 120);
    let mut pictures = |_: &Geometry| Some(img.clone());
    draw_live(
        &mut ctx,
        &v,
        &live,
        &[],
        None,
        Some(&mut pictures),
        MosaicSource::Neutral,
        None,
    );
    let px = ctx.pixels_premul();
    let left = at(&px, 220, 20, 50);
    assert!(
        left[3] == 255 && left[2] > 0 && left[2] < 200,
        "veiled red {left:?}"
    );
    assert_eq!(
        at(&px, 220, 100, 50),
        [0, 0, 0, 0],
        "the kept part is the scene's"
    );
    assert_eq!(at(&px, 220, 210, 50)[3], 0, "nothing past the picture");
}

#[test]
fn a_finished_picture_painted_before_it_decodes_shows_once_it_has() {
    let img = halves();
    let shadowed = |id: &str| {
        let mut shape = picture(serde_json::json!({ "src": "late.png", "w": 100, "h": 100 }));
        shape.id = id.into();
        shape.style.finish = Some("shadow".into());
        shape
    };
    let v = viewport_for_rect(0.0, 0.0, 1000.0);
    let paint = |shape: &Shape, decoded: bool| {
        let mut ctx = Canvas2d::new(140, 140);
        let mut pictures = |_: &Geometry| decoded.then(|| img.clone());
        draw_scene(
            &mut ctx,
            &v,
            std::slice::from_ref(shape),
            Some(&mut pictures),
            MosaicSource::Neutral,
            None,
            None,
            None,
        );
        ctx.pixels_premul()
    };
    let late = shadowed("late");
    paint(&late, false);
    assert!(
        paint(&late, true) == paint(&shadowed("at-once"), true),
        "the picture, not the nothing laid while it was decoding"
    );
}

#[test]
fn a_finished_picture_shows_the_picture_it_is_given_now() {
    let preview = halves();
    let whole = {
        let mut ctx = Canvas2d::new(200, 100);
        ctx.set_fill_color("#00ff00");
        ctx.fill_rect(0.0, 0.0, 200.0, 100.0);
        ctx.snapshot()
    };
    let mut shape = picture(serde_json::json!({ "src": "swapped.png", "w": 100, "h": 100 }));
    shape.id = "swapped".into();
    shape.style.finish = Some("sticker".into());
    let v = viewport_for_rect(0.0, 0.0, 1000.0);
    let paint = |img: &Image| {
        let mut ctx = Canvas2d::new(140, 140);
        let mut pictures = |_: &Geometry| Some(img.clone());
        draw_scene(
            &mut ctx,
            &v,
            std::slice::from_ref(&shape),
            Some(&mut pictures),
            MosaicSource::Neutral,
            None,
            None,
            None,
        );
        ctx.pixels_premul()
    };
    let first = paint(&preview);
    assert!(
        paint(&whole) != first,
        "the whole picture, not the preview laid before it"
    );
}

#[test]
fn finished_marks_are_kept_for_two_canvases_of_forty_marks() {
    // An editor over a still picture may paint every mark on the picture and again on a map
    // of it.
    let marks: Vec<Shape> = (0..40)
        .map(|i| {
            let mut shape = finished_box("sticker", serde_json::json!({}));
            shape.id = format!("many-{i}");
            shape.transform[4] = f64::from(i % 8) * 70.0;
            shape.transform[5] = f64::from(i / 8) * 70.0;
            shape.geometry.w = 50.0;
            shape.geometry.h = 40.0;
            shape
        })
        .collect();
    let paint = |w: i32, h: i32| {
        let mut ctx = Canvas2d::new(w, h);
        let v = viewport_for_rect(0.0, 0.0, f64::from(w));
        draw_scene(
            &mut ctx,
            &v,
            &marks,
            None,
            MosaicSource::Neutral,
            None,
            None,
            None,
        );
    };
    paint(600, 390);
    paint(150, 98);
    let made = LAYERS_MADE.with(|n| n.get());
    paint(600, 390);
    paint(150, 98);
    assert_eq!(
        LAYERS_MADE.with(|n| n.get()) - made,
        0,
        "both canvases' marks laid again from what was kept"
    );
}

#[test]
fn a_pointer_is_its_painters_and_the_plain_dot_where_the_painter_declines() {
    let v = viewport_for_rect(0.0, 0.0, 600.0);
    let history = History::default();
    let pointer = |kind| LivePointer {
        kind,
        history: &history,
        at_secs: 0.0,
        x: 300.0,
        y: 200.0,
        color: "",
        marks: false,
        articulated: &[],
        clearance: None,
        size: 1.0,
        picture: None,
        over: None,
    };
    let pointers = [pointer("claimed"), pointer("declined")];
    let mut asked = Vec::new();
    let mut ctx = Canvas2d::new(600, 390);
    draw_live(
        &mut ctx,
        &v,
        &LiveLayer::default(),
        &pointers[..1],
        Some(&mut |_: &mut Canvas2d, i: usize, frame: &PointerFrame| {
            asked.push((i, frame.kind.to_string(), frame.at));
            true
        }),
        None,
        MosaicSource::Neutral,
        None,
    );
    assert!(
        ctx.pixels_premul().iter().all(|&b| b == 0),
        "a claimed pointer is left to its painter"
    );
    let at = crate::render::viewport::to_screen(&v, 300.0, 200.0);
    assert_eq!(asked, vec![(0, "claimed".to_string(), at)]);
    draw_live(
        &mut ctx,
        &v,
        &LiveLayer::default(),
        &pointers[1..],
        Some(&mut |_: &mut Canvas2d, _: usize, _: &PointerFrame| false),
        None,
        MosaicSource::Neutral,
        None,
    );
    let painted = ctx.pixels_premul();
    let (x, y) = (at.0.round() as usize, at.1.round() as usize);
    assert!(
        painted[(y * 600 + x) * 4 + 3] != 0,
        "a declined one is the dot"
    );
}

#[test]
fn a_pointer_with_a_picture_is_the_picture_at_its_hotspot_and_size_with_no_dot() {
    let v = viewport_for_rect(0.0, 0.0, 600.0);
    let history = History::default();
    let arrow = PointerPicture {
        src: "arrow".into(),
        width: 10.0,
        height: 20.0,
        hotspot: [0.0, 0.0],
    };
    let pointer = LivePointer {
        kind: "os",
        history: &history,
        at_secs: 0.0,
        x: 300.0,
        y: 200.0,
        color: "",
        marks: false,
        articulated: &[],
        clearance: None,
        size: 2.0,
        picture: Some(&arrow),
        over: Some((100.0, 50.0, 200.0, 100.0)),
    };
    let red = drawz_canvas::canvas2d::image_from_rgba(2, 2, &[255, 0, 0, 255].repeat(4), false)
        .expect("a picture");
    let mut asked = Vec::new();
    let mut ctx = Canvas2d::new(600, 390);
    draw_live(
        &mut ctx,
        &v,
        &LiveLayer::default(),
        &[pointer],
        Some(&mut |_: &mut Canvas2d, _: usize, frame: &PointerFrame| {
            asked.push((frame.size, frame.picture.cloned(), frame.over));
            false
        }),
        Some(&mut |g: &Geometry| (g.src.as_deref() == Some("arrow")).then(|| red.clone())),
        MosaicSource::Neutral,
        None,
    );
    let to = |x, y| crate::render::viewport::to_screen(&v, x, y);
    let (left, top) = to(100.0, 50.0);
    let (right, bottom) = to(300.0, 150.0);
    assert_eq!(
        asked,
        vec![(2.0, Some(arrow), (left, top, right - left, bottom - top))],
        "the painter is told the size, the picture and what it is over, on the canvas"
    );
    let at = to(300.0, 200.0);
    let px = ctx.pixels_premul();
    let alpha = |x: f64, y: f64| px[(y.round() as usize * 600 + x.round() as usize) * 4 + 3];
    assert!(
        alpha(at.0 + 10.0, at.1 + 30.0) != 0,
        "the picture, twice its size from the hotspot"
    );
    assert_eq!(alpha(at.0 + 25.0, at.1 + 30.0), 0, "and no wider");
    assert_eq!(alpha(at.0 - 3.0, at.1 - 3.0), 0, "no dot over it");
}

#[test]
fn a_mosaic_over_a_ruled_ground_shows_its_colour_and_none_of_its_guides() {
    let mosaic: Shape = serde_json::from_value(serde_json::json!({
        "id": "m", "type": "mosaic", "transform": [1, 0, 0, 1, 300, 300], "geometry": { "w": 200, "h": 200 },
        "style": { "color": "#C8102E", "size": 4, "mosaic": { "effect": "mosaic", "strength": 4 } },
        "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a mosaic");
    let ground = Ground {
        color: Some("#ffffff".into()),
        pattern: "grid".into(),
        spacing: 20.0,
        sheet: None,
    };
    let paint = |guides: bool| {
        let mut ctx = Canvas2d::new(600, 600);
        draw_scene(
            &mut ctx,
            &viewport_for_rect(0.0, 0.0, 1000.0),
            std::slice::from_ref(&mosaic),
            None,
            MosaicSource::Neutral,
            None,
            None,
            Some(GroundPaint {
                ground: &ground,
                guides,
                custom: None,
            }),
        );
        ctx.pixels_premul()
    };
    let px = paint(true);
    let white = |x: usize, y: usize| at(&px, 600, x, y).iter().all(|&c| c == 255);
    assert!(
        (0..600).any(|x| !white(x, 100)),
        "the grid is ruled where nothing covers it"
    );
    assert!(
        (320..380).all(|x| (320..380).all(|y| white(x, y))),
        "the mosaic is the ground's colour, with no line of the grid in it"
    );
    let bare = paint(false);
    assert!(
        bare.iter().all(|&c| c == 255),
        "without guides, the picture is the colour alone"
    );
}

/// A thin stroke with a mosaic over the right half of it, on a white ground, through `v`.
fn stroke_under_a_mosaic(v: &Viewport) -> Vec<u8> {
    let shapes: Vec<Shape> = serde_json::from_value(serde_json::json!([
        {
            "id": "s", "type": "stroke", "transform": [1, 0, 0, 1, 0, 0],
            "geometry": { "points": { "xy": (0..=30).flat_map(|i| [100 + i * 12, 300 + (i % 2) * 6]).collect::<Vec<_>>() } },
            "style": { "color": "#C8102E", "size": 4 },
            "z": "a0", "parentId": null,
            "transformInheritance": { "translate": true, "rotate": true, "scale": true },
            "deleted": false
        },
        {
            "id": "m", "type": "mosaic", "transform": [1, 0, 0, 1, 250, 220], "geometry": { "w": 250, "h": 170 },
            "style": { "color": "#C8102E", "size": 4, "mosaic": { "effect": "mosaic", "strength": 4 } },
            "z": "a1", "parentId": null,
            "transformInheritance": { "translate": true, "rotate": true, "scale": true },
            "deleted": false
        }
    ]))
    .expect("a stroke and a mosaic");
    let ground = Ground {
        color: Some("#ffffff".into()),
        pattern: "none".into(),
        spacing: 20.0,
        sheet: None,
    };
    let mut ctx = Canvas2d::new(600, 600);
    draw_scene(
        &mut ctx,
        v,
        &shapes,
        None,
        MosaicSource::Neutral,
        None,
        None,
        Some(GroundPaint {
            ground: &ground,
            guides: true,
            custom: None,
        }),
    );
    ctx.pixels_premul()
}

#[test]
fn a_mosaic_over_a_stroke_is_blocks_of_the_stroke() {
    // Every block the stroke runs through, in the middle row of blocks: much thinner than a
    // block, the stroke is a sliver of what each averages, never nothing.
    let px = stroke_under_a_mosaic(&[1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    for x in (258..450).step_by(12) {
        let green = (288..320).map(|y| at(&px, 600, x, y)[1]).min();
        assert!(
            green.is_some_and(|g| (200..240).contains(&g)),
            "the block at {x} is tinted by the stroke under it, not the ground: {green:?}"
        );
    }
}

#[test]
fn a_mosaic_panned_is_the_same_blocks_moved() {
    // A page and an export start the drawing at different points of their canvases: the
    // blocks are the drawing's, so they are the same blocks wherever it starts.
    let still = stroke_under_a_mosaic(&[1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    let (dx, dy) = (37, 53);
    let moved = stroke_under_a_mosaic(&[1.0, 0.0, 0.0, 1.0, dx as f64, dy as f64]);
    for y in (220..390).step_by(5) {
        for x in (250..500).step_by(5) {
            assert_eq!(
                at(&still, 600, x, y),
                at(&moved, 600, x + dx, y + dy),
                "the mosaic at {x},{y}"
            );
        }
    }
}

/// Whether anything is painted at `at`, page units, of `shape` shown at `zoom` pixels a unit.
fn inked(shape: &Shape, zoom: f64, at: (f64, f64)) -> bool {
    let (w, h) = ((200.0 * zoom) as i32, (100.0 * zoom) as i32);
    let mut ctx = Canvas2d::new(w, h);
    let v = [zoom, 0.0, 0.0, zoom, 0.0, 0.0];
    let shapes = std::slice::from_ref(shape);
    draw_scene(
        &mut ctx,
        &v,
        shapes,
        None,
        MosaicSource::Neutral,
        None,
        None,
        None,
    );
    let px = ctx.pixels();
    let (x, y) = ((at.0 * zoom) as usize, (at.1 * zoom) as usize);
    px[(y * w as usize + x) * 4 + 3] > 0
}

#[test]
fn a_marker_is_the_same_size_on_the_page_at_every_zoom() {
    let arrow: Shape = serde_json::from_value(serde_json::json!({
        "id": "a", "type": "arrow", "transform": [1, 0, 0, 1, 0, 0],
        "geometry": { "a": { "x": 20, "y": 50 }, "b": { "x": 180, "y": 50 } },
        "style": { "color": "#C8102E", "size": 1,
            "markers": { "a": "none", "b": "triangle", "mid": "none" } },
        "z": "a0", "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a shape");
    let half = MARKER_MIN * 0.42;
    let base = 180.0 - MARKER_MIN * 0.9;
    for zoom in [0.5, 1.0, 2.0, 8.0] {
        assert!(
            inked(&arrow, zoom, (base + 2.0, 50.0 + half - 2.5)),
            "the head reaches as far across at {zoom}x"
        );
        assert!(
            !inked(&arrow, zoom, (base - 3.0, 50.0 + half)),
            "and no further back"
        );
    }
}

/// A backdrop of one colour.
struct Plain(&'static str);

impl crate::render::mosaic::Backdrop for Plain {
    fn paint(&mut self, ctx: &mut Canvas2d) -> bool {
        ctx.set_fill_color(self.0);
        ctx.fill_rect(0.0, 0.0, 100.0, 100.0);
        true
    }
}

fn boxed(kind: &str, at: [f64; 4], z: &str, style: serde_json::Value) -> Shape {
    serde_json::from_value(serde_json::json!({
        "id": z, "type": kind, "transform": [1, 0, 0, 1, at[0], at[1]],
        "geometry": { "w": at[2], "h": at[3] }, "style": style,
        "z": z, "parentId": null,
        "transformInheritance": { "translate": true, "rotate": true, "scale": true },
        "deleted": false
    }))
    .expect("a shape")
}

/// A yellow highlight across the middle of a page 100 units square, over a black box on the
/// left of it, and the RGBA of what is painted `at` two places: over the box, and beside it.
fn highlighted(
    blend: Option<&str>,
    first: Shape,
    source: MosaicSource,
    paper: Option<&str>,
) -> [Vec<u8>; 2] {
    let mut style = serde_json::json!({ "color": "#FFD400", "size": 4 });
    if let Some(blend) = blend {
        style["blend"] = blend.into();
    }
    let shapes = [
        first,
        boxed("highlight", [0.0, 30.0, 100.0, 40.0], "b", style),
    ];
    let ground = Ground {
        color: paper.map(String::from),
        pattern: "none".into(),
        spacing: 20.0,
        sheet: None,
    };
    let mut ctx = Canvas2d::new(100, 100);
    let v = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let paint = GroundPaint {
        ground: &ground,
        guides: false,
        custom: None,
    };
    draw_scene(&mut ctx, &v, &shapes, None, source, None, None, Some(paint));
    let px = ctx.pixels();
    // Rows are BGRA.
    [25, 75].map(|x| {
        let p = &px[(50 * 100 + x) * 4..][..4];
        vec![p[2], p[1], p[0], p[3]]
    })
}

fn black_box() -> Shape {
    let style = serde_json::json!({ "color": "#000000", "fill": "#000000", "size": 1 });
    boxed("rect", [5.0, 5.0, 40.0, 90.0], "a", style)
}

#[test]
fn a_multiplied_highlight_leaves_what_is_under_it_as_dark_as_it_was() {
    let yellow = vec![255, 212, 0, 255];
    let black = vec![0, 0, 0, 255];
    let over = highlighted(None, black_box(), MosaicSource::Neutral, Some("#ffffff"));
    assert_eq!(
        over,
        [yellow.clone(), yellow.clone()],
        "laid over by default"
    );
    for paper in [Some("#ffffff"), None] {
        let [on, beside] = highlighted(Some("multiply"), black_box(), MosaicSource::Neutral, paper);
        assert_eq!((on, beside), (black.clone(), yellow.clone()), "{paper:?}");
    }
    let cyan = Some("#00ffff");
    let [on, beside] = highlighted(Some("multiply"), black_box(), MosaicSource::Neutral, cyan);
    assert_eq!(
        (on, beside),
        (black.clone(), vec![0, 212, 0, 255]),
        "a ground too"
    );
    let mut picture = Plain("#00ffff");
    let source = MosaicSource::Backdrop(&mut picture);
    let [on, beside] = highlighted(Some("multiply"), black_box(), source, None);
    assert_eq!(
        (on, beside),
        (black, vec![0, 212, 0, 255]),
        "and the page's picture"
    );
}

#[test]
fn a_multiplied_highlight_over_a_mosaic_left_to_its_owner_shows_none_of_the_picture() {
    let style = serde_json::json!({ "color": "#000000", "size": 4 });
    let mosaic = boxed("mosaic", [5.0, 5.0, 40.0, 90.0], "a", style);
    let mut picture = Plain("#00ffff");
    let source = MosaicSource::PunchOver(&mut picture);
    let [on, _] = highlighted(Some("multiply"), mosaic, source, None);
    assert_eq!(on, [255, 212, 0, 255], "the ink alone");
}
