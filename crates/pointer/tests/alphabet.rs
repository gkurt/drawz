//! The gesture alphabet: which letter a mark is, where its layers sit, and which of them a
//! pointer that says a letter itself leaves alone.

use std::collections::HashSet;

use drawzee_canvas::canvas2d::Canvas2d;
use drawzee_pointer::alphabet::{
    draw_mouse_mark, gesture_of, radii_for, sector_of, Footprint, Gesture, Mark, MarkKind, Phase,
    ARROW_CLEARANCE_PT,
};

const W: i32 = 120;
const AT: (f64, f64) = (60.0, 60.0);
const PLAIN: Footprint = Footprint {
    clearance: ARROW_CLEARANCE_PT,
};

fn press(button: Option<&str>) -> Mark {
    Mark {
        kind: MarkKind::Press,
        phase: Phase::Out,
        progress: 1.0,
        x: 0.0,
        y: 0.0,
        button: button.map(Into::into),
        clicks: 1,
        dx: 0.0,
        dy: 0.0,
        mods: Vec::new(),
        client: false,
    }
}

fn own(letters: &[Gesture]) -> HashSet<Gesture> {
    letters.iter().copied().collect()
}

/// The inked pixels of `mark` drawn round the middle, by whole-point distance from it.
fn rings(mark: &Mark, articulated: &HashSet<Gesture>) -> Vec<usize> {
    let mut ctx = Canvas2d::new(W, W);
    draw_mouse_mark(&mut ctx, mark, AT, 1.0, PLAIN, articulated);
    let px = ctx.pixels_rgba();
    let mut by_radius = vec![0; W as usize];
    for y in 0..W {
        for x in 0..W {
            if px[((y * W + x) * 4 + 3) as usize] < 24 {
                continue;
            }
            let d = f64::from((x - 60).pow(2) + (y - 60).pow(2)).sqrt();
            by_radius[d.round() as usize] += 1;
        }
    }
    by_radius
}

fn ink(rings: &[usize], from: usize, to: usize) -> usize {
    rings[from..=to].iter().sum()
}

/// Radius means "which layer", so the layers stay ordered as the footprint grows.
#[test]
fn keeps_its_layers_ordered_and_outside_the_pointer_at_every_footprint() {
    for clearance in [ARROW_CLEARANCE_PT, 20.0, 55.0, 120.0] {
        let r = radii_for(Footprint { clearance });
        assert!(
            r.start >= clearance,
            "a press at {clearance}pt opens inside the pointer"
        );
        assert!(r.park > r.start, "a press must expand");
        assert!(
            r.released > r.park,
            "a release must carry further than the park"
        );
        assert!(
            r.wheel > r.park,
            "the wheel's ring sits outside the buttons'"
        );
        assert!(r.halo > r.released, "the modifier halo is outermost");
    }
}

#[test]
fn faces_the_primary_west_and_the_secondary_east_and_rings_an_unhanded_press() {
    assert_eq!(
        sector_of(&press(Some("primary"))),
        Some(std::f64::consts::PI)
    );
    assert_eq!(sector_of(&press(Some("secondary"))), Some(0.0));
    assert_eq!(sector_of(&press(Some("other"))), None);
}

#[test]
fn gives_every_mark_exactly_one_letter() {
    assert_eq!(gesture_of(&press(Some("primary"))), Gesture::PressPrimary);
    assert_eq!(
        gesture_of(&press(Some("secondary"))),
        Gesture::PressSecondary
    );
    assert_eq!(gesture_of(&press(Some("middle"))), Gesture::PressMiddle);
    let wheel = Mark {
        kind: MarkKind::Wheel,
        ..press(None)
    };
    assert_eq!(gesture_of(&wheel), Gesture::PressMiddle);
    let scroll = Mark {
        kind: MarkKind::Scroll,
        phase: Phase::Burst,
        ..press(None)
    };
    assert_eq!(gesture_of(&scroll), Gesture::Scroll);
    // An unhanded press draws as the unmarked ring, but for coverage it is a press.
    assert_eq!(gesture_of(&press(Some("other"))), Gesture::PressPrimary);
}

#[test]
fn draws_a_letter_unless_the_pointer_says_it_itself() {
    let primary = press(Some("primary"));
    assert!(
        ink(&rings(&primary, &own(&[])), 0, 59) > 20,
        "an unarticulated press draws its arc"
    );
    assert_eq!(
        ink(&rings(&primary, &own(&[Gesture::PressPrimary])), 0, 59),
        0,
        "the pointer said it draws primary presses"
    );
}

/// Partial articulation is the normal case: a body that only knows the primary click keeps
/// the generic mark for the rest.
#[test]
fn still_draws_the_letters_the_pointer_did_not_claim() {
    let says = own(&[Gesture::PressPrimary]);
    assert!(
        ink(&rings(&press(Some("secondary")), &says), 0, 59) > 20,
        "secondary was never claimed"
    );
    let scroll = Mark {
        kind: MarkKind::Scroll,
        phase: Phase::Burst,
        progress: 0.2,
        dy: 4.0,
        ..press(None)
    };
    assert!(
        ink(&rings(&scroll, &says), 0, 59) > 10,
        "scroll was never claimed either"
    );
}

/// The halo is its own letter on its own layer, so a body taking over the button does not
/// take the modifier ring down with it.
#[test]
fn keeps_the_modifier_halo_up_when_only_the_button_is_said() {
    let held = Mark {
        mods: vec!["cmd".into()],
        ..press(Some("primary"))
    };
    let halo = radii_for(PLAIN).halo as usize;
    let drawn = rings(&held, &own(&[Gesture::PressPrimary]));
    assert!(ink(&drawn, halo - 3, halo + 3) > 20, "the halo is drawn");
    assert_eq!(
        ink(&drawn, 0, halo - 4) + ink(&drawn, halo + 4, 59),
        0,
        "and nothing else"
    );
    let drawn = rings(&held, &own(&[Gesture::PressPrimary, Gesture::Modifier]));
    assert_eq!(
        ink(&drawn, 0, 59),
        0,
        "a body that says modifiers takes the halo too"
    );
}

/// A held press is still true, so its halo does not fade or a long ⌘-drag loses its ring.
#[test]
fn holds_the_halo_at_full_strength_while_a_press_is_held() {
    let halo = radii_for(PLAIN).halo as usize;
    let fresh = Mark {
        mods: vec!["cmd".into()],
        progress: 0.0,
        ..press(Some("primary"))
    };
    let held = Mark {
        phase: Phase::Held,
        ..fresh.clone()
    };
    let at_start = ink(&rings(&fresh, &own(&[])), halo - 3, halo + 3);
    let held = ink(&rings(&held, &own(&[])), halo - 3, halo + 3);
    assert!(held > 20, "a held press keeps its halo: {held}");
    assert!(held >= at_start, "no fainter than when it began");
}

/// Stroke style, never hue: drawn over unknown content, a client's mark has to survive
/// greyscale.
#[test]
fn dashes_a_clients_mark_and_not_the_operators() {
    let mine = ink(&rings(&press(Some("primary")), &own(&[])), 0, 59);
    let theirs = Mark {
        client: true,
        ..press(Some("primary"))
    };
    let theirs = ink(&rings(&theirs, &own(&[])), 0, 59);
    assert!(theirs > 0, "a client's press is drawn");
    assert!(
        (theirs as f64) < mine as f64 * 0.8,
        "with gaps in it: {mine} solid, {theirs} dashed"
    );
}
