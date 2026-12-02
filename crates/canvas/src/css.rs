//! CSS colour and font strings, the two things a plugin hands a canvas as text.

use skia_safe::{font_style, Color4f, FontStyle};

/// A CSS colour as premultiplication-free RGBA in 0..1, or `None` for one this parser does
/// not read (a canvas keeps its previous style on an unreadable assignment, and so does the replayer).
pub fn color(s: &str) -> Option<Color4f> {
    let s = s.trim();
    if let Some(hex) = s.strip_prefix('#') {
        let v: Vec<u8> = hex
            .chars()
            .map(|c| c.to_digit(16).map(|d| d as u8))
            .collect::<Option<_>>()?;
        let (r, g, b, a) = match v.len() {
            3 => (v[0] * 17, v[1] * 17, v[2] * 17, 255),
            4 => (v[0] * 17, v[1] * 17, v[2] * 17, v[3] * 17),
            6 => (v[0] * 16 + v[1], v[2] * 16 + v[3], v[4] * 16 + v[5], 255),
            8 => (
                v[0] * 16 + v[1],
                v[2] * 16 + v[3],
                v[4] * 16 + v[5],
                v[6] * 16 + v[7],
            ),
            _ => return None,
        };
        return Some(Color4f::new(
            r as f32 / 255.0,
            g as f32 / 255.0,
            b as f32 / 255.0,
            a as f32 / 255.0,
        ));
    }
    let lower = s.to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("rgba(")
        .or_else(|| lower.strip_prefix("rgb("))
    {
        let parts = args(inner.trim_end_matches(')'));
        if parts.len() < 3 {
            return None;
        }
        let chan = |p: &str| -> Option<f32> {
            if let Some(pct) = p.strip_suffix('%') {
                pct.trim().parse::<f32>().ok().map(|v| v / 100.0)
            } else {
                p.trim().parse::<f32>().ok().map(|v| v / 255.0)
            }
        };
        let a = parts.get(3).map(|p| alpha(p)).unwrap_or(Some(1.0))?;
        return Some(Color4f::new(
            chan(&parts[0])?,
            chan(&parts[1])?,
            chan(&parts[2])?,
            a,
        ));
    }
    if let Some(inner) = lower
        .strip_prefix("hsla(")
        .or_else(|| lower.strip_prefix("hsl("))
    {
        let parts = args(inner.trim_end_matches(')'));
        if parts.len() < 3 {
            return None;
        }
        let h = parts[0]
            .trim()
            .trim_end_matches("deg")
            .parse::<f32>()
            .ok()?;
        let sat = parts[1].trim().trim_end_matches('%').parse::<f32>().ok()? / 100.0;
        let light = parts[2].trim().trim_end_matches('%').parse::<f32>().ok()? / 100.0;
        let a = parts.get(3).map(|p| alpha(p)).unwrap_or(Some(1.0))?;
        let (r, g, b) = hsl_to_rgb(h, sat, light);
        return Some(Color4f::new(r, g, b, a));
    }
    match lower.as_str() {
        "transparent" => Some(Color4f::new(0.0, 0.0, 0.0, 0.0)),
        "black" => Some(Color4f::new(0.0, 0.0, 0.0, 1.0)),
        "white" => Some(Color4f::new(1.0, 1.0, 1.0, 1.0)),
        "red" => Some(Color4f::new(1.0, 0.0, 0.0, 1.0)),
        "green" => Some(Color4f::new(0.0, 0.5, 0.0, 1.0)),
        "blue" => Some(Color4f::new(0.0, 0.0, 1.0, 1.0)),
        "yellow" => Some(Color4f::new(1.0, 1.0, 0.0, 1.0)),
        "gray" | "grey" => Some(Color4f::new(0.5, 0.5, 0.5, 1.0)),
        _ => None,
    }
}

/// The comma or space separated arguments of a functional colour, `/` treated as a separator too.
fn args(inner: &str) -> Vec<String> {
    inner
        .split(|c: char| c == ',' || c == '/' || c.is_whitespace())
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect()
}

fn alpha(p: &str) -> Option<f32> {
    let p = p.trim();
    if let Some(pct) = p.strip_suffix('%') {
        pct.parse::<f32>().ok().map(|v| (v / 100.0).clamp(0.0, 1.0))
    } else {
        p.parse::<f32>().ok().map(|v| v.clamp(0.0, 1.0))
    }
}

fn hsl_to_rgb(h: f32, s: f32, l: f32) -> (f32, f32, f32) {
    let h = ((h % 360.0) + 360.0) % 360.0 / 360.0;
    if s == 0.0 {
        return (l, l, l);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let f = |mut t: f32| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    (f(h + 1.0 / 3.0), f(h), f(h - 1.0 / 3.0))
}

/// What a canvas `font` string asks for. Only the parts Skia can act on.
#[derive(Clone, Debug, PartialEq)]
pub struct FontSpec {
    pub size: f32,
    /// The families to try, in the order the string names them, up to the first generic
    /// sans (which is the platform default and ends the list). Named as written: a face
    /// registered under a generic's name answers it before [`platform_family`] does.
    pub families: Vec<String>,
    pub style: FontStyle,
}

impl Eq for FontSpec {}

impl std::hash::Hash for FontSpec {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.size.to_bits().hash(state);
        self.families.hash(state);
        self.style.weight().hash(state);
        (self.style.slant() as i32).hash(state);
    }
}

/// The macOS UI face (SF) as Core Text names it, the one family name that finds it.
const SYSTEM_UI: &str = ".AppleSystemUIFont";

/// The face the platform is asked for when `family` is a CSS generic: what WebKit draws it in.
/// Asked only after the faces registered on the canvas, so one registered as `system-ui`
/// answers `system-ui` on every platform rather than only where SF is missing. SF exists only
/// on macOS, so elsewhere the list falls through, as `match_family_style` finds no such name.
pub fn platform_family(family: &str) -> &str {
    match family.to_ascii_lowercase().as_str() {
        "system-ui" | "-apple-system" | "blinkmacsystemfont" | "ui-sans-serif" => SYSTEM_UI,
        "serif" | "ui-serif" => "Times",
        "monospace" | "ui-monospace" => "Menlo",
        _ => family,
    }
}

/// `[style] [weight] <size>px <family>[, fallback...]`. Missing size is the canvas default of 10px.
pub fn font(s: &str) -> FontSpec {
    let mut size = 10.0f32;
    let mut weight = font_style::Weight::NORMAL;
    let mut slant = font_style::Slant::Upright;
    let mut rest = Vec::new();
    let mut seen_size = false;
    for token in s.split_whitespace() {
        if seen_size {
            rest.push(token);
            continue;
        }
        let lower = token.to_ascii_lowercase();
        if let Some(px) = lower.strip_suffix("px") {
            if let Ok(v) = px.parse::<f32>() {
                size = v;
                seen_size = true;
                continue;
            }
        }
        match lower.as_str() {
            "bold" => weight = font_style::Weight::BOLD,
            "italic" | "oblique" => slant = font_style::Slant::Italic,
            "normal" | "lighter" | "bolder" | "small-caps" => {}
            w if w.len() == 3 && w.ends_with("00") => {
                if let Ok(n) = w.parse::<i32>() {
                    weight = font_style::Weight::from(n);
                }
            }
            _ => {}
        }
    }
    let mut families: Vec<String> = Vec::new();
    let joined = rest.join(" ");
    for name in joined.split(',') {
        let name = name.trim().trim_matches(|c| c == '"' || c == '\'');
        match name.to_ascii_lowercase().as_str() {
            "" => continue,
            "sans-serif" | "cursive" | "fantasy" => break,
            _ => {}
        }
        if !families.iter().any(|f| f.eq_ignore_ascii_case(name)) {
            families.push(name.to_string());
        }
    }
    FontSpec {
        size,
        families,
        style: FontStyle::new(weight, font_style::Width::NORMAL, slant),
    }
}
