//! `ScanCapture` (contracts/scan-capture.schema.json): the metadata part of an
//! upload, checked by shape and by the rules the schema cannot express.

use crate::{
    error::ApiError,
    schema::{is_frame_id, is_uuid_v4, present},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub const MAX_FRAMES: usize = 8;
pub const MAX_FRAME_BYTES: u64 = 12 * 1024 * 1024;
pub const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
/// Largest accepted `capture` part.
pub const MAX_CAPTURE_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ScanCapture {
    schema_version: u32,
    request_id: String,
    frames: Vec<CaptureFrame>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    room_hint: Option<RoomHint>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CaptureFrame {
    frame_id: String,
    order: u32,
    source: FrameSource,
    byte_size: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum FrameSource {
    Camera,
    Gallery,
    Ar,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RoomHint {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    width_m: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    depth_m: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    height_m: Option<f64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CaptureError {
    Invalid(String),
    TooManyFrames,
    TooLarge(String),
}

impl From<CaptureError> for ApiError {
    fn from(error: CaptureError) -> Self {
        match error {
            CaptureError::Invalid(message) => ApiError::invalid(message),
            CaptureError::TooManyFrames => {
                ApiError::photo_limit(format!("at most {MAX_FRAMES} frames"))
            }
            CaptureError::TooLarge(message) => ApiError::too_large(message),
        }
    }
}

fn invalid<T>(message: impl Into<String>) -> Result<T, CaptureError> {
    Err(CaptureError::Invalid(message.into()))
}

impl CaptureFrame {
    pub fn frame_id(&self) -> &str {
        &self.frame_id
    }

    pub fn byte_size(&self) -> u64 {
        self.byte_size
    }
}

impl ScanCapture {
    /// Parses and validates the bytes of a `capture` part.
    pub fn parse(bytes: &[u8]) -> Result<Self, CaptureError> {
        let capture: Self = serde_json::from_slice(bytes)
            .map_err(|error| CaptureError::Invalid(format!("capture: {error}")))?;
        capture.validate()?;
        Ok(capture)
    }

    fn validate(&self) -> Result<(), CaptureError> {
        if self.schema_version != 2 {
            return invalid("capture: schema_version must be 2");
        }
        if !is_uuid_v4(&self.request_id) {
            return invalid("capture: request_id must be a lowercase UUID v4");
        }
        if self.frames.is_empty() {
            return invalid("capture: at least one frame is required");
        }
        if self.frames.len() > MAX_FRAMES {
            return Err(CaptureError::TooManyFrames);
        }
        let mut ids = HashSet::new();
        let mut orders = HashSet::new();
        for frame in &self.frames {
            if !is_frame_id(&frame.frame_id) {
                return invalid("capture: frame_id must match ^f[0-9]{1,2}$");
            }
            if frame.order > 7 {
                return invalid("capture: order must be in 0..=7");
            }
            if frame.byte_size == 0 {
                return invalid("capture: byte_size must be positive");
            }
            if frame.byte_size > MAX_FRAME_BYTES {
                return Err(CaptureError::TooLarge(format!(
                    "frame {} is larger than {MAX_FRAME_BYTES} bytes",
                    frame.frame_id
                )));
            }
            if !ids.insert(frame.frame_id.as_str()) {
                return invalid(format!("capture: duplicate frame_id {}", frame.frame_id));
            }
            if !orders.insert(frame.order) {
                return invalid(format!("capture: duplicate order {}", frame.order));
            }
        }
        if self.frames.iter().map(|f| f.byte_size).sum::<u64>() > MAX_TOTAL_BYTES {
            return Err(CaptureError::TooLarge(format!(
                "frames are larger than {MAX_TOTAL_BYTES} bytes in total"
            )));
        }
        if let Some(hint) = &self.room_hint {
            let within = |value: Option<f64>, low: f64, high: f64| {
                value.is_none_or(|v| v.is_finite() && (low..=high).contains(&v))
            };
            if !within(hint.width_m, 1.0, 30.0)
                || !within(hint.depth_m, 1.0, 30.0)
                || !within(hint.height_m, 1.8, 6.0)
            {
                return invalid("capture: room_hint is out of range");
            }
        }
        Ok(())
    }

    /// Reads a capture that was validated before it was stored.
    pub fn from_stored(value: &serde_json::Value) -> Option<Self> {
        serde_json::from_value(value.clone()).ok()
    }

    pub fn request_id(&self) -> Uuid {
        Uuid::parse_str(&self.request_id).expect("validated request_id")
    }

    /// Frames in the order their parts are uploaded.
    pub fn frames(&self) -> &[CaptureFrame] {
        &self.frames
    }

    /// Frame ids sorted by `order`, the order the CV worker expects its parts in.
    pub fn frame_ids_by_order(&self) -> Vec<&str> {
        let mut frames: Vec<&CaptureFrame> = self.frames.iter().collect();
        frames.sort_by_key(|frame| frame.order);
        frames.iter().map(|frame| frame.frame_id.as_str()).collect()
    }

    /// The validated document, re-serialized deterministically.
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::to_value(self).expect("capture serializes")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(value: serde_json::Value) -> Result<ScanCapture, CaptureError> {
        ScanCapture::parse(value.to_string().as_bytes())
    }

    fn valid() -> serde_json::Value {
        json!({
            "schema_version": 2,
            "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
            "frames": [
                {"frame_id": "f0", "order": 0, "source": "camera", "byte_size": 2481152},
                {"frame_id": "f1", "order": 1, "source": "gallery", "byte_size": 1913344}
            ],
            "room_hint": {"width_m": 4.6}
        })
    }

    fn with(path: &[&str], value: serde_json::Value) -> serde_json::Value {
        let mut document = valid();
        let mut node = &mut document;
        for key in &path[..path.len() - 1] {
            node = match key.parse::<usize>() {
                Ok(index) => &mut node[index],
                Err(_) => &mut node[*key],
            };
        }
        let last = path[path.len() - 1];
        match last.parse::<usize>() {
            Ok(index) => node[index] = value,
            Err(_) => node[last] = value,
        }
        document
    }

    #[test]
    fn golden_fixture_is_accepted() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../contracts/fixtures/scan-capture.valid.json"
        );
        let bytes = std::fs::read(path).expect("contracts/fixtures/scan-capture.valid.json");
        let capture = ScanCapture::parse(&bytes).unwrap();
        assert_eq!(capture.frames().len(), 2);
        assert_eq!(capture.frame_ids_by_order(), ["f0", "f1"]);
        assert_eq!(
            capture.request_id().to_string(),
            "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17"
        );
    }

    #[test]
    fn round_trips_without_inventing_fields() {
        let capture = parse(valid()).unwrap();
        assert_eq!(capture.to_json(), valid());
        let stored = ScanCapture::from_stored(&capture.to_json()).unwrap();
        assert_eq!(stored.frames()[1].frame_id(), "f1");
    }

    #[test]
    fn rejects_shape_violations() {
        let cases = [
            with(&["schema_version"], json!(1)),
            with(
                &["request_id"],
                json!("3F2B8C1E-5D4A-4C7B-9E21-0A6F4D2C8B17"),
            ),
            with(&["request_id"], json!("not-a-uuid")),
            with(&["frames"], json!([])),
            with(&["frames", "0", "frame_id"], json!("frame0")),
            with(&["frames", "0", "frame_id"], json!("f100")),
            with(&["frames", "1", "frame_id"], json!("f0")),
            with(&["frames", "1", "order"], json!(0)),
            with(&["frames", "0", "order"], json!(8)),
            with(&["frames", "0", "order"], json!(-1)),
            with(&["frames", "0", "source"], json!("scanner")),
            with(&["frames", "0", "byte_size"], json!(0)),
            with(&["frames", "0", "extra"], json!(true)),
            with(&["room_hint", "width_m"], json!(0.5)),
            with(&["room_hint", "height_m"], json!(null)),
            with(&["room_hint"], json!(null)),
            with(&["unknown"], json!(1)),
        ];
        for case in cases {
            assert!(
                matches!(parse(case.clone()), Err(CaptureError::Invalid(_))),
                "{case}"
            );
        }
    }

    #[test]
    fn size_and_count_limits_have_their_own_codes() {
        let too_big = with(&["frames", "0", "byte_size"], json!(MAX_FRAME_BYTES + 1));
        assert!(matches!(parse(too_big), Err(CaptureError::TooLarge(_))));
        let frames: Vec<_> = (0..8)
            .map(|i| json!({"frame_id": format!("f{i}"), "order": i, "source": "camera", "byte_size": MAX_FRAME_BYTES}))
            .collect();
        let total = with(&["frames"], json!(frames));
        assert!(matches!(parse(total), Err(CaptureError::TooLarge(_))));
        let nine: Vec<_> = (0..9)
            .map(|i| json!({"frame_id": format!("f{i}"), "order": i % 8, "source": "camera", "byte_size": 1}))
            .collect();
        assert_eq!(
            parse(with(&["frames"], json!(nine))).unwrap_err(),
            CaptureError::TooManyFrames
        );
    }

    #[test]
    fn worker_order_follows_order_field() {
        let swapped = json!({
            "schema_version": 2,
            "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
            "frames": [
                {"frame_id": "f1", "order": 1, "source": "camera", "byte_size": 1},
                {"frame_id": "f0", "order": 0, "source": "camera", "byte_size": 1}
            ]
        });
        let capture = parse(swapped).unwrap();
        assert_eq!(capture.frames()[0].frame_id(), "f1");
        assert_eq!(capture.frame_ids_by_order(), ["f0", "f1"]);
    }
}
