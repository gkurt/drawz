//! `model/clock.ts`: the stamp every field of the document is merged by.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

/// A Lamport counter tagged with its author: a total order across peers with no shared clock.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Stamp {
    pub c: f64,
    pub a: String,
}

/// Order two stamps: by counter, then by author id.
pub fn compare_stamp(x: &Stamp, y: &Stamp) -> Ordering {
    x.c.partial_cmp(&y.c)
        .filter(|o| o.is_ne())
        .unwrap_or_else(|| x.a.cmp(&y.a))
}

/// True when `x` is strictly newer than `y`.
pub fn is_newer(x: &Stamp, y: &Stamp) -> bool {
    compare_stamp(x, y) == Ordering::Greater
}
