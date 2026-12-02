//! A ruler's geometry on its own: the frame, the sized markings, the scale, where the numbers
//! go and the unit tag, as `src/render/ruler.test.ts` holds them. The parity
//! fixture holds the numbers to the TypeScript twin's (`render/parity.rs`).

use std::f64::consts::PI;

use super::*;
use crate::model::matrix::from_trs;
use crate::model::shapes::{ruler_unit, Geometry, ShapeType, Style, Transform};

fn ruler(transform: Transform, w: f64, h: f64) -> Shape {
    Shape {
        id: "r".into(),
        kind: ShapeType::Ruler,
        transform,
        geometry: Geometry {
            w,
            h,
            ..Geometry::default()
        },
        style: Style {
            color: "#000".into(),
            size: 2.0,
            ..Style::default()
        },
        z: "a0".into(),
    }
}

fn frame(depth: f64, len: f64) -> RulerFrame {
    ruler_frame(&ruler(
        from_trs(0.0, 0.0, 1.0, depth / RULER_DEPTH, 0.0),
        len,
        RULER_DEPTH,
    ))
    .expect("a ruler with length and depth")
}

const SLACK: f64 = 1e-9;

#[test]
fn reads_the_measuring_edge_off_the_transformed_box() {
    let f = ruler_frame(&ruler(
        from_trs(10.0, 20.0, 3.0, 1.0, 0.0),
        200.0,
        RULER_DEPTH,
    ))
    .unwrap();
    assert_eq!((f.at.x, f.at.y), (10.0, 20.0));
    assert_eq!(f.len, 600.0);
    assert_eq!(f.depth, RULER_DEPTH);
    assert_eq!(f.angle, 0.0);
    assert_eq!(f.side, 1.0);
}

#[test]
fn carries_the_heading_of_a_turned_ruler() {
    let f = ruler_frame(&ruler(
        from_trs(0.0, 0.0, 1.0, 1.0, PI / 2.0),
        200.0,
        RULER_DEPTH,
    ))
    .unwrap();
    assert!((f.angle - PI / 2.0).abs() < SLACK);
    assert!((f.len - 200.0).abs() < SLACK);
    assert_eq!(f.side, 1.0);
}

#[test]
fn says_which_side_the_body_is_on_when_mirrored() {
    let f = ruler_frame(&ruler(
        from_trs(0.0, 0.0, 1.0, -1.0, 0.0),
        200.0,
        RULER_DEPTH,
    ))
    .unwrap();
    assert_eq!(f.side, -1.0);
}

#[test]
fn has_no_frame_with_nothing_to_measure() {
    let flat = from_trs(0.0, 0.0, 1.0, 1.0, 0.0);
    assert!(ruler_frame(&ruler(flat, 0.0, RULER_DEPTH)).is_none());
    assert!(ruler_frame(&ruler(flat, 200.0, 0.0)).is_none());
}

#[test]
fn turns_the_numbers_on_a_leftward_edge_only() {
    let turned = |r: f64| {
        let f = ruler_frame(&ruler(from_trs(0.0, 0.0, 1.0, 1.0, r), 200.0, RULER_DEPTH)).unwrap();
        ruler_flipped(&f)
    };
    assert!(!turned(0.0));
    assert!(!turned(PI / 3.0));
    assert!(turned(PI));
    assert!(turned(-2.5));
}

#[test]
fn writes_the_unit_in_the_numbers_lane_at_the_zero_end() {
    let f = frame(RULER_DEPTH, 200.0);
    let m = ruler_metrics(f.depth);
    let tag = ruler_unit_tag(&f, &m).unwrap();
    assert!(
        tag.x > 0.0 && tag.x < m.label_size,
        "beside the zero, clear of its tick"
    );
    assert!(
        tag.y < m.label_at && tag.y + tag.h > m.label_at,
        "in the numbers' own lane"
    );
    assert_eq!(tag.h, m.label_size, "as tall as the writing and no taller");
}

#[test]
fn has_nothing_to_name_on_a_ruler_too_thin_to_number() {
    let f = frame(8.0, 200.0);
    let m = ruler_metrics(f.depth);
    assert!(!m.labels);
    assert!(ruler_unit_tag(&f, &m).is_none());
}

#[test]
fn keeps_the_tag_on_a_ruler_shorter_than_itself() {
    let f = frame(RULER_DEPTH, 12.0);
    let tag = ruler_unit_tag(&f, &ruler_metrics(f.depth)).unwrap();
    assert_eq!(tag.w, 12.0);
    assert_eq!(tag.x, 0.0);
}

#[test]
fn keeps_the_tag_inside_the_body_at_every_thickness() {
    for depth in [44.0, 30.0, 22.0, 17.0] {
        let f = frame(depth, 200.0);
        let tag = ruler_unit_tag(&f, &ruler_metrics(f.depth)).expect("numbered, so named");
        assert!(
            tag.y >= -SLACK,
            "{depth}: the writing starts inside the body"
        );
        assert!(
            tag.y + tag.h <= f.depth + SLACK,
            "{depth}: and ends inside it"
        );
    }
}

#[test]
fn presses_on_more_ground_than_it_writes_on_all_of_it_the_rulers_own() {
    let f = frame(RULER_DEPTH, 400.0);
    let tag = ruler_unit_tag(&f, &ruler_metrics(f.depth)).unwrap();
    let span = |v: [f64; 4]| {
        let lo = v.iter().copied().fold(f64::INFINITY, f64::min);
        let hi = v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        (lo, hi)
    };
    let (x0, x1) = span(tag.corners.map(|c| c.x));
    let (y0, y1) = span(tag.corners.map(|c| c.y));
    assert!(x1 - x0 >= 28.0 - SLACK && y1 - y0 >= 28.0 - SLACK);
    assert!(x1 - x0 > tag.w && y1 - y0 > tag.h);
    assert!(x0 >= -SLACK && x1 <= f.len + SLACK, "along the ruler");
    assert!(y0 >= -SLACK && y1 <= f.depth + SLACK, "and inside it");
}

#[test]
fn follows_the_rulers_turn_so_what_is_pressed_is_where_the_unit_is_written() {
    let shape = ruler(from_trs(0.0, 0.0, 1.0, 1.0, PI / 2.0), 200.0, RULER_DEPTH);
    let f = ruler_frame(&shape).unwrap();
    let tag = ruler_unit_tag(&f, &ruler_metrics(f.depth)).unwrap();
    for c in tag.corners {
        assert!(c.x <= SLACK && c.y >= -SLACK);
    }
}

#[test]
fn rounds_up_to_the_next_1_2_or_5_times_a_power_of_ten() {
    assert_eq!(nice_step(1.0), 1.0);
    assert_eq!(nice_step(1.2), 2.0);
    assert_eq!(nice_step(3.0), 5.0);
    assert_eq!(nice_step(6.0), 10.0);
    assert_eq!(nice_step(77.0), 100.0);
    assert_eq!(nice_step(0.03), 0.05);
    assert_eq!(nice_step(0.0), 1.0);
    assert_eq!(nice_step(f64::NAN), 1.0);
}

#[test]
fn turns_a_sources_pixels_into_logical_units_and_its_points_into_more() {
    let retina = Some(SourcePixels {
        per_unit: 2.0,
        scale: 2.0,
    });
    assert_eq!(logical_per(RulerUnit::Px, retina), Some(0.5));
    assert_eq!(logical_per(RulerUnit::Pt, retina), Some(1.0));
    assert_eq!(logical_per(RulerUnit::Pct, None), Some(10.0));
    let odd = Some(SourcePixels {
        per_unit: 7.0,
        scale: 3.0,
    });
    assert_eq!(logical_per(RulerUnit::Pct, odd), Some(10.0));
    assert_eq!(logical_per(RulerUnit::Px, None), None);
    assert_eq!(logical_per(RulerUnit::Pt, None), None);
    let none = Some(SourcePixels {
        per_unit: 0.0,
        scale: 1.0,
    });
    assert_eq!(logical_per(RulerUnit::Px, none), None);
}

#[test]
fn offers_only_the_units_the_surface_can_tell_apart() {
    use RulerUnit::*;
    assert_eq!(offered_units(None), [Pct]);
    let plain = SourcePixels {
        per_unit: 1.0,
        scale: 1.0,
    };
    assert_eq!(offered_units(Some(plain)), [Px, Pct]);
    let retina = SourcePixels {
        per_unit: 2.0,
        scale: 2.0,
    };
    assert_eq!(offered_units(Some(retina)), [Px, Pt, Pct]);
}

#[test]
fn reads_a_stored_unit_and_opens_in_pixels_without_one() {
    let unit = |u: Option<&str>| {
        ruler_unit(&Geometry {
            unit: u.map(Into::into),
            ..Geometry::default()
        })
    };
    assert_eq!(unit(None), RulerUnit::Px);
    assert_eq!(unit(Some("pt")), RulerUnit::Pt);
    assert_eq!(unit(Some("pct")), RulerUnit::Pct);
    assert_eq!(unit(Some("cm")), RulerUnit::Px);
}

#[test]
fn reads_pixels_through_the_surfaces_answer() {
    let per =
        |unit, per_unit, scale| logical_per(unit, Some(SourcePixels { per_unit, scale })).unwrap();
    assert_eq!(
        ruler_scale(500.0, RulerUnit::Px, per(RulerUnit::Px, 1.0, 1.0)).total,
        500.0
    );
    assert_eq!(
        ruler_scale(500.0, RulerUnit::Px, per(RulerUnit::Px, 2.0, 2.0)).total,
        1000.0
    );
    assert_eq!(
        ruler_scale(500.0, RulerUnit::Pt, per(RulerUnit::Pt, 2.0, 2.0)).total,
        500.0
    );
    assert_eq!(ruler_scale(500.0, RulerUnit::Pct, 10.0).total, 50.0);
    assert_eq!(ruler_scale(1000.0, RulerUnit::Pct, 10.0).total, 100.0);
}

#[test]
fn numbers_ticks_at_a_readable_step_with_tenths_between() {
    let s = ruler_scale(500.0, RulerUnit::Px, 1.0);
    assert_eq!(s.step, 50.0);
    let values = |rank| -> Vec<f64> {
        s.ticks
            .iter()
            .filter(|t| t.rank == rank)
            .map(|t| t.value)
            .collect()
    };
    assert_eq!(
        values(2),
        (0..=10).map(|i| i as f64 * 50.0).collect::<Vec<_>>()
    );
    assert_eq!(
        values(1),
        (0..10).map(|i| 25.0 + i as f64 * 50.0).collect::<Vec<_>>()
    );
    assert_eq!(s.ticks.len(), 101);
}

#[test]
fn stands_each_tick_where_its_reading_falls() {
    let s = ruler_scale(500.0, RulerUnit::Px, 0.5);
    for t in &s.ticks {
        assert!((t.at - t.value / 2.0).abs() < SLACK);
    }
    assert_eq!(s.ticks.last().unwrap().at, 500.0);
}

#[test]
fn bounds_the_ticks_a_ruler_across_the_page_can_cost() {
    assert!(ruler_scale(100_000.0, RulerUnit::Px, 0.001).ticks.len() <= 401);
    assert!(ruler_scale(f64::NAN, RulerUnit::Px, 1.0).ticks.is_empty());
}

#[test]
fn writes_decimals_only_where_two_numbers_would_read_alike() {
    assert_eq!(ruler_scale(500.0, RulerUnit::Px, 1.0).decimals, 0);
    assert!(ruler_scale(500.0, RulerUnit::Px, 200.0).decimals > 0);
}

#[test]
fn sizes_the_markings_off_the_depth() {
    let (thick, thin) = (ruler_metrics(88.0), ruler_metrics(44.0));
    assert_eq!(thick.reach[2], thin.reach[2] * 2.0);
    assert_eq!(thick.label_at, thin.label_at * 2.0);
    assert_eq!(thick.label_size, thin.label_size * 2.0);
}

#[test]
fn steps_rather_than_slides() {
    assert_eq!(sizing_depth(44.0), 44.0);
    for depth in [39.0, 42.0, 44.0, 46.0, 49.0] {
        assert_eq!(
            ruler_metrics(depth).label_size,
            ruler_metrics(44.0).label_size,
            "{depth}"
        );
    }
    assert_eq!(
        ruler_metrics(56.0).label_size,
        ruler_metrics(55.0).label_size
    );
    assert!(ruler_metrics(56.0).label_size > ruler_metrics(44.0).label_size);
    for n in 1..=5 {
        let at = RULER_DEPTH_STEP * n as f64;
        assert_eq!(sizing_depth(at), at, "{at} is a size of its own");
    }
}

#[test]
fn keeps_every_marking_inside_the_body_it_is_drawn_in() {
    for depth in [11.0, 20.0, 27.5, 33.0, 44.0, 60.0, 120.0] {
        let m = ruler_metrics(depth);
        for r in m.reach {
            assert!(r <= depth + SLACK, "{depth}: tick fits");
        }
        if m.labels {
            assert!(
                m.reach[2] < m.label_at,
                "{depth}: no number is crossed by a tick"
            );
            assert!(
                m.label_at + m.label_size / 2.0 <= depth,
                "{depth}: the writing fits"
            );
        }
    }
    for w in ruler_metrics(1.0).width {
        assert!(w >= 0.5, "a hairline is the floor");
    }
}

#[test]
fn takes_the_numbers_off_a_ruler_too_thin_to_read_them_on() {
    assert!(ruler_metrics(44.0).labels);
    assert!(ruler_metrics(33.0).labels);
    assert!(ruler_metrics(22.0).labels);
    assert!(!ruler_metrics(11.0).labels);
    let bare = ruler_metrics(10.0);
    assert!(!bare.labels);
    assert!(bare.reach[0] < bare.reach[1] && bare.reach[1] < bare.reach[2]);
    assert!(bare.reach[2] > 7.0 && bare.reach[2] < 10.0);
}

/// The labels of a ruler `len` long and `depth` deep, every glyph `per` wide.
fn labels(len: f64, per: f64, depth: f64) -> (RulerFrame, RulerMetrics, Vec<RulerLabel>) {
    let f = frame(depth, len);
    let m = ruler_metrics(f.depth);
    let mut measure = |text: &str| text.chars().count() as f64 * per;
    let out = ruler_labels(
        &f,
        &ruler_scale(f.len, RulerUnit::Px, 1.0),
        &m,
        &mut measure,
    );
    (f, m, out)
}

#[test]
fn writes_no_number_past_either_end_and_the_middles_on_their_ticks() {
    let (f, m, out) = labels(500.0, 9.0, RULER_DEPTH);
    assert!(out.len() > 2);
    let end = out.iter().find(|l| l.text == "500").unwrap();
    assert_eq!(
        end.x,
        f.len - end.w / 2.0,
        "the last number sits flush with the end"
    );
    let tag = ruler_unit_tag(&f, &m).unwrap();
    assert!(
        !out.iter().any(|l| l.text == "0"),
        "the unit takes the zero's place"
    );
    for l in &out {
        assert!(l.x - l.w / 2.0 >= -SLACK && l.x + l.w / 2.0 <= f.len + SLACK);
        assert!(
            l.x - l.w / 2.0 >= tag.x + tag.w,
            "{} runs over the unit",
            l.text
        );
        if l.text != "500" {
            assert_eq!(l.x, l.at, "a number in the middle stands on its own tick");
        }
    }
}

#[test]
fn drops_a_number_that_would_touch_one_already_placed() {
    let (_, _, mut out) = labels(500.0, 26.0, RULER_DEPTH);
    assert!(out.len() < 11);
    out.sort_by(|a, b| a.x.total_cmp(&b.x));
    for pair in out.windows(2) {
        assert!(pair[1].x - pair[0].x >= (pair[0].w + pair[1].w) / 2.0);
    }
}

#[test]
fn keeps_the_reading_when_only_one_number_fits() {
    let (_, _, out) = labels(160.0, 20.0, RULER_DEPTH);
    assert_eq!(out.len(), 1);
    assert_ne!(out[0].text, "0");
}

#[test]
fn numbers_a_ruler_too_short_for_two_ticks_with_its_own_length() {
    let (f, _, out) = labels(45.0, 4.0, 22.0);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].text, "45");
    assert_eq!(out[0].at, 45.0);
    assert!(out[0].x + out[0].w / 2.0 <= f.len + SLACK);
}

#[test]
fn writes_nothing_on_a_ruler_too_thin_to_read() {
    assert!(labels(500.0, 9.0, 10.0).2.is_empty());
}

#[test]
fn writes_a_number_the_way_javascripts_to_fixed_does() {
    // Each answer is what `value.toFixed(decimals)` says in Bun.
    let cases: &[(f64, usize, &str)] = &[
        (1.005, 2, "1.00"),
        (0.125, 2, "0.13"),
        (0.375, 2, "0.38"),
        (2.5, 0, "3"),
        (0.5, 0, "1"),
        (1.5, 0, "2"),
        (-2.5, 0, "-3"),
        (-0.001, 2, "-0.00"),
        (-0.0, 2, "0.00"),
        (0.0, 0, "0"),
        (10.235, 2, "10.23"),
        (1e20, 2, "100000000000000000000.00"),
        (123456.785, 2, "123456.79"),
        (0.045, 2, "0.04"),
        (0.25, 1, "0.3"),
        (0.35, 1, "0.3"),
        (4503599627370495.5, 0, "4503599627370496"),
        (4503599627370497.0, 1, "4503599627370497.0"),
        (1e21, 2, "1e+21"),
        (1.5e300, 0, "1.5e+300"),
        (-1e-7, 0, "-0"),
        (99.995, 2, "100.00"),
        (0.05, 1, "0.1"),
        (8.345, 2, "8.35"),
        (1.45, 1, "1.4"),
        (2.675, 2, "2.67"),
        (f64::NAN, 2, "NaN"),
        (f64::INFINITY, 0, "Infinity"),
    ];
    for &(value, decimals, js) in cases {
        assert_eq!(
            ruler_label(value, decimals),
            js,
            "({value}).toFixed({decimals})"
        );
    }
}
