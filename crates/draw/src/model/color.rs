//! `model/color.ts`: hex colours with an optional alpha.

/// A colour's digits, lower-cased and expanded to six or eight, or `None` for anything that
/// is not a hex colour.
pub fn hex_digits(color: &str) -> Option<String> {
    let raw = color.trim();
    let raw = raw.strip_prefix('#').unwrap_or(raw).to_ascii_lowercase();
    if raw.is_empty() || !raw.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    match raw.len() {
        3 | 4 => Some(raw.chars().flat_map(|c| [c, c]).collect()),
        6 | 8 => Some(raw),
        _ => None,
    }
}

/// How opaque a colour is, `0..1`. Six digits is opaque, and so is anything unparseable: a
/// colour nobody can read must not read as invisible.
pub fn alpha_of(color: &str) -> f64 {
    match hex_digits(color) {
        Some(d) if d.len() == 8 => {
            u8::from_str_radix(&d[6..8], 16).map_or(1.0, |a| a as f64 / 255.0)
        }
        _ => 1.0,
    }
}

/// A colour's `#rrggbb` without its opacity. Unparseable colours are returned untouched.
pub fn opaque_of(color: &str) -> String {
    match hex_digits(color) {
        Some(d) => format!("#{}", &d[..6]),
        None => color.to_string(),
    }
}

/// `#rrggbbaa`, or plain `#rrggbb` when fully opaque, so folding an opacity of 1 into a
/// colour leaves it byte for byte what it was.
pub fn with_opacity(color: &str, alpha: f64) -> String {
    let Some(d) = hex_digits(color) else {
        return color.to_string();
    };
    let a = alpha.clamp(0.0, 1.0);
    if a >= 1.0 {
        return format!("#{}", &d[..6]);
    }
    format!("#{}{:02x}", &d[..6], (a * 255.0).round() as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_opacity_folds_into_the_digits_and_reads_back() {
        assert_eq!(with_opacity("#C8102E", 0.5), "#c8102e80");
        assert_eq!(with_opacity("#abc", 1.0), "#aabbcc");
        assert!((alpha_of("#c8102e80") - 128.0 / 255.0).abs() < 1e-12);
        assert_eq!(alpha_of("not a colour"), 1.0);
        assert_eq!(opaque_of("#c8102e80"), "#c8102e");
    }
}
