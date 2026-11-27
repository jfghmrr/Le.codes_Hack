//! The JSON contracts this server checks (contracts/*.schema.json): the
//! upload's `ScanCapture`, the worker's `SceneProposal`, and the identifier
//! patterns and serde helpers they share, which keep "absent" and "null"
//! apart the way the schemas do.

pub mod capture;
pub mod proposal;

use serde::{Deserialize, Deserializer};

/// `^f[0-9]{1,2}$`
pub fn is_frame_id(value: &str) -> bool {
    matches!(value.as_bytes(), [b'f', rest @ ..] if (1..=2).contains(&rest.len()) && rest.iter().all(u8::is_ascii_digit))
}

/// `^[A-Za-z0-9_-]{1,64}$`
pub fn is_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
pub fn is_uuid_v4(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, &b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'4',
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

/// For an optional property that may be absent but is never `null`: use with
/// `#[serde(default, deserialize_with = "present")]`.
pub fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_ids() {
        for valid in ["f0", "f7", "f12", "f99"] {
            assert!(is_frame_id(valid), "{valid}");
        }
        for invalid in ["", "f", "f100", "F1", "g1", "f-1", "f1 ", "f١"] {
            assert!(!is_frame_id(invalid), "{invalid}");
        }
    }

    #[test]
    fn ids() {
        assert!(is_id("f0-o1_A"));
        assert!(is_id(&"a".repeat(64)));
        assert!(!is_id(&"a".repeat(65)));
        assert!(!is_id(""));
        assert!(!is_id("a.b"));
    }

    #[test]
    fn uuid_v4() {
        assert!(is_uuid_v4("3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17"));
        assert!(!is_uuid_v4("3F2B8C1E-5D4A-4C7B-9E21-0A6F4D2C8B17"));
        assert!(!is_uuid_v4("3f2b8c1e-5d4a-1c7b-9e21-0a6f4d2c8b17"));
        assert!(!is_uuid_v4("3f2b8c1e-5d4a-4c7b-7e21-0a6f4d2c8b17"));
        assert!(!is_uuid_v4("3f2b8c1e5d4a4c7b9e210a6f4d2c8b17"));
    }
}
