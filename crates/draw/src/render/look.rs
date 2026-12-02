//! `render/look.ts`: what the app chooses of how the drawing's own chrome looks and which faces
//! its text is set in. One per process, as a page has one: set it before the first paint, and
//! repaint after setting it again.

use std::sync::{Arc, RwLock};

use crate::render::fonts::{MONO_FONT_FAMILY, SANS_FONT_FAMILY, TEXT_FONT_FAMILY};

#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    /// The one accent the screen carries: the selection's frame and handles, the caret and
    /// the grid. Six hex digits, since a see-through tint is made from it.
    pub accent: String,
    /// A handle's face at rest.
    pub handle: String,
    /// A handle's face under the pointer, tinting in from [`Look::handle`].
    pub hover: String,
    /// A pointer nobody paints, as a dot.
    pub dot: String,
    /// Each face text can be set in, as a CSS font stack. Every peer must resolve them to the
    /// same faces, or the same words wrap differently: a face the app names, it ships.
    pub hand: String,
    pub sans: String,
    pub mono: String,
}

impl Default for Look {
    fn default() -> Self {
        Look {
            accent: "#8369B8".into(),
            handle: "#ffffff".into(),
            hover: "#e4dcf9".into(),
            dot: "#E5484D".into(),
            hand: TEXT_FONT_FAMILY.into(),
            sans: SANS_FONT_FAMILY.into(),
            mono: MONO_FONT_FAMILY.into(),
        }
    }
}

impl Look {
    /// The accent's channels, 0–255; the default's for one that is not six hex digits.
    pub fn accent_rgb(&self) -> (f64, f64, f64) {
        hex_rgb(&self.accent).unwrap_or((131.0, 105.0, 184.0))
    }
}

fn hex_rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let digits = hex.strip_prefix('#')?;
    if digits.len() != 6 {
        return None;
    }
    let channel = |i: usize| {
        u8::from_str_radix(digits.get(i..i + 2)?, 16)
            .ok()
            .map(f64::from)
    };
    Some((channel(0)?, channel(2)?, channel(4)?))
}

static LOOK: RwLock<Option<Arc<Look>>> = RwLock::new(None);

/// The look paints use now.
pub fn look() -> Arc<Look> {
    LOOK.read().ok().and_then(|l| l.clone()).unwrap_or_default()
}

/// Paint in `look` from now on. What was painted before keeps the old one until repainted.
pub fn set_look(look: Look) {
    if let Ok(mut l) = LOOK.write() {
        *l = Some(Arc::new(look));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_accent_that_is_not_six_digits_reads_as_the_default() {
        let mut l = Look::default();
        let fallback = l.accent_rgb();
        l.accent = "#abc".into();
        assert_eq!(l.accent_rgb(), fallback);
        l.accent = "#102030".into();
        assert_eq!(l.accent_rgb(), (16.0, 32.0, 48.0));
    }
}
