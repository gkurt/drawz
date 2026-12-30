//! Half of the cross-language guard: this crate against
//! `src/render/parity.fixtures.json`. `src/render/parity.test.ts`
//! holds the other half against the same file.
//!
//! The crates mirror their TypeScript twins file for file so the two draw the same pixels
//! (`lib.rs`), and this is what checks it. A failure here means the TypeScript side moved
//! and this one did not: read the fixture's diff, port the change, and
//! leave the fixture alone. It is written from the TypeScript side alone, by
//! `parity.fixtures.gen.ts`, so regenerating it to make this test pass proves nothing.

use serde_json::Value;

use super::grid::{grid_plan, Bounds, GridScope, PARITY_CONSTANTS};
use super::measure::{line_runs, line_width};
use super::ruler::{
    logical_per, nice_step, offered_units, ruler_flipped, ruler_frame, ruler_label, ruler_labels,
    ruler_metrics, ruler_scale, ruler_unit_label, ruler_unit_tag, sizing_depth, RulerMetrics,
    RulerUnitTag, SourcePixels,
};
use super::viewport::{to_logical, to_screen, viewport_for_rect, viewport_scale};
use crate::model::shapes::{
    multiplies, Geometry, Point, RulerUnit, Shape, ShapeType, Style, RULER_UNITS,
};

/// Tighter than any difference that would matter on a screen, looser than the last bit.
const EPSILON: f64 = 1e-9;

fn fixtures() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../src/render/parity.fixtures.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("the parity fixture")).unwrap()
}

#[track_caller]
fn close(actual: f64, expected: f64, why: &str) {
    assert!(
        (actual - expected).abs() < EPSILON,
        "{why}: {actual} is not {expected}"
    );
}

fn num(v: &Value, key: &str) -> f64 {
    v[key].as_f64().unwrap_or_else(|| panic!("no {key} in {v}"))
}

fn box_of(v: &Value) -> Bounds {
    Bounds {
        x0: num(v, "x0"),
        y0: num(v, "y0"),
        x1: num(v, "x1"),
        y1: num(v, "y1"),
    }
}

#[test]
fn every_constant_is_the_one_the_typescript_twin_holds() {
    let fixtures = fixtures();
    let theirs = fixtures["constants"].as_object().expect("constants");
    assert_eq!(
        theirs.len(),
        PARITY_CONSTANTS.len(),
        "one side has a constant the other does not: {:?} against {:?}",
        theirs.keys().collect::<Vec<_>>(),
        PARITY_CONSTANTS.iter().map(|(k, _)| k).collect::<Vec<_>>()
    );
    for (name, ours) in PARITY_CONSTANTS {
        let theirs = theirs
            .get(*name)
            .and_then(Value::as_f64)
            .unwrap_or_else(|| panic!("the fixture has no {name}"));
        close(*ours, theirs, name);
    }
}

#[test]
fn every_plan_is_the_one_the_typescript_twin_makes() {
    for case in fixtures()["gridPlan"].as_array().expect("gridPlan cases") {
        let why = case["why"].as_str().unwrap();
        let scope = case["scope"].as_object().map(|_| GridScope {
            x: num(&case["scope"], "x"),
            y: num(&case["scope"], "y"),
            w: num(&case["scope"], "w"),
            h: num(&case["scope"], "h"),
        });
        let plan = grid_plan(
            num(case, "step"),
            (num(&case["origin"], "x"), num(&case["origin"], "y")),
            scope.as_ref(),
            &box_of(&case["bounds"]),
            (num(&case["canvas"], "w"), num(&case["canvas"], "h")),
        );
        let theirs = &case["plan"];
        if theirs.is_null() {
            assert!(plan.is_none(), "{why}: drew something, theirs drew nothing");
            continue;
        }
        let plan = plan.unwrap_or_else(|| panic!("{why}: drew nothing, theirs drew something"));
        close(plan.step, num(theirs, "step"), why);
        close(plan.ox, num(theirs, "ox"), why);
        close(plan.oy, num(theirs, "oy"), why);
        close(plan.x0, num(theirs, "x0"), why);
        close(plan.y0, num(theirs, "y0"), why);
        close(plan.x1, num(theirs, "x1"), why);
        close(plan.y1, num(theirs, "y1"), why);
        close(plan.ink.minor, num(&theirs["ink"], "minor"), why);
        close(plan.ink.major, num(&theirs["ink"], "major"), why);
        close(plan.ink.under, num(&theirs["ink"], "under"), why);
    }
}

#[test]
fn a_shrinking_wake_wipes_the_rectangles_the_typescript_twin_wipes() {
    for case in fixtures()["minus"].as_array().expect("minus cases") {
        let why = case["why"].as_str().unwrap();
        let ours = box_of(&case["outer"]).minus(box_of(&case["inner"]));
        let theirs = case["out"].as_array().unwrap();
        assert_eq!(
            ours.len(),
            theirs.len(),
            "{why}: {ours:?} against {theirs:?}"
        );
        for (ours, theirs) in ours.iter().zip(theirs) {
            assert_eq!(*ours, box_of(theirs), "{why}");
        }
    }
}

#[test]
fn every_mark_is_multiplied_that_the_typescript_twin_multiplies() {
    for case in fixtures()["blends"].as_array().expect("cases") {
        let shape: Shape = serde_json::from_value(serde_json::json!({
            "id": "s", "type": case["type"], "transform": [1, 0, 0, 1, 0, 0], "geometry": {},
            "style": { "color": "#000000", "size": 4, "marker": case["marker"], "blend": case["blend"] },
            "z": "a0", "parentId": null,
            "transformInheritance": { "translate": true, "rotate": true, "scale": true },
            "deleted": false
        }))
        .expect("a shape");
        assert_eq!(
            Some(multiplies(&shape)),
            case["multiplies"].as_bool(),
            "{case}"
        );
    }
}

#[test]
fn every_point_maps_the_way_the_typescript_twin_maps_it() {
    for case in fixtures()["viewports"].as_array().expect("viewport cases") {
        let why = case["why"].as_str().unwrap();
        let v = viewport_for_rect(num(case, "left"), num(case, "top"), num(case, "width"));
        for (i, theirs) in case["v"].as_array().unwrap().iter().enumerate() {
            close(v[i], theirs.as_f64().unwrap(), why);
        }
        close(viewport_scale(&v), num(case, "scale"), why);
        for point in case["points"].as_array().unwrap() {
            let (x, y) = (num(point, "x"), num(point, "y"));
            let screen = to_screen(&v, x, y);
            close(screen.0, point["screen"][0].as_f64().unwrap(), why);
            close(screen.1, point["screen"][1].as_f64().unwrap(), why);
            let logical = to_logical(&v, x, y);
            close(logical.0, point["logical"][0].as_f64().unwrap(), why);
            close(logical.1, point["logical"][1].as_f64().unwrap(), why);
        }
    }
}

#[test]
fn every_line_is_laid_round_its_tabs_the_way_the_typescript_twin_lays_it() {
    let fixtures = fixtures();
    let (glyph, space) = (
        num(&fixtures["advance"], "glyph"),
        num(&fixtures["advance"], "space"),
    );
    let advance = |s: &str| {
        s.chars()
            .map(|c| if c == ' ' { space } else { glyph })
            .sum::<f64>()
    };
    for case in fixtures["tabs"].as_array().expect("tab cases") {
        let why = case["why"].as_str().unwrap();
        let line = case["line"].as_str().unwrap();
        let ours = line_runs(line, advance);
        let theirs = case["runs"].as_array().unwrap();
        assert_eq!(
            ours.len(),
            theirs.len(),
            "{why}: {ours:?} against {theirs:?}"
        );
        for (ours, theirs) in ours.iter().zip(theirs) {
            assert_eq!(ours.text, theirs["text"].as_str().unwrap(), "{why}");
            close(ours.x, num(theirs, "x"), why);
        }
        close(line_width(line, advance), num(case, "width"), why);
    }
}

/// [`close`], relative past 1: a ruler's readings run to a million, and the fixture's floats
/// come back through a parser rather than bit for bit.
#[track_caller]
fn near(actual: f64, expected: f64, why: &str) {
    assert!(
        (actual - expected).abs() < EPSILON * expected.abs().max(1.0),
        "{why}: {actual} is not {expected}"
    );
}

fn near_point(actual: Point, expected: &Value, why: &str) {
    near(actual.x, num(expected, "x"), why);
    near(actual.y, num(expected, "y"), why);
}

fn near_all(actual: &[f64], expected: &Value, why: &str) {
    let expected = expected.as_array().unwrap();
    assert_eq!(actual.len(), expected.len(), "{why}");
    for (a, e) in actual.iter().zip(expected) {
        near(*a, e.as_f64().unwrap(), why);
    }
}

fn source_of(v: &Value) -> Option<SourcePixels> {
    serde_json::from_value(v.clone()).expect("a source or null")
}

fn unit_of(v: &Value) -> RulerUnit {
    serde_json::from_value(v.clone()).expect("a ruler unit")
}

fn metrics_match(m: &RulerMetrics, theirs: &Value, why: &str) {
    near(m.depth, num(theirs, "depth"), why);
    near_all(&m.reach, &theirs["reach"], why);
    near_all(&m.width, &theirs["width"], why);
    near(m.label_at, num(theirs, "labelAt"), why);
    near(m.label_size, num(theirs, "labelSize"), why);
    assert_eq!(Some(m.labels), theirs["labels"].as_bool(), "{why}: labels");
    near(m.tag.w, num(&theirs["tag"], "w"), why);
    near(m.tag.h, num(&theirs["tag"], "h"), why);
    near(m.tag.from, num(&theirs["tag"], "from"), why);
}

fn tag_matches(tag: &RulerUnitTag, theirs: &Value, why: &str) {
    near(tag.x, num(theirs, "x"), why);
    near(tag.y, num(theirs, "y"), why);
    near(tag.w, num(theirs, "w"), why);
    near(tag.h, num(theirs, "h"), why);
    near(tag.text_dx, num(theirs, "textDx"), why);
    let caret = &theirs["caret"];
    near(tag.caret.dx, num(caret, "dx"), why);
    near(tag.caret.half_w, num(caret, "halfW"), why);
    near(tag.caret.arm, num(caret, "arm"), why);
    near(tag.caret.apex, num(caret, "apex"), why);
    near(tag.caret.stroke, num(caret, "stroke"), why);
    for (ours, theirs) in tag
        .corners
        .iter()
        .zip(theirs["corners"].as_array().unwrap())
    {
        near_point(*ours, theirs, why);
    }
}

#[test]
fn every_surface_offers_the_units_the_typescript_twin_offers() {
    for case in fixtures()["ruler"]["sources"]
        .as_array()
        .expect("source cases")
    {
        let source = source_of(&case["source"]);
        let why = format!("{source:?}");
        for unit in RULER_UNITS {
            let key = serde_json::to_value(unit).unwrap();
            let theirs = case["per"][key.as_str().unwrap()].as_f64();
            match (logical_per(unit, source), theirs) {
                (Some(ours), Some(theirs)) => near(ours, theirs, &why),
                (ours, theirs) => assert_eq!(ours, theirs, "{why}: {unit:?}"),
            }
        }
        let theirs: Vec<RulerUnit> = serde_json::from_value(case["offered"].clone()).unwrap();
        assert_eq!(offered_units(source), theirs, "{why}");
    }
}

#[test]
fn every_depth_is_marked_at_the_sizes_the_typescript_twin_marks_it() {
    for case in fixtures()["ruler"]["depths"]
        .as_array()
        .expect("depth cases")
    {
        let depth = num(case, "depth");
        let why = format!("depth {depth}");
        near(sizing_depth(depth), num(case, "sizing"), &why);
        metrics_match(&ruler_metrics(depth), &case["metrics"], &why);
    }
}

#[test]
fn every_step_is_rounded_the_way_the_typescript_twin_rounds_it() {
    for case in fixtures()["ruler"]["steps"].as_array().expect("step cases") {
        let raw = num(case, "raw");
        near(
            nice_step(raw),
            num(case, "step"),
            &format!("niceStep({raw})"),
        );
    }
}

#[test]
fn every_number_is_written_the_way_the_typescript_twin_writes_it() {
    for case in fixtures()["ruler"]["written"]
        .as_array()
        .expect("written cases")
    {
        let (value, decimals) = (num(case, "value"), num(case, "decimals") as usize);
        assert_eq!(
            ruler_label(value, decimals),
            case["text"].as_str().unwrap(),
            "({value}).toFixed({decimals})"
        );
    }
}

#[test]
fn every_ruler_is_marked_the_way_the_typescript_twin_marks_it() {
    for case in fixtures()["ruler"]["rulers"]
        .as_array()
        .expect("ruler cases")
    {
        let why = case["why"].as_str().unwrap();
        let shape = Shape {
            id: "r".into(),
            kind: ShapeType::Ruler,
            transform: serde_json::from_value(case["transform"].clone()).unwrap(),
            geometry: Geometry {
                w: num(case, "w"),
                h: num(case, "h"),
                ..Geometry::default()
            },
            style: Style::default(),
            z: String::new(),
        };
        let unit = unit_of(&case["unit"]);
        assert_eq!(
            ruler_unit_label(unit),
            case["unitLabel"].as_str().unwrap(),
            "{why}"
        );
        let theirs = &case["frame"];
        let Some(f) = ruler_frame(&shape) else {
            assert!(theirs.is_null(), "{why}: no frame, theirs has one");
            continue;
        };
        near_point(f.at, &theirs["at"], why);
        near_point(f.along, &theirs["along"], why);
        near_point(f.down, &theirs["down"], why);
        near(f.len, num(theirs, "len"), why);
        near(f.depth, num(theirs, "depth"), why);
        near(f.angle, num(theirs, "angle"), why);
        near(f.side, num(theirs, "side"), why);
        assert_eq!(
            Some(ruler_flipped(&f)),
            case["flipped"].as_bool(),
            "{why}: flipped"
        );

        let m = ruler_metrics(f.depth);
        metrics_match(&m, &case["metrics"], why);
        match (ruler_unit_tag(&f, &m), &case["tag"]) {
            (Some(tag), theirs) if !theirs.is_null() => tag_matches(&tag, theirs, why),
            (ours, theirs) => assert!(ours.is_none() && theirs.is_null(), "{why}: tag"),
        }

        let per = logical_per(unit, source_of(&case["source"]));
        let theirs = &case["scale"];
        let Some(per) = per else {
            assert!(theirs.is_null(), "{why}: no reading, theirs has one");
            continue;
        };
        near(per, num(case, "per"), why);
        let scale = ruler_scale(f.len, unit, per);
        assert_eq!(scale.unit, unit_of(&theirs["unit"]), "{why}");
        near(scale.total, num(theirs, "total"), why);
        near(scale.step, num(theirs, "step"), why);
        near(scale.per, num(theirs, "per"), why);
        assert_eq!(
            scale.decimals as f64,
            num(theirs, "decimals"),
            "{why}: decimals"
        );
        let ticks = theirs["ticks"].as_array().unwrap();
        assert_eq!(scale.ticks.len(), ticks.len(), "{why}: tick count");
        for (ours, theirs) in scale.ticks.iter().zip(ticks) {
            near(ours.at, theirs[0].as_f64().unwrap(), why);
            near(ours.value, theirs[1].as_f64().unwrap(), why);
            assert_eq!(
                f64::from(ours.rank),
                theirs[2].as_f64().unwrap(),
                "{why}: rank"
            );
        }

        let glyph = num(case, "glyph");
        let mut measure = |text: &str| text.chars().count() as f64 * glyph;
        let labels = ruler_labels(&f, &scale, &m, &mut measure);
        let theirs = case["labels"].as_array().unwrap();
        assert_eq!(
            labels.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(),
            theirs
                .iter()
                .map(|l| l["text"].as_str().unwrap())
                .collect::<Vec<_>>(),
            "{why}: the numbers written, in the order placed"
        );
        for (ours, theirs) in labels.iter().zip(theirs) {
            near(ours.at, num(theirs, "at"), why);
            near(ours.x, num(theirs, "x"), why);
            near(ours.w, num(theirs, "w"), why);
        }
    }
}
