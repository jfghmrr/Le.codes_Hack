/** Sign-in and identity on the LeCodes platform; mints short-lived tokens for the Rust API (contracts/README.md). */
import type { ApiTokenGrant, Me } from "./types"
import { db } from "./db.server"
import { authFailure, claimGuestSpaces, currentAccount, fail, removeAccount, requireAccount, sessionPublicId, throttle, type Account } from "./access.server"
import { API_SECRET_MIN_BYTES, signApiToken } from "./token"
import { utf8 } from "./crypto"

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function emailOf(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  return email.length <= 254 && EMAIL.test(email) ? email : fail(400, "Проверьте адрес почты")
}

/** Me of an account: the email is read from its sign-in identity and only ever returned to the account itself. */
async function meOf(account: Account): Promise<Me> {
  const identities = await db.auth.identities.select({ provider: true, subject: true })
  const email = identities.find((identity) => identity.provider === "email")?.subject ?? null
  return { user_id: account.publicId, email, nickname: account.nickname, bio: account.bio, avatar_url: account.avatar_url, created_at: account.createdAt }
}

async function afterSignIn(): Promise<Me> {
  const account = await requireAccount()
  await claimGuestSpaces(account)
  return meOf(account)
}

/** Emails a 6-digit code (the platform mailer). The first code creates the account. */
export async function requestCode(email: string): Promise<void> {
  await throttle("auth")
  const address = emailOf(email)
  try {
    await db.auth.sendCode(address)
  } catch (e) {
    authFailure(e)
  }
}

/** Signs this device in with the emailed code; moves guest data of this session to the account. */
export async function verifyCode(email: string, code: string): Promise<Me> {
  await throttle("auth")
  const address = emailOf(email)
  const digits = typeof code === "string" ? code.trim() : ""
  if (!/^\d{6}$/.test(digits)) fail(400, "Введите шесть цифр из письма")
  try {
    await db.auth.signInWithCode(address, digits)
  } catch (e) {
    authFailure(e)
  }
  return afterSignIn()
}

/** An account made by a code may have a password (setPassword); this signs a device in with it and moves its guest data. */
export async function signInPassword(email: string, password: string): Promise<Me> {
  await throttle("auth")
  const address = emailOf(email)
  if (typeof password !== "string" || !password) fail(400, "Введите пароль")
  try {
    await db.auth.signInWithPassword(address, password)
  } catch (e) {
    authFailure(e)
  }
  return afterSignIn()
}

/** Signed-in only. Signs every other device out. */
export async function setPassword(password: string): Promise<void> {
  await requireAccount()
  const length = typeof password === "string" ? [...password].length : 0
  if (length < 8 || length > 128) fail(400, "Пароль — от 8 до 128 символов")
  await throttle("auth")
  try {
    await db.auth.setPassword(password)
  } catch (e) {
    authFailure(e)
  }
}

/** The device stays, as a guest: its session (and the spaces it owns as a guest) are kept. */
export async function signOut(): Promise<void> {
  await db.auth.signOut()
}

/** null while the device is a guest. */
export async function me(): Promise<Me | null> {
  const account = await currentAccount()
  return account ? meOf(account) : null
}

/** Deletes the account and everything it owns (spaces, variants, publications, likes, comments). */
export async function deleteAccount(): Promise<void> {
  const account = await requireAccount()
  await throttle("auth")
  await removeAccount(account)
}

/**
 * `mlt1.` HMAC token for the Rust API, 15 minutes; works for guests (sid only) and accounts (sid + uid).
 * `sid` and `uid` are the device's and the account's public ids (never reused, see access.server.ts).
 * `expires_at` is epoch milliseconds (the token's `exp` × 1000), like every other `*_at` of these DTOs.
 * `api_base` is the PUBLIC_MOVELOGIC_API key without a trailing slash, "" when the project has none.
 */
export async function apiToken(): Promise<ApiTokenGrant> {
  await throttle("token")
  const secret = "MOVELOGIC_API_SECRET" in env ? env.MOVELOGIC_API_SECRET : ""
  if (utf8(secret).length < API_SECRET_MIN_BYTES) {
    console.error(`[movelogic] MOVELOGIC_API_SECRET is ${secret ? "shorter than 32 bytes" : "not set"}: no API tokens`)
    fail(503, "Сервис распознавания не настроен")
  }
  const account = await currentAccount()
  const { token, exp } = signApiToken(secret, { sid: await sessionPublicId(), uid: account?.publicId ?? null, iat: Math.floor(Date.now() / 1000) })
  const base = "PUBLIC_MOVELOGIC_API" in env ? env.PUBLIC_MOVELOGIC_API.trim().replace(/\/+$/, "") : ""
  return { token, expires_at: exp * 1000, api_base: base }
}
