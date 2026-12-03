//! `render/handoff.ts`: a resolved scene handed to the renderer a change at a time. The page
//! sends what moved since the last frame ([`Handoff`]); this keeps the rest by id, so a frame
//! where one mark moves costs that mark's new transform, not the whole drawing again. The
//! live layer comes whole each frame but for what only grows: its pointers' histories, which
//! come as the events pushed since the last, and the strokes being drawn, which come as the
//! points past those already held ([`LiveFrame`], kept by [`HandedLive`]).

use std::collections::HashMap;

use crate::pointer::history::{Event, History};
use serde::Deserialize;

use crate::model::shapes::{Geometry, Point, Shape, ShapeType, Style, Transform};
use crate::render::renderer::{LiveLayer, LivePointer, PointerPicture};

/// One frame's change: the fields of each shape that changed, and the paint order whenever it
/// did (a shape added, removed or restacked). A shape missing from a new order is gone.
#[derive(Debug, Default, Deserialize)]
pub struct Handoff {
    #[serde(default)]
    pub put: Vec<ShapePatch>,
    #[serde(default)]
    pub order: Option<Vec<String>>,
}

/// A shape's changed fields. A shape the scene does not hold yet comes whole.
#[derive(Debug, Deserialize)]
pub struct ShapePatch {
    pub id: String,
    #[serde(rename = "type", default)]
    pub kind: Option<ShapeType>,
    #[serde(default)]
    pub transform: Option<Transform>,
    #[serde(default)]
    pub geometry: Option<Geometry>,
    #[serde(default)]
    pub style: Option<Style>,
    #[serde(default)]
    pub z: Option<String>,
}

impl ShapePatch {
    /// The fields laid over `shape`.
    fn onto(self, shape: &mut Shape) {
        if let Some(kind) = self.kind {
            shape.kind = kind;
        }
        if let Some(transform) = self.transform {
            shape.transform = transform;
        }
        if let Some(geometry) = self.geometry {
            shape.geometry = geometry;
        }
        if let Some(style) = self.style {
            shape.style = style;
        }
        if let Some(z) = self.z {
            shape.z = z;
        }
    }

    /// The shape it names whole. `None` for a patch to a shape never handed over.
    fn whole(self) -> Option<Shape> {
        Some(Shape {
            id: self.id,
            kind: self.kind?,
            transform: self.transform?,
            geometry: self.geometry?,
            style: self.style?,
            z: self.z.unwrap_or_default(),
        })
    }
}

/// The scene as handed over so far, in paint order.
#[derive(Debug, Default)]
pub struct HandedScene {
    shapes: Vec<Shape>,
    at: HashMap<String, usize>,
}

impl HandedScene {
    /// What to paint, in order.
    pub fn shapes(&self) -> &[Shape] {
        &self.shapes
    }

    /// One frame's change applied.
    pub fn apply(&mut self, handoff: Handoff) {
        let Handoff { put, order } = handoff;
        let Some(order) = order else {
            for patch in put {
                if let Some(&i) = self.at.get(&patch.id) {
                    patch.onto(&mut self.shapes[i]);
                }
            }
            return;
        };
        let mut held: HashMap<String, Shape> =
            self.shapes.drain(..).map(|s| (s.id.clone(), s)).collect();
        for patch in put {
            match held.get_mut(&patch.id) {
                Some(shape) => patch.onto(shape),
                None => {
                    if let Some(shape) = patch.whole() {
                        held.insert(shape.id.clone(), shape);
                    }
                }
            }
        }
        self.shapes = order.iter().filter_map(|id| held.remove(id)).collect();
        self.at = self
            .shapes
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.clone(), i))
            .collect();
    }
}

/// One frame's live layer, as `LiveHandoff` writes it: the layer whole, and each pointer with
/// what its history gained.
#[derive(Debug, Default, Deserialize)]
pub struct LiveFrame {
    #[serde(flatten)]
    pub layer: LiveLayer,
    #[serde(default)]
    pub pointers: Vec<PointerPatch>,
    #[serde(default)]
    pub trails: Vec<TrailPatch>,
}

/// A stroke being drawn: its points in the frame are only those past the first `keep` of the
/// trail's points as last held.
#[derive(Debug, Deserialize)]
pub struct TrailPatch {
    /// The trail's own id, stable while the page draws it.
    pub id: u32,
    pub keep: usize,
    /// Which of the frame's `provisional` strokes it is; `None` for the `draft`.
    #[serde(default)]
    pub provisional: Option<usize>,
}

/// A live pointer this frame, and the events pushed to its history since the last.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerPatch {
    /// The history's own id, stable while the page holds it.
    pub id: u32,
    pub kind: String,
    pub at_secs: f64,
    pub x: f64,
    pub y: f64,
    pub color: String,
    /// Whether its gesture marks are drawn (`PointerStyle.marks`).
    #[serde(default)]
    pub marks: bool,
    /// `PointerStyle.articulated` and `.clearance`, for an app's own kind's marks.
    #[serde(default)]
    pub articulated: Vec<String>,
    #[serde(default)]
    pub clearance: Option<f64>,
    /// How far back the history is held (`PointerStyle.keepSecs`), so this copy trims as the
    /// page's does.
    pub keep: f64,
    /// The events are the whole history, not an addition to it: the first frame of a
    /// pointer, or one whose history was cleared since.
    #[serde(default)]
    pub fresh: bool,
    #[serde(default)]
    pub events: Vec<PointerEvent>,
    /// How big it is drawn, a multiple of its natural size.
    #[serde(default = "natural_size")]
    pub size: f64,
    #[serde(default)]
    pub picture: Option<PointerPicture>,
    /// What it is over, in logical coordinates; the whole canvas where absent.
    #[serde(default)]
    pub over: Option<PointerOver>,
}

fn natural_size() -> f64 {
    1.0
}

/// `LivePointer.over`.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct PointerOver {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// `src/pointer/history.ts`'s `PointerEvent`.
#[derive(Debug, Deserialize)]
pub struct PointerEvent {
    pub at: f64,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub button: Option<String>,
    #[serde(default)]
    pub clicks: Option<i64>,
    #[serde(default)]
    pub dx: Option<f64>,
    #[serde(default)]
    pub dy: Option<f64>,
    #[serde(default)]
    pub mods: Vec<String>,
    #[serde(default)]
    pub by: Option<String>,
    #[serde(default)]
    pub pressure: Option<f64>,
}

impl From<PointerEvent> for Event {
    fn from(e: PointerEvent) -> Event {
        Event {
            at: e.at,
            kind: e.kind,
            x: e.x,
            y: e.y,
            button: e.button,
            clicks: e.clicks,
            dx: e.dx,
            dy: e.dy,
            mods: e.mods,
            client: e.by.as_deref() == Some("client"),
            pressure: e.pressure,
        }
    }
}

/// A pointer as kept between frames.
#[derive(Default)]
struct KeptPointer {
    id: u32,
    kind: String,
    history: History,
    at_secs: f64,
    x: f64,
    y: f64,
    color: String,
    marks: bool,
    articulated: Vec<String>,
    clearance: Option<f64>,
    size: f64,
    picture: Option<PointerPicture>,
    over: Option<PointerOver>,
}

/// The live layer as handed over so far.
#[derive(Default)]
pub struct HandedLive {
    layer: LiveLayer,
    pointers: Vec<KeptPointer>,
    /// Each stroke being drawn, its points whole, by trail id.
    trails: HashMap<u32, Vec<Point>>,
}

impl HandedLive {
    pub fn layer(&self) -> &LiveLayer {
        &self.layer
    }

    /// The pointers to paint, in the page's order.
    pub fn pointers(&self) -> Vec<LivePointer<'_>> {
        self.pointers
            .iter()
            .map(|p| LivePointer {
                kind: &p.kind,
                history: &p.history,
                at_secs: p.at_secs,
                x: p.x,
                y: p.y,
                color: &p.color,
                marks: p.marks,
                articulated: &p.articulated,
                clearance: p.clearance,
                size: p.size,
                picture: p.picture.as_ref(),
                over: p.over.map(|o| (o.x, o.y, o.w, o.h)),
            })
            .collect()
    }

    /// One frame applied. A pointer the frame leaves out is gone, its history with it.
    pub fn apply(&mut self, frame: LiveFrame) {
        let mut kept: HashMap<u32, KeptPointer> =
            self.pointers.drain(..).map(|p| (p.id, p)).collect();
        for patch in frame.pointers {
            let mut p = kept.remove(&patch.id).unwrap_or_default();
            if patch.fresh {
                p.history = History::default();
            }
            for event in patch.events {
                p.history.push(event.into());
            }
            p.history.trim(patch.at_secs, patch.keep);
            p.id = patch.id;
            p.kind = patch.kind;
            p.at_secs = patch.at_secs;
            p.x = patch.x;
            p.y = patch.y;
            p.color = patch.color;
            p.marks = patch.marks;
            p.articulated = patch.articulated;
            p.clearance = patch.clearance;
            p.size = patch.size;
            p.picture = patch.picture;
            p.over = patch.over;
            self.pointers.push(p);
        }
        let mut layer = frame.layer;
        let mut held = std::mem::take(&mut self.trails);
        for trail in frame.trails {
            let points = match trail.provisional {
                None => layer.draft.as_mut().map(|d| &mut d.geometry.points),
                Some(i) => layer.provisional.get_mut(i).map(|p| &mut p.points),
            };
            let Some(points) = points else {
                continue;
            };
            let mut whole = held.remove(&trail.id).unwrap_or_default();
            whole.truncate(trail.keep);
            whole.append(points);
            points.clone_from(&whole);
            self.trails.insert(trail.id, whole);
        }
        self.layer = layer;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn handoff(json: &str) -> Handoff {
        serde_json::from_str(json).expect("a handoff")
    }

    const RECT: &str = r##"{"id":"r","type":"rect","transform":[1,0,0,1,0,0],"geometry":{"w":10,"h":10},"style":{"color":"#000","size":2},"z":"a1"}"##;
    const LINE: &str = r##"{"id":"l","type":"arrow","transform":[1,0,0,1,0,0],"geometry":{"a":{"x":0,"y":0},"b":{"x":5,"y":5}},"style":{"color":"#f00","size":2},"z":"a2"}"##;

    #[test]
    fn a_frame_carries_only_what_changed_and_the_rest_is_kept() {
        let mut scene = HandedScene::default();
        scene.apply(handoff(&format!(
            r#"{{"put":[{RECT},{LINE}],"order":["r","l"]}}"#
        )));
        assert_eq!(scene.shapes().len(), 2);
        scene.apply(handoff(
            r#"{"put":[{"id":"r","transform":[1,0,0,1,40,0]}]}"#,
        ));
        assert_eq!(scene.shapes()[0].transform[4], 40.0, "moved");
        assert_eq!(
            scene.shapes()[0].geometry.w,
            10.0,
            "and nothing else of it touched"
        );
        assert_eq!(
            scene.shapes()[1].style.color,
            "#f00",
            "the other kept whole"
        );
    }

    #[test]
    fn a_new_order_restacks_adds_and_drops() {
        let mut scene = HandedScene::default();
        scene.apply(handoff(&format!(
            r#"{{"put":[{RECT},{LINE}],"order":["r","l"]}}"#
        )));
        scene.apply(handoff(r#"{"order":["l","r"]}"#));
        let ids: Vec<&str> = scene.shapes().iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["l", "r"], "restacked");
        scene.apply(handoff(r#"{"put":[{"id":"l","z":"a3"}],"order":["r"]}"#));
        let ids: Vec<&str> = scene.shapes().iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["r"], "a shape left out of the order is gone");
        scene.apply(handoff(r#"{"put":[{"id":"r","transform":[1,0,0,1,1,1]}]}"#));
        assert_eq!(
            scene.shapes()[0].transform[5],
            1.0,
            "and patches still find the rest"
        );
    }

    #[test]
    fn a_patch_to_a_shape_never_handed_over_is_not_a_shape() {
        let mut scene = HandedScene::default();
        scene.apply(handoff(
            r#"{"put":[{"id":"x","transform":[1,0,0,1,0,0]}],"order":["x"]}"#,
        ));
        assert!(scene.shapes().is_empty());
    }

    fn live(json: &str) -> LiveFrame {
        serde_json::from_str(json).expect("a live frame")
    }

    #[test]
    fn a_pointer_keeps_its_picture_size_and_place_as_last_handed() {
        let mut handed = HandedLive::default();
        handed.apply(live(
            r#"{"pointers":[{"id":1,"kind":"os","atSecs":1,"x":0.5,"y":0.5,"color":"","keep":1,
                "size":1.5,"picture":{"src":"arrow","width":20,"height":24,"hotspot":[0.1,0.05]},
                "over":{"x":0,"y":0,"w":1,"h":1}}]}"#,
        ));
        let p = &handed.pointers()[0];
        assert_eq!(p.size, 1.5);
        assert_eq!(p.picture.map(|p| p.src.as_str()), Some("arrow"));
        assert_eq!(p.over, Some((0.0, 0.0, 1.0, 1.0)));
        handed.apply(live(
            r#"{"pointers":[{"id":1,"kind":"laser","atSecs":1.1,"x":0.5,"y":0.5,"color":"","keep":1}]}"#,
        ));
        let p = &handed.pointers()[0];
        assert_eq!(
            (p.size, p.picture, p.over),
            (1.0, None, None),
            "and a frame without them is the natural pointer"
        );
    }

    #[test]
    fn a_pointer_history_is_kept_between_frames_and_fed_what_is_new() {
        let mut handed = HandedLive::default();
        handed.apply(live(
            r##"{"eraser":{"x":1,"y":2,"r":3},"pointers":[{"id":4,"kind":"laser","atSecs":1,
                "x":5,"y":5,"color":"","keep":2,"fresh":true,"events":[
                {"at":0.9,"kind":"down","x":5,"y":5,"button":"primary"}]}]}"##,
        ));
        assert!(handed.layer().eraser.is_some(), "the layer comes whole");
        handed.apply(live(
            r#"{"pointers":[{"id":4,"kind":"laser","atSecs":1.1,"x":6,"y":6,"color":"",
                "keep":2,"events":[{"at":1.05,"kind":"move","x":6,"y":6}]}]}"#,
        ));
        assert!(handed.layer().eraser.is_none(), "and replaces the last");
        let pointers = handed.pointers();
        assert_eq!(pointers.len(), 1);
        let p = &pointers[0];
        assert_eq!(
            p.history.presses(0.0, 2.0).len(),
            1,
            "the press from the first frame"
        );
        assert_eq!(
            p.history.last_at(),
            Some(1.05),
            "and the move from this one"
        );
        assert_eq!((p.x, p.at_secs), (6.0, 1.1));
        handed.apply(live(
            r#"{"pointers":[{"id":4,"kind":"laser","atSecs":1.2,"x":6,"y":6,"color":"",
                "keep":2,"fresh":true,"events":[{"at":1.2,"kind":"move","x":7,"y":7}]}]}"#,
        ));
        assert!(
            handed.pointers()[0].history.presses(0.0, 2.0).is_empty(),
            "a fresh history replaces the kept one"
        );
        handed.apply(live("{}"));
        assert!(
            handed.pointers().is_empty(),
            "and a pointer left out is gone"
        );
    }

    fn xs(points: &[Point]) -> Vec<f64> {
        points.iter().map(|p| p.x).collect()
    }

    #[test]
    fn a_stroke_being_drawn_is_fed_only_its_new_points() {
        let mut handed = HandedLive::default();
        let draft = |points: &str| {
            format!(
                r##""draft":{{"id":"s","type":"stroke","transform":[1,0,0,1,0,0],
                "geometry":{{"points":[{points}]}},"style":{{"color":"#000","size":2}},"z":"a0"}}"##
            )
        };
        let provisional = |points: &str| {
            format!(r##""provisional":[{{"points":[{points}],"color":"#000","size":2}}]"##)
        };
        handed.apply(live(&format!(
            r#"{{{},{},"trails":[{{"id":1,"keep":0}},{{"id":2,"keep":0,"provisional":0}}]}}"#,
            draft(r#"{"x":1,"y":0},{"x":2,"y":0}"#),
            provisional(r#"{"x":5,"y":0}"#),
        )));
        handed.apply(live(&format!(
            r#"{{{},{},"trails":[{{"id":1,"keep":2}},{{"id":2,"keep":1,"provisional":0}}]}}"#,
            draft(r#"{"x":3,"y":0}"#),
            provisional(r#"{"x":6,"y":0},{"x":7,"y":0}"#),
        )));
        let layer = handed.layer();
        let drawn = &layer.draft.as_ref().expect("a draft").geometry.points;
        assert_eq!(
            xs(drawn),
            [1.0, 2.0, 3.0],
            "the points held, and the new one"
        );
        assert_eq!(xs(&layer.provisional[0].points), [5.0, 6.0, 7.0]);
        handed.apply(live(&format!(
            r#"{{{},"trails":[{{"id":1,"keep":1}}]}}"#,
            draft(r#"{"x":9,"y":0}"#),
        )));
        let drawn = &handed
            .layer()
            .draft
            .as_ref()
            .expect("a draft")
            .geometry
            .points;
        assert_eq!(
            xs(drawn),
            [1.0, 9.0],
            "a tail sent again replaces what it covers"
        );
        handed.apply(live(&format!(
            r#"{{{},"trails":[{{"id":2,"keep":0,"provisional":0}}]}}"#,
            provisional(r#"{"x":8,"y":0}"#),
        )));
        handed.apply(live(&format!(
            r#"{{{},"trails":[{{"id":1,"keep":2}}]}}"#,
            draft(r#"{"x":4,"y":0}"#),
        )));
        let drawn = &handed
            .layer()
            .draft
            .as_ref()
            .expect("a draft")
            .geometry
            .points;
        assert_eq!(xs(drawn), [4.0], "a trail left out of a frame is forgotten");
    }
}
