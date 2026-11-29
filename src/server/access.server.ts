/**
 * Who calls and what they may touch: the device (session), the account and its public id, ownership filters,
 * write limits per device, moving a guest's spaces to the account, removing an account, and errors in the
 * app's words. Every export is a plain function or constant: an `async` export of a server file would be an
 * endpoint the app could call.
 */
import { db } from "./db.server"
import { sha256Hex } from "./crypto"
import { cleanLine, cleanText, lengthOf } from "./scene"

export type Account = { id: number; publicId: string; nickname: string; bio: string; avatar_url: string | null; createdAt: number }
export type Caller = { sessionId: number; account: Account | null }

export function fail(status: number, message: string): never {
  throw new ApiError(status, message)
}

/** A text field from the app, cleaned (scene.ts cleanLine / cleanText); outside [min, max] characters a 400. */
export function textOf(raw: unknown, limits: { min: number; max: number; multiline?: boolean }, message: string): string {
  const text = typeof raw === "string" ? (limits.multiline ? cleanText(raw) : cleanLine(raw)) : null
  const length = text === null ? -1 : lengthOf(text)
  return text !== null && length >= limits.min && length <= limits.max ? text : fail(400, message)
}

// ---- identity ------------------------------------------------------------------------------------------------

/**
 * A public id that never repeats. The platform gives a deleted row's numeric id to the next new row, so an id
 * that leaves the server (DTOs, the Rust API's owner key) is a hash of the row id and its creation time.
 */
const publicIdOf = (prefix: "u" | "s", id: number, createdAt: number): string =>
  prefix + sha256Hex(`movelogic:${prefix}:${id}:${createdAt}`).slice(0, 32)

export const PUBLIC_USER_ID = /^u[0-9a-f]{32}$/

/** The signed-in account; its public id and a starting nickname are written the first time it is seen. */
async function loadAccount(): Promise<Account | null> {
  const row = await db.auth.user().select({ id: true, publicId: true, nickname: true, bio: true, avatar: true, createdAt: true })
  if (!row) return null
  const avatar_url = row.avatar?.url ?? null
  if (row.publicId && row.nickname) return { id: row.id, publicId: row.publicId, nickname: row.nickname, bio: row.bio, avatar_url, createdAt: row.createdAt }
  const createdAt = row.createdAt ?? Date.now()
  const publicId = row.publicId || publicIdOf("u", row.id, createdAt)
  const nickname = row.nickname || `Участник ${publicId.slice(1, 5).toUpperCase()}`
  await db.user.update(row.id, { publicId, nickname, createdAt })
  return { id: row.id, publicId, nickname, bio: row.bio ?? "", avatar_url, createdAt }
}

export const currentAccount = (): Promise<Account | null> => loadAccount()

export const caller = (): Promise<Caller> => loadAccount().then((account) => ({ sessionId: db.auth.sessionId, account }))

/** The account, or 401 for a guest. */
export const requireAccount = (message = "Войдите в аккаунт"): Promise<Account> =>
  loadAccount().then((account) => account ?? fail(401, message))

/** The device's owner key for the Rust API (`sid`), stable for as long as the device keeps its session. */
async function loadSessionPublicId(): Promise<string> {
  const row = await db.auth.sessions.where({ id: db.auth.sessionId }).select({ createdAt: true }).first()
  return publicIdOf("s", db.auth.sessionId, row?.createdAt ?? 0)
}

export const sessionPublicId = (): Promise<string> => loadSessionPublicId()

// ---- ownership -----------------------------------------------------------------------------------------------

/** The spaces a caller owns: the account's, or for a guest the device's that no account took. */
export const spaceOwner = (who: Caller): { user: { id: number } } | { session: { id: number }; user: null } =>
  who.account ? { user: { id: who.account.id } } : { session: { id: who.sessionId }, user: null }

/** The idempotency key prefix of a caller's createSpace (internal ids: the rows go with their owner). */
export const ownerTag = (who: Caller): string => (who.account ? `u${who.account.id}` : `s${who.sessionId}`)

export const ownsSpace = (who: Caller, row: { user: { id: number } | null; session: { id: number } | null }): boolean =>
  who.account ? row.user?.id === who.account.id : row.user === null && row.session?.id === who.sessionId

/** After a sign-in: the device's guest spaces become the account's, in one transaction. */
async function claim(account: Account): Promise<number> {
  const rows = await db.space.where({ session: { id: db.auth.sessionId }, user: null }).select({ id: true })
  if (rows.length) {
    await db.$transaction(rows.map((row) => db.space.update(row.id, { user: { $connect: { id: account.id } }, session: null })))
  }
  return rows.length
}

export const claimGuestSpaces = (account: Account): Promise<number> => claim(account)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** A row id sent by the app. Anything that is not a uuid is a row nobody has: 404, never a database error. */
export function rowId(value: unknown, missing: string): string {
  const id = typeof value === "string" ? value.toLowerCase() : ""
  return UUID.test(id) ? id : fail(404, missing)
}

/** A write the database refused because a concurrent call changed the rows: the app's words, no row ids. */
export function refusedWrite(e: unknown, missing: string, conflict: string): never {
  const message = e instanceof Error ? e.message : ""
  if (message.includes("already taken")) fail(409, conflict)
  if (message.includes("does not exist") || message.includes("no row with id")) fail(404, missing)
  throw e
}

// ---- write limits --------------------------------------------------------------------------------------------

export type ThrottleGroup = "auth" | "token" | "space" | "variant" | "publish" | "social" | "comment" | "report" | "profile" | "remove" | "assistant"

const MINUTE = 60_000
/**
 * Writes per device and window, under the platform's own 20 calls a second per endpoint. Removing one's own
 * data (`remove`: unpublish, delete a space, a variant, a comment) has a group of its own, so reaching a
 * creation limit never keeps a person from taking something down.
 */
export const LIMITS: Record<ThrottleGroup, { max: number; windowMs: number }> = {
  auth: { max: 30, windowMs: 10 * MINUTE },
  token: { max: 60, windowMs: 10 * MINUTE },
  space: { max: 60, windowMs: 10 * MINUTE },
  variant: { max: 300, windowMs: 10 * MINUTE },
  publish: { max: 20, windowMs: 60 * MINUTE },
  social: { max: 300, windowMs: 10 * MINUTE },
  comment: { max: 30, windowMs: 10 * MINUTE },
  report: { max: 10, windowMs: 60 * MINUTE },
  profile: { max: 30, windowMs: 10 * MINUTE },
  remove: { max: 300, windowMs: 10 * MINUTE },
  assistant: { max: 8, windowMs: 10 * MINUTE },
}

/** A fixed window per device and group, kept in the database (a worker's memory does not survive a restart). */
async function takeSlot(group: ThrottleGroup): Promise<void> {
  const sessionId = db.auth.sessionId
  const key = `${group}:${sessionId}`
  const { max, windowMs } = LIMITS[group]
  await ordered(`throttle:${key}`, async () => {
    const now = Date.now()
    const row = await db.throttle.where({ key }).select({ id: true, windowStart: true, count: true }).first()
    if (row && now - row.windowStart < windowMs && row.count >= max) fail(429, "Слишком много действий подряд. Попробуйте чуть позже")
    try {
      if (!row) await db.throttle.insert({ key, session: { id: sessionId }, windowStart: now, count: 1 })
      else if (now - row.windowStart >= windowMs) await db.throttle.update(row.id, { windowStart: now, count: 1 })
      else await db.throttle.update(row.id, { count: { $increment: 1 } })
    } catch (e) {
      // the device's session row is gone (a deleted account's device mid-request): nothing to count it against
      if (!(e instanceof Error && e.message.includes("no row with id"))) throw e
    }
  })
}

export const throttle = (group: ThrottleGroup): Promise<void> => takeSlot(group)

// ---- account removal -----------------------------------------------------------------------------------------

/**
 * Deletes the account and what it owns. Its likes, favorites, comments and reports on other people's
 * publications go first, each with the counter it added, in transactions of whole pairs; then the User row,
 * whose cascade takes the spaces (and variants), the publications (and everything on them) and the rest.
 */
async function remove(account: Account): Promise<void> {
  const uid = account.id
  await ordered(`account:${uid}`, async () => {
    const onOthers = { id: true, publication: { id: true, author: { id: true } } } as const
    const [likes, favorites, comments, reports] = await Promise.all([
      db.like.where({ user: { id: uid } }).select(onOthers),
      db.favorite.where({ user: { id: uid } }).select(onOthers),
      db.comment.where({ author: { id: uid } }).select(onOthers),
      db.report.where({ reporter: { id: uid } }).select(onOthers),
    ])
    const foreign = (row: { publication: { author: { id: number } } }) => row.publication.author.id !== uid
    const ops: ReturnType<typeof db.publication.update>[] = []
    for (const row of likes.filter(foreign)) ops.push(db.like.delete(row.id), db.publication.update(row.publication.id, { likes: { $increment: -1 } }))
    for (const row of favorites.filter(foreign)) ops.push(db.favorite.delete(row.id), db.publication.update(row.publication.id, { favorites: { $increment: -1 } }))
    for (const row of comments.filter(foreign)) ops.push(db.comment.delete(row.id), db.publication.update(row.publication.id, { comments: { $increment: -1 } }))
    for (const row of reports.filter(foreign)) ops.push(db.report.delete(row.id), db.publication.update(row.publication.id, { reports: { $increment: -1 } }))
    for (let i = 0; i < ops.length; i += 200) await db.$transaction(ops.slice(i, i + 200))
    // The account's sessions go with the User row (cascade), but the platform answers a token from a 60 s
    // cache that only its own writes clear: without this, its devices would keep the deleted session ids
    // (which a new device may be given again) for up to a minute. Revoked, each device starts a new guest session.
    await db.auth.sessions.updateMany({ revoked: true })
    await db.user.delete(uid)
  })
}

export const removeAccount = (account: Account): Promise<void> => remove(account)

// ---- sign-in errors ------------------------------------------------------------------------------------------

const AUTH_MESSAGES: [RegExp, string][] = [
  [/Password must|128 characters/i, "Пароль — от 8 до 128 символов"],
  [/Invalid email/i, "Проверьте адрес почты"],
  [/Code expired/i, "Код устарел. Запросите новый"],
  [/Invalid code/i, "Неверный код"],
  [/Invalid login or password/i, "Неверная почта или пароль"],
  [/Try again in 30/i, "Новый код можно запросить через 30 секунд"],
  [/request a new code/i, "Слишком много попыток. Запросите новый код"],
  [/Too many/i, "Слишком много попыток. Попробуйте позже"],
  [/sign in with a code first/i, "Сначала войдите по коду из письма"],
  [/belongs to another account/i, "Эта почта уже привязана к другому аккаунту"],
  [/Could not send/i, "Не удалось отправить код. Попробуйте позже"],
  [/Sign in required/i, "Войдите в аккаунт"],
]

/** The platform's sign-in errors are in English; the app shows Russian. The status stays. */
export function authFailure(e: unknown): never {
  const status = (e as { status?: unknown } | null)?.status
  if (typeof status !== "number") throw e
  const text = e instanceof Error ? e.message : ""
  const known = AUTH_MESSAGES.find(([pattern]) => pattern.test(text))
  return fail(status, known ? known[1] : status >= 500 ? "Вход временно недоступен. Попробуйте позже" : "Не удалось войти")
}
