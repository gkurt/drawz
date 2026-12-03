//! The canvas against Skia: how it grows, fonts falling through, transforms, paths and ink
//! bounds.

use super::*;

#[test]
fn a_canvas_grows_with_headroom_and_is_never_traded_for_a_smaller_one() {
    let max = (1000, 500);
    let c = grow_for(None, 100, 80, max);
    assert_eq!(c.size(), (150, 120));
    // Already big enough: the same raster, whatever the tile asks for.
    let c = grow_for(Some(c), 40, 30, max);
    assert_eq!(c.size(), (150, 120));
    // Short on one axis: half again past what is asked for, so the next few fit too.
    let c = grow_for(Some(c), 200, 80, max);
    assert_eq!(c.size(), (300, 180));
    // Never past the largest tile there could be, and never below what was asked.
    let c = grow_for(Some(c), 800, 400, max);
    assert_eq!(c.size(), (1000, 500));
}

/// Round shapes, some cut by the strips' seams, a blurred shadow, a ramp: what a framing's
/// back pass is made of.
fn scene(c: &mut Canvas2d) {
    c.set_fill_color("#204060");
    c.fill_rect(0.0, 0.0, 300.0, 400.0);
    c.create_gradient(1, 0, vec![0.0, 0.0, 300.0, 400.0]);
    c.add_color_stop(1, 0.0, "#ff000080");
    c.add_color_stop(1, 1.0, "#0000ff");
    c.set_fill_gradient(1);
    c.begin_path();
    c.round_rect(20.5, 30.5, 250.0, 330.0, 40.0);
    c.fill(None);
    c.save();
    c.begin_path();
    c.round_rect(60.0, 70.0, 180.0, 250.0, 30.0);
    c.clip(None);
    c.set_shadow_color("#000000aa");
    c.set_shadow_blur(24.0);
    c.set_shadow_offset_y(8.0);
    c.set_fill_color("#ffffff");
    c.begin_path();
    c.round_rect(90.0, 100.0, 120.0, 190.0, 20.0);
    c.fill(None);
    c.restore();
    // Corners across the strips' seams, at 128 and 256.
    c.set_fill_color("#ffcc00");
    c.begin_path();
    c.round_rect(30.3, 110.7, 60.0, 160.0, 28.0);
    c.fill(None);
}

/// A canvas whose raster reaches round its drawing space keeps what is drawn there, drawn
/// directly, played whole and played in strips alike; it lays out against its own size.
#[test]
fn a_canvas_over_a_room_keeps_what_is_drawn_round_it() {
    let paint = |c: &mut Canvas2d| {
        let (w, h) = c.size();
        assert_eq!((w, h), (100, 200));
        let (x, y, ew, eh) = c.extent();
        c.clear_rect(x, y, ew, eh);
        // From 10 left of the space to 10 into it, and the space's bottom-right corner.
        c.set_fill_color("#ff0000");
        c.fill_rect(-10.0, 50.0, 20.0, 20.0);
        c.set_transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        c.fill_rect(f64::from(w) - 1.0, f64::from(h) - 1.0, 1.0, 1.0);
    };
    let over = (-30, -20, 160, 260);
    let red = |c: &mut Canvas2d, x: i32, y: i32| {
        let (w, _) = c.raster_size();
        let mut out = vec![0u8; (w * c.raster_size().1 * 4) as usize];
        assert!(c.read_premul_rgba(&mut out));
        let i = (((y - over.1) * w + (x - over.0)) * 4) as usize;
        out[i..i + 4].to_vec()
    };
    for bands in [0, 1, 5] {
        let mut c = Canvas2d::rgba_over((100, 200), over);
        assert_eq!(c.raster_size(), (160, 260));
        if bands > 0 {
            c.record();
        }
        paint(&mut c);
        if bands > 0 {
            c.play(bands);
        }
        assert_eq!(
            red(&mut c, -5, 60),
            [255, 0, 0, 255],
            "past the left, {bands}"
        );
        assert_eq!(red(&mut c, 5, 60), [255, 0, 0, 255], "inside, {bands}");
        assert_eq!(
            red(&mut c, 99, 199),
            [255, 0, 0, 255],
            "the corner, {bands}"
        );
        assert_eq!(red(&mut c, -15, 60), [0, 0, 0, 0], "past the mark, {bands}");
    }
}

#[test]
fn a_picture_played_in_strips_is_the_picture_drawn_directly() {
    let mut direct = Canvas2d::new(300, 400);
    direct.set_fill_color("#00ff0040");
    direct.fill_rect(0.0, 0.0, 300.0, 400.0);
    let mut banded = Canvas2d::new(300, 400);
    banded.set_fill_color("#00ff0040");
    banded.fill_rect(0.0, 0.0, 300.0, 400.0);
    scene(&mut direct);
    banded.record();
    scene(&mut banded);
    banded.play(5);
    let (a, b) = (direct.pixels_premul(), banded.pixels_premul());
    let apart: Vec<u8> = a.iter().zip(&b).map(|(x, y)| x.abs_diff(*y)).collect();
    // Skia antialiases a shape a raster cuts a few levels differently, so an edge a strip
    // cuts is a few levels apart; at a seam with no overlap it is tens apart.
    let (worst, many) = (apart.iter().max(), apart.iter().filter(|d| **d > 2).count());
    assert!(
        worst <= Some(&12) && many <= 8,
        "{many} apart, by up to {worst:?}"
    );
    assert_ne!(a, Canvas2d::new(300, 400).pixels_premul());
}

#[test]
fn a_family_list_falls_through_to_the_first_face_there_is() {
    let face = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../draw/fonts/PatrickHand-Regular.woff2"
    ))
    .expect("the bundled face");
    assert!(register_font(&face, "Patrick Hand"));
    let mut c = Canvas2d::new(4, 4);
    c.set_font("24px \"No Such Face\", \"Patrick Hand\", cursive");
    let listed = c.measure_text("drawzee");
    c.set_font("24px \"Patrick Hand\"");
    assert_eq!(listed, c.measure_text("drawzee"));
    c.set_font("24px sans-serif");
    assert_ne!(
        listed,
        c.measure_text("drawzee"),
        "the default face is another face"
    );
}

#[test]
fn the_system_ui_names_are_the_platform_ui_face() {
    let mut c = Canvas2d::new(4, 4);
    c.set_font("24px Helvetica");
    let next = c.measure_text("drawzee");
    c.set_font("24px \".AppleSystemUIFont\"");
    let ui = c.measure_text("drawzee");
    for name in [
        "system-ui",
        "-apple-system",
        "BlinkMacSystemFont",
        "ui-sans-serif",
    ] {
        c.set_font(&format!("24px {name}, Helvetica"));
        let want = if cfg!(target_os = "macos") { ui } else { next };
        assert_eq!(c.measure_text("drawzee"), want, "{name}");
    }
    if cfg!(target_os = "macos") {
        assert_ne!(ui, next, "SF is not Helvetica");
    }
}

#[test]
#[cfg(target_os = "macos")]
fn a_character_the_ui_face_lacks_comes_from_a_face_that_has_it() {
    let mut c = Canvas2d::new(4, 4);
    c.set_font("600 24px system-ui");
    let shaped = c.shape("↩");
    let glyphs: Vec<_> = shaped.runs.iter().flat_map(|r| &r.glyphs).collect();
    assert_eq!(glyphs.len(), 1);
    assert_ne!(*glyphs[0], 0, "SF has no ↩ and its .notdef is not one");
}

#[test]
fn ink_bounds_are_the_outline_not_whole_pixels() {
    let mut c = Canvas2d::new(4, 4);
    c.set_font("100px sans-serif");
    let m = c.measure_text_metrics("x");
    // An x sits on the baseline and rises about half an em, not to a pixel boundary.
    assert!(m.actual_descent.abs() < 1.0, "{m:?}");
    assert!(m.actual_ascent > 40.0 && m.actual_ascent < 60.0, "{m:?}");
    assert!(m.font_ascent > m.actual_ascent);
}

#[test]
fn a_transform_set_is_the_transform_read_back() {
    let mut c = Canvas2d::new(4, 4);
    c.set_transform([2.0, 0.0, 0.0, 2.0, 5.0, 7.0]);
    c.transform([1.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
    assert_eq!(c.get_transform(), [2.0, 0.0, 0.0, 2.0, 7.0, 9.0]);
}

#[test]
fn a_full_ellipse_fills_its_box_and_no_more() {
    let mut c = Canvas2d::new(40, 20);
    c.set_fill_rgba(0.0, 0.0, 0.0, 1.0);
    c.begin_path();
    c.ellipse(20.0, 10.0, 20.0, 10.0, 0.0, 0.0, std::f64::consts::TAU);
    c.fill(None);
    let px = c.pixels_premul();
    let alpha = |x: usize, y: usize| px[(y * 40 + x) * 4 + 3];
    assert_eq!(alpha(20, 10), 255);
    assert!(alpha(1, 10) > 200, "the left end reaches the box's edge");
    assert_eq!(alpha(0, 0), 0, "the corner is outside");
}

#[test]
fn a_rectangle_reads_back_its_own_pixels_and_nothing_else() {
    let mut c = Canvas2d::new(20, 20);
    c.set_fill_rgba(255.0, 0.0, 0.0, 1.0);
    c.fill_rect(0.0, 0.0, 10.0, 10.0);
    let px = c.pixels_premul_rect(0, 0, 10, 10);
    assert_eq!(px.len(), 10 * 10 * 4);
    assert!(px.chunks(4).all(|p| p[3] == 255), "all of it was filled");
    // The rest of the canvas is untouched, and is not in the rectangle that was read.
    let rest = c.pixels_premul_rect(10, 10, 10, 10);
    assert!(rest.iter().all(|&b| b == 0), "nothing was drawn there");
    // Off the canvas reads nothing rather than out of bounds.
    assert!(c.pixels_premul_rect(15, 15, 10, 10).is_empty());
    assert!(c.pixels_premul_rect(-1, 0, 4, 4).is_empty());
}

/// A canvas big enough to be read back in bands reads what one read of the surface does,
/// in both byte orders and both alphas, translucent and blurred edges included.
#[test]
fn a_canvas_read_in_bands_reads_what_one_read_does() {
    for order in [
        skia_safe::ColorType::BGRA8888,
        skia_safe::ColorType::RGBA8888,
    ] {
        let (w, h) = (1100, 1003);
        assert!((w * h) as usize >= BANDED_READ);
        let mut c = Canvas2d::in_order(w, h, order);
        c.set_fill_color("#00ff0040");
        c.fill_rect(0.0, 0.0, f64::from(w), f64::from(h));
        for k in 0..4 {
            c.save();
            c.translate(f64::from(k * 250), f64::from(k * 230));
            scene(&mut c);
            c.restore();
        }
        for (alpha, read) in [
            (skia_safe::AlphaType::Unpremul, c.pixels_rgba()),
            (skia_safe::AlphaType::Premul, {
                let mut out = vec![0u8; (w * h * 4) as usize];
                assert!(c.read_premul_rgba(&mut out));
                out
            }),
        ] {
            let info =
                skia_safe::ImageInfo::new((w, h), skia_safe::ColorType::RGBA8888, alpha, None);
            let mut once = vec![0u8; (w * h * 4) as usize];
            assert!(c
                .surface
                .read_pixels(&info, &mut once, w as usize * 4, (0, 0)));
            assert!(
                read == once,
                "{order:?} {alpha:?}: the bands read other pixels"
            );
        }
    }
}
