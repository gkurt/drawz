//! `model/palette.ts`: the colours a drawing offers when its app names none.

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
