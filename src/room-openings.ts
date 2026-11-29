import { formatNumber, withRoom } from "./editor-model"
import { openingNames, pointOnWall, wallSegments } from "./room"
import { validateSceneDocument } from "./scene/validate"
import type { Opening, SceneDocument } from "./scene/types"
import { Badge, Content, DetailScreen, ErrorState, FilterChip, PlanPreview, PrimaryButton, ScreenHeader,
  SecondaryButton, TextField, caption, card, label, space } from "./ui"

type Kind = Opening["kind"]
const kinds: Kind[] = ["door", "window", "passage"]

export function roomOpeningsScreen(scene: SceneDocument, apply: (doc: SceneDocument) => boolean, initialKind?: Kind) {
  const room = scene.rooms[0]
  const openings = signal(room.openings)
  const selected = signal<Opening | null>(null)
  const editing = signal(false), problem = signal("")
  const wallIndex = signal(0), kind = signal<Kind>("door")
  const walls = wallSegments(room)
  const num = (name: string, placeholder: string) => TextField(`opening-${name}`, placeholder)
  const offset = num("offset", "Отступ, м"), width = num("width", "Ширина, м"), height = num("height", "Высота, м")
  const sill = num("sill", "От пола до окна, м"), clearance = num("clearance", "Глубина прохода, м")
  const write = (field: UIInput, value: number) => { field.value = String(value).replace(".", ",") }
  const read = (field: UIInput) => field.value.trim() ? Number(field.value.trim().replace(",", ".")) : Number.NaN
  const toggleKind = (value: Kind) => {
    kind.value = value
    write(height, value === "window" ? 1.2 : 2)
    write(sill, value === "window" ? 0.85 : 0)
    write(clearance, value === "window" ? 0 : 0.9)
  }
  const start = (opening: Opening | null) => {
    selected.value = opening
    wallIndex.value = opening?.wall_index ?? 0
    toggleKind(opening?.kind ?? initialKind ?? "door")
    write(offset, opening?.offset_m ?? 0.25)
    write(width, opening?.width_m ?? 0.85)
    if (opening) {
      write(height, opening.height_m)
      write(sill, opening.sill_m)
      write(clearance, opening.keep_clear_m ?? 0)
    }
    problem.value = ""
    editing.value = true
  }
  const withOpenings = (value: Opening[]) => withRoom(scene, { ...room, openings: value })
  const saveOpening = () => {
    const before = selected.peek(), type = kind.peek()
    const ids = new Set([...openings.peek(), ...scene.rooms.slice(1).flatMap(room => room.openings)].map(opening => opening.opening_id))
    let index = 1
    while (ids.has(`opening_${index}`)) index++
    const next = { opening_id: before?.opening_id ?? `opening_${index}`, wall_index: wallIndex.peek(), kind: type,
      offset_m: read(offset), width_m: read(width), height_m: read(height), sill_m: type === "window" ? read(sill) : 0,
      ...(type === "window" ? {} : { keep_clear_m: read(clearance) }) }
    if ([next.offset_m, next.width_m, next.height_m, next.sill_m, next.keep_clear_m ?? 0].some(value => !Number.isFinite(value) || value < 0)) {
      problem.value = "Введите размеры в метрах. Отступ и глубина прохода могут быть нулевыми."
      return
    }
    const values = before ? openings.peek().map(opening => opening.opening_id === before.opening_id ? next : opening) : [...openings.peek(), next]
    const validated = validateSceneDocument(withOpenings(values))
    if (validated.ok === false) {
      problem.value = "Проверьте высоту, ширину и отступ. Проём должен помещаться на стене и не пересекать соседние проёмы."
      return
    }
    openings.value = values
    problem.value = ""
    editing.value = false
  }
  if (initialKind) start(null)
  const close = () => Router.pop()
  return DetailScreen("room-openings", ScreenHeader("Двери и окна", "openings-back", close), Content(650,
    PlanPreview({ polygon: room.floor_polygon_xz, items: [] }, { height: 150 }),
    caption(() => {
      const wall = walls[wallIndex.value], start = pointOnWall(wall, 0), end = pointOnWall(wall, wall.length)
      return `Стена ${wall.index + 1} · ${formatNumber(wall.length)} м · от (${formatNumber(start.x)}, ${formatNumber(start.z)}) до (${formatNumber(end.x)}, ${formatNumber(end.z)})`
    }),
    UIColumn(() => openings.value.map(opening => SecondaryButton(
      `${openingNames[opening.kind]} · стена ${opening.wall_index + 1} · ${formatNumber(opening.width_m)} м`,
      `opening-edit-${opening.opening_id}`, () => start(opening), "edit"))).style({ gap: space.xs }),
    UIColumn(SecondaryButton("Добавить проём", "opening-add", () => start(null), "plus"))
      .style({ display: () => editing.value ? "none" : "flex" }),
    card(label(() => selected.value ? "Параметры проёма" : "Новый проём", 20),
      UIRow(kinds.map(value => FilterChip(openingNames[value], `opening-kind-${value}`, () => kind.value === value,
        () => toggleKind(value)))).style({ flexWrap: "wrap", gap: space.xs }),
      caption("Введите отступ от начала выбранной стены, ширину и высоту проёма."),
      UIRow(walls.map(wall => FilterChip(`Стена ${wall.index + 1}`, `opening-wall-${wall.index}`, () => wallIndex.value === wall.index,
        () => { wallIndex.value = wall.index }))).style({ flexWrap: "wrap", gap: space.xs }),
      field("Отступ от начала стены, м", offset), field("Ширина, м", width), field("Высота, м", height),
      field("Подоконник от пола, м", sill).style({ display: () => kind.value === "window" ? "flex" : "none" }),
      field("Глубина свободной зоны у двери, м", clearance).style({ display: () => kind.value === "window" ? "none" : "flex" }),
      ErrorState(() => editing.value ? problem.value : ""),
      PrimaryButton("Готово", "opening-save", saveOpening, "check"),
      SecondaryButton("Убрать проём из черновика", "opening-remove", () => {
        openings.value = openings.peek().filter(opening => opening.opening_id !== selected.peek()?.opening_id)
        editing.value = false
      }, "trash").style({ display: () => selected.value ? "flex" : "none" }),
      SecondaryButton("Отмена", "opening-cancel", () => { editing.value = false; problem.value = "" }),
    ).style({ display: () => editing.value ? "flex" : "none" }),
    UIColumn(Badge("Исходный скан сохраняется", "neutral"), ErrorState(() => editing.value ? "" : problem.value),
      PrimaryButton("Применить к плану", "openings-apply", () => {
        if (apply(withOpenings(openings.peek()))) close()
        else problem.value = "Редактор изменился. Откройте параметры комнаты снова."
      }, "check")).style({ gap: space.xs, display: () => editing.value ? "none" : "flex" }),
  ), true)
}

function field(title: string, input: UIInput) {
  return UIColumn(caption(title), input).style({ gap: 4 })
}
