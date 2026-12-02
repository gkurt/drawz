//! The live painter: drawzee's own kinds painted, an app's own left to it, and the gesture
//! marks only where asked for.

use drawzee::pointer::history::{Event, History};
use drawzee::render::renderer::PointerFrame;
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
    }
}

/// Paints `kind` at the middle with `history`, answering whether it claimed the pointer and
/// how many pixels inked within `r` of the middle and beyond it.
fn paint(kind: &str, history: &History, at_secs: f64, marks: bool) -> (bool, usize, usize) {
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
    };
    let claimed = paint_live(&mut ctx, &frame);
    let px = ctx.pixels_rgba();
    let (mut near, mut far) = (0, 0);
    for y in 0..H {
        for x in 0..W {
            if px[((y * W + x) * 4 + 3) as usize] < 24 {
                continue;
            }
            let d = f64::from((x - 100).pow(2) + (y - 100).pow(2)).sqrt();
            if d <= 12.0 {
                near += 1;
            } else {
                far += 1;
            }
        }
    }
    (claimed, near, far)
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
