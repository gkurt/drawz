//! The arrowhead's heading and when it stops asking for frames. Every angle is a pure
//! function of the history at an instant.

use std::f64::consts::{FRAC_PI_2, PI};

use drawzee::pointer::history::{Event, History};
use drawzee_pointer::arrowhead::{
    arrowhead_animating, arrowhead_heading, ARROWHEAD_REST_RAD, ARROWHEAD_SECS,
};
use drawzee_pointer::renderers::{Frame, Over};

fn event(at: f64, kind: &str, x: f64, y: f64, button: Option<&str>) -> Event {
    Event {
        at,
        kind: kind.into(),
        x,
        y,
        button: button.map(Into::into),
        clicks: button.map(|_| 1),
        dx: None,
        dy: None,
        mods: Vec::new(),
        client: false,
        pressure: None,
    }
}

fn history(events: impl IntoIterator<Item = Event>) -> History {
    let mut h = History::default();
    for e in events {
        h.push(e);
    }
    h
}

/// A hand travelling at `pt_per_sec` along `+x` (or `+y`), sampled at 60Hz, ending at the
/// origin at `to`. Long enough to fill the heading's whole ease.
fn travel(to: f64, pt_per_sec: f64, along_y: bool) -> Vec<Event> {
    let step = pt_per_sec / 60.0;
    (0..=42)
        .rev()
        .map(|i| {
            let d = -f64::from(i) * step;
            let (x, y) = if along_y { (0.0, d) } else { (d, 0.0) };
            event(to - f64::from(i) / 60.0, "move", x, y, None)
        })
        .collect()
}

/// The heading of `h` at `at`, on a surface `unit` tile pixels to a point.
fn heading_on(h: &History, at: f64, unit: f64) -> f64 {
    arrowhead_heading(&Frame {
        history: h,
        at_secs: at,
        at: (0.0, 0.0),
        origin: (0.0, 0.0),
        unit,
        proj: (unit, unit),
        color: None,
        alpha: 1.0,
        over: Over {
            x: 0.0,
            y: 0.0,
            w: 640.0,
            h: 480.0,
        },
    })
}

fn heading(h: &History, at: f64) -> f64 {
    heading_on(h, at, 1.0)
}

/// Two headings compared as directions, since one can come out on either side of ±π.
fn apart(a: f64, b: f64) -> f64 {
    (a - b).sin().atan2((a - b).cos()).abs()
}

/// A bolt-upright pointer reads as a symbol of an arrow, not a cursor.
#[test]
fn rests_at_a_lean_not_bolt_upright() {
    assert!(
        ARROWHEAD_REST_RAD < 0.0,
        "leaning left, so the body falls away lower-right"
    );
    assert_eq!(heading(&History::default(), 1.0), ARROWHEAD_REST_RAD);
    let still = history([event(1.0, "move", 5.0, 5.0, None)]);
    assert_eq!(heading(&still, 1.0), ARROWHEAD_REST_RAD);
}

/// Being nudged around is not travelling.
#[test]
fn stays_at_rest_at_a_browsing_pace() {
    assert_eq!(
        heading(&history(travel(1.0, 150.0, false)), 1.0),
        ARROWHEAD_REST_RAD
    );
}

#[test]
fn points_where_it_is_going_at_speed() {
    // Canvas angles run 0 = east and the dart is authored pointing north.
    let east = heading(&history(travel(1.0, 2400.0, false)), 1.0);
    assert!(apart(east, FRAC_PI_2) < 0.01, "east: {east}");
    let south = heading(&history(travel(1.0, 2400.0, true)), 1.0);
    assert!(apart(south, PI) < 0.01, "south: {south}");
}

#[test]
fn leans_rather_than_snapping_in_between() {
    let lean = heading(&history(travel(1.0, 700.0, false)), 1.0);
    assert!(
        lean > 0.05 && lean < FRAC_PI_2 - 0.05,
        "leaned {lean:.2}rad"
    );
}

/// Why speed is divided by `unit`: one history is in frame pixels and another in points.
#[test]
fn answers_the_same_gesture_the_same_way_on_a_surface_of_another_scale() {
    let h = history(travel(1.0, 2400.0, false));
    let fine = heading_on(&h, 1.0, 1.0);
    let coarse = heading_on(&h, 1.0, 2.0);
    assert!(
        (fine - coarse).abs() < 0.001,
        "{fine} at 1×, {coarse} at 2×"
    );
}

/// A hand that stops sends nothing more, so the settle comes from the window sliding.
#[test]
fn settles_back_to_rest_once_the_hand_stops() {
    let h = history(travel(1.0, 2400.0, false));
    assert!(heading(&h, 1.0) > 1.0);
    assert!(heading(&h, 1.1) < heading(&h, 1.0), "already easing back");
    assert_eq!(
        heading(&h, 1.0 + ARROWHEAD_SECS + 0.02),
        ARROWHEAD_REST_RAD,
        "and home"
    );
}

/// The turn is what the eye follows, so it never happens between two frames.
#[test]
fn comes_round_to_a_new_direction_over_frames_never_in_one() {
    // A hand running east, then north from the same place.
    let (mut x, mut y) = (0.0, 0.0);
    let mut events = Vec::new();
    for f in 0..=120 {
        let at = f64::from(f) / 60.0;
        events.push(event(at, "move", x, y, None));
        if at < 1.0 {
            x += 2400.0 / 60.0;
        } else {
            y -= 2400.0 / 60.0;
        }
    }
    let h = history(events);
    let at = |f: i32| 1.0 + f64::from(f) / 60.0;
    let worst = (0..60)
        .map(|f| apart(heading(&h, at(f)), heading(&h, at(f + 1))))
        .fold(0.0, f64::max);
    assert!(worst < 0.15, "turned {worst:.3}rad in a single frame");
    // It starts slowly too, which is what reads as weight.
    let first = apart(heading(&h, at(0)), heading(&h, at(1)));
    assert!(
        first < worst / 3.0,
        "left at {first:.3}rad against a peak of {worst:.3}"
    );
    // A turn, not a refusal: a tenth of a second in it is still nearer where it was going.
    assert!(apart(heading(&h, 1.1), 0.0) > 0.6, "still coming round");
    assert!(
        apart(heading(&h, 1.0 + ARROWHEAD_SECS), 0.0) < 0.05,
        "and there"
    );
}

/// Pure in both arguments: what a scrubbed recording depends on.
#[test]
fn answers_an_instant_the_same_forwards_and_backwards() {
    let mut events = travel(1.0, 2400.0, false);
    events.extend(travel(2.0, 900.0, true));
    let h = history(events);
    let at = |i: usize| i as f64 * 0.02;
    let forwards: Vec<f64> = (0..120).map(|i| heading(&h, at(i))).collect();
    let mut backwards: Vec<f64> = (0..120).rev().map(|i| heading(&h, at(i))).collect();
    backwards.reverse();
    assert_eq!(forwards, backwards);
}

#[test]
fn stops_for_a_wing_parked_on_a_held_button() {
    let h = history([event(1.0, "down", 0.0, 0.0, Some("primary"))]);
    assert!(
        !arrowhead_animating(&h, 90.0),
        "parked, so nothing to redraw"
    );
}

#[test]
fn runs_while_a_released_wing_settles_and_then_stops() {
    let h = history([
        event(1.0, "down", 0.0, 0.0, Some("primary")),
        event(1.1, "up", 0.0, 0.0, Some("primary")),
    ]);
    assert!(arrowhead_animating(&h, 1.2));
    assert!(!arrowhead_animating(&h, 2.0));
}
