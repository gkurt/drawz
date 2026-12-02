//! `sync/ops.ts`: the op protocol. A single op is a put — create-or-patch of one record,
//! carrying the field groups it changes and one stamp — merged per field by the scene.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::model::clock::Stamp;

/// Create-or-patch one record. `kind` is `"frame"` for a reference frame, `"thread"` and
/// `"message"` for comment threads; absent (or `"shape"`) is a shape, so ops from before
/// frames stay valid. The fields stay JSON until
/// the scene reads them: a field one side does not know must not make the other refuse the op.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PutOp {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub id: String,
    pub stamp: Stamp,
    pub fields: Map<String, Value>,
}

impl PutOp {
    pub fn is_frame(&self) -> bool {
        self.kind.as_deref() == Some("frame")
    }

    /// Whether this puts a shape. Everything that reads ink asks this, so a comment thread,
    /// or a kind from a newer peer, is passed over rather than read as a stroke.
    pub fn is_shape(&self) -> bool {
        matches!(self.kind.as_deref(), None | Some("shape"))
    }
}

/// One user action's worth of puts.
pub type OpBatch = Vec<PutOp>;
