//! Half of the cross-language guard: this crate against `toolbar/parity.fixtures.json`.
//! `toolbar/parity.test.ts` holds the other half against the same file.
//!
//! A failure here means the TypeScript side moved and this one did not: port the change, and
//! leave the fixture alone. It is written from the TypeScript side alone, by
//! `parity.fixtures.gen.ts`, so regenerating it to make this test pass proves nothing.

use serde_json::Value;

use super::color::*;
use super::ladder::{ladder_window, peek_strength, rung_icon, PEEK_DEPTH, PEEK_ROWS};
use super::layout::{worn_tool, DEFAULT_TOOLS};
use super::tools::{font_size_for, tool, HISTORY_KEYS, TOOLS};
use crate::model::palette::{shade, tones_of, BACKGROUNDS, COLORS};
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
            "sizeGlyph": ours.size.glyph(),
        });
        for (field, value) in said.as_object().expect("fields") {
            assert_eq!(value, &theirs[field], "{}: its {field}", ours.id);
        }
        assert_eq!(theirs["range"][0].as_f64(), Some(min), "{}", ours.id);
        assert_eq!(theirs["range"][1].as_f64(), Some(max), "{}", ours.id);
        let defaults = &theirs["defaults"];
        assert_eq!(defaults["color"], ours.color.default_color(), "{}", ours.id);
        assert_eq!(defaults["size"].as_f64(), Some(ours.size.default_size()));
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

#[test]
fn the_history_keys_are_the_typescript_twins() {
    let ours: Vec<Value> = HISTORY_KEYS
        .iter()
        .map(
            |k| serde_json::json!({ "id": k.id, "name": k.name, "keys": k.keys, "glyph": k.glyph }),
        )
        .collect();
    assert_eq!(fixtures()["tools"]["history"], Value::Array(ours));
}

#[test]
fn a_bar_is_laid_out_and_its_stacks_worn_as_the_typescript_twins_are() {
    let fixtures = fixtures();
    let tools = &fixtures["tools"];
    assert_eq!(tools["layout"], serde_json::json!(DEFAULT_TOOLS));
    let stack = DEFAULT_TOOLS[0][2];
    for case in tools["worn"].as_array().expect("cases") {
        let worn = worn_tool(stack, case["inHand"].as_str(), case["last"].as_str());
        assert_eq!(worn, case["worn"].as_str(), "{case}");
    }
}

/// The fixture is rounded to nine places, since sines differ in their last bits.
fn assert_near(ours: f64, theirs: &Value, why: &str) {
    let theirs = theirs.as_f64().expect("a number");
    assert!(
        (ours - theirs).abs() < 2e-9,
        "{why}: {ours} is not {theirs}"
    );
}

#[test]
fn every_colour_reads_and_writes_as_the_typescript_twin_has_it() {
    let fixtures = fixtures();
    let facts = &fixtures["color"];
    assert_eq!(facts["HUE_NUDGE"].as_f64(), Some(HUE_NUDGE));
    for case in facts["colors"].as_array().expect("colours") {
        let hex = case["hex"].as_str().expect("a colour");
        let (r, g, b, a) = channels_of(hex);
        for (field, ours) in [("r", r), ("g", g), ("b", b)] {
            assert_near(f64::from(ours), &case["channels"][field], hex);
        }
        let (hsv, alpha) = hex_to_hsv(hex);
        assert_eq!(a, alpha, "{hex}");
        for (field, ours) in [("h", hsv.h), ("s", hsv.s), ("v", hsv.v), ("a", alpha)] {
            assert_near(ours, &case["hsv"][field], hex);
        }
        let hsl = hsv_to_hsl(hsv);
        for (field, ours) in [("h", hsl.h), ("s", hsl.s), ("l", hsl.l)] {
            assert_near(ours, &case["hsl"][field], hex);
        }
        assert_eq!(case["back"], hsv_to_hex(hsv, alpha), "{hex}");
        assert_eq!(case["contrast"], contrast_on(hex), "{hex}");
        let written = [
            ColorFormat::Hex,
            ColorFormat::Rgb,
            ColorFormat::Hsl,
            ColorFormat::Hsb,
        ]
        .map(|format| format_color(format, hex));
        assert_eq!(case["written"], serde_json::json!(written));
        assert_eq!(case["tones"], serde_json::json!(tones_of(hex)));
        for each in case["shades"].as_array().expect("shades") {
            let amount = each["amount"].as_f64().expect("an amount");
            assert_eq!(each["shade"], shade(hex, amount), "{hex} by {amount}");
        }
    }
    for case in facts["parsed"].as_array().expect("texts") {
        let text = case["text"].as_str().expect("a text");
        assert_eq!(
            parse_color(text).as_deref(),
            case["color"].as_str(),
            "{text:?}"
        );
    }
}

#[test]
fn a_wheel_turns_and_a_notch_moves_as_the_typescript_twins_do() {
    let fixtures = fixtures();
    let facts = &fixtures["color"];
    for case in facts["nudges"].as_array().expect("nudges") {
        let value = case["value"].as_str();
        let dir = case["dir"].as_i64().expect("a direction") as i32;
        assert_eq!(case["brightness"], nudge_brightness(value, dir), "{case}");
        assert_eq!(case["opacity"], nudge_opacity(value, dir), "{case}");
        assert_eq!(
            case["saturation"],
            nudge_saturation(value, dir, 216.5),
            "{case}"
        );
    }
    for case in facts["workingHue"].as_array().expect("hues") {
        let (hsv, _) = hex_to_hsv(case["hex"].as_str().expect("a colour"));
        let ours = working_hue(case["held"].as_f64(), hsv);
        assert_near(ours, &case["hue"], &case.to_string());
    }
    for case in facts["triangle"].as_array().expect("triangles") {
        let hue = case["hue"].as_f64().expect("a hue");
        for (ours, theirs) in shade_corners(hue)
            .iter()
            .zip(case["corners"].as_array().unwrap())
        {
            assert_near(ours.x, &theirs["x"], "a corner");
            assert_near(ours.y, &theirs["y"], "a corner");
        }
        for at in case["at"].as_array().expect("points") {
            let why = format!("hue {hue} at {at}");
            let ours = shade_at(hue, at["x"].as_f64().unwrap(), at["y"].as_f64().unwrap());
            assert_near(ours.s, &at["s"], &why);
            assert_near(ours.v, &at["v"], &why);
            let thumb = shade_point(ours);
            assert_near(thumb.x, &at["thumb"]["x"], &why);
            assert_near(thumb.y, &at["thumb"]["y"], &why);
        }
    }
}
