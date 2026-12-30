use super::*;

fn count(haystack: &str, needle: &str) -> usize {
    haystack.matches(needle).count()
}

#[test]
fn a_fill_is_written_where_the_transform_put_its_points() {
    let mut svg = Svg::new(100.0, 100.0);
    svg.translate(10.0, 20.0);
    svg.scale(2.0, 2.0);
    svg.fill_rect(1.0, 1.0, 5.0, 5.0);
    let out = svg.finish();
    assert!(out.contains(r#"d="M12 22L22 22L22 32L12 32Z""#), "{out}");
}

#[test]
fn a_stroke_keeps_the_pen_of_the_transform_it_is_stroked_under() {
    let mut svg = Svg::new(100.0, 100.0);
    svg.scale(3.0, 1.0);
    svg.begin_path();
    svg.move_to(0.0, 0.0);
    svg.line_to(10.0, 0.0);
    svg.set_line_width(2.0);
    svg.stroke();
    let out = svg.finish();
    // Written back in the space it is stroked in, so the pen is stretched as a canvas's is.
    assert!(out.contains(r#"transform="matrix(3 0 0 1 0 0)""#), "{out}");
    assert!(out.contains(r#"d="M0 0L10 0""#), "{out}");
    assert!(out.contains(r#"stroke-width="2""#), "{out}");
}

#[test]
fn every_clip_group_is_closed_whatever_is_left_saved() {
    let mut svg = Svg::new(10.0, 10.0);
    svg.save();
    svg.rect(0.0, 0.0, 5.0, 5.0);
    svg.clip(None);
    svg.save();
    svg.rect(1.0, 1.0, 2.0, 2.0);
    svg.clip(None);
    svg.restore();
    svg.fill_rect(0.0, 0.0, 1.0, 1.0);
    svg.save();
    svg.clip(None);
    let out = svg.finish();
    assert_eq!(count(&out, "<g clip-path"), 3);
    assert_eq!(count(&out, "</g>"), 3);
}

#[test]
fn a_colour_with_alpha_is_an_opaque_colour_and_an_opacity() {
    assert_eq!(color_of("#ff000080", 1.0).0, "#ff0000");
    assert!((color_of("#ff000080", 1.0).1 - 128.0 / 255.0).abs() < 1e-9);
    assert_eq!(color_of("#f00", 0.5), ("#ff0000".into(), 0.5));
    assert_eq!(
        color_of("rgba(1, 2, 3, 0.25)", 1.0),
        ("rgb(1,2,3)".into(), 0.25)
    );
    assert_eq!(color_of("transparent", 1.0).0, "none");
}

#[test]
fn an_arc_ends_where_a_canvas_arc_ends() {
    let mut svg = Svg::new(10.0, 10.0);
    svg.begin_path();
    svg.arc(0.0, 0.0, 5.0, 0.0, std::f64::consts::FRAC_PI_2);
    let Some(Seg::Cubic(.., x, y)) = svg.path.segs.last().copied() else {
        panic!("an arc is cubic pieces");
    };
    assert!((x - 0.0).abs() < 1e-9 && (y - 5.0).abs() < 1e-9);
}

#[test]
fn text_is_set_in_the_font_it_was_given() {
    let mut svg = Svg::new(10.0, 10.0);
    svg.set_font("bold 12px \"Patrick Hand\", cursive");
    svg.set_fill_color("#123456");
    svg.fill_text("a < b", 1.0, 2.0);
    let out = svg.finish();
    assert!(out.contains(r#"font-size="12""#), "{out}");
    assert!(out.contains(r#"font-weight="bold""#), "{out}");
    assert!(
        out.contains(r#"font-family="&quot;Patrick Hand&quot;, cursive""#),
        "{out}"
    );
    assert!(out.contains(">a &lt; b</text>"), "{out}");
}

#[test]
fn a_picture_with_no_source_is_written_as_its_pixels() {
    let mut layer = Canvas2d::new(2, 2);
    layer.set_fill_color("#ff0000");
    layer.fill_rect(0.0, 0.0, 2.0, 2.0);
    let image = layer.snapshot();
    let mut svg = Svg::new(10.0, 10.0);
    svg.draw_image(&image, 0.0, 0.0, 2.0, 2.0, 0.0, 0.0, 4.0, 4.0);
    let named = Canvas2d::new(2, 2).snapshot();
    svg.name_image(&named, "https://example.com/a.png");
    svg.draw_image(&named, 0.0, 0.0, 2.0, 2.0, 0.0, 0.0, 4.0, 4.0);
    let out = svg.finish();
    assert!(
        out.contains(r#"xlink:href="data:image/png;base64,"#),
        "{out}"
    );
    assert!(
        out.contains(r#"xlink:href="https://example.com/a.png""#),
        "{out}"
    );
}
