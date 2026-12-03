//! Half of the cross-language guard: this crate against `toolbar/parity.fixtures.json`.
//! `toolbar/parity.test.ts` holds the other half against the same file.
//!
//! A failure here means the TypeScript side moved and this one did not: port the change, and
//! leave the fixture alone. It is written from the TypeScript side alone, by
//! `parity.fixtures.gen.ts`, so regenerating it to make this test pass proves nothing.

use serde_json::Value;

use super::ladder::{ladder_window, peek_strength, rung_icon, PEEK_DEPTH, PEEK_ROWS};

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
