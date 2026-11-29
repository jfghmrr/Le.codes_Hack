/** Public gallery: sanitized snapshots only (no photos, EXIF, scan ids or observation ids). */
import { MAX_AVATAR_BYTES } from "./types"
import type { CommentItem, PlanPreview, Profile, PublicationDetail, PublicationPage, PublicationQuery, PublicationSummary, PublishInput, RoomType } from "./types"
import { db, HIDE_AFTER_REPORTS, ROOM_TYPES } from "./db.server"
import { caller, fail, PUBLIC_USER_ID, refusedWrite, requireAccount, rowId, spaceOwner, textOf, throttle, type Account, type Caller } from "./access.server"
import { checkScene, lengthOf, planPreview, sanitizeScene, sceneMetrics, searchKey, similarity } from "./scene"

const PAGE = 20
const MAX_PUBLICATIONS = 100
const COMMENTS_SHOWN = 100
const SIMILAR_SHOWN = 10
const SIMILAR_MIN_SCORE = 0.5
const NO_PUBLICATION = "Публикация не найдена"
const NO_SPACE = "Пространство не найдено"
const NO_VARIANT = "Вариант не найден"
const NO_COMMENT = "Комментарий не найден"
const NO_PROFILE = "Профиль не найден"

const roomTypeOf = (raw: unknown): RoomType =>
  (ROOM_TYPES as readonly unknown[]).includes(raw) ? (raw as RoomType) : fail(400, "Неизвестный тип комнаты")

const authorShape = { id: true, publicId: true, nickname: true, avatar: true } as const

const pubShape = () => ({
  id: true, title: true, roomType: true, areaM2: true, rooms: true, likes: true, favorites: true, comments: true,
  createdAt: true, preview: true, author: authorShape,
} as const)

type AuthorRow = { id: number; publicId: string | null; nickname: string; avatar: { url: string } | null }
type PubRow = {
  id: string; title: string; roomType: RoomType; areaM2: number | null; rooms: number; likes: number; favorites: number
  comments: number; createdAt: number; preview: PlanPreview; author: AuthorRow
}

/** What a caller may see: publications under the report threshold, and their own in any case. */
const visibleTo = (account: Account | null) => account
  ? db.publication.where({ $or: [{ reports: { $lt: HIDE_AFTER_REPORTS } }, { author: { id: account.id } }] })
  : db.publication.where({ reports: { $lt: HIDE_AFTER_REPORTS } })

const authorOf = (row: AuthorRow) => ({ user_id: row.publicId ?? "", nickname: row.nickname, avatar_url: row.avatar?.url ?? null })

/** Summaries with the caller's own marks (liked, favorited, own): two reads for the whole page. */
async function summaries(rows: PubRow[], who: Caller): Promise<PublicationSummary[]> {
  if (!rows.length) return []
  const ids = rows.map((row) => row.id)
  const uid = who.account?.id
  const likedIds = new Set<string>(), favoriteIds = new Set<string>()
  if (uid !== undefined) {
    const [liked, favorited] = await Promise.all([
      db.like.where({ user: { id: uid }, publication: { id: { $in: ids } } }).select({ publication: { id: true } }),
      db.favorite.where({ user: { id: uid }, publication: { id: { $in: ids } } }).select({ publication: { id: true } }),
    ])
    for (const row of liked) likedIds.add(row.publication.id)
    for (const row of favorited) favoriteIds.add(row.publication.id)
  }
  const legacyIds = rows.filter(row => row.preview.room_height_m === undefined).map(row => row.id)
  const legacy = legacyIds.length ? await visibleTo(who.account).where({ id: { $in: legacyIds } }).select({ id: true, scene: true }) : []
  const previews = new Map(legacy.map(row => [row.id, planPreview(row.scene)]))
  return rows.map((row) => ({
    publication_id: row.id, title: row.title, room_type: row.roomType, area_m2: row.areaM2 ?? null, rooms: row.rooms,
    author: authorOf(row.author), likes: Math.max(0, row.likes), favorites: Math.max(0, row.favorites),
    comments: Math.max(0, row.comments), liked: likedIds.has(row.id), favorited: favoriteIds.has(row.id),
    own: row.author.id === uid, created_at: row.createdAt, cover_url: null, preview: previews.get(row.id) ?? row.preview,
  }))
}

async function summaryOf(id: string, who: Caller): Promise<PublicationSummary> {
  const row = await db.publication.where({ id }).select(pubShape()).first()
  if (!row) fail(404, NO_PUBLICATION)
  return (await summaries([row], who))[0]
}

/** A publication this account may act on (like, comment, report): its author, or 404. */
async function visibleAuthor(id: string, account: Account): Promise<number> {
  const row = await visibleTo(account).where({ id }).select({ author: { id: true } }).first()
  return row ? row.author.id : fail(404, NO_PUBLICATION)
}

/** Signed-in only. Copies a sanitized scene of the space (or of one variant) after the person confirmed the preview. */
export async function publish(input: PublishInput): Promise<PublicationSummary> {
  const account = await requireAccount("Войдите, чтобы публиковать")
  const title = textOf(input.title, { min: 1, max: 60 }, "Название — от 1 до 60 символов")
  const description = textOf(input.description, { min: 0, max: 500, multiline: true }, "Описание — до 500 символов")
  const roomType = roomTypeOf(input.room_type)
  const spaceId = rowId(input.space_id, NO_SPACE)
  await throttle("publish")
  const space = await db.space.where({ id: spaceId, user: { id: account.id } }).select({ source: true }).first()
  if (!space) fail(404, NO_SPACE)
  let scene = space.source
  if (input.variant_id !== null) {
    const variant = await db.variant.where({ id: rowId(input.variant_id, NO_VARIANT), space: { id: spaceId } }).select({ scene: true }).first()
    if (!variant) fail(404, NO_VARIANT)
    scene = variant.scene
  }
  const checked = checkScene(sanitizeScene(scene))
  if ("errors" in checked) fail(400, `Сцена не прошла проверку: ${checked.errors[0] ?? "неизвестная ошибка"}`)
  const clean = checked.value
  const metrics = sceneMetrics(clean)
  const id = await ordered(`publish:${account.id}`, async () => {
    if (await db.publication.where({ author: { id: account.id } }).count() >= MAX_PUBLICATIONS) fail(409, `Можно опубликовать до ${MAX_PUBLICATIONS} вариантов`)
    const created = await db.publication.insert({
      author: { id: account.id }, title, titleKey: searchKey(title), description, roomType, areaM2: metrics.area_m2,
      aspect: metrics.aspect, rooms: metrics.rooms, scene: clean, preview: planPreview(clean),
    })
    return created.id
  })
  return summaryOf(id, { sessionId: db.auth.sessionId, account })
}

export async function unpublish(publication_id: string): Promise<void> {
  const account = await requireAccount()
  const id = rowId(publication_id, NO_PUBLICATION)
  await throttle("remove")
  if (!await db.publication.where({ id, author: { id: account.id } }).deleteMany()) fail(404, NO_PUBLICATION)
}

type PubCursor = { likes: number; createdAt: number; id?: string }

/** Order and cursor share all keys so equal timestamps do not drop a publication at a page boundary. */
const cursorOf = (sort: PublicationQuery["sort"], row: PubRow): string =>
  sort === "new" ? `n~${row.createdAt}~${row.id}` : `p~${row.likes}~${row.createdAt}~${row.id}`

function parseCursor(sort: PublicationQuery["sort"], raw: string): PubCursor {
  const [prefix, ...parts] = raw.split("~")
  const count = sort === "new" ? 1 : 2
  const numbers = parts.slice(0, count).map(Number)
  if (prefix !== (sort === "new" ? "n" : "p") || parts.length < count || parts.length > count + 1 ||
    !numbers.every((n, i) => /^\d+$/.test(parts[i]) && Number.isSafeInteger(n))) fail(400, "Некорректная страница списка")
  const id = parts.length > count ? rowId(parts[count], "Некорректная страница списка") : undefined
  return { likes: count === 2 ? numbers[0] : 0, createdAt: numbers[count - 1], id }
}

export async function listPublications(query: PublicationQuery): Promise<PublicationPage> {
  const who = await caller()
  const sort = query.sort === "new" || query.sort === "popular" ? query.sort : fail(400, "Неизвестный порядок сортировки")
  const search = query.search === null ? "" : typeof query.search === "string" ? searchKey(query.search) : fail(400, "Некорректный поиск")
  if (lengthOf(search) > 60) fail(400, "Слишком длинный запрос")
  const roomType = query.room_type === null ? null : roomTypeOf(query.room_type)
  const cursor = query.after === null ? null : typeof query.after === "string" ? parseCursor(sort, query.after) : fail(400, "Некорректная страница списка")

  let rows = visibleTo(who.account)
  if (search) rows = rows.where({ titleKey: { $includes: search } })
  if (roomType) rows = rows.where({ roomType })
  if (query.bounds) {
    const { min_area: min, max_area: max, rooms } = query.bounds
    if ([min, max].some(value => value !== undefined && (!Number.isFinite(value) || value <= 0 || value > 10000)) ||
      (min !== undefined && max !== undefined && min > max) ||
      (rooms !== undefined && (!Number.isInteger(rooms) || rooms < 1 || rooms > 30))) fail(400, "Проверьте диапазон площади и число комнат")
    if (min !== undefined) rows = rows.where({ areaM2: { $gte: min } })
    if (max !== undefined) rows = rows.where({ areaM2: { $lte: max } })
    if (rooms !== undefined) rows = rows.where({ rooms })
  }
  if (query.favorites_only === true) {
    if (!who.account) fail(401, "Войдите, чтобы видеть избранное")
    rows = rows.where({ favoriteRows: { $some: { user: { id: who.account.id } } } })
  }
  if (query.author_id !== null) {
    if (typeof query.author_id !== "string" || !PUBLIC_USER_ID.test(query.author_id)) return { items: [], next: null }
    rows = rows.where({ author: { publicId: query.author_id } })
  }
  if (cursor) {
    const older = { createdAt: { $lt: cursor.createdAt } }
    const tied = cursor.id ? await rows.where(sort === "new" ? { createdAt: cursor.createdAt }
      : { createdAt: cursor.createdAt, likes: cursor.likes }).select({ id: true }) : []
    const boundary = cursor.id ?? ""
    const before = tied.map(row => row.id).filter(id => id < boundary)
    const byTime = before.length ? { $or: [older, { createdAt: cursor.createdAt, id: { $in: before } }] } : older
    rows = rows.where(sort === "new" ? byTime
      : { $or: [{ likes: { $lt: cursor.likes } }, { $and: [{ likes: cursor.likes }, byTime] }] })
  }
  const sorted = (sort === "new" ? rows : rows.order("likes", "desc")).order("createdAt", "desc").order("id", "desc")
  const found = await sorted.limit(PAGE + 1).select(pubShape())
  const page = found.slice(0, PAGE)
  return { items: await summaries(page, who), next: found.length > PAGE ? cursorOf(sort, page[PAGE - 1]) : null }
}

const commentShape = { id: true, text: true, createdAt: true, author: authorShape, replyToId: true } as const
const toComment = (row: { id: string; text: string; createdAt: number; author: AuthorRow; replyToId: string | null }, account: Account | null): CommentItem => ({
  comment_id: row.id, author: authorOf(row.author), text: row.text, created_at: row.createdAt, own: row.author.id === account?.id,
  ...(row.replyToId ? { reply_to_id: row.replyToId } : {}),
})

export async function getPublication(publication_id: string): Promise<PublicationDetail> {
  const who = await caller()
  const id = rowId(publication_id, NO_PUBLICATION)
  const row = await visibleTo(who.account).where({ id }).select({
    ...pubShape(), description: true, scene: true,
    commentRows: db.comment.order("createdAt", "desc").limit(COMMENTS_SHOWN).select(commentShape),
  }).first()
  if (!row) fail(404, NO_PUBLICATION)
  const [publication] = await summaries([row], who)
  // the latest comments, oldest first
  return { publication, description: row.description, scene: row.scene, comments: row.commentRows.reverse().map((c) => toComment(c, who.account)) }
}

export async function toggleLike(publication_id: string): Promise<{ liked: boolean; likes: number }> {
  const account = await requireAccount("Войдите, чтобы отмечать понравившееся")
  const id = rowId(publication_id, NO_PUBLICATION)
  await throttle("social")
  await visibleAuthor(id, account)
  return ordered(`like:${account.id}:${id}`, async () => {
    const existing = await db.like.where({ user: { id: account.id }, publication: { id } }).select({ id: true }).first()
    try {
      // the mark and its counter in one commit
      if (existing) await db.$transaction([db.like.delete(existing.id), db.publication.update(id, { likes: { $increment: -1 } })])
      else await db.$transaction([db.like.insert({ user: { id: account.id }, publication: { id } }), db.publication.update(id, { likes: { $increment: 1 } })])
    } catch (e) {
      refusedWrite(e, NO_PUBLICATION, "Отметка уже поставлена")
    }
    const row = await db.publication.where({ id }).select({ likes: true }).first()
    return { liked: !existing, likes: Math.max(0, row?.likes ?? 0) }
  })
}

export async function toggleFavorite(publication_id: string): Promise<{ favorited: boolean; favorites: number }> {
  const account = await requireAccount("Войдите, чтобы сохранять в избранное")
  const id = rowId(publication_id, NO_PUBLICATION)
  await throttle("social")
  await visibleAuthor(id, account)
  return ordered(`favorite:${account.id}:${id}`, async () => {
    const existing = await db.favorite.where({ user: { id: account.id }, publication: { id } }).select({ id: true }).first()
    try {
      if (existing) await db.$transaction([db.favorite.delete(existing.id), db.publication.update(id, { favorites: { $increment: -1 } })])
      else await db.$transaction([db.favorite.insert({ user: { id: account.id }, publication: { id } }), db.publication.update(id, { favorites: { $increment: 1 } })])
    } catch (e) {
      refusedWrite(e, NO_PUBLICATION, "Уже в избранном")
    }
    const row = await db.publication.where({ id }).select({ favorites: true }).first()
    return { favorited: !existing, favorites: Math.max(0, row?.favorites ?? 0) }
  })
}

export async function addComment(publication_id: string, text: string, reply_to_id?: string): Promise<CommentItem> {
  const account = await requireAccount("Войдите, чтобы комментировать")
  const id = rowId(publication_id, NO_PUBLICATION)
  const body = textOf(text, { min: 1, max: 500, multiline: true }, "Комментарий — от 1 до 500 символов")
  await throttle("comment")
  await visibleAuthor(id, account)
  const replyToId = reply_to_id ? rowId(reply_to_id, NO_COMMENT) : null
  if (replyToId && !await db.comment.where({ id: replyToId, publication: { id } }).count()) fail(404, NO_COMMENT)
  let commentId = ""
  try {
    const [created] = await db.$transaction([
      db.comment.insert({ publication: { id }, author: { id: account.id }, text: body, replyToId }),
      db.publication.update(id, { comments: { $increment: 1 } }),
    ])
    commentId = created.id
  } catch (e) {
    refusedWrite(e, NO_PUBLICATION, "Не удалось добавить комментарий")
  }
  const row = await db.comment.where({ id: commentId }).select(commentShape).first()
  return row ? toComment(row, account) : fail(404, NO_COMMENT)
}

/** The comment's author or the publication's author may delete it. */
export async function deleteComment(comment_id: string): Promise<void> {
  const account = await requireAccount()
  const id = rowId(comment_id, NO_COMMENT)
  await throttle("remove")
  const row = await db.comment.where({ id }).select({ author: { id: true }, publication: { id: true, author: { id: true } } }).first()
  if (!row || (row.author.id !== account.id && row.publication.author.id !== account.id)) fail(404, NO_COMMENT)
  try {
    await db.$transaction([db.comment.delete(id), db.publication.update(row.publication.id, { comments: { $increment: -1 } })])
  } catch (e) {
    refusedWrite(e, NO_COMMENT, NO_COMMENT)
  }
}

/** One report per account and publication (a repeat changes nothing); from HIDE_AFTER_REPORTS on only the author sees it. */
export async function report(publication_id: string, reason: string): Promise<void> {
  const account = await requireAccount("Войдите, чтобы пожаловаться")
  const id = rowId(publication_id, NO_PUBLICATION)
  const text = textOf(reason, { min: 1, max: 500, multiline: true }, "Опишите причину, до 500 символов")
  await throttle("report")
  if (await visibleAuthor(id, account) === account.id) fail(400, "Это ваша публикация")
  await ordered(`report:${account.id}:${id}`, async () => {
    if (await db.report.where({ reporter: { id: account.id }, publication: { id } }).count()) return
    try {
      await db.$transaction([
        db.report.insert({ publication: { id }, reporter: { id: account.id }, reason: text }),
        db.publication.update(id, { reports: { $increment: 1 } }),
      ])
    } catch (e) {
      refusedWrite(e, NO_PUBLICATION, "Жалоба уже отправлена")
    }
  })
}

/**
 * Publications whose confirmed layout resembles the space: area, aspect ratio and room count, transparent scoring.
 * Candidates: visible publications of other authors within half to twice the space's area; the score is
 * scene.ts similarity() (0.5 area, 0.3 aspect ratio, 0.2 room count), kept from 0.5, best first, at most 10.
 * A space without a known area has no comparison: [].
 */
export async function similarTo(space_id: string): Promise<PublicationSummary[]> {
  const who = await caller()
  const id = rowId(space_id, NO_SPACE)
  const space = await db.space.where({ id, ...spaceOwner(who) }).select({ areaM2: true, aspect: true, rooms: true }).first()
  if (!space) fail(404, NO_SPACE)
  if (space.areaM2 === null) return []
  const shape = { area_m2: space.areaM2, aspect: space.aspect ?? null, rooms: space.rooms }
  let candidates = db.publication.where({ reports: { $lt: HIDE_AFTER_REPORTS }, areaM2: { $gte: shape.area_m2 / 2, $lte: shape.area_m2 * 2 } })
  if (who.account) candidates = candidates.where({ author: { id: { $ne: who.account.id } } })
  const rows = await candidates.order("likes", "desc").limit(200).select({ ...pubShape(), aspect: true })
  const ranked = rows
    .map((row) => ({ row, score: row.areaM2 === null ? 0 : similarity(shape, { area_m2: row.areaM2, aspect: row.aspect ?? null, rooms: row.rooms }) }))
    .filter((entry) => entry.score >= SIMILAR_MIN_SCORE)
    .sort((a, b) => b.score - a.score || b.row.likes - a.row.likes || b.row.createdAt - a.row.createdAt)
    .slice(0, SIMILAR_SHOWN)
  return summaries(ranked.map((entry) => entry.row), who)
}

async function profileOf(target: { id: number; publicId: string; nickname: string; bio: string; avatar_url: string | null }, own: boolean): Promise<Profile> {
  const mine = db.publication.where({ author: { id: target.id } })
  const totals = await (own ? mine : mine.where({ reports: { $lt: HIDE_AFTER_REPORTS } })).aggregate({ $count: true, $sum: "likes" })
  return { user_id: target.publicId, nickname: target.nickname, bio: target.bio, avatar_url: target.avatar_url, publications: totals.count, likes_received: Math.max(0, totals.sum ?? 0), own }
}

/** Public profile; null user_id = own profile (signed-in only). Never exposes the email. */
export async function getProfile(user_id: string | null): Promise<Profile> {
  const who = await caller()
  if (user_id === null) return profileOf(who.account ?? fail(401, "Войдите в аккаунт"), true)
  if (typeof user_id !== "string" || !PUBLIC_USER_ID.test(user_id)) fail(404, NO_PROFILE)
  if (who.account?.publicId === user_id) return profileOf(who.account, true)
  const row = await db.user.where({ publicId: user_id }).select({ id: true, publicId: true, nickname: true, bio: true, avatar: true }).first()
  if (!row || !row.publicId) fail(404, NO_PROFILE)
  return profileOf({ id: row.id, publicId: row.publicId, nickname: row.nickname, bio: row.bio, avatar_url: row.avatar?.url ?? null }, false)
}

export async function updateProfile(input: { nickname: string; bio: string }, avatar?: File | null): Promise<Profile> {
  const account = await requireAccount()
  const nickname = textOf(input.nickname, { min: 2, max: 32 }, "Имя — от 2 до 32 символов")
  const bio = textOf(input.bio, { min: 0, max: 300, multiline: true }, "О себе — до 300 символов")
  const row = await writeProfile(account, { nickname, bio, avatar })
  return profileOf({ ...account, ...row, avatar_url: row.avatar?.url ?? null }, true)
}

/** Kept for clients that still display a standalone avatar editor. */
export async function setProfileAvatar(avatar: File | null): Promise<{ avatar_url: string | null }> {
  const account = await requireAccount()
  const row = await writeProfile(account, { avatar })
  return { avatar_url: row.avatar?.url ?? null }
}

async function writeProfile(account: Account, patch: { nickname?: string; bio?: string; avatar?: File | null }) {
  const { avatar } = patch
  if (avatar != null && (typeof avatar.size !== "number" || avatar.size <= 0 || avatar.size > MAX_AVATAR_BYTES ||
    !["image/jpeg", "image/png", "image/webp"].includes(avatar.type ?? ""))) {
    fail(400, "Выберите изображение JPEG, PNG или WebP до 4 МБ")
  }
  await throttle("profile")
  return ordered(`avatar:${account.id}`, async () => {
    try {
      await db.user.update(account.id, avatar === undefined ? { nickname: patch.nickname, bio: patch.bio } : patch)
    } catch (error) {
      if (error instanceof Error && /decode|unsupported image|invalid image/i.test(error.message)) {
        fail(400, "Не удалось прочитать изображение")
      }
      throw error
    }
    const row = await db.user.where({ id: account.id }).select({ nickname: true, bio: true, avatar: true }).first()
    if (!row) fail(404, NO_PROFILE)
    return row
  })
}
