/**
 * "Мои пространства": the private library tab, a space's detail (source scene, variants, publishing, similar layouts)
 * and the one-time move of spaces saved by the pre-v2 prototype into the account or guest session.
 */
import { openSceneEditor } from "./editor"
import { openSpaceAssistant } from "./assistant-home"
import { spaceComparisonScreen } from "./space-comparison"
import { spaceHistoryScreen } from "./space-history"
import { openPublication } from "./gallery"
import { publishScreen } from "./publish"
import { scanScreen } from "./scan"
import { legacyScenes } from "./scene/convert"
import { demoScene } from "./scene/demo"
import type { ScaleMethod, SceneDocument } from "./scene/types"
import { similarTo } from "./server/gallery.server"
import { createSpace, deleteSpace, deleteVariant, getRoomScan, getSpace, listSpaces, renameSpace, saveVariant } from "./server/spaces.server"
import type { PublicationSummary, SpaceDetail, SpaceQuery, SpaceSummary, VariantSummary } from "./server/types"
import { handleSessionLoss } from "./auth"
import { fits, type Furniture, type Room } from "./room"
import { Badge, CardGrid, Content, DetailScreen, Dialog, EmptyState, ErrorState, FilterChip, ChipRow, IconButton, InlineLoading, InteriorCard,
  LoadFailed, MoreButton, Notice, PlanPreview, PrimaryButton, ProjectCard, ScreenHeader, SecondaryButton, SectionHeader, StatusBadge,
  TextField, caption, card, color, confirmSheet, count, describeError, formatArea, formatDate, goBack, heading, isWide, label,
  muted, pagedList, space } from "./ui"

const openScan = () => { void Router.push(scanScreen()) }

/** The bundled demo living room in the editor. It is labelled as a demo everywhere and never saved as a scan. */
async function openDemo() {
  try {
    await openSceneEditor({ space_id: null, title: "Демо-комната", source: demoScene(), variant: null, read_only: false })
  } catch (error) {
    toast(describeError(error, "Не удалось открыть демо-комнату."))
  }
}

const sortTitles: [SpaceQuery["sort"], string][] = [["updated", "Недавние"], ["title", "По названию"], ["area", "По площади"]]

export function spacesPage() {
  const query = signal("")
  const sort = signal<SpaceQuery["sort"]>("updated")
  const offline = signal(false)
  const list = pagedList<SpaceSummary>(async after => {
    try {
      const page = await listSpaces({ search: query.peek() || null, sort: sort.peek(), after })
      offline.value = false
      return page
    } catch (error) {
      offline.value = (error instanceof RpcError && error.status === 0) || (error as { offline?: boolean } | null)?.offline === true
      handleSessionLoss(error)
      throw error
    }
  })
  let typing = 0
  const search = TextField("spaces-search", "Поиск по названию", { type: "search", maxLength: 80 })
  search.onChange(value => {
    clearTimeout(typing)
    typing = setTimeout(() => {
      if (query.peek() === value.trim()) return
      query.value = value.trim()
      void list.reload()
    }, 300)
  })
  const refresh = () => list.reload(true)
  const open = (summary: SpaceSummary) => UIPager.push(spaceDetailScreen(summary.space_id, summary.title, () => { void refresh() }))
  const hasItems = () => list.items.value.length > 0
  const openOffline = () => {
    const retry = async () => {
      await list.reload()
      if (list.status.peek() !== "failed" && Router.current === screen) Router.pop()
    }
    const screen = DetailScreen("system-offline", ScreenHeader("Нет связи", "offline-back", () => Router.pop()), Content(560,
      Notice("Сейчас не удаётся загрузить проекты. Можно открыть демо или проверить подключение и повторить запрос.", "cube"),
      PrimaryButton(() => list.status.value === "loading" ? "Проверяем…" : "Проверить связь", "offline-retry", () => { void retry() }, "refresh", () => list.status.value === "loading"),
      ErrorState(() => list.error.value),
      SecondaryButton("Открыть демо", "offline-demo", () => { void openDemo() }, "cube"),
    ), true)
    void Router.push(screen)
  }

  const demoCard = () => card(
    UIRow(Badge("Демо", "accent", "cube"), label("Демо-комната", 17).style({ flex: 1, flexShrink: 1 })).style({ gap: space.xs, alignItems: "center" }),
    caption("Демонстрационная комната с готовой расстановкой для знакомства с редактором. Это не ваш скан, размеры заданы заранее."),
    SecondaryButton("Открыть демо", "open-editor", () => { void openDemo() }, "cube"),
  )

  const body = UIColumn(() => {
    const status = list.status.value
    if (status === "idle" || (status === "loading" && !hasItems())) return [InlineLoading("Загружаем пространства…")]
    // The demo needs no server, so it stays reachable when the library cannot load.
    if (status === "failed") return [LoadFailed(list.error.value, "spaces-retry", () => { void list.reload() }),
      offline.value ? SecondaryButton("Что доступно без связи", "open-offline", openOffline, "right") : null, demoCard()]
    if (!hasItems() && !query.value) return [EmptyState("Здесь появятся ваши пространства",
      "Сфотографируйте комнату, и MoveLogic соберёт её план и 3D-сцену. Или откройте демо, чтобы попробовать редактор.", "scan",
      PrimaryButton("Сканировать пространство", "open-scan", openScan, "scan"),
      SecondaryButton("Демо-комната", "open-editor", () => { void openDemo() }, "cube"),
      caption("Демонстрационная комната с готовой расстановкой. Это не ваш скан, размеры заданы заранее.")).named("spaces-empty")]
    if (!hasItems()) return [EmptyState("Ничего не нашлось", "Измените запрос или сбросьте поиск.", "search").named("spaces-no-results")]
    return [
      ErrorState(() => list.error.value),
      CardGrid(list.items.value.map(summary => ProjectCard(summary, () => open(summary)))),
      MoreButton(list, "spaces-more"),
      demoCard(),
    ]
  }).style({ gap: space.md })

  const screen = UIScreen(UIScrollable(Content(960,
    UIRow(
      UIColumn(heading("Мои пространства"), caption("Сканы комнат и варианты расстановки")).style({ flex: 1, flexShrink: 1, gap: 4 }),
      IconButton("Сканировать пространство", "plus", "add-space", openScan, color.accentPressed),
    ).style({ alignItems: "center", gap: space.sm }),
    UIColumn(
      search,
      ChipRow(sortTitles.map(([key, title]) => FilterChip(title, `spaces-sort-${key}`, () => sort.value === key, () => {
        if (sort.peek() === key) return
        sort.value = key
        void list.reload()
      }))),
    ).style({ gap: space.sm, display: () => hasItems() || query.value ? "flex" : "none" }),
    body,
  )).named("spaces-scroll").style({ flexGrow: 1 }).onRefresh(refresh))
    .named("spaces").style({ backgroundColor: color.background, pt: "safe-top" })

  let imported = false
  screen.onOpen(() => {
    void refresh()
    if (imported) return
    imported = true
    void importLegacySpaces().then(moved => {
      if (!moved) return
      toast(`Перенесли с этого устройства ${count(moved, ["пространство", "пространства", "пространств"])}`)
      void refresh()
    })
  })
  return screen
}

// ---- Space detail -------------------------------------------------------------------------------------------

const scaleText: Record<ScaleMethod, string> = {
  monocular_metric_prior: "Масштаб оценён по фото и не проверен. Размеры могут отличаться на десятки процентов.",
  user_reference: "Масштаб уточнён по вашему замеру.",
  ar_session: "Масштаб получен от AR-датчиков устройства.",
  manual: "Размеры введены вручную.",
  none: "Масштаб не задан, это набросок без размеров.",
}
const levelText: Record<SceneDocument["reconstruction"]["level"], string> = {
  L0: "Найдена мебель, геометрии комнаты нет",
  L1: "Сцена по одному фото",
  L2: "Сцена по нескольким фото",
  manual: "Создано вручную",
  demo: "Демо-комната",
}

function sourceFacts(source: SceneDocument) {
  const room = source.rooms[0]
  const objects = source.rooms.flatMap(entry => entry.objects)
  const confirmed = objects.filter(object => object.geometry_status === "user_confirmed" || object.geometry_status === "measured").length
  return card(
    SectionHeader("Исходная сцена", room ? StatusBadge(room.geometry_status) : null),
    label(levelText[source.reconstruction.level] ?? "Источник неизвестен", 15),
    Notice(scaleText[source.calibration.scale_method] ?? scaleText.none, "ruler",
      source.calibration.scale_method === "monocular_metric_prior" || source.calibration.scale_method === "none" ? "warning" : "neutral"),
    caption(!objects.length ? "Предметов нет."
      : confirmed === objects.length ? `${count(objects.length, ["предмет", "предмета", "предметов"])}, размеры подтверждены.`
      : `${count(objects.length, ["предмет", "предмета", "предметов"])}, подтверждены размеры ${confirmed}. Остальные не проверены.`),
    caption("Исходная сцена не меняется. Правки сохраняются в вариантах."),
  )
}

/** A private space. `changed` tells the library to refresh after a rename or a delete. */
export function spaceDetailScreen(spaceId: string, initialTitle: string, changed: () => void) {
  const detail = signal<SpaceDetail | null>(null)
  const status = signal<"loading" | "ready" | "failed">("loading")
  const error = signal("")
  const title = signal(initialTitle)
  const similar = signal<PublicationSummary[] | null>(null)
  const similarError = signal("")

  const loadSimilar = async () => {
    similarError.value = ""
    try { similar.value = await similarTo(spaceId) } catch (failure) { similarError.value = describeError(failure) }
  }
  const load = async () => {
    if (!detail.peek()) status.value = "loading"
    error.value = ""
    try {
      const value = await getSpace(spaceId)
      detail.value = value
      title.value = value.space.title
      status.value = "ready"
      if (similar.peek() === null) void loadSimilar()
    } catch (failure) {
      handleSessionLoss(failure)
      error.value = describeError(failure, "Не удалось загрузить пространство.")
      if (!detail.peek()) status.value = "failed"
    }
  }

  const edit = async (variant: VariantSummary | null) => {
    const value = detail.peek()
    if (!value) return
    try {
      const capture = variant?.capture_id ? await getRoomScan(spaceId, variant.capture_id) : null
      await openSceneEditor({ space_id: spaceId, capture_id: capture?.capture_id,
        title: capture?.title ?? title.peek(), source: capture?.scene ?? value.source, variant, read_only: false })
    } catch (failure) {
      toast(describeError(failure, "Не удалось открыть редактор."))
    }
  }

  const rename = () => {
    const field = TextField("rename-title", "Название", { maxLength: 80, value: title.peek() })
    const busy = signal(false)
    const renameError = signal("")
    const dialog = Dialog("rename", "Переименовать", field, ErrorState(() => renameError.value), UIColumn(
      PrimaryButton(() => busy.value ? "Сохраняем…" : "Сохранить", "rename-save", () => {
        const next = field.value.trim()
        if (!next) { renameError.value = "Введите название."; return }
        busy.value = true
        renameSpace(spaceId, next).then(summary => {
          title.value = summary.title
          const value = detail.peek()
          if (value) detail.value = { ...value, space: summary }
          changed()
          dialog.hide()
        }, failure => { renameError.value = describeError(failure) }).finally(() => { busy.value = false })
      }, "check", () => busy.value),
      SecondaryButton("Отмена", "rename-cancel", () => dialog.hide()),
    ).style({ gap: space.xs }))
    dialog.show()
  }

  const remove = async () => {
    const sure = await confirmSheet({ id: "delete-space", title: "Удалить пространство?",
      message: "Исходная сцена и все варианты удалятся. Это нельзя отменить.", confirm: "Удалить", destructive: true })
    if (!sure) return
    try {
      await deleteSpace(spaceId)
      toast("Пространство удалено")
      changed()
      goBack()
    } catch (failure) {
      toast(describeError(failure, "Не удалось удалить пространство."))
    }
  }

  const removeVariant = async (variant: VariantSummary) => {
    const sure = await confirmSheet({ id: "delete-variant", title: "Удалить вариант?",
      message: `Вариант «${variant.title}» удалится. Исходная сцена останется.`, confirm: "Удалить", destructive: true })
    if (!sure) return
    try {
      await deleteVariant(variant.variant_id)
      toast("Вариант удалён")
      changed()
      void load()
    } catch (failure) {
      toast(describeError(failure, "Не удалось удалить вариант."))
    }
  }

  const publish = () => {
    const value = detail.peek()
    if (!value) return
    const open = (variant: VariantSummary | null) => {
      void Router.push(publishScreen({ space_id: spaceId, variant_id: variant?.variant_id ?? null,
        scene: variant?.scene ?? value.source, title: variant ? `${title.peek()}: ${variant.title}` : title.peek() }))
    }
    if (!value.variants.length) { open(null); return }
    const dialog = Dialog("publish-choice", "Что опубликовать?",
      caption("В галерею попадёт копия плана и расстановки. Пространство останется приватным."),
      UIColumn(
        SecondaryButton("Исходную расстановку", "publish-choice-source", () => { dialog.hide(); open(null) }, "layers"),
        ...value.variants.map(variant => SecondaryButton(`Вариант «${variant.title}»`, `publish-choice-${variant.variant_id}`,
          () => { dialog.hide(); open(variant) })),
        SecondaryButton("Отмена", "publish-choice-cancel", () => dialog.hide()),
      ).style({ gap: space.xs }))
    dialog.show()
  }

  const variantRow = (variant: VariantSummary) => UIRow(
    UIColumn(label(variant.title, 16).style({ lineClamp: 2 }),
      caption(`Изменён ${formatDate(variant.updated_at)} · версия ${variant.revision}`)).style({ flex: 1, flexShrink: 1, gap: 2 }),
    SecondaryButton("Открыть", `open-variant-${variant.variant_id}`, () => { void edit(variant) }),
    IconButton("Удалить вариант", "trash", `delete-variant-${variant.variant_id}`, () => { void removeVariant(variant) }, color.error),
  ).style({ gap: space.xs, alignItems: "center", py: space.xs })

  const similarBlock = () => card(
    SectionHeader("Похожие в галерее"),
    caption("Подбираем по площади, пропорциям и числу комнат."),
    UIColumn(() => {
      const items = similar.value
      if (similarError.value) return [LoadFailed(similarError.value, "similar-retry", () => { void loadSimilar() })]
      if (items === null) return [InlineLoading("Ищем похожие планировки…")]
      if (!items.length) return [caption("Похожих публикаций пока нет.")]
      return [CardGrid(items.map(item => InteriorCard(item, () => openPublication(item.publication_id))))]
    }).style({ gap: space.sm }),
  ).named("similar")

  const body = UIColumn(() => {
    const value = detail.value
    if (status.value === "loading" && !value) return [InlineLoading("Загружаем пространство…")]
    if (!value) return [LoadFailed(error.value, "space-retry", () => { void load() })]
    const summary = value.space
    return [
      UIColumn(
        UIColumn(PlanPreview(summary.preview, { height: isWide() ? 340 : 230 })).style({ width: isWide() ? "55%" : "100%" }),
        UIColumn(
          label(() => title.value, 24).style({ lineClamp: 3 }),
          label([formatArea(summary.area_m2), count(summary.rooms, ["комната", "комнаты", "комнат"]),
            count(summary.objects, ["предмет", "предмета", "предметов"])].join(" · "), 15, muted),
          caption(`Создано ${formatDate(summary.created_at)} · изменено ${formatDate(summary.updated_at)}`),
          PrimaryButton("Открыть исходную расстановку", "open-source", () => { void edit(null) }, "cube"),
          SecondaryButton("Ассистент", "space-assistant", () => openSpaceAssistant(value, value.variants[value.variants.length - 1] ?? null), "ideas"),
          SecondaryButton("Комнаты и сканирования", "space-history", () => { void Router.push(spaceHistoryScreen(value)) }, "scan"),
          SecondaryButton("Опубликовать в галерее", "space-publish", publish, "globe"),
        ).style({ flexGrow: isWide() ? 1 : 0, flexShrink: 1, flexBasis: isWide() ? 0 : "auto", gap: space.sm }),
      ).style({ gap: space.lg, flexDirection: isWide() ? "row" : "column" }),
      ErrorState(() => error.value),
      sourceFacts(value.source),
      card(
        SectionHeader("Варианты", Badge(String(value.variants.length))),
        value.variants.some(variant => !variant.capture_id) ? SecondaryButton("Сравнить расстановки", "space-compare",
          () => { void Router.push(spaceComparisonScreen(value, variant => { void edit(variant) })) }, "layers") : null,
        value.variants.length
          ? UIColumn(value.variants.map(variantRow)).style({ gap: 2 })
          : caption("Пока нет вариантов. Откройте исходную расстановку, переставьте мебель и сохраните вариант."),
      ).named("variants"),
      similarBlock(),
    ]
  }).style({ gap: space.md })

  const screen = DetailScreen("space-detail",
    ScreenHeader(() => title.value, "space-back", goBack,
      IconButton("Переименовать", "edit", "space-rename", rename),
      IconButton("Удалить пространство", "trash", "space-delete", () => { void remove() }, color.error)),
    Content(960, body))
  screen.onOpen(() => { void load() })
  return screen
}

// ---- One-time move of pre-v2 local spaces -------------------------------------------------------------------

const legacyKey = "movelogic.legacy-import.v2"

const hash = (text: string) => {
  let value = 5381
  for (let i = 0; i < text.length; i++) value = (value * 33 + text.charCodeAt(i)) >>> 0
  return value.toString(36)
}

/** No connection, a rate limit or a server failure: worth trying again on a later launch. */
const transient = (error: unknown) => !(error instanceof RpcError) || error.status === 0 || error.status === 429 || error.status >= 500

/**
 * Creates a space (and its variants) for every space the prototype kept in localStorage. createSpace is idempotent per
 * request_id, so an interrupted run resumes without duplicates. A space the server refuses for good (an invalid old
 * scene) is skipped; "done" is recorded once nothing is left to retry.
 */
async function importLegacySpaces(): Promise<number> {
  if (localStorage.getItem(legacyKey) === "done") return 0
  let legacy: ReturnType<typeof legacyScenes>
  try { legacy = legacyScenes() } catch { return 0 }
  let moved = 0
  for (const [index, entry] of legacy.entries()) {
    try {
      const summary = await createSpace({ request_id: `legacy_${index}_${hash(entry.title + JSON.stringify(entry.source.rooms))}`,
        title: entry.title, scene: entry.source, scan_id: null })
      for (const [position, variant] of entry.variants.entries()) {
        if (position < summary.variants) continue
        await saveVariant({ space_id: summary.space_id, variant_id: null, expected_revision: null, title: `Вариант ${position + 1}`, scene: variant })
      }
      moved++
    } catch (error) {
      if (transient(error)) return moved
    }
  }
  localStorage.setItem(legacyKey, "done")
  return moved
}

// ---- Pre-v2 prototype storage -------------------------------------------------------------------------------
// The pre-v2 editor (openEditor) still writes here until openSceneEditor replaces it; legacyScenes() reads the same key.

const key = "movelogic.prototype.spaces.v1"
export type Space = { id: string; room: Room; variants: Furniture[][]; updated_at?: number }

function validLayout(value: unknown, room: Room): value is Furniture[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item.object_id !== "string" || seen.has(item.object_id) ||
        !["chair", "table", "sofa", "bed", "wardrobe"].includes(item.category) ||
        typeof item.name !== "string" || typeof item.fixed !== "boolean" ||
        ![item.x, item.z, item.yaw_deg].every(Number.isFinite) || item.yaw_deg < 0 || item.yaw_deg >= 360 ||
        ![item.width_m, item.depth_m, item.height_m].every(n => Number.isFinite(n) && n >= 0.25 && n <= 3)) return false
    seen.add(item.object_id)
  }
  return value.every(item => fits(item, value, room.width, room.depth))
}

export function savedSpaces(): Space[] {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    if (!Array.isArray(records)) return []
    return records.slice(0, 20).filter((entry): entry is Space => {
      const room: Room = entry?.room
      return typeof entry?.id === "string" && !!room && room.demo === false &&
        typeof room.title === "string" && [room.width, room.depth].every(n => Number.isFinite(n) && n >= 1.5 && n <= 16) &&
        Number.isFinite(room.height) && room.height > 0 && validLayout(room.objects, room) &&
        Array.isArray(entry.variants) && entry.variants.length <= 8 &&
        entry.variants.every((variant: unknown) => validLayout(variant, room))
    })
  } catch { return [] }
}

export function storeSpace(id: string, room: Room, variant: Furniture[]) {
  const current = savedSpaces()
  const previous = current.find(space => space.id === id)
  if (!previous && current.length >= 20) throw new Error("Достигнут лимит в 20 пространств")
  if ((previous?.variants.length ?? 0) >= 8) throw new Error("Достигнут лимит в 8 вариантов")
  const variants = [variant, ...(previous?.variants ?? [])]
  localStorage.setItem(key, JSON.stringify([{ id, room, variants, updated_at: Date.now() }, ...current.filter(space => space.id !== id)]))
}
