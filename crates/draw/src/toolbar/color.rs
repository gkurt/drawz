//! `toolbar/color.ts`: colour maths for a picker, hex in and hex out. Hex is what a drawing
//! stores; HSV is what the wheel is, HSL is what CSS is, RGB is what people paste.

use crate::model::color::{alpha_of, hex_digits, with_opacity};

/// Hue in `[0, 360)`, saturation and brightness in `[0, 1]`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Hsv {
    pub h: f64,
    pub s: f64,
    pub v: f64,
}

/// Hue in `[0, 360)`, saturation and lightness in `[0, 1]`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Hsl {
    pub h: f64,
    pub s: f64,
    pub l: f64,
}

/// `Math.round`: halves go up.
fn round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Channels in `0..=255`, opacity in `0..=1`. Opaque black for anything unreadable.
pub fn channels_of(hex: &str) -> (u8, u8, u8, f64) {
    let Some(digits) = hex_digits(hex) else {
        return (0, 0, 0, 1.0);
    };
    let at = |i: usize| u8::from_str_radix(&digits[i..i + 2], 16).unwrap_or(0);
    (at(0), at(2), at(4), alpha_of(hex))
}

/// Channels in `0..=255`, clamped and rounded, to `#rrggbb`, or `#rrggbbaa` short of opaque.
pub fn rgb_to_hex(r: f64, g: f64, b: f64, a: f64) -> String {
    let byte = |x: f64| round(x.clamp(0.0, 255.0)) as u8;
    with_opacity(
        &format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b)),
        a,
    )
}

/// To `#rrggbb`, or `#rrggbbaa` short of opaque.
pub fn hsv_to_hex(Hsv { h, s, v }: Hsv, a: f64) -> String {
    let f = |n: f64| {
        let k = (n + h / 60.0) % 6.0;
        round((v - v * s * k.min(4.0 - k).clamp(0.0, 1.0)) * 255.0)
    };
    rgb_to_hex(f(5.0), f(3.0), f(1.0), a)
}

/// A colour and its opacity.
pub fn hex_to_hsv(hex: &str) -> (Hsv, f64) {
    let (r, g, b, a) = channels_of(hex);
    let [r, g, b] = [r, g, b].map(|c| f64::from(c) / 255.0);
    let max = r.max(g).max(b);
    let d = max - r.min(g).min(b);
    let h = if d == 0.0 {
        0.0
    } else {
        let sixth = if max == r {
            ((g - b) / d) % 6.0
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        (sixth * 60.0 + 360.0) % 360.0
    };
    let s = if max == 0.0 { 0.0 } else { d / max };
    (Hsv { h, s, v: max }, a)
}

pub fn hsv_to_hsl(Hsv { h, s, v }: Hsv) -> Hsl {
    let l = v * (1.0 - s / 2.0);
    let edge = l.min(1.0 - l);
    let s = if edge == 0.0 { 0.0 } else { (v - l) / edge };
    Hsl { h, s, l }
}

pub fn hsl_to_hsv(Hsl { h, s, l }: Hsl) -> Hsv {
    let v = l + s * l.min(1.0 - l);
    let s = if v == 0.0 { 0.0 } else { 2.0 * (1.0 - l / v) };
    Hsv { h, s, v }
}

/// Black or white, whichever stands out against this colour, from the colour rather than a
/// theme, since a themed edge vanishes at one end of the scale. Opacity is ignored.
pub fn contrast_on(hex: &str) -> &'static str {
    let (r, g, b, _) = channels_of(hex);
    let luma = 0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b);
    if luma / 255.0 > 0.55 {
        "#000000"
    } else {
        "#ffffff"
    }
}

/// The models a colour can be typed, pasted or copied in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColorFormat {
    Hex,
    Rgb,
    Hsl,
    Hsb,
}

/// A colour written in `format`, so pasting it back into anything that reads that model gives
/// the colour back. HSB has no CSS form, so it is written the way design tools do.
pub fn format_color(format: ColorFormat, hex: &str) -> String {
    let (r, g, b, a) = channels_of(hex);
    let pct = |v: f64| format!("{}%", round(v * 100.0));
    let slash = if a >= 1.0 {
        String::new()
    } else {
        format!(" / {}", pct(a))
    };
    let (hsv, _) = hex_to_hsv(hex);
    match format {
        ColorFormat::Hex => with_opacity(hex, a),
        ColorFormat::Rgb => format!("rgb({r} {g} {b}{slash})"),
        ColorFormat::Hsl => {
            let Hsl { h, s, l } = hsv_to_hsl(hsv);
            format!("hsl({} {} {}{slash})", round(h), pct(s), pct(l))
        }
        ColorFormat::Hsb => {
            let Hsv { h, s, v } = hsv;
            format!("hsb({} {} {}{slash})", round(h), pct(s), pct(v))
        }
    }
}

#[derive(Clone, Copy)]
struct ColorArg {
    value: f64,
    percent: bool,
}

impl ColorArg {
    fn read(word: &str) -> Option<Self> {
        let digits = word.strip_suffix('%');
        let value: f64 = match digits.unwrap_or(word) {
            // `Number('')`, for a lone percent sign.
            "" => 0.0,
            number => number.parse().ok().filter(|n: &f64| n.is_finite())?,
        };
        let percent = digits.is_some();
        Some(Self {
            value: if percent { value / 100.0 } else { value },
            percent,
        })
    }

    /// A percent, or a number above one read as one.
    fn fraction(self) -> f64 {
        let whole = self.percent || self.value <= 1.0;
        (if whole {
            self.value
        } else {
            self.value / 100.0
        })
        .clamp(0.0, 1.0)
    }

    fn channel(self) -> f64 {
        if self.percent {
            self.value * 255.0
        } else {
            self.value
        }
    }
}

/// A colour read out of pasted text as `#rrggbb[aa]`, or `None`. The model is detected, not
/// asked for: a colour copied from another tool is written in that tool's model. A bare hex
/// without its `#` is accepted; anything else unrecognised is refused rather than guessed at.
pub fn parse_color(text: &str) -> Option<String> {
    let one = text.trim();
    if one.is_empty() || one.encode_utf16().count() > 64 {
        return None;
    }
    if let Some(digits) = hex_digits(one) {
        return Some(format!("#{digits}"));
    }
    let (kind, rest) = one.split_once('(')?;
    let inner = rest.strip_suffix(')').filter(|i| !i.contains(')'))?;
    // Commas, slashes and spaces are all one separator.
    let args = inner
        .split(|c: char| c == ',' || c == '/' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(ColorArg::read)
        .collect::<Option<Vec<_>>>()?;
    let (&[x, y, z], more) = args.split_first_chunk::<3>()?;
    let a = more.first().map_or(1.0, |w| w.fraction());
    match kind.to_ascii_lowercase().as_str() {
        "rgb" | "rgba" => Some(rgb_to_hex(x.channel(), y.channel(), z.channel(), a)),
        "hsl" | "hsla" => {
            let (h, s, l) = (x.value, y.fraction(), z.fraction());
            Some(hsv_to_hex(hsl_to_hsv(Hsl { h, s, l }), a))
        }
        "hsb" | "hsv" => {
            let (h, s, v) = (x.value, y.fraction(), z.fraction());
            Some(hsv_to_hex(Hsv { h, s, v }, a))
        }
        _ => None,
    }
}

/// How far one notch of the wheel moves brightness, saturation or opacity.
const NUDGE: f64 = 0.05;
/// Degrees per notch of hue, so a notch is a visible step of the ring.
pub const HUE_NUDGE: f64 = 6.0;

/// What a nudge starts from where there is no colour yet.
const UNSET: &str = "#ffffff";

fn nudged(from: f64, notches: i32) -> f64 {
    (from + f64::from(notches) * NUDGE).clamp(0.0, 1.0)
}

/// `value` some notches brighter, or darker for a negative number. White for no colour yet.
pub fn nudge_brightness(value: Option<&str>, notches: i32) -> String {
    let (cur, a) = hex_to_hsv(value.unwrap_or(UNSET));
    let v = nudged(cur.v, notches);
    hsv_to_hex(Hsv { v, ..cur }, a)
}

/// `value` some notches more opaque, or less for a negative number.
pub fn nudge_opacity(value: Option<&str>, notches: i32) -> String {
    let (cur, a) = hex_to_hsv(value.unwrap_or(UNSET));
    hsv_to_hex(cur, nudged(a, notches))
}

/// `value` some notches more saturated, or less for a negative number, at the wheel's `hue`
/// ([`working_hue`]), since a grey has none of its own.
pub fn nudge_saturation(value: Option<&str>, notches: i32, hue: f64) -> String {
    let (cur, a) = hex_to_hsv(value.unwrap_or(UNSET));
    let s = nudged(cur.s, notches);
    hsv_to_hex(Hsv { h: hue, s, ..cur }, a)
}

/// How precisely a colour of this saturation and brightness can say its hue, in degrees.
/// Eight-bit channels put a nearly grey colour's hues tens of degrees apart, so a hue read back
/// from one as "the user turned the ring" would spin the triangle.
fn hue_grain(s: f64, v: f64) -> f64 {
    let chroma = 255.0 * s * v;
    if chroma < 1.0 {
        360.0
    } else {
        (120.0 / chroma).min(360.0)
    }
}

fn hue_apart(a: f64, b: f64) -> f64 {
    ((a - b + 540.0) % 360.0 - 180.0).abs()
}

/// The hue a wheel shows and picks with: the one it was turned to, unless the colour has moved
/// somewhere the wheel is not (a typed hex, a preset). Held by the picker because a near-grey
/// colour has no hue to recover it from.
pub fn working_hue(held: Option<f64>, colour: Hsv) -> f64 {
    match held {
        Some(held)
            if held.is_finite() && hue_apart(colour.h, held) <= hue_grain(colour.s, colour.v) =>
        {
            held
        }
        _ => colour.h,
    }
}

/// A place in the shade triangle's `0..1` box.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// The shade triangle's corners in its `0..1` box, the pure hue at its tip, then white and
/// black: the same points cut its edge, read a pointer and place its thumb.
pub fn shade_corners(hue: f64) -> [Point; 3] {
    [0.0, 120.0, 240.0].map(|turn| {
        let (sin, cos) = (hue + turn).to_radians().sin_cos();
        Point {
            x: 0.5 + sin / 2.0,
            y: 0.5 - cos / 2.0,
        }
    })
}

/// The colour at a point of the triangle, at `hue`: barycentric against pure hue, white and
/// black. A point outside clamps corner-wise, so a drag off an edge keeps picking along it.
pub fn shade_at(hue: f64, fx: f64, fy: f64) -> Hsv {
    let [a, b, c] = shade_corners(hue);
    // Never zero: the corners are always a third of a turn apart.
    let d = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    let wa = (((b.y - c.y) * (fx - c.x) + (c.x - b.x) * (fy - c.y)) / d).max(0.0);
    let wb = (((c.y - a.y) * (fx - c.x) + (a.x - c.x) * (fy - c.y)) / d).max(0.0);
    let wc = (1.0 - wa - wb).max(0.0);
    // At least one, since `wc` makes up whatever the others leave.
    let sum = wa + wb + wc;
    let v = (wa + wb) / sum;
    let s = if v > 0.0 { wa / sum / v } else { 0.0 };
    Hsv { h: hue, s, v }
}

/// [`shade_at`] the other way about, for the thumb.
pub fn shade_point(Hsv { h, s, v }: Hsv) -> Point {
    let [a, b, c] = shade_corners(h);
    let (wa, wb, wc) = (s * v, (1.0 - s) * v, 1.0 - v);
    Point {
        x: a.x * wa + b.x * wb + c.x * wc,
        y: a.y * wa + b.y * wb + c.y * wc,
    }
}
