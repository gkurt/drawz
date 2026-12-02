//! `model/frames.ts`: reference frames, the non-rendering records that own shapes and lend
//! them part of their pose. `pose.x`/`pose.y` is where the pivot lands in the space the frame
//! lives in: the page for a top-level frame, its parent's for a nested one. Frames nest to
//! any depth, each link filtering only the pose of the frame it attaches to; a target's frame
//! is always a root, and a cycle is broken at its newest link (`Scene::frame_parent_of`).

use serde::{Deserialize, Serialize};

use crate::model::matrix::{from_trs, multiply, translation};
use crate::model::shapes::{Point, Transform};

/// A frame's canonical translate/rotate/scale pose; `rotation` is radians.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FramePose {
    pub x: f64,
    pub y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub rotation: f64,
}

/// A frame's base size in logical units, fixed at creation.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameSize {
    pub w: f64,
    pub h: f64,
}

/// The pivot as a fraction of the base size.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct NormalizedPivot {
    pub x: f64,
    pub y: f64,
}

/// Which components of the pose a child picks up. Translation is the meaning of attachment.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TransformInheritance {
    pub rotation: bool,
    pub scale: bool,
}

/// A durable group: children follow the frame completely.
pub const GROUP_INHERITANCE: TransformInheritance = TransformInheritance {
    rotation: true,
    scale: true,
};

/// What in the world a frame tracks: `window:42`, or an element `window:42#3/1`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameTarget {
    pub kind: String,
    pub id: String,
}

/// A box in the drawing's own logical page space.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// A live reference frame, assembled from its record.
#[derive(Clone, Debug, PartialEq)]
pub struct ReferenceFrame {
    pub id: String,
    pub pose: FramePose,
    pub size: FrameSize,
    pub pivot: NormalizedPivot,
    pub target: Option<FrameTarget>,
    /// The frame this one hangs off as stored; `Scene::frame_parent_of` weighs it.
    pub parent_id: Option<String>,
    pub transform_inheritance: TransformInheritance,
}

/// The matrix a child inherits from `frame` under `inheritance`: the pose with non-inherited
/// components neutralized, re-pinned so its pivot lands at `pose.x/y`. Maps the child into
/// the space `frame` lives in; `Scene` chains it through the ancestors.
pub fn effective_frame_transform(
    frame: &ReferenceFrame,
    inheritance: TransformInheritance,
) -> Transform {
    let scale_x = if inheritance.scale {
        frame.pose.scale_x
    } else {
        1.0
    };
    let scale_y = if inheritance.scale {
        frame.pose.scale_y
    } else {
        1.0
    };
    let rotation = if inheritance.rotation {
        frame.pose.rotation
    } else {
        0.0
    };
    multiply(
        &from_trs(frame.pose.x, frame.pose.y, scale_x, scale_y, rotation),
        &translation(-frame.size.w * frame.pivot.x, -frame.size.h * frame.pivot.y),
    )
}

/// One endpoint of a segment pinned to a frame, at a point in the frame's base box.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointAnchor {
    pub frame_id: String,
    pub at: Point,
}

/// Which ends of a segment are pinned.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct EndpointAnchors {
    #[serde(default)]
    pub a: Option<EndpointAnchor>,
    #[serde(default)]
    pub b: Option<EndpointAnchor>,
}

/// Endpoint anchors resolve a point, which must follow its element completely.
pub const ENDPOINT_INHERITANCE: TransformInheritance = GROUP_INHERITANCE;
