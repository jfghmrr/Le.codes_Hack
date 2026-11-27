//! API tokens minted by LeCodes (`mlt1.<payload>.<signature>`) and the
//! ownership rule for the resources they reach. See contracts/README.md,
//! "API token".

use crate::{clock::unix_now, error::ApiError};
use axum::{
    extract::FromRequestParts,
    http::{header::AUTHORIZATION, request::Parts},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

const PREFIX: &str = "mlt1";
pub const AUDIENCE: &str = "movelogic-api";
/// Allowed clock difference between LeCodes and this server.
const SKEW_S: i64 = 60;
/// LeCodes mints 15-minute tokens; anything far longer is not one of them.
const MAX_LIFETIME_S: i64 = 3600;
const MAX_TOKEN_LEN: usize = 2048;
const MAX_ID_LEN: usize = 128;

/// Who is calling: the LeCodes session and, after sign-in, the account.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owner {
    pub sid: String,
    pub uid: Option<String>,
}

impl Owner {
    /// A resource belongs to its creator's `uid` when present, otherwise to
    /// its `sid`.
    pub fn can_access(&self, resource_sid: &str, resource_uid: Option<&str>) -> bool {
        match resource_uid {
            Some(uid) => self.uid.as_deref() == Some(uid),
            None => self.sid == resource_sid,
        }
    }
}

/// The signed payload.
#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub v: u8,
    pub aud: String,
    pub sid: String,
    pub uid: Option<String>,
    pub iat: i64,
    pub exp: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TokenError {
    Malformed,
    BadSignature,
    WrongAudience,
    Expired,
    IssuedInFuture,
}

/// HMAC-SHA256 keyed with `MOVELOGIC_API_SECRET`.
#[derive(Clone)]
pub struct TokenKey(Hmac<Sha256>);

impl TokenKey {
    pub fn new(secret: &[u8]) -> Self {
        Self(Hmac::new_from_slice(secret).expect("HMAC accepts keys of any length"))
    }

    fn mac(&self, payload: &str) -> Hmac<Sha256> {
        let mut mac = self.0.clone();
        mac.update(PREFIX.as_bytes());
        mac.update(b".");
        mac.update(payload.as_bytes());
        mac
    }

    /// Mints a token the way LeCodes does; used by tests and local tooling.
    pub fn mint(&self, claims: &Claims) -> String {
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).expect("claims serialize"));
        let signature = URL_SAFE_NO_PAD.encode(self.mac(&payload).finalize().into_bytes());
        format!("{PREFIX}.{payload}.{signature}")
    }

    /// Checks the signature first, in constant time, and only then reads the
    /// payload.
    pub fn verify(&self, token: &str, now: i64) -> Result<Owner, TokenError> {
        if token.len() > MAX_TOKEN_LEN {
            return Err(TokenError::Malformed);
        }
        let mut parts = token.split('.');
        let (Some(PREFIX), Some(payload), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(TokenError::Malformed);
        };
        let signature = URL_SAFE_NO_PAD
            .decode(signature)
            .ok()
            .filter(|signature| signature.len() == 32)
            .ok_or(TokenError::Malformed)?;
        self.mac(payload)
            .verify_slice(&signature)
            .map_err(|_| TokenError::BadSignature)?;
        let payload = URL_SAFE_NO_PAD
            .decode(payload)
            .map_err(|_| TokenError::Malformed)?;
        let claims: Claims = serde_json::from_slice(&payload).map_err(|_| TokenError::Malformed)?;
        let valid_id = |id: &str| {
            (1..=MAX_ID_LEN).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_graphic())
        };
        if claims.v != 1
            || !valid_id(&claims.sid)
            || claims.uid.as_deref().is_some_and(|uid| !valid_id(uid))
            || claims.exp <= claims.iat
            || claims.exp - claims.iat > MAX_LIFETIME_S
        {
            return Err(TokenError::Malformed);
        }
        if claims.aud != AUDIENCE {
            return Err(TokenError::WrongAudience);
        }
        if claims.iat > now + SKEW_S {
            return Err(TokenError::IssuedInFuture);
        }
        if now >= claims.exp + SKEW_S {
            return Err(TokenError::Expired);
        }
        Ok(Owner {
            sid: claims.sid,
            uid: claims.uid,
        })
    }
}

/// Route state that can check tokens: the key itself, or a service holding it.
impl AsRef<TokenKey> for TokenKey {
    fn as_ref(&self) -> &TokenKey {
        self
    }
}

/// A verified bearer token; anything else is `401 UNAUTHENTICATED`.
impl<S> FromRequestParts<S> for Owner
where
    S: AsRef<TokenKey> + Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, ApiError> {
        let header = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(ApiError::unauthenticated)?;
        let token = header
            .split_once(' ')
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, token)| token.trim())
            .ok_or_else(ApiError::unauthenticated)?;
        state.as_ref().verify(token, unix_now()).map_err(|reason| {
            tracing::debug!(?reason, "rejected API token");
            ApiError::unauthenticated()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_795_000_000;

    fn key() -> TokenKey {
        TokenKey::new(b"0123456789abcdef0123456789abcdef")
    }

    fn claims() -> Claims {
        Claims {
            v: 1,
            aud: AUDIENCE.into(),
            sid: "session-1".into(),
            uid: Some("user-1".into()),
            iat: NOW - 10,
            exp: NOW + 890,
        }
    }

    fn mint_raw(payload: &[u8]) -> String {
        let payload = URL_SAFE_NO_PAD.encode(payload);
        let signature = URL_SAFE_NO_PAD.encode(key().mac(&payload).finalize().into_bytes());
        format!("mlt1.{payload}.{signature}")
    }

    #[test]
    fn valid_token_yields_owner() {
        let owner = key().verify(&key().mint(&claims()), NOW).unwrap();
        assert_eq!(
            owner,
            Owner {
                sid: "session-1".into(),
                uid: Some("user-1".into())
            }
        );
        let guest = Claims {
            uid: None,
            ..claims()
        };
        assert_eq!(key().verify(&key().mint(&guest), NOW).unwrap().uid, None);
    }

    #[test]
    fn matches_hand_computed_format() {
        let payload = br#"{"v":1,"aud":"movelogic-api","sid":"s","uid":null,"iat":1795000000,"exp":1795000900}"#;
        let token = mint_raw(payload);
        assert!(token.starts_with("mlt1.eyJ2Ijox"));
        assert!(!token.contains('='));
        assert_eq!(key().verify(&token, NOW).unwrap().sid, "s");
    }

    #[test]
    fn bad_signature_is_rejected() {
        let token = key().mint(&claims());
        let other = TokenKey::new(b"another-secret-another-secret-xx").mint(&claims());
        let forged = format!(
            "{}.{}",
            token.rsplit_once('.').unwrap().0,
            other.rsplit_once('.').unwrap().1
        );
        assert_eq!(key().verify(&forged, NOW), Err(TokenError::BadSignature));
        let (head, _) = token.split_at(token.len() - 2);
        let flipped = format!("{head}AA");
        assert!(key().verify(&flipped, NOW).is_err());
        let tampered = token.replacen("mlt1.ey", "mlt1.ez", 1);
        assert_eq!(key().verify(&tampered, NOW), Err(TokenError::BadSignature));
    }

    #[test]
    fn expiry_allows_sixty_seconds_of_skew() {
        let token = key().mint(&claims());
        assert!(key().verify(&token, NOW + 890 + 59).is_ok());
        assert_eq!(
            key().verify(&token, NOW + 890 + 60),
            Err(TokenError::Expired)
        );
    }

    #[test]
    fn future_iat_is_rejected() {
        let early = Claims {
            iat: NOW + 61,
            exp: NOW + 900,
            ..claims()
        };
        assert_eq!(
            key().verify(&key().mint(&early), NOW),
            Err(TokenError::IssuedInFuture)
        );
        let slight = Claims {
            iat: NOW + 60,
            ..early
        };
        assert!(key().verify(&key().mint(&slight), NOW).is_ok());
    }

    #[test]
    fn wrong_audience_is_rejected() {
        let other = Claims {
            aud: "lecodes".into(),
            ..claims()
        };
        assert_eq!(
            key().verify(&key().mint(&other), NOW),
            Err(TokenError::WrongAudience)
        );
    }

    #[test]
    fn malformed_tokens_are_rejected() {
        let valid = key().mint(&claims());
        let cases = [
            String::new(),
            "mlt1".into(),
            "mlt1..".into(),
            valid.replacen("mlt1.", "mlt2.", 1),
            format!("{valid}.extra"),
            format!("{valid}="),
            "x".repeat(MAX_TOKEN_LEN + 1),
            mint_raw(b"not json"),
            mint_raw(br#"{"v":2,"aud":"movelogic-api","sid":"s","uid":null,"iat":1795000000,"exp":1795000900}"#),
            mint_raw(br#"{"v":1,"aud":"movelogic-api","sid":"","uid":null,"iat":1795000000,"exp":1795000900}"#),
            mint_raw(br#"{"v":1,"aud":"movelogic-api","sid":"s s","uid":null,"iat":1795000000,"exp":1795000900}"#),
            mint_raw(br#"{"v":1,"aud":"movelogic-api","sid":"s","uid":"","iat":1795000000,"exp":1795000900}"#),
            mint_raw(br#"{"v":1,"aud":"movelogic-api","sid":"s","iat":1795000000}"#),
            mint_raw(br#"{"v":1,"aud":"movelogic-api","sid":"s","uid":null,"iat":1795000000,"exp":1795000000}"#),
            mint_raw(br#"{"v":1,"aud":"movelogic-api","sid":"s","uid":null,"iat":1795000000,"exp":1795086400}"#),
        ];
        for case in cases {
            assert_eq!(
                key().verify(&case, NOW),
                Err(TokenError::Malformed),
                "{case}"
            );
        }
    }

    #[test]
    fn access_follows_uid_then_sid() {
        let guest = Owner {
            sid: "s1".into(),
            uid: None,
        };
        let account = Owner {
            sid: "s1".into(),
            uid: Some("u1".into()),
        };
        let other_account = Owner {
            sid: "s1".into(),
            uid: Some("u2".into()),
        };
        // Unclaimed guest scan: the session decides.
        assert!(guest.can_access("s1", None));
        assert!(account.can_access("s1", None));
        assert!(!guest.can_access("s2", None));
        // Claimed scan: only the account, whatever the session.
        assert!(account.can_access("s9", Some("u1")));
        assert!(!other_account.can_access("s1", Some("u1")));
        assert!(!guest.can_access("s1", Some("u1")));
    }
}
