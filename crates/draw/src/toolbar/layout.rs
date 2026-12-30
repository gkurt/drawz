//! `toolbar/layout.ts`: which tools a bar shows, in what order, and which stand behind one key.

/// A key's tools: one, or several stacked behind it, of which it wears [`worn_tool`].
pub type ToolStack = &'static [&'static str];

/// Every tool, in groups with a separator between each two, the kinds of one thing stacked
/// behind one key.
pub const DEFAULT_TOOLS: &[&[ToolStack]] = &[&[
    &["none"],
    &["select"],
    &["brush", "pen", "highlighter"],
    &["arrow", "line"],
    &["ellipse", "rect"],
    &["mosaic", "spotlight", "magnifier", "ruler"],
    &["text", "callout"],
    &["image"],
    &["counter", "stamp"],
    &["comment"],
    &["eraser", "deleter"],
]];

/// The tool a stack's key wears: the one in hand if it is one of the stack, else the `last` of
/// the stack in hand, else its first. `None` for an empty stack only.
pub fn worn_tool<'a>(
    stack: &[&'a str],
    in_hand: Option<&str>,
    last: Option<&str>,
) -> Option<&'a str> {
    let member = |id: &str| stack.iter().copied().find(|t| *t == id);
    in_hand
        .and_then(member)
        .or_else(|| last.and_then(member))
        .or(stack.first().copied())
}
