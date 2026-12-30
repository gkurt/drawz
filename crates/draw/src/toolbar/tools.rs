//! The tools as a toolbar shows them, for one drawn natively: what each is called, the keys it
//! answers to, its icon, and what the colour and size controls stand for with it in hand.
//! Gathered from `tools/tools.ts` (the ids and their order), `toolbar/labels.ts`,
//! `input/bindings.ts`, `toolbar/glyphs.ts` and `controller/brush.ts`. Beside them, the history
//! keys the same way.

use crate::model::color::with_opacity;
use crate::model::palette::{BACKGROUNDS, BONE, COLORS};
use crate::model::shapes::{
    counter_digit_size, counter_radius, DEFAULT_COLOR, DEFAULT_MOSAIC_STRENGTH, DEFAULT_SIZE,
    HIGHLIGHT_ALPHA, MOSAIC_STRENGTH_MAX, MOSAIC_STRENGTH_MIN, SIZE_MAX, SIZE_MIN,
};

/// One tool.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tool {
    /// What `Controller.setTool` takes.
    pub id: &'static str,
    /// Its English name.
    pub name: &'static str,
    /// The chords it answers to by default, as `drawz` writes them (`Shift+A`).
    pub keys: &'static [&'static str],
    /// Its icon, SVG markup in a 24-unit square ([`Tool::svg`] is a whole file of it).
    pub glyph: &'static str,
    /// Which colour the colour control edits with it in hand.
    pub color: ColorRole,
    /// What the size control stands for with it in hand.
    pub size: SizeMeaning,
}

/// Which of the style's colours the colour control edits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColorRole {
    /// A mark's ink.
    Color,
    /// A marker's, see-through.
    Highlight,
    /// The ground a mosaic is washed in.
    Background,
}

impl ColorRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Color => "color",
            Self::Highlight => "highlight",
            Self::Background => "background",
        }
    }

    /// The colours offered for it: `brushPresets` over the default palette.
    pub fn presets(self) -> Vec<String> {
        match self {
            Self::Color => COLORS.map(String::from).to_vec(),
            Self::Highlight => COLORS.map(|c| with_opacity(c, HIGHLIGHT_ALPHA)).to_vec(),
            Self::Background => BACKGROUNDS.map(String::from).to_vec(),
        }
    }

    /// The colour it starts with and reverts to: `brushDefaults`.
    pub fn default_color(self) -> String {
        match self {
            Self::Color => DEFAULT_COLOR.to_string(),
            Self::Highlight => with_opacity(DEFAULT_COLOR, HIGHLIGHT_ALPHA),
            // A wash's opacity is its scrim, and a new mosaic has none.
            Self::Background => with_opacity(BONE, 0.0),
        }
    }
}

/// What the size control stands for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SizeMeaning {
    /// A stroke's width.
    Size,
    /// A glyph's size, which [`font_size_for`] reads off the width.
    Font,
    /// The Eraser's reach.
    Eraser,
    /// How hard a mosaic bites.
    Strength,
}

impl SizeMeaning {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Size => "size",
            Self::Font => "font",
            Self::Eraser => "eraser",
            Self::Strength => "strength",
        }
    }

    /// The least and most the control is set to.
    pub fn range(self) -> (f64, f64) {
        match self {
            Self::Strength => (MOSAIC_STRENGTH_MIN, MOSAIC_STRENGTH_MAX),
            _ => (SIZE_MIN, SIZE_MAX),
        }
    }

    /// The size it starts with and reverts to: `brushDefaults`.
    pub fn default_size(self) -> f64 {
        match self {
            Self::Strength => DEFAULT_MOSAIC_STRENGTH,
            _ => DEFAULT_SIZE,
        }
    }

    /// The size key's icon while it stands for this, as [`Tool::glyph`] is.
    pub fn glyph(self) -> &'static str {
        match self {
            Self::Size => {
                r#"<path d="m21 17-2.156-1.868A.5.5 0 0 0 18 15.5v.5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1c0-2.545-3.991-3.97-8.5-4a1 1 0 0 0 0 5c4.153 0 4.745-11.295 5.708-13.5a2.5 2.5 0 1 1 3.31 3.284"/><path d="M3 21h18"/>"#
            }
            Self::Font => {
                r#"<path d="m2 16 4.039-9.69a.5.5 0 0 1 .923 0L11 16"/><path d="M22 9v7"/><path d="M3.304 13h6.392"/><circle cx="18.5" cy="12.5" r="3.5"/>"#
            }
            Self::Eraser => {
                r#"<path d="M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21"/><path d="m5.082 11.09 8.828 8.828"/>"#
            }
            Self::Strength => {
                r#"<path d="M12 3v18"/><path d="M3 12h18"/><rect x="3" y="3" width="18" height="18" rx="2"/>"#
            }
        }
    }
}

/// One of the keys that act on the drawing's history.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HistoryKey {
    /// `undo`, `redo` or `clear`.
    pub id: &'static str,
    /// Its English name.
    pub name: &'static str,
    /// The chords it answers to by default, as [`Tool::keys`] are.
    pub keys: &'static [&'static str],
    /// Its icon, as [`Tool::glyph`] is.
    pub glyph: &'static str,
}

/// Undo, redo and clear.
pub const HISTORY_KEYS: [HistoryKey; 3] = [
    HistoryKey {
        id: "undo",
        name: "Undo",
        keys: &["CmdOrCtrl+Z"],
        glyph: r#"<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>"#,
    },
    HistoryKey {
        id: "redo",
        name: "Redo",
        keys: &["CmdOrCtrl+Y", "CmdOrCtrl+Shift+Z"],
        glyph: r#"<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>"#,
    },
    HistoryKey {
        id: "clear",
        name: "Clear",
        keys: &["CmdOrCtrl+Shift+Backspace"],
        glyph: r#"<path d="m16 22-1-4"/><path d="M19 14a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2h-3a1 1 0 0 1-1-1V4a2 2 0 0 0-4 0v5a1 1 0 0 1-1 1H6a2 2 0 0 0-2 2v1a1 1 0 0 0 1 1"/><path d="M19 14H5l-1.973 6.767A1 1 0 0 0 4 22h16a1 1 0 0 0 .973-1.233z"/><path d="m8 22 1-4"/>"#,
    },
];

/// An icon's markup as an SVG file, in `color`.
pub fn glyph_svg(glyph: &str, color: &str) -> String {
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" color="{color}">{glyph}</svg>"#
    )
}

impl Tool {
    /// Its icon as an SVG file, in `color`.
    pub fn svg(&self, color: &str) -> String {
        glyph_svg(self.glyph, color)
    }
}

/// Text font size = pen size × this.
pub const TEXT_SIZE_FACTOR: f64 = 5.0;

/// The glyph size the size control picks for `tool`, or `None` for one whose size is not one.
pub fn font_size_for(tool: &str, size: f64) -> Option<f64> {
    match tool {
        // `Math.round`: halves go up.
        "text" | "callout" => Some((size * TEXT_SIZE_FACTOR + 0.5).floor()),
        "counter" => Some(counter_digit_size(counter_radius(size))),
        _ => None,
    }
}

/// The tool with this id.
pub fn tool(id: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.id == id)
}

/// Every tool, in the order `TOOL_IDS` declares them.
pub const TOOLS: [Tool; 21] = [
    Tool {
        id: "none",
        name: "No tool",
        keys: &["Escape"],
        glyph: r#"<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "pen",
        name: "Pen",
        keys: &["P"],
        glyph: r#"<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "brush",
        name: "Brush",
        keys: &["B"],
        glyph: r#"<path d="m11 10 3 3"/><path d="M6.5 21A3.5 3.5 0 1 0 3 17.5a2.62 2.62 0 0 1-.708 1.792A1 1 0 0 0 3 21z"/><path d="M9.969 17.031 21.378 5.624a1 1 0 0 0-3.002-3.002L6.967 14.031"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "highlighter",
        name: "Highlighter",
        keys: &["H"],
        glyph: r#"<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>"#,
        color: ColorRole::Highlight,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "line",
        name: "Line",
        keys: &["Shift+A"],
        glyph: r#"<path d="M7 17 17 7"/><circle cx="5.5" cy="18.5" r="2" fill="currentColor" stroke="none"/><circle cx="18.5" cy="5.5" r="2" fill="currentColor" stroke="none"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "arrow",
        name: "Arrow",
        keys: &["A"],
        glyph: r#"<path d="M5 19 14.5 9.5"/><path d="M19 5 9.5 7.5 16.5 14.5Z" fill="currentColor"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "rect",
        name: "Rectangle",
        keys: &["R"],
        glyph: r#"<rect width="18" height="18" x="3" y="3" rx="2"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "ellipse",
        name: "Ellipse",
        keys: &["O"],
        glyph: r#"<circle cx="12" cy="12" r="10"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "text",
        name: "Text",
        keys: &["T"],
        glyph: r#"<path d="M12 4v16"/><path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2"/><path d="M9 20h6"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Font,
    },
    Tool {
        id: "image",
        name: "Image",
        keys: &["K"],
        glyph: r#"<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "counter",
        name: "Counter",
        keys: &["C"],
        glyph: r#"<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Font,
    },
    Tool {
        id: "mosaic",
        name: "Mosaic",
        keys: &["M"],
        glyph: r#"<g fill="currentColor" stroke="none"><rect x="3.5" y="3.5" width="5" height="5" rx="1" opacity="1"/><rect x="9.5" y="3.5" width="5" height="5" rx="1" opacity="0.35"/><rect x="15.5" y="3.5" width="5" height="5" rx="1" opacity="0.7"/><rect x="3.5" y="9.5" width="5" height="5" rx="1" opacity="0.5"/><rect x="9.5" y="9.5" width="5" height="5" rx="1" opacity="1"/><rect x="15.5" y="9.5" width="5" height="5" rx="1" opacity="0.35"/><rect x="3.5" y="15.5" width="5" height="5" rx="1" opacity="0.8"/><rect x="9.5" y="15.5" width="5" height="5" rx="1" opacity="0.45"/><rect x="15.5" y="15.5" width="5" height="5" rx="1" opacity="1"/></g>"#,
        color: ColorRole::Background,
        size: SizeMeaning::Strength,
    },
    Tool {
        id: "eraser",
        name: "Eraser",
        keys: &["E"],
        glyph: r#"<path d="M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21"/><path d="m5.082 11.09 8.828 8.828"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Eraser,
    },
    Tool {
        id: "deleter",
        name: "Deleter",
        keys: &["D"],
        glyph: r#"<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "ruler",
        name: "Ruler",
        keys: &["U"],
        glyph: r#"<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2"/><path d="m11.5 9.5 2-2"/><path d="m8.5 6.5 2-2"/><path d="m17.5 15.5 2-2"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "spotlight",
        name: "Spotlight",
        keys: &["Shift+R"],
        glyph: r#"<path d="M12 13v1"/><path d="M17 2a1 1 0 0 1 1 1v4a3 3 0 0 1-.6 1.8l-.6.8A4 4 0 0 0 16 12v8a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2v-8a4 4 0 0 0-.8-2.4l-.6-.8A3 3 0 0 1 6 7V3a1 1 0 0 1 1-1z"/><path d="M6 6h12"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "callout",
        name: "Callout",
        keys: &["Shift+T"],
        glyph: r#"<path d="M14 14a2 2 0 0 0 2-2V8h-2"/><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M8 14a2 2 0 0 0 2-2V8H8"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Font,
    },
    Tool {
        id: "magnifier",
        name: "Magnifier",
        keys: &["Shift+K"],
        glyph: r#"<circle cx="11" cy="11" r="8"/><line x1="21" x2="16.65" y1="21" y2="16.65"/><line x1="11" x2="11" y1="8" y2="14"/><line x1="8" x2="14" y1="11" y2="11"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "stamp",
        name: "Stamp",
        keys: &["Shift+C"],
        glyph: r#"<path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"/><path d="M20 15.5a2.5 2.5 0 0 0-2.5-2.5h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1z"/><path d="M5 22h14"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "comment",
        name: "Comment",
        keys: &["N"],
        glyph: r#"<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
    Tool {
        id: "select",
        name: "Select",
        keys: &["V"],
        glyph: r#"<path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"/>"#,
        color: ColorRole::Color,
        size: SizeMeaning::Size,
    },
];
