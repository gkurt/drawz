//! `model/scene.ts`: the document store, a last-write-wins map of records merged per field
//! group by stamp, and the one place a shape's page-space pose is worked out.
//!
//! The part a renderer with no browser needs: applying puts, and [`Scene::resolved_shapes`]
//! with the live overrides a screen gives it (poses, clips, orphans). Undo, the op seed and
//! the snapshot document are still the TypeScript scene's alone.

use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::model::clock::{compare_stamp, is_newer, Stamp};
use crate::model::color::with_opacity;
use crate::model::frames::{
    effective_frame_transform, EndpointAnchor, EndpointAnchors, FramePose, FrameRect, FrameSize,
    FrameTarget, NormalizedPivot, ReferenceFrame, TransformInheritance, ENDPOINT_INHERITANCE,
    GROUP_INHERITANCE,
};
use crate::model::matrix::{apply, multiply};
use crate::model::palette::BONE;
use crate::model::shapes::{
    Geometry, Point, Shape, ShapeType, Style, Transform, IDENTITY_TRANSFORM,
};
use crate::sync::ops::{OpBatch, PutOp};

const FIELD_KEYS: [&str; 10] = [
    "type",
    "transform",
    "geometry",
    "style",
    "z",
    "parentId",
    "transformInheritance",
    "anchors",
    "pivot",
    "deleted",
];

const FRAME_FIELD_KEYS: [&str; 7] = [
    "pose",
    "size",
    "pivot",
    "target",
    "parentId",
    "transformInheritance",
    "deleted",
];

/// The shape type older documents use for a line: an arrow wearing nothing.
const LEGACY_LINE: &str = "line";

/// The style a shape put without one wears.
pub fn default_style() -> Style {
    Style {
        color: "#C8102E".into(),
        size: 4.0,
        background: Some(BONE.into()),
        ..Style::default()
    }
}

/// One record's fields, each with the stamp that wrote it, and the shape they assemble into
/// (worked out once per change: a replay reads every shape every frame).
#[derive(Clone, Default)]
struct Record {
    fields: Map<String, Value>,
    stamps: HashMap<&'static str, Stamp>,
    shape: OnceCell<Option<Shape>>,
}

#[derive(Clone, Default)]
struct FrameRecord {
    fields: Map<String, Value>,
    stamps: HashMap<&'static str, Stamp>,
    frame: OnceCell<Option<ReferenceFrame>>,
}

/// What a record says about where it hangs, read from its raw fields so a shape with no
/// frame yet still answers.
struct Binding {
    parent_id: Option<String>,
    inheritance: TransformInheritance,
    anchors: Option<EndpointAnchors>,
}

#[derive(Clone, Default)]
pub struct Scene {
    records: HashMap<String, Record>,
    frame_records: HashMap<String, FrameRecord>,
    live_poses: HashMap<String, FramePose>,
    live_clips: HashMap<String, Vec<FrameRect>>,
    live_orphans: HashSet<String>,
    orphans_shown: bool,
    /// The frame links ignored to keep the frame tree acyclic, worked out again after any
    /// frame put.
    cuts: OnceCell<HashSet<String>>,
}

/// Rewrite a `line` put as the arrow it describes, bare markers and all.
fn adopt_legacy_line(fields: &mut Map<String, Value>) {
    if fields.get("type").and_then(Value::as_str) != Some(LEGACY_LINE) {
        return;
    }
    fields.insert("type".into(), Value::String("arrow".into()));
    if let Some(Value::Object(style)) = fields.get_mut("style") {
        let bare = serde_json::json!({ "a": "none", "b": "none", "mid": "none" });
        let markers = style.get("markers").filter(|m| !m.is_null()).cloned();
        style.insert("markers".into(), markers.unwrap_or(bare));
    }
}

/// Fold a legacy style's `opacity` into its colours, the fill included.
fn adopt_legacy_opacity(fields: &mut Map<String, Value>) {
    let Some(Value::Object(style)) = fields.get_mut("style") else {
        return;
    };
    let Some(opacity) = style.get("opacity").and_then(Value::as_f64) else {
        return;
    };
    style.remove("opacity");
    if let Some(color) = style.get("color").and_then(Value::as_str) {
        let folded = with_opacity(color, opacity);
        style.insert("color".into(), Value::String(folded));
    }
    if let Some(fill) = style.get("fill").and_then(Value::as_str) {
        let folded = with_opacity(fill, opacity);
        style.insert("fill".into(), Value::String(folded));
    }
}

/// Merge `fields` into a record, field group by field group, keeping the newer stamp.
fn merge(
    keys: &[&'static str],
    into: &mut Map<String, Value>,
    stamps: &mut HashMap<&'static str, Stamp>,
    fields: &Map<String, Value>,
    stamp: &Stamp,
) -> bool {
    let mut changed = false;
    for key in keys {
        let Some(value) = fields.get(*key) else {
            continue;
        };
        if stamps.get(key).is_some_and(|prev| !is_newer(stamp, prev)) {
            continue;
        }
        into.insert((*key).into(), value.clone());
        stamps.insert(key, stamp.clone());
        changed = true;
    }
    changed
}

fn read<T: DeserializeOwned>(fields: &Map<String, Value>, key: &str) -> Option<T> {
    match fields.get(key) {
        None | Some(Value::Null) => None,
        Some(v) => serde_json::from_value(v.clone()).ok(),
    }
}

/// Assemble a record into a shape, or `None` while it lacks type, geometry or z, is
/// tombstoned, or says something this side cannot read.
fn to_shape(id: &str, fields: &Map<String, Value>) -> Option<Shape> {
    if fields.get("deleted") == Some(&Value::Bool(true)) {
        return None;
    }
    let kind: ShapeType = read(fields, "type")?;
    let geometry: Geometry = read(fields, "geometry")?;
    let z = fields.get("z")?.as_str()?.to_string();
    let transform = if fields.get("transform").is_some_and(|v| !v.is_null()) {
        read(fields, "transform")?
    } else {
        IDENTITY_TRANSFORM
    };
    let style = if fields.get("style").is_some_and(|v| !v.is_null()) {
        read(fields, "style")?
    } else {
        default_style()
    };
    Some(Shape {
        id: id.to_string(),
        kind,
        transform,
        geometry,
        style,
        z,
    })
}

/// Assemble a frame record, or `None` while it lacks pose, size or pivot or is tombstoned.
fn to_frame(id: &str, fields: &Map<String, Value>) -> Option<ReferenceFrame> {
    if fields.get("deleted") == Some(&Value::Bool(true)) {
        return None;
    }
    let pose: FramePose = read(fields, "pose")?;
    let size: FrameSize = read(fields, "size")?;
    let pivot: NormalizedPivot = read(fields, "pivot")?;
    Some(ReferenceFrame {
        id: id.to_string(),
        pose,
        size,
        pivot,
        target: read::<FrameTarget>(fields, "target"),
        parent_id: fields
            .get("parentId")
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty())
            .map(str::to_string),
        transform_inheritance: read(fields, "transformInheritance").unwrap_or(GROUP_INHERITANCE),
    })
}

/// The parent a frame's own record names, before liveness and cycles are weighed: none for a
/// frame following a target, which whatever tracks the targets poses on the page.
fn link_of(frame: &ReferenceFrame) -> Option<&str> {
    if frame.target.is_some() {
        return None;
    }
    frame.parent_id.as_deref()
}

/// The links to ignore so `next` (frame to parent) has no cycle: in each cycle, the link with
/// the newest stamp, the one that closed it; a tie goes to the greater id. A function of the
/// links alone, so every replica cuts the same one whatever order the ops came in.
fn broken_links(
    next: &HashMap<String, String>,
    stamp_of: impl Fn(&str) -> Option<Stamp>,
) -> HashSet<String> {
    let newer = |a: &str, b: &str| {
        let order = match (stamp_of(a), stamp_of(b)) {
            (Some(sa), Some(sb)) => compare_stamp(&sa, &sb),
            (Some(_), None) => Ordering::Greater,
            (None, Some(_)) => Ordering::Less,
            (None, None) => Ordering::Equal,
        };
        match order {
            Ordering::Equal => a > b,
            o => o == Ordering::Greater,
        }
    };
    let mut starts: Vec<&String> = next.keys().collect();
    starts.sort();
    let mut cut = HashSet::new();
    let mut done: HashSet<&str> = HashSet::new();
    for start in starts {
        let mut path: Vec<&str> = Vec::new();
        let mut at: Option<&str> = Some(start);
        while let Some(id) = at {
            if done.contains(id) || path.contains(&id) {
                break;
            }
            path.push(id);
            at = next.get(id).map(String::as_str);
        }
        if let Some(id) = at {
            if let Some(from) = path.iter().position(|p| *p == id) {
                let newest = path[from..]
                    .iter()
                    .copied()
                    .reduce(|best, id| if newer(id, best) { id } else { best })
                    .expect("a cycle has a link");
                cut.insert(newest.to_string());
            }
        }
        done.extend(path);
    }
    cut
}

fn binding_of(fields: &Map<String, Value>) -> Binding {
    Binding {
        parent_id: fields
            .get("parentId")
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty())
            .map(str::to_string),
        inheritance: read(fields, "transformInheritance").unwrap_or(GROUP_INHERITANCE),
        anchors: read(fields, "anchors"),
    }
}

/// Which band of the page a shape paints in: a spotlight's dim under every mark.
fn paint_band(shape: &Shape) -> u8 {
    match shape.kind {
        ShapeType::Spotlight => 1,
        _ => 2,
    }
}

/// Paint order: band, then `z`, then id.
pub fn compare_paint(p: &Shape, q: &Shape) -> Ordering {
    paint_band(p)
        .cmp(&paint_band(q))
        .then_with(|| p.z.cmp(&q.z))
        .then_with(|| p.id.cmp(&q.id))
}

/// Whether a shape of this type is an aid to the hand holding it rather than ink.
pub fn is_transient_type(kind: ShapeType) -> bool {
    kind == ShapeType::Ruler
}

impl Scene {
    /// Apply one put; true if it changed any field.
    pub fn apply_put(&mut self, op: &PutOp) -> bool {
        if op.is_frame() {
            let record = self.frame_records.entry(op.id.clone()).or_default();
            let changed = merge(
                &FRAME_FIELD_KEYS,
                &mut record.fields,
                &mut record.stamps,
                &op.fields,
                &op.stamp,
            );
            if changed {
                record.frame = OnceCell::new();
                self.cuts = OnceCell::new();
            }
            return changed;
        }
        // Comment threads are no part of what this scene paints.
        if !op.is_shape() {
            return false;
        }
        let mut fields = op.fields.clone();
        adopt_legacy_line(&mut fields);
        adopt_legacy_opacity(&mut fields);
        let record = self.records.entry(op.id.clone()).or_default();
        let changed = merge(
            &FIELD_KEYS,
            &mut record.fields,
            &mut record.stamps,
            &fields,
            &op.stamp,
        );
        if changed {
            record.shape = OnceCell::new();
        }
        changed
    }

    /// Apply a batch; true if anything changed.
    pub fn apply_batch(&mut self, batch: &OpBatch) -> bool {
        let mut changed = false;
        for op in batch {
            changed = self.apply_put(op) || changed;
        }
        changed
    }

    fn shape_of<'s>(&'s self, id: &str, record: &'s Record) -> Option<&'s Shape> {
        record
            .shape
            .get_or_init(|| to_shape(id, &record.fields))
            .as_ref()
    }

    /// A single shape by id, or `None` if unknown, incomplete or deleted.
    pub fn get(&self, id: &str) -> Option<&Shape> {
        self.shape_of(id, self.records.get(id)?)
    }

    /// All complete, live shapes of the drawing (never an aid), in paint order.
    pub fn shapes(&self) -> Vec<&Shape> {
        let mut out: Vec<&Shape> = self
            .records
            .iter()
            .filter_map(|(id, record)| self.shape_of(id, record))
            .filter(|s| !is_transient_type(s.kind))
            .collect();
        out.sort_by(|p, q| compare_paint(p, q));
        out
    }

    /// A single reference frame by id, carrying the live pose when one is in effect.
    pub fn get_frame(&self, id: &str) -> Option<ReferenceFrame> {
        let record = self.frame_records.get(id)?;
        let mut frame = record
            .frame
            .get_or_init(|| to_frame(id, &record.fields))
            .clone()?;
        if let Some(pose) = self.live_poses.get(id) {
            frame.pose = *pose;
        }
        Some(frame)
    }

    /// The frame `id` resolves under and the inheritance of that link, or `None` at top
    /// level: the stored parent, unless `id` follows a target, the parent is dead, missing or
    /// incomplete, or the link closes a cycle.
    pub fn frame_parent_of(&self, id: &str) -> Option<(String, TransformInheritance)> {
        let frame = self.get_frame(id)?;
        let parent = link_of(&frame)?;
        self.get_frame(parent)?;
        if self.broken_links().contains(id) {
            return None;
        }
        Some((parent.to_string(), frame.transform_inheritance))
    }

    fn broken_links(&self) -> &HashSet<String> {
        self.cuts.get_or_init(|| {
            let live = |id: &str| {
                self.frame_records
                    .get(id)
                    .and_then(|r| to_frame(id, &r.fields))
            };
            let mut next = HashMap::new();
            for id in self.frame_records.keys() {
                let Some(frame) = live(id) else { continue };
                let Some(parent) = link_of(&frame) else {
                    continue;
                };
                if live(parent).is_some() {
                    next.insert(id.clone(), parent.to_string());
                }
            }
            broken_links(&next, |id| {
                self.frame_records
                    .get(id)
                    .and_then(|r| r.stamps.get("parentId").cloned())
            })
        })
    }

    /// `id` and every frame it resolves under, nearest first.
    pub fn frame_chain(&self, id: &str) -> Vec<String> {
        let mut out = vec![id.to_string()];
        let mut up = self.frame_parent_of(id);
        while let Some((parent, _)) = up {
            up = self.frame_parent_of(&parent);
            out.push(parent);
        }
        out
    }

    /// The nearest frame in `id`'s chain that follows a target, itself included.
    fn target_frame_of(&self, id: &str) -> Option<String> {
        self.frame_chain(id).into_iter().find(|f| {
            self.get_frame(f)
                .is_some_and(|frame| frame.target.is_some())
        })
    }

    /// The matrix a child bound to frame `id` under `inheritance` composes its local transform
    /// with to reach the page, through every ancestor. `None` while `id` is unresolvable.
    pub fn frame_transform(
        &self,
        id: &str,
        inheritance: TransformInheritance,
    ) -> Option<Transform> {
        let frame = self.get_frame(id)?;
        let own = effective_frame_transform(&frame, inheritance);
        let above = self
            .frame_parent_of(id)
            .and_then(|(parent, link)| self.frame_transform(&parent, link));
        Some(match above {
            Some(above) => multiply(&above, &own),
            None => own,
        })
    }

    /// Where the world says some frames are right now, replacing any before. Never committed.
    pub fn preview_frame_poses(&mut self, poses: impl IntoIterator<Item = (String, FramePose)>) {
        self.live_poses = poses.into_iter().collect();
    }

    /// How much of each frame's target is showing, in page coordinates. An empty list is
    /// covered outright; absent is unclipped.
    pub fn preview_frame_clips(
        &mut self,
        clips: impl IntoIterator<Item = (String, Vec<FrameRect>)>,
    ) {
        self.live_clips = clips.into_iter().collect();
    }

    /// Which frames follow something that no longer exists.
    pub fn preview_frame_orphans(&mut self, ids: impl IntoIterator<Item = String>) {
        self.live_orphans = ids.into_iter().collect();
    }

    /// Paint orphaned ink anyway. A view choice, not a document one.
    pub fn show_orphans(&mut self, on: bool) {
        self.orphans_shown = on;
    }

    fn binding(&self, id: &str) -> Option<Binding> {
        Some(binding_of(&self.records.get(id)?.fields))
    }

    /// Whether this shape hangs off a frame whose target is gone, through any number of
    /// groups. A connector counts only when every pinned end is gone.
    fn is_orphaned(&self, binding: &Binding) -> bool {
        if self.live_orphans.is_empty() {
            return false;
        }
        let gone = |id: &str| {
            self.frame_chain(id)
                .iter()
                .any(|f| self.live_orphans.contains(f))
        };
        let pinned: Vec<&str> = binding
            .anchors
            .iter()
            .flat_map(|a| [a.a.as_ref(), a.b.as_ref()])
            .flatten()
            .map(|a| a.frame_id.as_str())
            .collect();
        if !pinned.is_empty() {
            return pinned.iter().all(|id| gone(id));
        }
        binding.parent_id.as_deref().is_some_and(gone)
    }

    /// Where the shape `id` may be painted, or `None` for anywhere. A pinned connector is
    /// clipped by its ends' closest common ancestor, or by nothing; ink in a group by the
    /// nearest frame above it with a clip.
    pub fn clip_of(&self, id: &str) -> Option<Vec<FrameRect>> {
        if self.live_clips.is_empty() {
            return None;
        }
        let binding = self.binding(id)?;
        if let Some(anchors) = &binding.anchors {
            if anchors.a.is_some() || anchors.b.is_some() {
                let (a, b) = (anchors.a.as_ref()?, anchors.b.as_ref()?);
                let window = self.window_of_frame(&a.frame_id)?;
                if Some(&window) != self.window_of_frame(&b.frame_id).as_ref() {
                    return None;
                }
                return self.clip_along(&a.frame_id);
            }
        }
        self.clip_along(&binding.parent_id?)
    }

    fn clip_along(&self, frame_id: &str) -> Option<Vec<FrameRect>> {
        self.frame_chain(frame_id)
            .iter()
            .find_map(|f| self.live_clips.get(f).cloned())
    }

    /// Which window a frame's target lives in: the part of an element id before `#`.
    fn window_of_frame(&self, frame_id: &str) -> Option<String> {
        let carrier = self.target_frame_of(frame_id)?;
        let target = self.get_frame(&carrier)?.target?;
        if let Some(hash) = target.id.find('#') {
            return Some(target.id[..hash].to_string());
        }
        target.id.starts_with("window:").then_some(target.id)
    }

    /// A shape's page-space transform: composed under its frame chain when attached.
    fn world_transform_of(&self, shape: &Shape, binding: &Binding) -> Transform {
        let above = binding
            .parent_id
            .as_ref()
            .and_then(|p| self.frame_transform(p, binding.inheritance));
        match above {
            Some(above) => multiply(&above, &shape.transform),
            None => shape.transform,
        }
    }

    /// Every live shape in paint order with page-space transforms: what rendering and
    /// export consume. Orphaned ink is filtered here and only here.
    pub fn resolved_shapes(&self) -> Vec<Shape> {
        let hide_orphans = !self.orphans_shown && !self.live_orphans.is_empty();
        self.shapes()
            .into_iter()
            .filter_map(|shape| {
                let binding = self.binding(&shape.id)?;
                if hide_orphans && self.is_orphaned(&binding) {
                    return None;
                }
                let mut out = shape.clone();
                out.transform = self.world_transform_of(shape, &binding);
                Some(self.with_anchored_endpoints(out, &binding))
            })
            .collect()
    }

    /// A segment with pinned endpoints re-expressed as page-space geometry under an identity
    /// transform. A pinned end whose frame is missing keeps its last committed point.
    fn with_anchored_endpoints(&self, shape: Shape, binding: &Binding) -> Shape {
        let Some(anchors) = &binding.anchors else {
            return shape;
        };
        if shape.kind != ShapeType::Arrow {
            return shape;
        }
        let pinned_a = self.anchor_point(anchors.a.as_ref());
        let pinned_b = self.anchor_point(anchors.b.as_ref());
        if pinned_a.is_none() && pinned_b.is_none() {
            return shape;
        }
        let g = &shape.geometry;
        let own = |p: Option<Point>| {
            let p = p.unwrap_or_default();
            apply(&shape.transform, p.x, p.y)
        };
        let a = pinned_a.unwrap_or_else(|| own(g.a));
        let b = pinned_b.unwrap_or_else(|| own(g.b));
        // The curve is relative to the two ends, so it carries over untouched.
        let geometry = Geometry {
            a: Some(Point::new(a.0, a.1)),
            b: Some(Point::new(b.0, b.1)),
            curve: g.curve,
            ..Geometry::default()
        };
        Shape {
            transform: IDENTITY_TRANSFORM,
            geometry,
            ..shape
        }
    }

    /// Where a pinned endpoint sits in page space, or `None` when unresolvable.
    fn anchor_point(&self, anchor: Option<&EndpointAnchor>) -> Option<(f64, f64)> {
        let anchor = anchor?;
        let m = self.frame_transform(&anchor.frame_id, ENDPOINT_INHERITANCE)?;
        Some(apply(&m, anchor.at.x, anchor.at.y))
    }
}

/// Held to `src/model/scene.fixtures.json`, which `scene.fixtures.gen.ts`
/// writes from the TypeScript scene. This side only asserts.
#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    struct Case {
        why: String,
        batches: Vec<OpBatch>,
        live: Live,
        resolved: Vec<Value>,
        clips: HashMap<String, Option<Vec<FrameRect>>>,
    }

    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct Live {
        #[serde(default)]
        poses: Vec<(String, FramePose)>,
        #[serde(default)]
        clips: Vec<(String, Vec<FrameRect>)>,
        #[serde(default)]
        orphans: Vec<String>,
        #[serde(default)]
        show_orphans: bool,
    }

    /// Equal as JSON, a missing key reading as `null` and numbers within a hair (the two
    /// languages' `sin`/`cos` may round the last bit differently).
    fn same(ours: &Value, theirs: &Value, at: &str) -> Result<(), String> {
        match (ours, theirs) {
            (Value::Number(a), Value::Number(b)) => {
                let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
                if (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0) {
                    Ok(())
                } else {
                    Err(format!("{at}: {a} against {b}"))
                }
            }
            (Value::Array(a), Value::Array(b)) => {
                if a.len() != b.len() {
                    return Err(format!("{at}: {} items against {}", a.len(), b.len()));
                }
                a.iter()
                    .zip(b)
                    .enumerate()
                    .try_for_each(|(i, (x, y))| same(x, y, &format!("{at}[{i}]")))
            }
            (Value::Object(a), Value::Object(b)) => {
                let null = Value::Null;
                a.keys().chain(b.keys()).try_for_each(|k| {
                    same(
                        a.get(k).unwrap_or(&null),
                        b.get(k).unwrap_or(&null),
                        &format!("{at}.{k}"),
                    )
                })
            }
            _ if ours == theirs => Ok(()),
            _ => Err(format!("{at}: {ours} against {theirs}")),
        }
    }

    #[test]
    fn every_scene_resolves_as_the_typescript_twin_resolves_it() {
        let path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/model/scene.fixtures.json");
        let cases: Vec<Case> =
            serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture"))
                .expect("the fixture reads");
        assert!(!cases.is_empty());
        for case in cases {
            let mut scene = Scene::default();
            for batch in &case.batches {
                scene.apply_batch(batch);
            }
            scene.preview_frame_poses(case.live.poses);
            scene.preview_frame_clips(case.live.clips);
            scene.preview_frame_orphans(case.live.orphans);
            scene.show_orphans(case.live.show_orphans);
            let ours = serde_json::to_value(scene.resolved_shapes()).unwrap();
            if let Err(e) = same(&ours, &Value::Array(case.resolved), "resolved") {
                panic!("{}: {e}", case.why);
            }
            let ids: Vec<String> = scene.shapes().iter().map(|s| s.id.clone()).collect();
            assert_eq!(ids.len(), case.clips.len(), "{}: the shapes", case.why);
            for id in ids {
                assert_eq!(
                    scene.clip_of(&id),
                    case.clips[&id],
                    "{}: {id}'s clip",
                    case.why
                );
            }
        }
    }

    #[test]
    fn a_comment_thread_is_no_shape() {
        let mut scene = Scene::default();
        for kind in ["thread", "message"] {
            let op: PutOp = serde_json::from_value(serde_json::json!({
                "kind": kind, "id": "t_1", "stamp": { "c": 1, "a": "x" },
                "fields": { "type": "rect", "geometry": { "w": 1, "h": 1 }, "z": "a0" }
            }))
            .unwrap();
            assert!(!scene.apply_put(&op));
        }
        assert!(scene.shapes().is_empty());
    }

    #[test]
    fn a_put_that_changes_nothing_says_so() {
        let op: PutOp = serde_json::from_value(serde_json::json!({
            "id": "s", "stamp": { "c": 2, "a": "x" },
            "fields": { "type": "rect", "geometry": { "w": 1, "h": 1 }, "z": "a0" }
        }))
        .unwrap();
        let mut scene = Scene::default();
        assert!(scene.apply_put(&op));
        assert!(!scene.apply_put(&op), "the same stamp is not newer");
        assert_eq!(scene.shapes().len(), 1);
    }
}
