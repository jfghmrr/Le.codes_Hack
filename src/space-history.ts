import { openSceneEditor } from "./editor"
import { scanScreen } from "./scan"
import { getRoomScan, getSpace, listRoomScans } from "./server/spaces.server"
import type { RoomScan, SpaceDetail } from "./server/types"
import { Content, DetailScreen, InlineLoading, LoadFailed, PlanPreview, PrimaryButton,
  ScreenHeader, SecondaryButton, caption, card, describeError, formatDate, label, space } from "./ui"

export function spaceHistoryScreen(initial: SpaceDetail) {
  const detail = signal(initial), scans = signal<RoomScan[]>([])
  const loading = signal(true), error = signal(""), opening = signal(false)
  const spaceId = initial.space.space_id
  let generation = 0
  const load = async () => {
    const version = ++generation
    error.value = ""
    loading.value = true
    try {
      const [captures, current] = await Promise.all([listRoomScans(spaceId), getSpace(spaceId)])
      if (version !== generation) return
      scans.value = captures
      detail.value = current
    } catch (failure) {
      if (version === generation) error.value = describeError(failure)
    } finally { if (version === generation) loading.value = false }
  }

  const open = async (capture: RoomScan | null) => {
    if (opening.peek()) return
    opening.value = true
    try {
      const source = capture ? (await getRoomScan(spaceId, capture.capture_id)).scene : detail.peek().source
      await openSceneEditor({ space_id: spaceId, capture_id: capture?.capture_id, source,
        title: capture?.title ?? source.rooms[0].name, variant: null, read_only: false })
    } catch (failure) { toast(describeError(failure, "Не удалось открыть сканирование.")) }
    finally { opening.value = false }
  }
  const scan = (room_key: string | null, title: string) => {
    void Router.push(scanScreen({ space_id: spaceId, room_key, title }))
  }
  const close = () => Router.pop()
  const page = DetailScreen("space-history", ScreenHeader("Комнаты и сканирования", "space-history-back", close), Content(760,
    label(initial.space.title, 24),
    caption("Новая съёмка добавляется в историю. Вы можете открыть любой исходный план и создать свой вариант."),
    PrimaryButton("Добавить комнату", "history-add-room", () => scan(null, "Новая комната"), "plus"),
    UIColumn(() => {
      if (loading.value) return [InlineLoading("Загружаем историю…")]
      if (error.value) return [LoadFailed(error.value, "history-retry", () => { void load() })]
      const project = detail.value
      const root = project.source.rooms[0]
      const groups = new Map<string, RoomScan[]>([["source", []]])
      for (const capture of scans.value) groups.set(capture.room_key, [...(groups.get(capture.room_key) ?? []), capture])
      return [...groups.entries()].map(([key, captures], group) => {
        const title = captures[0]?.title ?? root.name
        return card(label(title, 20),
          SecondaryButton("Пересканировать комнату", `history-rescan-${group}`, () => scan(key, title), "scan"),
          ...captures.map(capture => card(PlanPreview(capture.preview, { height: 120 }),
            caption(`${formatDate(capture.created_at)} · сохранённый скан`),
            SecondaryButton("Открыть скан", `history-open-${capture.capture_id}`, () => { void open(capture) }, "cube", () => opening.value))),
          key === "source" ? card(PlanPreview(project.space.preview, { height: 120 }),
            caption(`${formatDate(project.space.created_at)} · исходная расстановка`),
            SecondaryButton("Открыть исходную", "history-open-source", () => { void open(null) }, "cube", () => opening.value)) : null,
        )
      })
    }).style({ gap: space.md }),
  ), true)
  return page.onOpen(() => { void load() }).onClose(() => { generation++ })
}
