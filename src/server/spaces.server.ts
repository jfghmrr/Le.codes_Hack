/** Private spaces: the immutable source scene of a scan and its saved variants. Owner = account, else guest session. */
import type { AppendRoomScanInput, CreateSpaceInput, RoomScan, RoomScanDetail, SaveVariantInput, SpaceDetail, SpacePage, SpaceQuery, SpaceSummary, VariantSummary } from "./types"
import type { SceneDocument } from "../scene/types"
import { db } from "./db.server"
import { caller, fail, ownerTag, ownsSpace, refusedWrite, rowId, spaceOwner, textOf, throttle, type Caller } from "./access.server"
import { canonicalJson, checkScene, ID_PATTERN, lengthOf, planPreview, sceneMetrics, sceneView, searchKey } from "./scene"
import { sha256Hex } from "./crypto"

const PAGE = 20
const MAX_SPACES = 200
const MAX_VARIANTS = 30
const TITLE_MAX = 60
const NO_SPACE = "Пространство не найдено"
const NO_VARIANT = "Вариант не найден"

const titleOf = (raw: unknown): string => textOf(raw, { min: 1, max: TITLE_MAX }, "Название — от 1 до 60 символов")

function sceneOf(raw: unknown): SceneDocument {
  const checked = checkScene(raw)
  if ("errors" in checked) fail(400, `Сцена не прошла проверку: ${checked.errors[0] ?? "неизвестная ошибка"}`)
  return checked.value
}

const summaryShape = () => ({
  id: true, title: true, areaM2: true, rooms: true, objects: true, createdAt: true, updatedAt: true, preview: true,
  variants: db.variant.count(),
} as const)

type SummaryRow = {
  id: string; title: string; areaM2: number | null; rooms: number; objects: number; createdAt: number; updatedAt: number
  preview: SpaceSummary["preview"]; variants: { count: number }
}

const toSummary = (row: SummaryRow): SpaceSummary => ({
  space_id: row.id, title: row.title, area_m2: row.areaM2 ?? null, rooms: row.rooms, objects: row.objects,
  variants: row.variants.count, created_at: row.createdAt, updated_at: row.updatedAt, preview: row.preview,
})

async function summaryOf(id: string): Promise<SpaceSummary> {
  const row = await db.space.where({ id }).select(summaryShape()).first()
  return row ? toSummary(row) : fail(404, NO_SPACE)
}

const variantShape = { id: true, title: true, revision: true, createdAt: true, updatedAt: true, scene: true, captureId: true } as const

const toVariant = (row: { id: string; title: string; revision: number; createdAt: number; updatedAt: number; scene: SceneDocument; captureId: string | null }): VariantSummary => ({
  variant_id: row.id, title: row.title, revision: row.revision, created_at: row.createdAt, updated_at: row.updatedAt, scene: row.scene,
  ...(row.captureId ? { capture_id: row.captureId } : {}),
})

async function ownedSpaceId(who: Caller, raw: unknown): Promise<string> {
  const id = rowId(raw, NO_SPACE)
  const row = await db.space.where({ id, ...spaceOwner(who) }).select({ id: true }).first()
  return row ? id : fail(404, NO_SPACE)
}

/** Idempotent per owner + request_id. The scene is validated (src/scene/validate.ts) and stored as the immutable source. */
export async function createSpace(input: CreateSpaceInput): Promise<SpaceSummary> {
  const who = await caller()
  const requestId = typeof input.request_id === "string" ? input.request_id : ""
  if (!ID_PATTERN.test(requestId)) fail(400, "Некорректный идентификатор запроса")
  const title = titleOf(input.title)
  const scanId = input.scan_id ?? null
  if (scanId !== null && (typeof scanId !== "string" || !ID_PATTERN.test(scanId))) fail(400, "Некорректный идентификатор скана")
  const scene = sceneOf(input.scene)
  await throttle("space")
  const fingerprint = sha256Hex(canonicalJson({ title, scan_id: scanId, scene }))
  // a guest's request seen before the sign-in that took its space still finds that space
  const keys = [`${ownerTag(who)}|${requestId}`, ...(who.account ? [`s${who.sessionId}|${requestId}`] : [])]

  return ordered(`owner:${ownerTag(who)}`, async () => {
    const seen = await db.space.where({ requestKey: { $in: keys } })
      .select({ id: true, requestKey: true, fingerprint: true, user: { id: true }, session: { id: true } })
    const mine = seen.find((row) => ownsSpace(who, row))
    if (mine) return mine.fingerprint === fingerprint ? summaryOf(mine.id) : fail(409, "Этот запрос уже выполнен с другими данными")
    if (seen.some((row) => row.requestKey === keys[0])) fail(409, "Этот запрос уже выполнен, создайте пространство заново")
    if (await db.space.where(spaceOwner(who)).count() >= MAX_SPACES) fail(409, `Можно хранить до ${MAX_SPACES} пространств`)
    const metrics = sceneMetrics(scene)
    try {
      const { id } = await db.space.insert({
        user: who.account ? { id: who.account.id } : null,
        session: who.account ? null : { id: who.sessionId },
        requestKey: keys[0], fingerprint, title, titleKey: searchKey(title), source: scene, scanId,
        areaM2: metrics.area_m2, aspect: metrics.aspect, rooms: metrics.rooms, objects: metrics.objects, preview: planPreview(scene),
      })
      return summaryOf(id)
    } catch (e) {
      return refusedWrite(e, NO_SPACE, "Этот запрос уже выполнен")
    }
  })
}

type SortKey = { id: string; titleKey: string; areaM2: number | null; updatedAt: number }

/** A total order per sort: ties are broken by id, so a page boundary never splits or repeats rows. */
const ORDER: Record<SpaceQuery["sort"], (a: SortKey, b: SortKey) => number> = {
  updated: (a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  title: (a, b) => (a.titleKey < b.titleKey ? -1 : a.titleKey > b.titleKey ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  // unknown area last
  area: (a, b) => (b.areaM2 ?? -1) - (a.areaM2 ?? -1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
}

/** The cursor is the last row's sort key, not its id: it still works after that row was deleted. */
const cursorOf = (sort: SpaceQuery["sort"], row: SortKey): string => [
  sort,
  sort === "updated" ? String(row.updatedAt) : sort === "area" ? String(row.areaM2 ?? -1) : encodeURIComponent(row.titleKey).replace(/~/g, "%7E"),
  row.id,
].join("~")

function parseCursor(sort: SpaceQuery["sort"], raw: string): SortKey {
  const [mode, value, id, extra] = raw.split("~")
  const bad = (): never => fail(400, "Некорректная страница списка")
  if (mode !== sort || extra !== undefined || !id || !/^[0-9a-f-]{36}$/.test(id) || value === undefined) bad()
  if (sort === "title") {
    try { return { id, titleKey: decodeURIComponent(value), areaM2: null, updatedAt: 0 } } catch { return bad() }
  }
  const number = Number(value)
  if (!value || !Number.isFinite(number)) bad()
  return { id, titleKey: "", areaM2: sort === "area" && number >= 0 ? number : null, updatedAt: number }
}

export async function listSpaces(query: SpaceQuery): Promise<SpacePage> {
  const who = await caller()
  const sort = query.sort
  if (!Object.prototype.hasOwnProperty.call(ORDER, sort)) fail(400, "Неизвестный порядок сортировки")
  const search = query.search === null ? "" : typeof query.search === "string" ? searchKey(query.search) : fail(400, "Некорректный поиск")
  if (lengthOf(search) > TITLE_MAX) fail(400, "Слишком длинный запрос")
  const after = query.after === null ? null : typeof query.after === "string" ? parseCursor(sort, query.after) : fail(400, "Некорректная страница списка")

  // an owner has at most a few hundred spaces: their sort keys are read, ordered here, then one page in full
  let keys = db.space.where(spaceOwner(who))
  if (search) keys = keys.where({ titleKey: { $includes: search } })
  const rows: SortKey[] = await keys.select({ id: true, titleKey: true, areaM2: true, updatedAt: true })
  const compare = ORDER[sort]
  rows.sort(compare)
  const start = after ? rows.findIndex((row) => compare(row, after) > 0) : 0
  const page = start < 0 ? [] : rows.slice(start, start + PAGE)
  const next = start >= 0 && start + PAGE < rows.length ? cursorOf(sort, page[page.length - 1]) : null
  if (!page.length) return { items: [], next: null }
  const full = await db.space.where({ id: { $in: page.map((row) => row.id) } }).select(summaryShape())
  const legacyIds = full.filter(row => row.preview.room_height_m === undefined).map(row => row.id)
  const legacy = legacyIds.length ? await db.space.where({ id: { $in: legacyIds }, ...spaceOwner(who) })
    .select({ id: true, source: true, variants: db.variant.order("updatedAt", "desc").order("createdAt", "desc").limit(1).select({ scene: true }) }) : []
  const previews = new Map(legacy.map(row => [row.id, planPreview(row.variants[0]?.scene ?? row.source)]))
  const byId = new Map(full.map(row => [row.id, { ...row, preview: previews.get(row.id) ?? row.preview }]))
  return { items: page.flatMap((row) => { const found = byId.get(row.id); return found ? [toSummary(found)] : [] }), next }
}

export async function getSpace(space_id: string, geometryReview = false): Promise<SpaceDetail> {
  const who = await caller()
  const id = rowId(space_id, NO_SPACE)
  const row = await db.space.where({ id, ...spaceOwner(who) }).select({
    id: true, title: true, areaM2: true, rooms: true, objects: true, createdAt: true, updatedAt: true, preview: true,
    source: true, scanId: true, variants: db.variant.order("createdAt", "asc").select(variantShape),
  }).first()
  if (!row) fail(404, NO_SPACE)
  return {
    space: toSummary({ ...row,
      preview: row.preview.room_height_m !== undefined ? row.preview : planPreview(
        row.variants.reduce<typeof row.variants[number] | null>((latest, variant) =>
          !latest || variant.updatedAt >= latest.updatedAt ? variant : latest, null)?.scene ?? row.source),
      variants: { count: row.variants.length } }),
    source: sceneView(row.source, geometryReview), scan_id: row.scanId ?? null,
    variants: row.variants.map(variant => toVariant({ ...variant, scene: sceneView(variant.scene, geometryReview) })),
  }
}

const captureShape = { id: true, roomKey: true, title: true, createdAt: true, preview: true } as const
const captureSummary = (row: { id: string; roomKey: string; title: string; createdAt: number; preview: SpaceSummary["preview"] }): RoomScan =>
  ({ capture_id: row.id, room_key: row.roomKey, title: row.title, created_at: row.createdAt, preview: row.preview })

export async function listRoomScans(space_id: string): Promise<RoomScan[]> {
  const id = await ownedSpaceId(await caller(), space_id)
  const rows = await db.roomCapture.where({ space: { id } }).order("createdAt", "desc").select(captureShape)
  return rows.map(captureSummary)
}

export async function getRoomScan(space_id: string, capture_id: string, geometryReview = false): Promise<RoomScanDetail> {
  const id = await ownedSpaceId(await caller(), space_id)
  const row = await db.roomCapture.where({ id: rowId(capture_id, "Скан не найден"), space: { id } })
    .select({ ...captureShape, scene: true }).first()
  return row ? { ...captureSummary(row), scene: sceneView(row.scene, geometryReview) } : fail(404, "Скан не найден")
}

/** Every capture is an immutable snapshot. A new room gets a key; rescans of it keep that key. */
export async function appendRoomScan(input: AppendRoomScanInput): Promise<RoomScan> {
  const id = await ownedSpaceId(await caller(), input.target.space_id)
  const scan = rowId(input.scan_id, "Скан не найден"), title = titleOf(input.title), scene = sceneOf(input.scene)
  if (scene.rooms.length !== 1) fail(400, "Скан должен содержать одну комнату")
  const requestedRoom = input.target.room_key
  await throttle("space")
  return ordered(`space:${id}`, async () => {
    const roomKey = requestedRoom ?? scan
    if (requestedRoom && requestedRoom !== "source" && !await db.roomCapture.where({ space: { id }, roomKey }).count())
      fail(404, "Комната не найдена")
    const requestKey = `${id}|${scan}`
    const previous = await db.roomCapture.where({ requestKey }).select({ ...captureShape, scene: true }).first()
    if (previous) {
      if (previous.roomKey !== roomKey || previous.title !== title || canonicalJson(previous.scene) !== canonicalJson(scene))
        fail(409, "Скан уже сохранён с другими параметрами")
      return captureSummary(previous)
    }
    if (await db.roomCapture.where({ space: { id } }).count() >= 30) fail(409, "В пространстве можно хранить до 30 дополнительных съёмок")
    const update = requestedRoom === null ? { rooms: { $increment: 1 }, updatedAt: Date.now() } : { updatedAt: Date.now() }
    try {
      const [created] = await db.$transaction([
        db.roomCapture.insert({ space: { id }, requestKey, roomKey, title, scene, preview: planPreview(scene) }),
        db.space.update(id, update),
      ])
      const row = await db.roomCapture.where({ id: created.id }).select(captureShape).first()
      return row ? captureSummary(row) : fail(404, "Скан не найден")
    } catch (error) { return refusedWrite(error, NO_SPACE, "Не удалось сохранить скан") }
  })
}

export async function renameSpace(space_id: string, title: string): Promise<SpaceSummary> {
  const who = await caller()
  const id = rowId(space_id, NO_SPACE)
  const name = titleOf(title)
  await throttle("space")
  const changed = await db.space.where({ id, ...spaceOwner(who) }).updateMany({ title: name, titleKey: searchKey(name), updatedAt: Date.now() })
  return changed ? summaryOf(id) : fail(404, NO_SPACE)
}

/** Deletes the space and its variants. Publications made from it are copies and stay. */
export async function deleteSpace(space_id: string): Promise<void> {
  const who = await caller()
  const id = rowId(space_id, NO_SPACE)
  await throttle("remove")
  const removed = await db.space.where({ id, ...spaceOwner(who) }).deleteMany()
  if (!removed) fail(404, NO_SPACE)
}

/** New variant when variant_id is null; otherwise optimistic update: a stale expected_revision is ApiError 409. */
export async function saveVariant(input: SaveVariantInput): Promise<VariantSummary> {
  const who = await caller()
  const title = titleOf(input.title)
  const scene = sceneOf(input.scene)
  const variantId = input.variant_id === null ? null : rowId(input.variant_id, NO_VARIANT)
  const expected = input.expected_revision
  if (variantId !== null && (typeof expected !== "number" || !Number.isInteger(expected) || expected < 1)) fail(400, "Нужна текущая версия варианта")
  await throttle("variant")
  const spaceId = await ownedSpaceId(who, input.space_id)
  const captureId = input.capture_id ? rowId(input.capture_id, "Скан не найден") : null

  return ordered(`space:${spaceId}`, async () => {
    const now = Date.now()
    if (variantId === null) {
      if (captureId && !await db.roomCapture.where({ id: captureId, space: { id: spaceId } }).count()) fail(404, "Скан не найден")
      if (await db.variant.where({ space: { id: spaceId } }).count() >= MAX_VARIANTS) fail(409, `В пространстве может быть до ${MAX_VARIANTS} вариантов`)
      try {
        const [created] = await db.$transaction([
          db.variant.insert({ space: { id: spaceId }, title, revision: 1, scene, captureId, createdAt: now, updatedAt: now }),
          db.space.update(spaceId, { updatedAt: now, preview: planPreview(scene) }),
        ])
        return variantOf(created.id)
      } catch (e) {
        return refusedWrite(e, NO_SPACE, "Не удалось сохранить вариант")
      }
    }
    // compare-and-set in one write: only the revision the person edited is replaced
    const changed = await db.variant.where({ id: variantId, space: { id: spaceId }, revision: expected as number })
      .updateMany({ title, scene, revision: (expected as number) + 1, updatedAt: now })
    if (!changed) {
      const exists = await db.variant.where({ id: variantId, space: { id: spaceId } }).select({ id: true }).first()
      fail(exists ? 409 : 404, exists ? "Вариант уже изменён на другом устройстве. Откройте его заново" : NO_VARIANT)
    }
    await db.space.where({ id: spaceId }).updateMany({ updatedAt: now, preview: planPreview(scene) })
    return variantOf(variantId)
  })
}

async function variantOf(id: string): Promise<VariantSummary> {
  const row = await db.variant.where({ id }).select(variantShape).first()
  return row ? toVariant(row) : fail(404, NO_VARIANT)
}

export async function deleteVariant(variant_id: string): Promise<void> {
  const who = await caller()
  const id = rowId(variant_id, NO_VARIANT)
  await throttle("remove")
  const row = await db.variant.where({ id, space: spaceOwner(who) }).select({ id: true, space: { id: true } }).first()
  if (!row) fail(404, NO_VARIANT)
  await ordered(`space:${row.space.id}`, async () => {
    if (!await db.variant.where({ id }).deleteMany()) return
    const current = await db.space.where({ id: row.space.id }).select({
      source: true, variants: db.variant.order("updatedAt", "desc").order("createdAt", "desc").limit(1).select({ scene: true }),
    }).first()
    if (current) await db.space.where({ id: row.space.id }).updateMany({
      updatedAt: Date.now(), preview: planPreview(current.variants[0]?.scene ?? current.source),
    })
  })
}
