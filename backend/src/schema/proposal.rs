//! SceneProposal v2 (contracts/scene-proposal.schema.json) and its opt-in
//! extension v3 (contracts/scene-proposal-v3.schema.json) as strict serde
//! types, plus the domain rules the schemas cannot state: finite numbers,
//! unique and resolvable ids, valid polygons and rigid camera poses. A
//! proposal is stored only after it passes.
//!
//! v3 adds canonical SceneDocument categories, the v2 label of each item
//! (`v2_category`, null when v2 has no class for it), semantic subtypes and
//! visual models. This module is the one place that turns a stored v3
//! proposal into the v2 a client gets unless it asked for v3 ([`serve`]).

use crate::schema::{is_frame_id, is_id, present};
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{self, Visitor},
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fmt,
    hash::Hash,
};

#[derive(Debug, PartialEq, Eq)]
pub struct ProposalError(String);

impl fmt::Display for ProposalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

type Checked = Result<(), ProposalError>;

/// Parses a worker response (v2 or v3) and checks it against the job's
/// frames. Returns the proposal re-serialized from the checked types. A v3
/// proposal passes only when its v2 down-conversion passes too, so serving
/// a stored proposal in either version cannot fail later.
pub fn validate(bytes: &[u8], frame_ids: &[&str]) -> Result<serde_json::Value, ProposalError> {
    let proposal: SceneProposal =
        serde_json::from_slice(bytes).map_err(|error| ProposalError(format!("shape: {error}")))?;
    proposal.check(frame_ids)?;
    let stored = to_json(&proposal)?;
    if proposal.schema_version == 3 {
        proposal
            .downgrade()
            .check(frame_ids)
            .map_err(|error| ProposalError(format!("v2 down-conversion: {error}")))?;
    }
    Ok(stored)
}

/// [`validate`] for an answer to a request that accepted `asked`: a v3
/// answer to a v2 request is refused, so `MOVELOGIC_CV_PROPOSAL_VERSION=2`
/// keeps every stored result v2.
pub fn validate_answer(
    bytes: &[u8],
    frame_ids: &[&str],
    asked: Version,
) -> Result<serde_json::Value, ProposalError> {
    let stored = validate(bytes, frame_ids)?;
    let v3 = stored
        .get("schema_version")
        .and_then(serde_json::Value::as_u64)
        == Some(3);
    ensure(!v3 || asked == Version::V3, || {
        "schema_version 3 was not asked for".into()
    })?;
    Ok(stored)
}

/// The SceneProposal version a client accepts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Version {
    V2,
    V3,
}

impl Version {
    /// Highest version this server writes; also asked of the CV worker
    /// when the extension is enabled.
    pub const LATEST: Self = Self::V3;

    /// A requested version: absent means v2; otherwise the highest version
    /// supported that is not above the request, so a later client asking
    /// for 4 gets 3. Anything but an integer of up to 4 digits >= 2 is
    /// refused.
    pub fn requested(raw: Option<&str>) -> Result<Self, ProposalError> {
        let Some(raw) = raw else {
            return Ok(Self::V2);
        };
        let text = raw.trim();
        let refused = || {
            ProposalError(format!(
                "proposal_version must be an integer >= 2, got {raw:?}"
            ))
        };
        if text.is_empty() || text.len() > 4 || !text.bytes().all(|b| b.is_ascii_digit()) {
            return Err(refused());
        }
        match text.parse::<u16>().map_err(|_| refused())? {
            0 | 1 => Err(refused()),
            2 => Ok(Self::V2),
            _ => Ok(Self::V3),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::V2 => "2",
            Self::V3 => "3",
        }
    }
}

/// A stored proposal for a client that accepts `version`: v2 as it is, v3
/// as it is when v3 was asked for, otherwise its v2 down-conversion.
pub fn serve(
    stored: &serde_json::Value,
    version: Version,
) -> Result<serde_json::Value, ProposalError> {
    let stored_v3 = stored
        .get("schema_version")
        .and_then(serde_json::Value::as_u64)
        == Some(3);
    if !stored_v3 || version == Version::V3 {
        return Ok(stored.clone());
    }
    let proposal: SceneProposal = serde_json::from_value(stored.clone())
        .map_err(|error| ProposalError(format!("stored proposal: {error}")))?;
    to_json(&proposal.downgrade())
}

fn to_json(proposal: &SceneProposal) -> Result<serde_json::Value, ProposalError> {
    serde_json::to_value(proposal).map_err(|error| ProposalError(format!("serialize: {error}")))
}

// ---- model ---------------------------------------------------------------------------------------

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SceneProposal {
    schema_version: u32,
    kind: Kind,
    level: Level,
    quality: Quality,
    pipeline: Pipeline,
    frames: Vec<Frame>,
    observations: Vec<Observation>,
    room: Room,
    objects: Vec<Object>,
    calibration: Calibration,
    warnings: Vec<Warning>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    SceneProposal,
}

#[derive(Debug, Deserialize, Serialize)]
enum Level {
    L0,
    L1,
    L2,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Quality {
    Complete,
    Partial,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pipeline {
    version: String,
    device: String,
    models: Vec<Model>,
    timings_ms: BTreeMap<String, f64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Model {
    role: ModelRole,
    name: String,
    version: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    weights_sha256: Option<String>,
    license: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ModelRole {
    Segmentation,
    Depth,
    Features,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    frame_id: String,
    #[serde(deserialize_with = "whole")]
    index: u32,
    #[serde(deserialize_with = "whole")]
    width: u32,
    #[serde(deserialize_with = "whole")]
    height: u32,
    intrinsics: Intrinsics,
    quality: FrameQuality,
    floor: Floor,
    pose: Pose,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Intrinsics {
    fx: f64,
    fy: f64,
    cx: f64,
    cy: f64,
    source: FrameIntrinsicsSource,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum FrameIntrinsicsSource {
    Exif,
    Assumed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct FrameQuality {
    sharpness: f64,
    brightness: f64,
    flags: Vec<FrameFlag>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
enum FrameFlag {
    Blurry,
    Dark,
    Overexposed,
    Duplicate,
    LowTexture,
    NoFloor,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Floor {
    status: FloorStatus,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    inlier_ratio: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    camera_height_m: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pitch_deg: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    roll_deg: Option<f64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum FloorStatus {
    Found,
    NotFound,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pose {
    status: PoseStatus,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    world_from_camera: Option<[f64; 16]>,
    #[serde(
        default,
        deserialize_with = "present_whole",
        skip_serializing_if = "Option::is_none"
    )]
    inliers: Option<u64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    inlier_ratio: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    residual_m: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    scale_to_reference: Option<f64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum PoseStatus {
    Reference,
    Registered,
    Unregistered,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    observation_id: String,
    frame_id: String,
    category: Category,
    /// v3 only: the v2 label (`Some(None)` is JSON null).
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    v2_category: Option<Option<V2Category>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    subtype: Option<String>,
    category_confidence: f64,
    bbox: [f64; 4],
    #[serde(deserialize_with = "Option::deserialize")]
    mask: Option<Mask>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    depth_median_m: Option<f64>,
    flags: Vec<ObservationFlag>,
    #[serde(deserialize_with = "Option::deserialize")]
    object_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Mask {
    format: MaskFormat,
    points: Vec<[f64; 2]>,
    area_fraction: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum MaskFormat {
    Polygon,
}

/// SceneDocument categories; v2 allows only the four of [`V2Category`].
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Category {
    Sofa,
    Armchair,
    Chair,
    Table,
    Desk,
    Bed,
    Wardrobe,
    Dresser,
    Nightstand,
    Shelf,
    Unknown,
}

/// SceneProposal v2 DetectedCategory.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum V2Category {
    Chair,
    Sofa,
    Bed,
    Table,
}

impl From<V2Category> for Category {
    fn from(value: V2Category) -> Self {
        match value {
            V2Category::Chair => Self::Chair,
            V2Category::Sofa => Self::Sofa,
            V2Category::Bed => Self::Bed,
            V2Category::Table => Self::Table,
        }
    }
}

impl Category {
    fn as_v2(self) -> Option<V2Category> {
        match self {
            Self::Chair => Some(V2Category::Chair),
            Self::Sofa => Some(V2Category::Sofa),
            Self::Bed => Some(V2Category::Bed),
            Self::Table => Some(V2Category::Table),
            _ => None,
        }
    }
}

/// The category fields of an observation or an object.
struct Labels<'a> {
    category: Category,
    v2_category: Option<Option<V2Category>>,
    subtype: Option<&'a str>,
    visual_model: Option<&'a str>,
}

impl Labels<'_> {
    /// v2: one of the four categories and none of the v3 fields. v3: the v2
    /// label is present (possibly null); a v2 category keeps its own label
    /// or none; subtypes match `^[a-z][a-z0-9_]{0,31}$`; visual models are ids.
    fn check(&self, path: &str, version: u32) -> Checked {
        if version == 2 {
            ensure(self.category.as_v2().is_some(), || {
                format!("{path}.category must be chair, sofa, bed or table in schema_version 2")
            })?;
            for (field, present) in [
                ("v2_category", self.v2_category.is_some()),
                ("subtype", self.subtype.is_some()),
                ("visual_model", self.visual_model.is_some()),
            ] {
                ensure(!present, || {
                    format!("{path}.{field} exists only in schema_version 3")
                })?;
            }
            return Ok(());
        }
        let Some(label) = self.v2_category else {
            return fail(format!(
                "{path}.v2_category is missing (null when v2 has no class for the item)"
            ));
        };
        if let (Some(label), Some(own)) = (label, self.category.as_v2()) {
            ensure(label == own, || {
                format!("{path}.v2_category must be the category itself or null")
            })?;
        }
        if let Some(subtype) = self.subtype {
            ensure(is_subtype(subtype), || {
                format!("{path}.subtype must match ^[a-z][a-z0-9_]{{0,31}}$")
            })?;
        }
        if let Some(model) = self.visual_model {
            ensure(is_id(model), || {
                format!("{path}.visual_model is not a valid id")
            })?;
        }
        Ok(())
    }
}

/// `^[a-z][a-z0-9_]{0,31}$`
fn is_subtype(value: &str) -> bool {
    matches!(value.as_bytes(), [first, rest @ ..] if first.is_ascii_lowercase()
        && rest.len() <= 31
        && rest.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_'))
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
enum ObservationFlag {
    TouchesBorder,
    Small,
    Elevated,
    NoFloorContact,
    NoDepth,
    Unplaced,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Room {
    #[serde(deserialize_with = "Option::deserialize")]
    floor_polygon_xz: Option<Vec<PointXz>>,
    height_m: f64,
    height_source: HeightSource,
    sides: Vec<Side>,
    geometry_status: RoomGeometryStatus,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    uncertainty_m: Option<f64>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(deny_unknown_fields)]
struct PointXz {
    x: f64,
    z: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum HeightSource {
    CeilingPlane,
    RoomHint,
    Assumed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Side {
    status: SideStatus,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    support: Option<f64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum SideStatus {
    Observed,
    Bounded,
    Unknown,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum RoomGeometryStatus {
    Unknown,
    Estimated,
    Partial,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Object {
    object_id: String,
    category: Category,
    /// v3 only: the v2 label (`Some(None)` is JSON null).
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    v2_category: Option<Option<V2Category>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    subtype: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    visual_model: Option<String>,
    position: Position,
    yaw_deg: f64,
    yaw_ambiguous: bool,
    dimensions: Dimensions,
    geometry_status: ObjectGeometryStatus,
    geometry_source: GeometrySource,
    observation_ids: Vec<String>,
    category_confidence: f64,
    uncertainty: Uncertainty,
    support: Support,
    #[serde(deserialize_with = "whole")]
    frames_seen: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Position {
    x: f64,
    y: f64,
    z: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Dimensions {
    width_m: f64,
    depth_m: f64,
    height_m: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ObjectGeometryStatus {
    Prior,
    Estimated,
    Partial,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum GeometrySource {
    MonocularDepth,
    MultiView,
    CategoryPrior,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Uncertainty {
    position_m: f64,
    width_m: f64,
    depth_m: f64,
    height_m: f64,
    yaw_deg: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Support {
    Floor,
    Elevated,
    Unknown,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Calibration {
    scale_method: ScaleMethod,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    scale_factor: Option<f64>,
    intrinsics_source: IntrinsicsSource,
    #[serde(deserialize_with = "Option::deserialize")]
    reference_frame_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ScaleMethod {
    MonocularMetricPrior,
    UserReference,
    ArSession,
    #[serde(rename = "none")]
    Unscaled,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum IntrinsicsSource {
    Exif,
    Assumed,
    Mixed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Warning {
    code: WarningCode,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    frame_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    object_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum WarningCode {
    NoObjects,
    ScaleUnverified,
    IntrinsicsAssumed,
    FramesUnregistered,
    FloorNotFound,
    WallsNotFound,
    RoomPartial,
    DuplicateFrames,
    LowQualityFrame,
    ObjectOutsideRoom,
    ObjectFromPrior,
    PossibleDuplicate,
}

/// JSON Schema `integer`: any number without a fractional part, so `1600.0`
/// is accepted like `1600`.
fn whole<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: TryFrom<u64>,
{
    struct Whole;
    impl Visitor<'_> for Whole {
        type Value = u64;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("a non-negative integer")
        }
        fn visit_u64<E: de::Error>(self, value: u64) -> Result<u64, E> {
            Ok(value)
        }
        fn visit_i64<E: de::Error>(self, value: i64) -> Result<u64, E> {
            u64::try_from(value).map_err(|_| E::custom("negative integer"))
        }
        fn visit_f64<E: de::Error>(self, value: f64) -> Result<u64, E> {
            if value.fract() == 0.0 && (0.0..=9_007_199_254_740_992.0).contains(&value) {
                Ok(value as u64)
            } else {
                Err(E::custom("not an integer"))
            }
        }
    }
    let value = deserializer.deserialize_u64(Whole)?;
    T::try_from(value).map_err(|_| de::Error::custom("integer out of range"))
}

fn present_whole<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    whole(deserializer).map(Some)
}

// ---- v3 -> v2 ----

const MAX_WARNINGS: usize = 64;

impl Observation {
    fn labels(&self) -> Labels<'_> {
        Labels {
            category: self.category,
            v2_category: self.v2_category,
            subtype: self.subtype.as_deref(),
            visual_model: None,
        }
    }
}

impl Object {
    fn labels(&self) -> Labels<'_> {
        Labels {
            category: self.category,
            v2_category: self.v2_category,
            subtype: self.subtype.as_deref(),
            visual_model: self.visual_model.as_deref(),
        }
    }
}

impl SceneProposal {
    /// The v2 document of a checked v3 proposal (a v2 one is returned as it
    /// is). Mirrored by ai-engine/movelogic_cv/contract.py `to_v2`:
    ///
    /// 1. objects whose v2 label is null are dropped;
    /// 2. observations are kept when they have a v2 label and do not belong
    ///    to a dropped object;
    /// 3. a kept object lists only its kept observations and is dropped when
    ///    none is left; `frames_seen` is recounted as the distinct frames of
    ///    the kept observations when its list changed;
    /// 4. warnings about a dropped object are dropped. If a placed object or
    ///    unassigned extended detection is lost, mark the result partial and
    ///    add `room_partial` if there is room for another warning. Add
    ///    `no_objects` when no object remains and the warning fits;
    /// 5. every kept item takes its v2 label as `category` and loses the v3
    ///    fields.
    fn downgrade(mut self) -> Self {
        if self.schema_version != 3 {
            return self;
        }
        let mut dropped: HashSet<String> = self
            .objects
            .iter()
            .filter(|object| object.v2_category.flatten().is_none())
            .map(|object| object.object_id.clone())
            .collect();
        let hidden_unassigned_detection = self.observations.iter().any(|observation| {
            observation.object_id.is_none() && observation.v2_category.flatten().is_none()
        });
        self.observations.retain(|observation| {
            observation.v2_category.flatten().is_some()
                && observation
                    .object_id
                    .as_ref()
                    .is_none_or(|id| !dropped.contains(id))
        });
        let kept: HashMap<String, String> = self
            .observations
            .iter()
            .map(|o| (o.observation_id.clone(), o.frame_id.clone()))
            .collect();
        let mut objects = Vec::with_capacity(self.objects.len());
        for mut object in std::mem::take(&mut self.objects) {
            let Some(label) = object.v2_category.flatten() else {
                continue;
            };
            let listed = object.observation_ids.len();
            object.observation_ids.retain(|id| kept.contains_key(id));
            if object.observation_ids.is_empty() {
                dropped.insert(object.object_id.clone());
                continue;
            }
            if object.observation_ids.len() != listed {
                let frames: HashSet<&str> = object
                    .observation_ids
                    .iter()
                    .map(|id| kept[id].as_str())
                    .collect();
                object.frames_seen = frames.len() as u32;
            }
            object.category = label.into();
            object.v2_category = None;
            object.subtype = None;
            object.visual_model = None;
            objects.push(object);
        }
        self.objects = objects;
        for observation in &mut self.observations {
            if let Some(label) = observation.v2_category.flatten() {
                observation.category = label.into();
            }
            observation.v2_category = None;
            observation.subtype = None;
        }
        self.warnings.retain(|warning| {
            warning
                .object_id
                .as_ref()
                .is_none_or(|id| !dropped.contains(id))
        });
        if self.objects.is_empty()
            && !self
                .warnings
                .iter()
                .any(|w| w.code == WarningCode::NoObjects)
            && self.warnings.len() < MAX_WARNINGS
        {
            self.warnings.push(Warning {
                code: WarningCode::NoObjects,
                frame_id: None,
                object_id: None,
            });
        }
        if !dropped.is_empty() || hidden_unassigned_detection {
            self.quality = Quality::Partial;
            if self.warnings.len() < MAX_WARNINGS
                && !self.warnings.iter().any(|warning| {
                    warning.code == WarningCode::RoomPartial
                        && warning.frame_id.is_none()
                        && warning.object_id.is_none()
                })
            {
                self.warnings.push(Warning {
                    code: WarningCode::RoomPartial,
                    frame_id: None,
                    object_id: None,
                });
            }
        }
        self.schema_version = 2;
        self
    }
}

// ---- checks --------------------------------------------------------------------------------------

fn fail(message: String) -> Checked {
    Err(ProposalError(message))
}

fn ensure(condition: bool, message: impl FnOnce() -> String) -> Checked {
    if condition { Ok(()) } else { fail(message()) }
}

/// Finite and in `[low, high]`.
fn within(path: &str, value: f64, low: f64, high: f64) -> Checked {
    ensure(value.is_finite() && (low..=high).contains(&value), || {
        format!("{path} must be in [{low}, {high}]")
    })
}

/// Finite and in `(0, high]`.
fn positive(path: &str, value: f64, high: f64) -> Checked {
    ensure(value.is_finite() && value > 0.0 && value <= high, || {
        format!("{path} must be in (0, {high}]")
    })
}

fn unit(path: &str, value: f64) -> Checked {
    within(path, value, 0.0, 1.0)
}

fn non_negative(path: &str, value: f64) -> Checked {
    within(path, value, 0.0, f64::MAX)
}

fn finite(path: &str, value: f64) -> Checked {
    ensure(value.is_finite(), || format!("{path} must be finite"))
}

fn optional(value: Option<f64>, check: impl FnOnce(f64) -> Checked) -> Checked {
    value.map_or(Ok(()), check)
}

fn short(path: &str, text: &str, max_chars: usize) -> Checked {
    ensure(text.chars().count() <= max_chars, || {
        format!("{path} is longer than {max_chars} characters")
    })
}

fn at_most<T>(path: &str, items: &[T], max: usize) -> Checked {
    ensure(items.len() <= max, || {
        format!("{path} has more than {max} items")
    })
}

fn distinct<T: Hash + Eq>(path: &str, items: impl IntoIterator<Item = T>) -> Checked {
    let mut seen = HashSet::new();
    ensure(items.into_iter().all(|item| seen.insert(item)), || {
        format!("{path} has duplicates")
    })
}

impl SceneProposal {
    fn check(&self, frame_ids: &[&str]) -> Checked {
        ensure(matches!(self.schema_version, 2 | 3), || {
            "schema_version must be 2 or 3".into()
        })?;
        self.pipeline.check()?;
        let frames = self.check_frames(frame_ids)?;
        at_most("objects", &self.objects, 40)?;
        distinct(
            "objects.object_id",
            self.objects.iter().map(|o| &o.object_id),
        )?;
        let objects: HashMap<&str, &Object> = self
            .objects
            .iter()
            .map(|object| (object.object_id.as_str(), object))
            .collect();
        let observations = self.check_observations(&frames, &objects)?;
        self.room.check()?;
        self.check_objects(&observations)?;
        self.calibration.check(&frames)?;
        at_most("warnings", &self.warnings, 64)?;
        for (i, warning) in self.warnings.iter().enumerate() {
            if let Some(frame_id) = &warning.frame_id {
                ensure(frames.contains(frame_id.as_str()), || {
                    format!("warnings[{i}].frame_id is not a frame")
                })?;
            }
            if let Some(object_id) = &warning.object_id {
                ensure(objects.contains_key(object_id.as_str()), || {
                    format!("warnings[{i}].object_id is not an object")
                })?;
            }
        }
        Ok(())
    }

    /// The proposal must describe exactly the frames of the job.
    fn check_frames(&self, frame_ids: &[&str]) -> Result<HashSet<&str>, ProposalError> {
        ensure((1..=8).contains(&self.frames.len()), || {
            "frames must have 1..=8 items".into()
        })?;
        ensure(self.frames.len() == frame_ids.len(), || {
            format!(
                "frames has {} items, the job has {}",
                self.frames.len(),
                frame_ids.len()
            )
        })?;
        for (i, frame) in self.frames.iter().enumerate() {
            frame.check(&format!("frames[{i}]"))?;
        }
        distinct("frames.frame_id", self.frames.iter().map(|f| &f.frame_id))?;
        let ids: HashSet<&str> = self.frames.iter().map(|f| f.frame_id.as_str()).collect();
        ensure(frame_ids.iter().all(|id| ids.contains(id)), || {
            "frames do not match the job's frames".into()
        })?;
        Ok(ids)
    }

    fn check_observations<'a>(
        &'a self,
        frames: &HashSet<&str>,
        objects: &HashMap<&str, &Object>,
    ) -> Result<HashMap<&'a str, &'a Observation>, ProposalError> {
        at_most("observations", &self.observations, 160)?;
        let mut by_id = HashMap::new();
        for (i, observation) in self.observations.iter().enumerate() {
            let path = format!("observations[{i}]");
            observation.check(&path)?;
            observation.labels().check(&path, self.schema_version)?;
            ensure(
                by_id
                    .insert(observation.observation_id.as_str(), observation)
                    .is_none(),
                || format!("{path}.observation_id is a duplicate"),
            )?;
            ensure(frames.contains(observation.frame_id.as_str()), || {
                format!("{path}.frame_id is not a frame")
            })?;
            if let Some(object_id) = &observation.object_id {
                let listed = objects
                    .get(object_id.as_str())
                    .is_some_and(|object| object.lists(&observation.observation_id));
                ensure(listed, || {
                    format!("{path}.object_id does not list this observation")
                })?;
            }
        }
        Ok(by_id)
    }

    fn check_objects(&self, observations: &HashMap<&str, &Observation>) -> Checked {
        for (i, object) in self.objects.iter().enumerate() {
            let path = format!("objects[{i}]");
            object.check(&path)?;
            object.labels().check(&path, self.schema_version)?;
            for id in &object.observation_ids {
                let points_back = observations
                    .get(id.as_str())
                    .is_some_and(|o| o.object_id.as_deref() == Some(object.object_id.as_str()));
                ensure(points_back, || {
                    format!(
                        "{path}.observation_ids has {id:?}, which is not an observation of this object"
                    )
                })?;
            }
        }
        Ok(())
    }
}

impl Pipeline {
    fn check(&self) -> Checked {
        short("pipeline.version", &self.version, 64)?;
        short("pipeline.device", &self.device, 32)?;
        at_most("pipeline.models", &self.models, 6)?;
        for (i, model) in self.models.iter().enumerate() {
            let path = format!("pipeline.models[{i}]");
            short(&format!("{path}.name"), &model.name, 96)?;
            short(&format!("{path}.version"), &model.version, 64)?;
            short(&format!("{path}.license"), &model.license, 32)?;
            if let Some(sha) = &model.weights_sha256 {
                ensure(
                    sha.len() == 64 && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
                    || format!("{path}.weights_sha256 must be 64 lowercase hex digits"),
                )?;
            }
        }
        ensure(self.timings_ms.len() <= 16, || {
            "pipeline.timings_ms has more than 16 entries".into()
        })?;
        for (name, value) in &self.timings_ms {
            short("pipeline.timings_ms key", name, 64)?;
            non_negative(&format!("pipeline.timings_ms.{name}"), *value)?;
        }
        Ok(())
    }
}

impl Frame {
    fn check(&self, path: &str) -> Checked {
        ensure(is_frame_id(&self.frame_id), || {
            format!("{path}.frame_id must match ^f[0-9]{{1,2}}$")
        })?;
        ensure(self.index <= 7, || format!("{path}.index must be in 0..=7"))?;
        ensure(
            (16..=12_000).contains(&self.width) && (16..=12_000).contains(&self.height),
            || format!("{path} size must be 16..=12000 px"),
        )?;
        let k = &self.intrinsics;
        positive(&format!("{path}.intrinsics.fx"), k.fx, f64::MAX)?;
        positive(&format!("{path}.intrinsics.fy"), k.fy, f64::MAX)?;
        finite(&format!("{path}.intrinsics.cx"), k.cx)?;
        finite(&format!("{path}.intrinsics.cy"), k.cy)?;
        non_negative(&format!("{path}.quality.sharpness"), self.quality.sharpness)?;
        unit(
            &format!("{path}.quality.brightness"),
            self.quality.brightness,
        )?;
        at_most(&format!("{path}.quality.flags"), &self.quality.flags, 8)?;
        distinct(&format!("{path}.quality.flags"), &self.quality.flags)?;
        let floor = &self.floor;
        optional(floor.inlier_ratio, |v| {
            unit(&format!("{path}.floor.inlier_ratio"), v)
        })?;
        optional(floor.camera_height_m, |v| {
            positive(&format!("{path}.floor.camera_height_m"), v, 5.0)
        })?;
        optional(floor.pitch_deg, |v| {
            within(&format!("{path}.floor.pitch_deg"), v, -90.0, 90.0)
        })?;
        optional(floor.roll_deg, |v| {
            within(&format!("{path}.floor.roll_deg"), v, -90.0, 90.0)
        })?;
        let pose = &self.pose;
        if let Some(matrix) = &pose.world_from_camera {
            rigid(&format!("{path}.pose.world_from_camera"), matrix)?;
        }
        optional(pose.inlier_ratio, |v| {
            unit(&format!("{path}.pose.inlier_ratio"), v)
        })?;
        optional(pose.residual_m, |v| {
            non_negative(&format!("{path}.pose.residual_m"), v)
        })?;
        optional(pose.scale_to_reference, |v| {
            positive(&format!("{path}.pose.scale_to_reference"), v, f64::MAX)
        })
    }
}

/// A rigid camera-to-world transform: orthonormal rotation with det +1 and
/// the last row `0 0 0 1`.
fn rigid(path: &str, m: &[f64; 16]) -> Checked {
    ensure(m.iter().all(|v| v.is_finite()), || {
        format!("{path} must be finite")
    })?;
    let r = |row: usize, col: usize| m[row * 4 + col];
    let mut worst = 0.0_f64;
    for a in 0..3 {
        for b in 0..3 {
            let dot: f64 = (0..3).map(|k| r(k, a) * r(k, b)).sum();
            let identity = if a == b { 1.0 } else { 0.0 };
            worst = worst.max((dot - identity).abs());
        }
    }
    ensure(worst < 1e-3, || {
        format!("{path} rotation is not orthonormal")
    })?;
    let det = r(0, 0) * (r(1, 1) * r(2, 2) - r(1, 2) * r(2, 1))
        - r(0, 1) * (r(1, 0) * r(2, 2) - r(1, 2) * r(2, 0))
        + r(0, 2) * (r(1, 0) * r(2, 1) - r(1, 1) * r(2, 0));
    ensure((det - 1.0).abs() < 1e-2, || {
        format!("{path} rotation must have determinant +1")
    })?;
    let last_row = [m[12], m[13], m[14], m[15] - 1.0];
    ensure(last_row.iter().all(|v| v.abs() < 1e-6), || {
        format!("{path} last row must be 0 0 0 1")
    })
}

impl Observation {
    fn check(&self, path: &str) -> Checked {
        ensure(is_id(&self.observation_id), || {
            format!("{path}.observation_id is not a valid id")
        })?;
        ensure(is_frame_id(&self.frame_id), || {
            format!("{path}.frame_id is not a valid frame id")
        })?;
        unit(
            &format!("{path}.category_confidence"),
            self.category_confidence,
        )?;
        for (i, value) in self.bbox.iter().enumerate() {
            unit(&format!("{path}.bbox[{i}]"), *value)?;
        }
        ensure(
            self.bbox[0] < self.bbox[2] && self.bbox[1] < self.bbox[3],
            || format!("{path}.bbox must have min < max"),
        )?;
        if let Some(mask) = &self.mask {
            ensure((3..=96).contains(&mask.points.len()), || {
                format!("{path}.mask.points must have 3..=96 points")
            })?;
            for (i, point) in mask.points.iter().enumerate() {
                unit(&format!("{path}.mask.points[{i}][0]"), point[0])?;
                unit(&format!("{path}.mask.points[{i}][1]"), point[1])?;
            }
            unit(&format!("{path}.mask.area_fraction"), mask.area_fraction)?;
        }
        optional(self.depth_median_m, |v| {
            positive(&format!("{path}.depth_median_m"), v, 30.0)
        })?;
        at_most(&format!("{path}.flags"), &self.flags, 8)?;
        distinct(&format!("{path}.flags"), &self.flags)?;
        if let Some(object_id) = &self.object_id {
            ensure(is_id(object_id), || {
                format!("{path}.object_id is not a valid id")
            })?;
        }
        Ok(())
    }
}

impl Room {
    fn check(&self) -> Checked {
        within("room.height_m", self.height_m, 1.8, 6.0)?;
        optional(self.uncertainty_m, |v| {
            non_negative("room.uncertainty_m", v)
        })?;
        at_most("room.sides", &self.sides, 32)?;
        for (i, side) in self.sides.iter().enumerate() {
            optional(side.support, |v| {
                unit(&format!("room.sides[{i}].support"), v)
            })?;
        }
        let edges = match &self.floor_polygon_xz {
            Some(polygon) => {
                simple_polygon("room.floor_polygon_xz", polygon)?;
                polygon.len()
            }
            None => 0,
        };
        ensure(self.sides.len() == edges, || {
            format!(
                "room.sides has {} items for {edges} polygon edges",
                self.sides.len()
            )
        })
    }
}

/// 3..=32 vertices, no repeated vertex, positive shoelace area on `(x, z)`
/// and no two edges that touch except neighbours at their shared vertex.
fn simple_polygon(path: &str, points: &[PointXz]) -> Checked {
    ensure((3..=32).contains(&points.len()), || {
        format!("{path} must have 3..=32 vertices")
    })?;
    for (i, p) in points.iter().enumerate() {
        finite(&format!("{path}[{i}].x"), p.x)?;
        finite(&format!("{path}[{i}].z"), p.z)?;
    }
    let n = points.len();
    let edge = |i: usize| (points[i], points[(i + 1) % n]);
    for i in 0..n {
        for j in i + 1..n {
            ensure(points[i] != points[j], || {
                format!("{path} repeats vertex {i} at {j}")
            })?;
        }
    }
    let twice_area: f64 = (0..n)
        .map(|i| {
            let (a, b) = edge(i);
            a.x * b.z - b.x * a.z
        })
        .sum();
    ensure(twice_area > 1e-9, || {
        format!("{path} must have positive shoelace area")
    })?;
    for i in 0..n {
        for j in i + 2..n {
            if i == 0 && j == n - 1 {
                continue;
            }
            let (a, b) = edge(i);
            let (c, d) = edge(j);
            ensure(!segments_touch(a, b, c, d), || {
                format!("{path} edges {i} and {j} intersect")
            })?;
        }
    }
    Ok(())
}

fn cross(o: PointXz, a: PointXz, b: PointXz) -> f64 {
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x)
}

fn on_segment(a: PointXz, b: PointXz, p: PointXz) -> bool {
    p.x >= a.x.min(b.x) && p.x <= a.x.max(b.x) && p.z >= a.z.min(b.z) && p.z <= a.z.max(b.z)
}

fn segments_touch(a: PointXz, b: PointXz, c: PointXz, d: PointXz) -> bool {
    let (d1, d2) = (cross(c, d, a), cross(c, d, b));
    let (d3, d4) = (cross(a, b, c), cross(a, b, d));
    if ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
    {
        return true;
    }
    (d1 == 0.0 && on_segment(c, d, a))
        || (d2 == 0.0 && on_segment(c, d, b))
        || (d3 == 0.0 && on_segment(a, b, c))
        || (d4 == 0.0 && on_segment(a, b, d))
}

impl Object {
    fn lists(&self, observation_id: &str) -> bool {
        self.observation_ids.iter().any(|id| id == observation_id)
    }

    fn check(&self, path: &str) -> Checked {
        ensure(is_id(&self.object_id), || {
            format!("{path}.object_id is not a valid id")
        })?;
        finite(&format!("{path}.position.x"), self.position.x)?;
        finite(&format!("{path}.position.y"), self.position.y)?;
        finite(&format!("{path}.position.z"), self.position.z)?;
        ensure(
            self.yaw_deg.is_finite() && (0.0..360.0).contains(&self.yaw_deg),
            || format!("{path}.yaw_deg must be in [0, 360)"),
        )?;
        positive(
            &format!("{path}.dimensions.width_m"),
            self.dimensions.width_m,
            30.0,
        )?;
        positive(
            &format!("{path}.dimensions.depth_m"),
            self.dimensions.depth_m,
            30.0,
        )?;
        positive(
            &format!("{path}.dimensions.height_m"),
            self.dimensions.height_m,
            30.0,
        )?;
        ensure((1..=8).contains(&self.observation_ids.len()), || {
            format!("{path}.observation_ids must have 1..=8 items")
        })?;
        distinct(&format!("{path}.observation_ids"), &self.observation_ids)?;
        unit(
            &format!("{path}.category_confidence"),
            self.category_confidence,
        )?;
        let u = &self.uncertainty;
        non_negative(&format!("{path}.uncertainty.position_m"), u.position_m)?;
        non_negative(&format!("{path}.uncertainty.width_m"), u.width_m)?;
        non_negative(&format!("{path}.uncertainty.depth_m"), u.depth_m)?;
        non_negative(&format!("{path}.uncertainty.height_m"), u.height_m)?;
        within(
            &format!("{path}.uncertainty.yaw_deg"),
            u.yaw_deg,
            0.0,
            180.0,
        )?;
        ensure((1..=8).contains(&self.frames_seen), || {
            format!("{path}.frames_seen must be in 1..=8")
        })
    }
}

impl Calibration {
    fn check(&self, frames: &HashSet<&str>) -> Checked {
        optional(self.scale_factor, |v| {
            positive("calibration.scale_factor", v, 10.0)
        })?;
        if let Some(frame_id) = &self.reference_frame_id {
            ensure(frames.contains(frame_id.as_str()), || {
                "calibration.reference_frame_id is not a frame".into()
            })?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn fixture(name: &str) -> Value {
        let path = format!(
            "{}/../contracts/fixtures/{name}",
            env!("CARGO_MANIFEST_DIR")
        );
        let text = std::fs::read_to_string(&path).expect("contract fixture");
        serde_json::from_str(&text).unwrap()
    }

    fn golden() -> Value {
        fixture("scene-proposal.valid.json")
    }

    fn golden_v3() -> Value {
        fixture("scene-proposal-v3.valid.json")
    }

    /// The v2 document a client gets for `document` when it did not ask for v3.
    fn as_v2(document: &Value) -> Value {
        let stored = check(document).unwrap();
        serve(&stored, Version::V2).unwrap()
    }

    fn rejects_v3(change: impl FnOnce(&mut Value), expected: &str) {
        let mut document = golden_v3();
        change(&mut document);
        let error = check(&document).expect_err(expected);
        assert!(
            error.0.contains(expected),
            "expected {expected:?} in {:?}",
            error.0
        );
    }

    fn ids(document: &Value, list: &str, key: &str) -> Vec<String> {
        document[list]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item[key].as_str().unwrap().to_owned())
            .collect()
    }

    fn check(document: &Value) -> Result<Value, ProposalError> {
        validate(document.to_string().as_bytes(), &["f0", "f1"])
    }

    fn rejects(change: impl FnOnce(&mut Value), expected: &str) {
        let mut document = golden();
        change(&mut document);
        let error = check(&document).expect_err(expected);
        assert!(
            error.0.contains(expected),
            "expected {expected:?} in {:?}",
            error.0
        );
    }

    #[test]
    fn golden_fixture_passes_and_round_trips() {
        let stored = check(&golden()).unwrap();
        // Re-serialization keeps every value; only number formatting may change.
        let reparsed: SceneProposal = serde_json::from_value(stored.clone()).unwrap();
        assert_eq!(serde_json::to_value(&reparsed).unwrap(), stored);
        assert_eq!(stored["frames"][1]["pose"]["inliers"], json!(143));
        assert_eq!(stored["observations"][4]["mask"], Value::Null);
        assert_eq!(stored["calibration"]["reference_frame_id"], json!("f0"));
        assert!(stored["frames"][0]["pose"].get("inliers").is_none());
        assert_eq!(
            stored["room"]["floor_polygon_xz"].as_array().unwrap().len(),
            4
        );
    }

    #[test]
    fn frames_must_match_the_job() {
        let document = golden();
        let bytes = document.to_string();
        assert!(validate(bytes.as_bytes(), &["f0"]).is_err());
        assert!(validate(bytes.as_bytes(), &["f0", "f1", "f2"]).is_err());
        assert!(validate(bytes.as_bytes(), &["f0", "f2"]).is_err());
        assert!(validate(bytes.as_bytes(), &["f1", "f0"]).is_ok());
    }

    #[test]
    fn unknown_fields_and_missing_nullables_are_rejected() {
        rejects(|d| d["extra"] = json!(1), "unknown field");
        rejects(
            |d| d["frames"][0]["quality"]["noise"] = json!(0.1),
            "unknown field",
        );
        rejects(
            |d| {
                d["observations"][0].as_object_mut().unwrap().remove("mask");
            },
            "missing field `mask`",
        );
        rejects(
            |d| {
                d["calibration"]
                    .as_object_mut()
                    .unwrap()
                    .remove("reference_frame_id");
            },
            "missing field `reference_frame_id`",
        );
        rejects(
            |d| d["calibration"]["scale_factor"] = Value::Null,
            "invalid type: null",
        );
        rejects(|d| d["level"] = json!("L3"), "unknown variant");
    }

    #[test]
    fn non_finite_and_out_of_range_numbers_are_rejected() {
        // JSON cannot carry NaN; an overflowing literal must not sneak in as infinity.
        let mut text = golden().to_string();
        text = text.replacen("\"height_m\":2.6", "\"height_m\":1e999", 1);
        assert!(validate(text.as_bytes(), &["f0", "f1"]).is_err());
        rejects(|d| d["room"]["height_m"] = json!(6.5), "room.height_m");
        rejects(
            |d| d["objects"][0]["yaw_deg"] = json!(360.0),
            "objects[0].yaw_deg",
        );
        rejects(
            |d| d["observations"][0]["category_confidence"] = json!(1.2),
            "observations[0].category_confidence",
        );
        rejects(|d| d["frames"][0]["width"] = json!(12001), "frames[0] size");
        rejects(
            |d| d["frames"][0]["width"] = json!(1600.5),
            "not an integer",
        );
        assert!(
            check(&{
                let mut d = golden();
                d["frames"][0]["width"] = json!(1600.0);
                d
            })
            .is_ok()
        );
    }

    #[test]
    fn ids_must_be_unique_and_resolve() {
        rejects(
            |d| d["observations"][1]["observation_id"] = json!("f0-o0"),
            "observation_id",
        );
        rejects(
            |d| d["objects"][1]["object_id"] = json!("o0"),
            "objects.object_id has duplicates",
        );
        rejects(
            |d| d["observations"][0]["frame_id"] = json!("f5"),
            "observations[0].frame_id is not a frame",
        );
        rejects(
            |d| d["observations"][1]["object_id"] = json!("o0"),
            "observations[1].object_id does not list this observation",
        );
        rejects(
            |d| d["objects"][1]["observation_ids"] = json!(["f0-o1", "f1-o2"]),
            "objects[1].observation_ids",
        );
        rejects(
            |d| d["warnings"][3]["object_id"] = json!("o9"),
            "warnings[3].object_id",
        );
        rejects(
            |d| d["calibration"]["reference_frame_id"] = json!("f7"),
            "reference_frame_id",
        );
    }

    #[test]
    fn boxes_and_masks_are_checked() {
        rejects(
            |d| d["observations"][0]["bbox"] = json!([0.7, 0.41, 0.69, 0.66]),
            "bbox must have min < max",
        );
        rejects(
            |d| d["observations"][0]["mask"]["points"] = json!([[0.1, 0.1], [0.2, 0.2]]),
            "mask.points must have 3..=96",
        );
        rejects(
            |d| d["observations"][0]["mask"]["points"][0] = json!([1.1, 0.2]),
            "mask.points[0][0]",
        );
        rejects(
            |d| d["observations"][0]["bbox"] = json!([0.1, 0.2, 0.3]),
            "invalid length",
        );
    }

    #[test]
    fn floor_polygon_must_be_simple_and_counterclockwise_in_xz() {
        rejects(
            |d| d["room"]["floor_polygon_xz"] = json!([{"x": 0, "z": 0}, {"x": 0, "z": 3.8}, {"x": 4.6, "z": 3.8}, {"x": 4.6, "z": 0}]),
            "positive shoelace area",
        );
        rejects(
            |d| {
                d["room"]["floor_polygon_xz"] = json!([
                    {"x": 0, "z": 0}, {"x": 4, "z": 0}, {"x": 4, "z": 4}, {"x": 2, "z": -1}, {"x": 0, "z": 4}
                ])
            },
            "intersect",
        );
        rejects(
            |d| d["room"]["floor_polygon_xz"] = json!([{"x": 0, "z": 0}, {"x": 4.6, "z": 0}, {"x": 4.6, "z": 3.8}, {"x": 0, "z": 0}]),
            "repeats vertex",
        );
        rejects(
            |d| d["room"]["sides"] = json!([{"status": "observed"}]),
            "room.sides has 1 items for 4 polygon edges",
        );
        rejects(
            |d| d["room"]["floor_polygon_xz"] = Value::Null,
            "room.sides has 4 items for 0 polygon edges",
        );
        let mut open = golden();
        open["room"]["floor_polygon_xz"] = Value::Null;
        open["room"]["sides"] = json!([]);
        assert!(check(&open).is_ok());
    }

    #[test]
    fn camera_poses_must_be_rigid() {
        rejects(
            |d| {
                d["frames"][0]["pose"]["world_from_camera"] =
                    json!([1, 0, 0, 2.3, 0, 1, 0, 1.35, 0, 0, -1, 3.6, 0, 0, 0, 1])
            },
            "determinant +1",
        );
        rejects(
            |d| {
                d["frames"][0]["pose"]["world_from_camera"] =
                    json!([2, 0, 0, 2.3, 0, -1, 0, 1.35, 0, 0, -1, 3.6, 0, 0, 0, 1])
            },
            "not orthonormal",
        );
        rejects(
            |d| {
                d["frames"][0]["pose"]["world_from_camera"] =
                    json!([1, 0, 0, 2.3, 0, -1, 0, 1.35, 0, 0, -1, 3.6, 0, 0.5, 0, 1])
            },
            "last row",
        );
        rejects(
            |d| d["frames"][0]["pose"]["world_from_camera"] = json!([1, 0, 0, 1]),
            "invalid length",
        );
    }
    #[test]
    fn v3_golden_passes_round_trips_and_down_converts_to_the_v2_golden() {
        let stored = check(&golden_v3()).unwrap();
        let reparsed: SceneProposal = serde_json::from_value(stored.clone()).unwrap();
        assert_eq!(serde_json::to_value(&reparsed).unwrap(), stored);
        assert_eq!(stored["schema_version"], json!(3));
        assert_eq!(stored["objects"][2]["category"], json!("armchair"));
        assert_eq!(stored["objects"][2]["v2_category"], json!("chair"));
        assert_eq!(stored["objects"][4]["v2_category"], Value::Null);
        assert_eq!(stored["objects"][1]["visual_model"], json!("table_coffee"));
        assert!(stored["objects"][3].get("subtype").is_none());

        let v2 = check(&golden()).unwrap();
        assert_eq!(serve(&stored, Version::V2).unwrap(), v2);
        assert_eq!(serve(&stored, Version::V3).unwrap(), stored);
        assert_eq!(serve(&v2, Version::V3).unwrap(), v2);
        assert_eq!(serve(&v2, Version::V2).unwrap(), v2);
        // The served v2 passes the v2 rules on its own.
        assert!(check(&serve(&stored, Version::V2).unwrap()).is_ok());
    }

    #[test]
    fn v2_keeps_its_four_categories_and_has_no_v3_fields() {
        rejects(
            |d| d["objects"][0]["category"] = json!("wardrobe"),
            "objects[0].category must be chair, sofa, bed or table in schema_version 2",
        );
        rejects(
            |d| d["observations"][2]["category"] = json!("unknown"),
            "observations[2].category must be chair, sofa, bed or table",
        );
        rejects(
            |d| d["objects"][0]["v2_category"] = json!("sofa"),
            "objects[0].v2_category exists only in schema_version 3",
        );
        rejects(
            |d| d["observations"][0]["subtype"] = json!("corner"),
            "observations[0].subtype exists only in schema_version 3",
        );
        rejects(
            |d| d["objects"][0]["visual_model"] = json!("sofa_3"),
            "objects[0].visual_model exists only in schema_version 3",
        );
        rejects(
            |d| d["schema_version"] = json!(4),
            "schema_version must be 2 or 3",
        );
        rejects(
            |d| d["objects"][0]["category"] = json!("television"),
            "unknown variant",
        );
    }

    #[test]
    fn v3_labels_are_checked() {
        rejects_v3(
            |d| {
                d["objects"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("v2_category");
            },
            "objects[0].v2_category is missing",
        );
        rejects_v3(
            |d| d["objects"][1]["v2_category"] = json!("chair"),
            "objects[1].v2_category must be the category itself or null",
        );
        rejects_v3(
            |d| d["observations"][0]["v2_category"] = json!("bed"),
            "observations[0].v2_category must be the category itself or null",
        );
        rejects_v3(
            |d| d["objects"][0]["subtype"] = json!("Big Sofa"),
            "objects[0].subtype must match",
        );
        rejects_v3(
            |d| d["objects"][0]["subtype"] = json!(format!("a{}", "b".repeat(32))),
            "objects[0].subtype must match",
        );
        rejects_v3(
            |d| d["objects"][0]["visual_model"] = json!("sofa.3"),
            "objects[0].visual_model is not a valid id",
        );
        rejects_v3(
            |d| d["observations"][0]["visual_model"] = json!("sofa_3"),
            "unknown field `visual_model`",
        );
        rejects_v3(
            |d| d["objects"][0]["category"] = json!("television"),
            "unknown variant",
        );
        rejects_v3(
            |d| d["objects"][0]["v2_category"] = json!("armchair"),
            "unknown variant",
        );
        // Other canonical categories may carry the v2 label of the same instance.
        let mut stool = golden_v3();
        stool["objects"][3]["category"] = json!("unknown");
        stool["objects"][3]["subtype"] = json!("stool");
        stool["observations"][7]["category"] = json!("unknown");
        assert_eq!(as_v2(&stool), check(&golden()).unwrap());
        let mut desk = golden_v3();
        desk["objects"][1]["category"] = json!("desk");
        desk["observations"][1]["category"] = json!("desk");
        assert_eq!(as_v2(&desk), check(&golden()).unwrap());
    }

    #[test]
    fn down_conversion_drops_extended_items_and_keeps_references() {
        let v2 = as_v2(&golden_v3());
        assert_eq!(v2["schema_version"], json!(2));
        assert_eq!(ids(&v2, "objects", "object_id"), ["o0", "o1", "o2", "o3"]);
        assert_eq!(
            ids(&v2, "observations", "observation_id"),
            ["f0-o0", "f0-o1", "f0-o2", "f1-o0", "f1-o1", "f1-o2"]
        );
        // o1 keeps only its v2 observation and is now seen in one frame.
        assert_eq!(v2["objects"][1]["observation_ids"], json!(["f0-o1"]));
        assert_eq!(v2["objects"][1]["frames_seen"], json!(1));
        // The warning about the dropped obstacle o5 is gone.
        assert!(
            v2["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .all(|w| w["object_id"] != "o5")
        );
        for list in ["objects", "observations"] {
            for item in v2[list].as_array().unwrap() {
                for field in ["v2_category", "subtype", "visual_model"] {
                    assert!(item.get(field).is_none(), "{list}: {field}");
                }
            }
        }
    }

    #[test]
    fn an_object_left_without_v2_observations_goes_with_its_warnings() {
        let mut document = golden_v3();
        // f1-o2 is the only observation of chair o3, which has a warning.
        document["observations"][7]["v2_category"] = Value::Null;
        let v2 = as_v2(&document);
        assert_eq!(ids(&v2, "objects", "object_id"), ["o0", "o1", "o2"]);
        assert!(!ids(&v2, "observations", "observation_id").contains(&"f1-o2".to_owned()));
        assert!(
            v2["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .all(|w| w["object_id"] != "o3")
        );
    }

    #[test]
    fn only_extended_objects_become_no_objects() {
        let mut document = golden_v3();
        for list in ["observations", "objects"] {
            for item in document[list].as_array_mut().unwrap() {
                item["v2_category"] = Value::Null;
                if ["chair", "sofa", "bed", "table"].contains(&item["category"].as_str().unwrap()) {
                    item["category"] = json!("unknown");
                }
            }
        }
        let v2 = as_v2(&document);
        assert_eq!(v2["objects"], json!([]));
        assert_eq!(v2["observations"], json!([]));
        let codes: Vec<_> = v2["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["code"].clone())
            .collect();
        assert_eq!(
            codes,
            [
                json!("scale_unverified"),
                json!("intrinsics_assumed"),
                json!("room_partial"),
                json!("no_objects")
            ]
        );
    }

    #[test]
    fn a_v3_answer_needs_a_v3_request() {
        let v3 = golden_v3().to_string();
        let v2 = golden().to_string();
        let frames = ["f0", "f1"];
        assert_eq!(
            validate_answer(v3.as_bytes(), &frames, Version::V2),
            Err(ProposalError("schema_version 3 was not asked for".into()))
        );
        assert!(validate_answer(v3.as_bytes(), &frames, Version::V3).is_ok());
        assert!(validate_answer(v2.as_bytes(), &frames, Version::V2).is_ok());
        assert!(validate_answer(v2.as_bytes(), &frames, Version::V3).is_ok());
    }

    #[test]
    fn requested_versions() {
        assert_eq!(Version::requested(None), Ok(Version::V2));
        assert_eq!(Version::requested(Some("2")), Ok(Version::V2));
        assert_eq!(Version::requested(Some("3")), Ok(Version::V3));
        assert_eq!(Version::requested(Some(" 3 ")), Ok(Version::V3));
        assert_eq!(Version::requested(Some("7")), Ok(Version::V3));
        assert_eq!(Version::requested(Some("0003")), Ok(Version::V3));
        for bad in ["", "1", "0", "-3", "3.0", "v3", "\u{663}", "99999", "+3"] {
            assert!(Version::requested(Some(bad)).is_err(), "{bad:?}");
        }
    }
    fn summary(v2: &Value) -> Value {
        let list = |name: &str, keys: &[&str]| -> Value {
            v2[name]
                .as_array()
                .unwrap()
                .iter()
                .map(|item| {
                    Value::Array(
                        keys.iter()
                            .map(|k| item.get(*k).cloned().unwrap_or(Value::Null))
                            .collect(),
                    )
                })
                .collect()
        };
        json!({
            "quality": v2["quality"],
            "objects": list("objects", &["object_id", "category", "observation_ids", "frames_seen"]),
            "observations": list("observations", &["observation_id", "category", "object_id"]),
            "warnings": list("warnings", &["code", "object_id"]),
        })
    }

    #[test]
    fn shared_down_conversion_cases() {
        // The same cases and expected results as ai-engine/tests/test_contract.py.
        let cases = fixture("scene-proposal-v3.downgrade-cases.json");
        let base = fixture(cases["base"].as_str().unwrap());
        let list = cases["cases"].as_array().unwrap();
        assert!(list.len() >= 8);
        for case in list {
            let name = case["name"].as_str().unwrap();
            let mut document = base.clone();
            for op in case["set"].as_array().unwrap() {
                set_pointer(&mut document, op[0].as_str().unwrap(), op[1].clone());
            }
            let v2 = as_v2(&document);
            assert!(check(&v2).is_ok(), "{name}: the result passes v2");
            let expected = json!({
                "quality": case["quality"], "objects": case["objects"], "observations": case["observations"], "warnings": case["warnings"],
            });
            assert_eq!(summary(&v2), expected, "{name}");
        }
    }

    /// Sets `/a/0/b`: an existing array element, or an object member (added when missing).
    fn set_pointer(document: &mut Value, pointer: &str, value: Value) {
        let (parent, key) = pointer.rsplit_once('/').unwrap();
        match document.pointer_mut(parent).unwrap() {
            Value::Array(items) => items[key.parse::<usize>().unwrap()] = value,
            Value::Object(members) => {
                members.insert(key.to_owned(), value);
            }
            other => panic!("{parent} is {other}"),
        }
    }

    #[test]
    fn down_conversion_invariants_on_generated_variants() {
        const LABELS: [&str; 4] = ["chair", "sofa", "bed", "table"];
        const REFINED: [&str; 7] = [
            "armchair",
            "desk",
            "wardrobe",
            "dresser",
            "nightstand",
            "shelf",
            "unknown",
        ];
        // A small deterministic generator (64-bit LCG), so the run is the same everywhere.
        let mut state: u64 = 20_261_128;
        let mut next = move |n: u64| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) % n
        };
        for _ in 0..400 {
            let mut document = golden_v3();
            for list in ["observations", "objects"] {
                for item in document[list].as_array_mut().unwrap() {
                    if next(10) < 3 {
                        item["v2_category"] = Value::Null;
                    } else if item["v2_category"].is_null() && next(10) < 3 {
                        let label = LABELS[next(4) as usize];
                        item["v2_category"] = json!(label);
                        if LABELS.contains(&item["category"].as_str().unwrap()) {
                            item["category"] = json!(label);
                        }
                    }
                    if next(10) < 3 {
                        item["category"] = json!(REFINED[next(7) as usize]);
                    }
                }
            }
            let v2 = as_v2(&document);
            assert!(check(&v2).is_ok(), "{document}");
            let label = |list: &str, key: &str, id: &str| -> Value {
                document[list]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item[key] == id)
                    .map(|item| item["v2_category"].clone())
                    .unwrap()
            };
            let kept_objects: HashSet<String> =
                ids(&v2, "objects", "object_id").into_iter().collect();
            for item in v2["observations"].as_array().unwrap() {
                let id = item["observation_id"].as_str().unwrap();
                assert_eq!(
                    item["category"],
                    label("observations", "observation_id", id)
                );
            }
            for item in v2["objects"].as_array().unwrap() {
                let id = item["object_id"].as_str().unwrap();
                assert_eq!(item["category"], label("objects", "object_id", id));
            }
            let expected: Vec<String> = document["observations"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|o| {
                    !o["v2_category"].is_null()
                        && o["object_id"]
                            .as_str()
                            .is_none_or(|id| kept_objects.contains(id))
                })
                .map(|o| o["observation_id"].as_str().unwrap().to_owned())
                .collect();
            assert_eq!(ids(&v2, "observations", "observation_id"), expected);
            let no_objects = v2["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w["code"] == "no_objects");
            assert_eq!(no_objects, v2["objects"].as_array().unwrap().is_empty());
        }
    }

    /// Real CV worker answers (contracts/fixtures/worker: GPU profile, extended categories on, 1/3/6/8 unrelated
    /// photos), each answered as v3 and as v2 for the same photos. The API accepts both, and the v2 a v2 client is
    /// served from the stored v3 equals the worker's own v2 answer apart from the measured timings. Extra answers
    /// (for example a whole benchmark run) can be checked the same way with MOVELOGIC_PROPOSAL_DIR=<dir of
    /// *.v3.json/*.v2.json pairs>.
    #[test]
    fn real_worker_answers_validate_and_down_convert_like_the_worker() {
        let fixtures = format!(
            "{}/../contracts/fixtures/worker",
            env!("CARGO_MANIFEST_DIR")
        );
        let mut dirs = vec![std::path::PathBuf::from(fixtures)];
        if let Ok(extra) = std::env::var("MOVELOGIC_PROPOSAL_DIR") {
            dirs.push(extra.into());
        }
        let mut pairs = 0;
        for dir in dirs {
            let mut names: Vec<_> = std::fs::read_dir(&dir)
                .expect("proposal directory")
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.to_string_lossy().ends_with(".v3.json"))
                .collect();
            names.sort();
            for v3_path in names {
                let v2_path = std::path::PathBuf::from(
                    v3_path.to_string_lossy().replace(".v3.json", ".v2.json"),
                );
                let read = |path: &std::path::Path| -> Value {
                    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
                };
                let (v3, v2) = (read(&v3_path), read(&v2_path));
                let frames: Vec<String> = ids(&v3, "frames", "frame_id");
                let frames: Vec<&str> = frames.iter().map(String::as_str).collect();
                let name = v3_path.display().to_string();
                let stored = validate_answer(v3.to_string().as_bytes(), &frames, Version::V3)
                    .unwrap_or_else(|e| panic!("{name}: {}", e.0));
                assert_eq!(stored["schema_version"], 3, "{name}");
                assert!(
                    validate_answer(v3.to_string().as_bytes(), &frames, Version::V2).is_err(),
                    "{name}: v3 must not be stored for a v2 request"
                );
                let stored_v2 = validate_answer(v2.to_string().as_bytes(), &frames, Version::V2)
                    .unwrap_or_else(|e| panic!("{name} (v2): {}", e.0));
                let without_timings = |mut doc: Value| {
                    doc["pipeline"]["timings_ms"] = json!({});
                    doc
                };
                assert_eq!(
                    without_timings(serve(&stored, Version::V2).unwrap()),
                    without_timings(stored_v2.clone()),
                    "{name}: served v2 differs from the worker's v2 answer"
                );
                assert_eq!(serve(&stored, Version::V3).unwrap(), stored, "{name}");
                pairs += 1;
            }
        }
        assert!(pairs >= 4, "only {pairs} worker answers checked");
    }
}
