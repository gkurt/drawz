//! Half of the cross-language guard: this crate against `toolbar/parity.fixtures.json`.
//! `toolbar/parity.test.ts` holds the other half against the same file.
//!
//! A failure here means the TypeScript side moved and this one did not: port the change, and
//! leave the fixture alone. It is written from the TypeScript side alone, by
//! `parity.fixtures.gen.ts`, so regenerating it to make this test pass proves nothing.

use serde_json::Value;

use super::ladder::{ladder_window, peek_strength, rung_icon, PEEK_DEPTH, PEEK_ROWS};
use super::tools::{font_size_for, tool, TOOLS};
use crate::model::palette::{BACKGROUNDS, COLORS};
use crate::model::shapes::{
    BORDER_MAX, DEFAULT_COLOR, DEFAULT_MOSAIC_STRENGTH, DEFAULT_SIZE, DEFAULT_ZOOM,
    FINISH_SIZE_MAX, FINISH_SIZE_MIN, RADIUS_MAX, ZOOM_MAX, ZOOM_MIN,
};

fn fixtures() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../toolbar/parity.fixtures.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("the parity fixture")).unwrap()
}

#[test]
fn every_constant_is_the_one_the_typescript_twin_holds() {
    let fixtures = fixtures();
    let theirs = &fixtures["constants"];
    assert_eq!(theirs["PEEK_DEPTH"].as_i64(), Some(i64::from(PEEK_DEPTH)));
    assert_eq!(theirs["PEEK_ROWS"].as_u64(), Some(PEEK_ROWS as u64));
}

#[test]
fn a_peek_fades_the_way_the_typescript_twin_fades_it() {
    for case in fixtures()["peekStrength"].as_array().expect("cases") {
        let offset = case["offset"].as_i64().unwrap() as i32;
        let theirs = case["strength"].as_f64().unwrap();
        assert_eq!(peek_strength(offset), theirs, "offset {offset}");
    }
}

#[test]
fn every_ladder_draws_the_rows_the_typescript_twin_draws() {
    for case in fixtures()["ladderWindow"].as_array().expect("cases") {
        let why = case["why"].as_str().unwrap();
        let rungs: Vec<String> = case["rungs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r.as_str().unwrap().to_string())
            .collect();
        let index = case["index"].as_u64().unwrap() as usize;
        let ours = ladder_window(&rungs, index);
        let theirs = case["rows"].as_array().unwrap();
        assert_eq!(ours.len(), theirs.len(), "{why}");
        for ((rung, offset), theirs) in ours.iter().zip(theirs) {
            assert_eq!(
                rung.map(String::as_str),
                theirs["rung"].as_str(),
                "{why}: the rung at offset {offset}"
            );
            assert_eq!(
                i64::from(*offset),
                theirs["offset"].as_i64().unwrap(),
                "{why}: the offset"
            );
        }
    }
}

#[test]
fn every_rung_wears_the_picture_the_typescript_twin_gives_it() {
    for case in fixtures()["rungIcon"].as_array().expect("cases") {
        let kind = case["kind"].as_str().unwrap();
        let role = case["role"].as_str();
        let theirs = case["icon"].as_str().unwrap();
        assert_eq!(rung_icon(kind, role).as_str(), theirs, "{kind} {role:?}");
    }
}

#[test]
fn every_tool_is_what_the_typescript_twin_says_of_it() {
    let fixtures = fixtures();
    let theirs = fixtures["tools"]["tools"].as_array().expect("tools");
    assert_eq!(TOOLS.len(), theirs.len());
    for (ours, theirs) in TOOLS.iter().zip(theirs) {
        let (min, max) = ours.size.range();
        let said = serde_json::json!({
            "id": ours.id,
            "name": ours.name,
            "keys": ours.keys,
            "glyph": ours.glyph,
            "color": ours.color.as_str(),
            "presets": ours.color.presets(),
            "size": ours.size.as_str(),
        });
        for (field, value) in said.as_object().expect("fields") {
            assert_eq!(value, &theirs[field], "{}: its {field}", ours.id);
        }
        assert_eq!(theirs["range"][0].as_f64(), Some(min), "{}", ours.id);
        assert_eq!(theirs["range"][1].as_f64(), Some(max), "{}", ours.id);
        for case in theirs["fontSizes"].as_array().expect("sizes") {
            let size = case["size"].as_f64().expect("a size");
            let font = font_size_for(ours.id, size);
            assert_eq!(font, case["font"].as_f64(), "{} at {size}", ours.id);
        }
    }
}

#[test]
fn the_palette_the_defaults_and_the_ranges_are_the_typescript_twins() {
    let fixtures = fixtures();
    let tools = &fixtures["tools"];
    assert_eq!(tools["palette"]["colors"], serde_json::json!(COLORS));
    assert_eq!(
        tools["palette"]["backgrounds"],
        serde_json::json!(BACKGROUNDS)
    );
    assert_eq!(tools["defaults"]["color"].as_str(), Some(DEFAULT_COLOR));
    for (theirs, ours) in [
        (&tools["defaults"]["size"], DEFAULT_SIZE),
        (&tools["defaults"]["strength"], DEFAULT_MOSAIC_STRENGTH),
        (&tools["defaults"]["zoom"], DEFAULT_ZOOM),
        (&tools["ranges"]["radius"][1], RADIUS_MAX),
        (&tools["ranges"]["border"][1], BORDER_MAX),
        (&tools["ranges"]["zoom"][0], ZOOM_MIN),
        (&tools["ranges"]["zoom"][1], ZOOM_MAX),
        (&tools["ranges"]["finish"][0], FINISH_SIZE_MIN),
        (&tools["ranges"]["finish"][1], FINISH_SIZE_MAX),
    ] {
        assert_eq!(theirs.as_f64(), Some(ours));
    }
    let svg = &tools["svg"];
    let pen = tool(svg["tool"].as_str().expect("a tool")).expect("the pen");
    let color = svg["color"].as_str().expect("a colour");
    assert_eq!(svg["file"].as_str(), Some(pen.svg(color).as_str()));
}
