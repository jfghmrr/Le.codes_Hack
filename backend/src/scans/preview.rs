//! Signed preview URLs. Image views cannot send headers, so a preview is
//! reached through `?exp=&sig=` instead of a bearer token:
//! `sig = base64url(HMAC-SHA256(k_preview, "preview\n{scan_id}\n{frame_id}\n{exp}"))`,
//! `k_preview = HMAC-SHA256(MOVELOGIC_API_SECRET, "movelogic-preview-key")`.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use uuid::Uuid;

/// The longest a signed URL may live.
pub const TTL_S: i64 = 3600;
/// URLs are minted per window so that polling clients keep the same URL and
/// their image cache.
const WINDOW_S: i64 = 600;

#[derive(Clone)]
pub struct PreviewKey(Hmac<Sha256>);

/// A signed URL and when it stops working.
pub struct SignedUrl {
    pub url: String,
    pub expires_at: i64,
}

impl PreviewKey {
    pub fn new(secret: &[u8]) -> Self {
        let mut derive =
            Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts keys of any length");
        derive.update(b"movelogic-preview-key");
        let key = derive.finalize().into_bytes();
        Self(Hmac::new_from_slice(&key).expect("HMAC accepts keys of any length"))
    }

    fn mac(&self, scan_id: Uuid, frame_id: &str, exp: i64) -> Hmac<Sha256> {
        let mut mac = self.0.clone();
        mac.update(format!("preview\n{scan_id}\n{frame_id}\n{exp}").as_bytes());
        mac
    }

    pub fn sign(&self, scan_id: Uuid, frame_id: &str, exp: i64) -> String {
        URL_SAFE_NO_PAD.encode(self.mac(scan_id, frame_id, exp).finalize().into_bytes())
    }

    /// An unexpired signature, made for exactly this scan and frame, that
    /// does not outlive [`TTL_S`].
    pub fn verify(&self, scan_id: Uuid, frame_id: &str, exp: i64, sig: &str, now: i64) -> bool {
        if exp <= now || exp > now + TTL_S {
            return false;
        }
        let Ok(sig) = URL_SAFE_NO_PAD.decode(sig) else {
            return false;
        };
        self.mac(scan_id, frame_id, exp).verify_slice(&sig).is_ok()
    }

    /// `{base}/api/v2/scans/{scan_id}/frames/{frame_id}/preview?exp=&sig=`,
    /// valid until the end of the current window plus [`TTL_S`] minus the window.
    pub fn url(&self, base: &str, scan_id: Uuid, frame_id: &str, now: i64) -> SignedUrl {
        let exp = now - now.rem_euclid(WINDOW_S) + TTL_S;
        let sig = self.sign(scan_id, frame_id, exp);
        SignedUrl {
            url: format!(
                "{base}/api/v2/scans/{scan_id}/frames/{frame_id}/preview?exp={exp}&sig={sig}"
            ),
            expires_at: exp,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_795_000_123;
    const SCAN: Uuid = Uuid::from_u128(0x6d0c4a7e_2f1b_4e8a_9c3d_5b7e1a2f9c04);

    fn key() -> PreviewKey {
        PreviewKey::new(b"0123456789abcdef0123456789abcdef")
    }

    #[test]
    fn signature_matches_the_documented_construction() {
        let mut derive =
            Hmac::<Sha256>::new_from_slice(b"0123456789abcdef0123456789abcdef").unwrap();
        derive.update(b"movelogic-preview-key");
        let k_preview = derive.finalize().into_bytes();
        let mut mac = Hmac::<Sha256>::new_from_slice(&k_preview).unwrap();
        mac.update(b"preview\n6d0c4a7e-2f1b-4e8a-9c3d-5b7e1a2f9c04\nf1\n1795003600");
        let expected = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        assert_eq!(key().sign(SCAN, "f1", 1_795_003_600), expected);
        assert_eq!(expected.len(), 43);
    }

    #[test]
    fn url_verifies_until_expiry() {
        let signed = key().url("https://api.example", SCAN, "f0", NOW);
        assert!(signed.expires_at > NOW && signed.expires_at <= NOW + TTL_S);
        assert_eq!(signed.expires_at % WINDOW_S, 0);
        let query = signed.url.split_once('?').unwrap().1;
        assert!(signed.url.starts_with(
            "https://api.example/api/v2/scans/6d0c4a7e-2f1b-4e8a-9c3d-5b7e1a2f9c04/frames/f0/preview?"
        ));
        let sig = query.split_once("&sig=").unwrap().1;
        assert!(key().verify(SCAN, "f0", signed.expires_at, sig, NOW));
        assert!(key().verify(SCAN, "f0", signed.expires_at, sig, signed.expires_at - 1));
        assert!(!key().verify(SCAN, "f0", signed.expires_at, sig, signed.expires_at));
        // The same window keeps the same URL.
        assert_eq!(
            key().url("https://api.example", SCAN, "f0", NOW + 1).url,
            signed.url
        );
    }

    #[test]
    fn rejects_foreign_or_altered_signatures() {
        let exp = NOW + 600;
        let sig = key().sign(SCAN, "f0", exp);
        assert!(key().verify(SCAN, "f0", exp, &sig, NOW));
        assert!(!key().verify(SCAN, "f1", exp, &sig, NOW));
        assert!(!key().verify(Uuid::nil(), "f0", exp, &sig, NOW));
        assert!(!key().verify(SCAN, "f0", exp + 1, &sig, NOW));
        assert!(!key().verify(SCAN, "f0", exp, "AAAA", NOW));
        assert!(!key().verify(SCAN, "f0", exp, &format!("{sig}="), NOW));
        let other = PreviewKey::new(b"another-secret-another-secret-xx");
        assert!(!other.verify(SCAN, "f0", exp, &sig, NOW));
        // A token key must not double as a preview key.
        let token_like = URL_SAFE_NO_PAD.encode(
            Hmac::<Sha256>::new_from_slice(b"0123456789abcdef0123456789abcdef")
                .unwrap()
                .chain_update(format!("preview\n{SCAN}\nf0\n{exp}"))
                .finalize()
                .into_bytes(),
        );
        assert!(!key().verify(SCAN, "f0", exp, &token_like, NOW));
    }

    #[test]
    fn refuses_lifetimes_over_an_hour() {
        let exp = NOW + TTL_S + 1;
        let sig = key().sign(SCAN, "f0", exp);
        assert!(!key().verify(SCAN, "f0", exp, &sig, NOW));
        assert!(key().verify(SCAN, "f0", exp, &sig, NOW + 1));
    }
}
