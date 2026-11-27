/** Sign-in and identity on the LeCodes platform; mints short-lived tokens for the Rust API (contracts/README.md). */
import type { ApiTokenGrant, Me } from "./types"

const pending = (): never => { throw new Error("not implemented") }

/** Emails a 6-digit code (the platform mailer). The first code creates the account. */
export async function requestCode(email: string): Promise<void> { pending() }
/** Signs this device in with the emailed code; moves guest data of this session to the account. */
export async function verifyCode(email: string, code: string): Promise<Me> { return pending() }
export async function signInPassword(email: string, password: string): Promise<Me> { return pending() }
/** Signed-in only. Signs every other device out. */
export async function setPassword(password: string): Promise<void> { pending() }
export async function signOut(): Promise<void> { pending() }
/** null while the device is a guest. */
export async function me(): Promise<Me | null> { return pending() }
/** Deletes the account and everything it owns (spaces, variants, publications, likes, comments). */
export async function deleteAccount(): Promise<void> { pending() }
/** `mlt1.` HMAC token for the Rust API, 15 minutes; works for guests (sid only) and accounts (sid + uid). */
export async function apiToken(): Promise<ApiTokenGrant> { return pending() }
