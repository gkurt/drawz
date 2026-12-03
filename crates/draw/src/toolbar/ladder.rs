//! `toolbar/ladder.ts`: the attachment ladder as a panel draws it, the rows it shows, how
//! faint each one is, and the picture a rung wears.

/// How many rungs show on each side of the current one.
pub const PEEK_DEPTH: i32 = 2;

/// The rows a panel draws: the current rung and its peeks either side.
pub const PEEK_ROWS: usize = (PEEK_DEPTH * 2 + 1) as usize;

/// How strongly a row `offset` rungs from the current one shows, `0..1`: full, fading to
/// nothing past [`PEEK_DEPTH`].
pub fn peek_strength(offset: i32) -> f64 {
    let d = offset.abs();
    if d == 0 {
        return 1.0;
    }
    if d > PEEK_DEPTH {
        return 0.0;
    }
    0.5 / f64::from(d)
}

/// The rows a panel draws, innermost first, always the same number with the current rung in
/// the middle and `None` where the ladder runs out: the row being read never moves, and the
/// current rung never drifts into the fade.
pub fn ladder_window<T>(rungs: &[T], index: usize) -> Vec<(Option<&T>, i32)> {
    (-PEEK_DEPTH..=PEEK_DEPTH)
        .rev()
        .map(|offset| {
            let at = index as i64 + i64::from(offset);
            let rung = usize::try_from(at).ok().and_then(|i| rungs.get(i));
            (rung, offset)
        })
        .collect()
}

/// The picture a rung wears.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RungIcon {
    Screen,
    Window,
    Text,
    Button,
    Element,
    Mark,
}

impl RungIcon {
    pub fn as_str(self) -> &'static str {
        match self {
            RungIcon::Screen => "screen",
            RungIcon::Window => "window",
            RungIcon::Text => "text",
            RungIcon::Button => "button",
            RungIcon::Element => "element",
            RungIcon::Mark => "mark",
        }
    }
}

/// A rung's picture from its `kind` (`screen` | `window` | `element` | `mark`) and role: an
/// accessibility role from any platform (macOS's `AXButton`, ARIA's `button`), grouped, since a
/// picture per role is a picture nobody reads. An unknown kind is an element.
pub fn rung_icon(kind: &str, role: Option<&str>) -> RungIcon {
    match kind {
        "screen" => return RungIcon::Screen,
        "window" => return RungIcon::Window,
        "mark" => return RungIcon::Mark,
        _ => {}
    }
    let r = role.unwrap_or("");
    let r = r.strip_prefix("AX").unwrap_or(r).to_ascii_lowercase();
    match r.as_str() {
        "textfield" | "textarea" | "statictext" | "securetextfield" | "combobox" | "textbox"
        | "searchbox" | "heading" | "paragraph" | "text" => RungIcon::Text,
        "button" | "menubutton" | "checkbox" | "radiobutton" | "radio" | "popupbutton"
        | "toggle" | "switch" | "menuitem" | "link" | "tab" | "option" => RungIcon::Button,
        _ => RungIcon::Element,
    }
}
