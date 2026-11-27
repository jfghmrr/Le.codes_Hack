/**
 * Known-answer self-test of the API token signer. Fixed public inputs, no secret of the project: SHA-256 of the
 * FIPS 180-4 examples (plus UTF-8 and a multi-block message), HMAC-SHA256 of RFC 4231 §4 test cases 1–4, 6, 7,
 * and the contract token for a fixed key and payload. tests/server-token.flow.json holds the expected answers;
 * the Rust API checks the same token in its own tests (contracts/README.md "API token").
 */
import { fromHex, hex, hmacSha256, sha256, utf8 } from "./crypto"
import { signApiToken } from "./token"

const SHA256_INPUTS = [
  "",
  "abc",
  "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
  "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
  "Гостиная",
  "a".repeat(1000),
]

/** RFC 4231 §4: [key, data] as hex. */
const HMAC_CASES: [string, string][] = [
  ["0b".repeat(20), hex(utf8("Hi There"))],
  [hex(utf8("Jefe")), hex(utf8("what do ya want for nothing?"))],
  ["aa".repeat(20), "dd".repeat(50)],
  ["0102030405060708090a0b0c0d0e0f10111213141516171819", "cd".repeat(50)],
  ["aa".repeat(131), hex(utf8("Test Using Larger Than Block-Size Key - Hash Key First"))],
  ["aa".repeat(131), hex(utf8("This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."))],
]

/** The contract vector: a public test key, never a deployment's MOVELOGIC_API_SECRET. */
const CONTRACT_SECRET = "mlt1-contract-test-secret-0123456789abcdef"
const CONTRACT_IAT = 1767225600 // 2026-01-01T00:00:00Z

export async function tokenSelfTest(): Promise<{ sha256: string[]; hmac: string[]; account_token: string; guest_token: string }> {
  return {
    sha256: SHA256_INPUTS.map((text) => hex(sha256(utf8(text)))),
    hmac: HMAC_CASES.map(([key, data]) => hex(hmacSha256(fromHex(key), fromHex(data)))),
    account_token: signApiToken(CONTRACT_SECRET, { sid: "s-contract-device", uid: "u-contract-user", iat: CONTRACT_IAT }).token,
    guest_token: signApiToken(CONTRACT_SECRET, { sid: "s-contract-device", uid: null, iat: CONTRACT_IAT }).token,
  }
}
