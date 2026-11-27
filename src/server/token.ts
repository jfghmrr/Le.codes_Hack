/**
 * The `mlt1` token of contracts/README.md ("API token"):
 *   mlt1.<payload>.<signature>
 *   payload   = base64url(JSON {"v":1,"aud":"movelogic-api","sid":…,"uid":…|null,"iat":…,"exp":…})
 *   signature = base64url(HMAC-SHA256(secret, "mlt1." + payload))
 * base64url has no padding. The key order of the payload is the contract's; Rust re-reads it and checks
 * aud, exp, iat (≤ 60 s ahead) and the signature. Pure: auth.server.ts supplies the secret and the claims.
 */
import { base64url, hmacSha256, utf8 } from "./crypto"

export const API_TOKEN_PREFIX = "mlt1"
export const API_TOKEN_AUDIENCE = "movelogic-api"
/** Lifetime, seconds (15 minutes). */
export const API_TOKEN_TTL_S = 900
/** Shortest accepted MOVELOGIC_API_SECRET, bytes of UTF-8 (HMAC-SHA256 wants a 256-bit key). */
export const API_SECRET_MIN_BYTES = 32

/** `sid`: the owner key of the device, `uid`: of the account (null for a guest), `iat`: unix seconds. */
export type ApiTokenClaims = { sid: string; uid: string | null; iat: number }

export function signApiToken(secret: string, claims: ApiTokenClaims): { token: string; exp: number } {
  const exp = claims.iat + API_TOKEN_TTL_S
  const json = JSON.stringify({ v: 1, aud: API_TOKEN_AUDIENCE, sid: claims.sid, uid: claims.uid, iat: claims.iat, exp })
  const payload = base64url(utf8(json))
  const signature = base64url(hmacSha256(utf8(secret), utf8(`${API_TOKEN_PREFIX}.${payload}`)))
  return { token: `${API_TOKEN_PREFIX}.${payload}.${signature}`, exp }
}
