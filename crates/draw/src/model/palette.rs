//! `model/palette.ts`: the colours a drawing offers when its app names none, and their tones.

use crate::model::color::{alpha_of, hex_digits, with_opacity};

/// The warm off-white a shape puts behind something when nobody chose a colour.
pub const BONE: &str = "#F6F2EC";

/// The ink slots, in the order a toolbar shows them and the number keys pick them.
pub const COLORS: [&str; 7] = [
    "#C8102E", BONE, "#111111", "#FFD400", "#2E7DEE", "#22B573", "#EC008C",
];

/// The background palette: a page something is put on.
pub const BACKGROUNDS: [&str; 7] = [
    "#ffffff", BONE, "#e5e7eb", "#1f2937", "#0b1220", "#fef3c7", "#e0f2fe",
];

/// Five shades of a base colour, darkest to lightest, the base itself in the middle.
pub fn tones_of(base: &str) -> [String; 5] {
    [-0.5, -0.25, 0.0, 0.35, 0.6].map(|amount| shade(base, amount))
}

/// A hex colour mixed toward black (a negative `amount`) or white by `|amount|`, keeping however
/// see-through it was: a tone of a marker is another marker, not a solid bar. An unreadable one
/// is returned untouched.
pub fn shade(hex: &str, amount: f64) -> String {
    let Some(digits) = hex_digits(hex).filter(|_| amount != 0.0) else {
        return hex.to_string();
    };
    let target = if amount < 0.0 { 0.0 } else { 255.0 };
    let mix = |at: usize| {
        let c = f64::from(u8::from_str_radix(&digits[at..at + 2], 16).unwrap_or(0));
        // `Math.round`: halves go up.
        (c + (target - c) * amount.abs() + 0.5).floor() as u8
    };
    let mixed = format!("#{:02x}{:02x}{:02x}", mix(0), mix(2), mix(4));
    with_opacity(&mixed, alpha_of(hex))
}
