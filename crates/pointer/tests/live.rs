//! The live painter: drawzee's own kinds painted, an app's own left to it, and the gesture
//! marks only where asked for.

use drawzee::pointer::history::{Event, History};
use drawzee::render::renderer::{PointerFrame, PointerPicture};
use drawzee_canvas::canvas2d::Canvas2d;
use drawzee_pointer::live::paint_live;

const W: i32 = 200;
const H: i32 = 200;

fn event(at: f64, kind: &str, button: Option<&str>) -> Event {
    Event {
        at,
        kind: kind.into(),
        x: 100.0,
        y: 100.0,
        button: button.map(Into::into),
        clicks: button.map(|_| 1),
        dx: None,
        dy: None,
        mods: Vec::new(),
        client: false,
        pressure: None,
    }
}

/// Paints `kind` at the middle with `history`, answering whether it claimed the pointer and
/// how many pixels inked within `r` of the middle and beyond it.
fn paint(kind: &str, history: &History, at_secs: f64, marks: bool) -> (bool, usize, usize) {
    let (claimed, near, far, _) = paint_as(kind, history, at_secs, marks, 1.0, None, &[], None);
    (claimed, near, far)
}

fn paint_as(
    kind: &str,
    history: &History,
    at_secs: f64,
    marks: bool,
    size: f64,
    picture: Option<&PointerPicture>,
    articulated: &[String],
    clearance: Option<f64>,
) -> (bool, usize, usize, f64) {
    let mut ctx = Canvas2d::new(W, H);
    let frame = PointerFrame {
        kind,
        history,
        at_secs,
        at: (100.0, 100.0),
        origin: (100.0, 100.0),
        proj: (1.0, 1.0),
        color: "#E01B32",
        over: (0.0, 0.0, f64::from(W), f64::from(H)),
        marks,
        articulated,
        clearance,
        size,
        picture,
    };
    let claimed = paint_live(&mut ctx, &frame);
    let px = ctx.pixels_rgba();
    let (mut near, mut far, mut nearest) = (0, 0, f64::INFINITY);
    for y in 0..H {
        for x in 0..W {
            if px[((y * W + x) * 4 + 3) as usize] < 24 {
                continue;
            }
            let d = f64::from((x - 100).pow(2) + (y - 100).pow(2)).sqrt();
            nearest = nearest.min(d);
            if d <= 12.0 {
                near += 1;
            } else {
                far += 1;
            }
        }
    }
    (claimed, near, far, nearest)
}

fn moved() -> History {
    let mut h = History::default();
    h.push(event(0.0, "move", None));
    h
}

#[test]
fn draws_its_own_kinds_and_leaves_the_rest() {
    let h = moved();
    for kind in ["aim", "laser", "arrowhead"] {
        let (claimed, near, _) = paint(kind, &h, 1.0, false);
        assert!(claimed, "{kind} is drawzee's");
        assert!(near > 20, "{kind} drew a body at the hotspot: {near}");
    }
    let (claimed, near, far) = paint("os", &h, 1.0, false);
    assert!(
        claimed && near + far == 0,
        "os is the machine's own arrow: nothing drawn"
    );
    let (claimed, near, far) = paint("ring", &h, 1.0, false);
    assert!(
        !claimed && near + far == 0,
        "an app's own kind is the app's"
    );
    let (claimed, _, _) = paint("", &h, 1.0, false);
    assert!(!claimed, "a hand that chose none is the plain dot's");
}

#[test]
fn ripples_round_a_press_only_where_marks_are_asked_for() {
    let mut h = moved();
    h.push(event(0.5, "down", Some("primary")));
    // A press held a moment: its ripple is out past the dot.
    let (_, _, plain) = paint("aim", &h, 0.7, false);
    let (_, _, marked) = paint("aim", &h, 0.7, true);
    assert_eq!(plain, 0, "no marks unless asked");
    assert!(marked > 20, "a ripple round the dot: {marked}");
    // Marks are drawn for a kind the app paints, too, under its body.
    let (claimed, _, far) = paint("ring", &h, 0.7, true);
    assert!(
        !claimed && far > 20,
        "the app's kind keeps its ripple: {far}"
    );
}

#[test]
fn a_bigger_pointer_is_drawn_bigger() {
    let h = moved();
    let (_, near, far, _) = paint_as("aim", &h, 1.0, false, 1.0, None, &[], None);
    let (_, near2, far2, _) = paint_as("aim", &h, 1.0, false, 2.0, None, &[], None);
    assert!(
        near2 + far2 > (near + far) * 3,
        "twice the size, about four times the ink: {} then {}",
        near + far,
        near2 + far2
    );
}

#[test]
fn ripples_clear_a_big_picture_of_the_machines_own_arrow() {
    let mut h = moved();
    h.push(event(0.5, "down", Some("primary")));
    let big = PointerPicture {
        src: "arrow".into(),
        width: 48.0,
        height: 60.0,
        hotspot: [0.0, 0.0],
    };
    // Only the ripple is drawn: `os` has no body, and the picture is the renderer's to lay.
    let (_, _, far, arrow) = paint_as("os", &h, 0.6, true, 1.0, None, &[], None);
    let (_, _, far_big, picture) = paint_as("os", &h, 0.6, true, 1.0, Some(&big), &[], None);
    assert!(far > 0 && far_big > 0, "a ripple either way");
    assert!(
        picture > arrow * 1.5,
        "round a picture three arrows tall it starts further out: {arrow} then {picture}"
    );
}

/// An app's kind says some gestures in its own body and takes up room of its own: its marks
/// leave those gestures to it and keep clear of the room it said.
#[test]
fn an_apps_kind_keeps_its_own_gestures_and_its_room() {
    let mut h = moved();
    h.push(event(0.5, "down", Some("primary")));
    let (_, _, far, plain) = paint_as("ring", &h, 0.6, true, 1.0, None, &[], None);
    assert!(far > 20, "a ripple round a kind that said nothing: {far}");
    let says = ["press.primary".to_string()];
    let (claimed, near, far, _) = paint_as("ring", &h, 0.6, true, 1.0, None, &says, None);
    assert!(
        !claimed && near + far == 0,
        "the press is the kind's own: no ripple"
    );
    let (_, _, far, roomy) = paint_as("ring", &h, 0.6, true, 1.0, None, &[], Some(40.0));
    assert!(far > 0, "still a ripple");
    assert!(
        roomy > plain * 1.5,
        "round a body forty points out it starts further out: {plain} then {roomy}"
    );
}

#[test]
fn the_dot_leaves_no_trail_however_far_it_is_dragged() {
    let mut h = History::default();
    h.push(event(0.0, "down", Some("primary")));
    for i in 1..=5 {
        let mut step = event(f64::from(i) * 0.03, "move", None);
        step.x = 100.0 - f64::from(i) * 15.0;
        h.push(step);
    }
    let (_, near, far) = paint("aim", &h, 0.16, false);
    assert!(near > 20, "the dot is drawn");
    assert_eq!(far, 0, "and nothing behind it");
}

/// A held press has no bound: a pointer's horizon is where its history was cleared, never its
/// own fade, or a press held longer than that stops being drawn while still down.
#[test]
fn keeps_a_parked_mark_through_a_drag_longer_than_any_fade() {
    let mut h = moved();
    h.push(event(0.5, "down", Some("primary")));
    // The kinds whose press the alphabet draws: a laser and an arrowhead say it in their body.
    for kind in ["aim", "os", "ring"] {
        let (_, _, far) = paint(kind, &h, 30.0, true);
        assert!(
            far > 20,
            "{kind} still shows the parked press at thirty seconds: {far}"
        );
    }
}
