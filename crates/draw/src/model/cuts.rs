//! `model/cuts.ts`: the spans an eraser took out of a rule-drawn outline, as intervals of the
//! outline's own parameter.

/// One erased span of an outline: `[from, to]` in the outline's parameter, `from < to`.
pub type OutlineCut = [f64; 2];

/// How close two spans have to come to be one: a cut ending where the next begins is one cut.
const TOUCH: f64 = 1e-6;

/// Spans sorted, clamped to 0..1, empty ones dropped, and overlapping or touching ones merged.
pub fn merge_cuts(cuts: &[OutlineCut]) -> Vec<OutlineCut> {
    let mut sorted: Vec<OutlineCut> = cuts
        .iter()
        .map(|&[a, b]| [a.min(b).max(0.0), a.max(b).min(1.0)])
        .filter(|[a, b]| b - a > TOUCH)
        .collect();
    sorted.sort_by(|p, q| p[0].total_cmp(&q[0]));
    let mut out: Vec<OutlineCut> = Vec::new();
    for span in sorted {
        match out.last_mut() {
            Some(last) if span[0] <= last[1] + TOUCH => last[1] = last[1].max(span[1]),
            _ => out.push(span),
        }
    }
    out
}

/// What is left of the outline: the complement of `cuts` within 0..1, in order.
pub fn kept_spans(cuts: &[OutlineCut]) -> Vec<OutlineCut> {
    let mut out = Vec::new();
    let mut at = 0.0;
    for [a, b] in merge_cuts(cuts) {
        if a - at > TOUCH {
            out.push([at, a]);
        }
        at = b;
    }
    if 1.0 - at > TOUCH {
        out.push([at, 1.0]);
    }
    out
}

/// Whether parameter `u` falls in an erased span.
pub fn in_cut(u: f64, cuts: &[OutlineCut]) -> bool {
    cuts.iter().any(|&[a, b]| u >= a && u <= b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_kept_is_the_complement_of_the_merged_cuts() {
        assert_eq!(
            kept_spans(&[[0.6, 0.4], [0.5, 0.7], [0.9, 1.2]]),
            vec![[0.0, 0.4], [0.7, 0.9]]
        );
        assert_eq!(kept_spans(&[]), vec![[0.0, 1.0]]);
        assert!(in_cut(0.5, &[[0.4, 0.6]]) && !in_cut(0.7, &[[0.4, 0.6]]));
    }
}
