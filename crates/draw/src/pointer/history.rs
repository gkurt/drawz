//! What the pointer has done, as the one input a cursor reads: `src/pointer/history.ts`'s
//! `PointerHistory`, the queries a cursor scene is built from.

#[derive(Clone, Debug)]
pub struct Event {
    pub at: f64,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub button: Option<String>,
    pub clicks: Option<i64>,
    pub dx: Option<f64>,
    pub dy: Option<f64>,
    pub mods: Vec<String>,
    /// Done by a peer rather than the user; its marks are dashed.
    pub client: bool,
    /// Stylus pressure, 0 to 1, where the device reports it. `None` is no notion of it, not
    /// zero.
    pub pressure: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct Press {
    pub at: f64,
    pub until: Option<f64>,
    pub x: f64,
    pub y: f64,
    pub up_x: f64,
    pub up_y: f64,
    pub button: String,
    pub clicks: i64,
    pub mods: Vec<String>,
    pub client: bool,
}

#[derive(Clone, Default)]
pub struct History {
    events: Vec<Event>,
    /// Every press paired with its release. Pairing walks the whole history, and a replay's
    /// is a whole session long, so it is kept until the events change.
    pressed: std::cell::OnceCell<Vec<Press>>,
}

/// The first index whose event is after `at` (`strict`) or at or after it.
fn first_from(events: &[Event], at: f64, strict: bool) -> usize {
    events.partition_point(|e| if strict { e.at <= at } else { e.at < at })
}

impl History {
    pub fn push(&mut self, mut event: Event) {
        if let Some(last) = self.events.last() {
            if event.at < last.at {
                event.at = last.at;
            }
        }
        self.events.push(event);
        self.pressed = Default::default();
    }

    /// A whole history at once, in time order, as a recorded session's tracks join into one.
    pub fn from_events(events: Vec<Event>) -> History {
        History {
            events,
            pressed: Default::default(),
        }
    }

    pub fn between(&self, from: f64, to: f64) -> impl Iterator<Item = &Event> {
        let start = first_from(&self.events, from, false);
        self.events[start..].iter().take_while(move |e| e.at <= to)
    }

    /// The last position at or before `at`.
    pub fn at(&self, at: f64) -> Option<&Event> {
        let i = first_from(&self.events, at, true);
        i.checked_sub(1).map(|i| &self.events[i])
    }

    /// Presses overlapping `[from, to]`, paired with their releases.
    pub fn presses(&self, from: f64, to: f64) -> Vec<Press> {
        self.pressed
            .get_or_init(|| self.pair())
            .iter()
            .filter(|p| p.at <= to && p.until.is_none_or(|u| u >= from))
            .cloned()
            .collect()
    }

    fn pair(&self) -> Vec<Press> {
        let mut presses: Vec<Press> = Vec::new();
        let mut open: std::collections::HashMap<String, usize> = Default::default();
        for e in &self.events {
            let button = e.button.clone().unwrap_or_else(|| "other".into());
            match e.kind.as_str() {
                "down" => {
                    // A wheel press opens nothing: it cannot be dragged and draws as a one-shot.
                    if button == "middle" {
                        continue;
                    }
                    open.insert(button.clone(), presses.len());
                    presses.push(Press {
                        at: e.at,
                        until: None,
                        x: e.x,
                        y: e.y,
                        up_x: e.x,
                        up_y: e.y,
                        button,
                        clicks: e.clicks.unwrap_or(1),
                        mods: e.mods.clone(),
                        client: e.client,
                    });
                }
                "up" => {
                    if let Some(i) = open.remove(&button) {
                        let p = &mut presses[i];
                        p.until = Some(e.at);
                        p.up_x = e.x;
                        p.up_y = e.y;
                    }
                }
                _ => {}
            }
        }
        presses
    }

    /// Drop what is older than `keep` seconds, sparing a `down` whose press is still held.
    pub fn trim(&mut self, now: f64, keep: f64) {
        let cutoff = now - keep;
        if self.events.first().is_none_or(|e| e.at >= cutoff) {
            return;
        }
        let mut open: std::collections::HashMap<String, usize> = Default::default();
        let mut spared = std::collections::HashSet::new();
        for (i, e) in self.events.iter().enumerate() {
            let button = e.button.clone().unwrap_or_else(|| "other".into());
            match e.kind.as_str() {
                "down" if button != "middle" => {
                    open.insert(button, i);
                }
                "up" => {
                    if let Some(down) = open.remove(&button) {
                        if e.at >= cutoff {
                            spared.insert(down);
                        }
                    }
                }
                _ => {}
            }
        }
        spared.extend(open.into_values());
        let mut i = 0;
        self.events.retain(|e| {
            let keep = e.at >= cutoff || spared.contains(&i);
            i += 1;
            keep
        });
        self.pressed = Default::default();
    }

    /// Scroll events coalesced into bursts: ticks closer than `gap` are one, stamped at the
    /// last tick and summed. Reads a gap back so a burst that began before `from` is whole.
    pub fn bursts(&self, from: f64, to: f64, gap: f64) -> Vec<Event> {
        let mut out: Vec<Event> = Vec::new();
        for e in self.between(from - gap, to) {
            if e.kind != "scroll" {
                continue;
            }
            if let Some(open) = out.last_mut() {
                if e.at - open.at <= gap {
                    open.at = e.at;
                    open.x = e.x;
                    open.y = e.y;
                    open.dx = Some(open.dx.unwrap_or(0.0) + e.dx.unwrap_or(0.0));
                    open.dy = Some(open.dy.unwrap_or(0.0) + e.dy.unwrap_or(0.0));
                    open.mods = e.mods.clone();
                    continue;
                }
            }
            out.push(e.clone());
        }
        out.retain(|b| b.at >= from);
        out
    }

    pub fn last_at(&self) -> Option<f64> {
        self.events.last().map(|e| e.at)
    }
}
