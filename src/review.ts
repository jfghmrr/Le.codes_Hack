import { openEditor } from "./editor"
import { fits, type Furniture } from "./room"
import { EmptyState, ErrorState, PrimaryButton, SecondaryButton, TextField, card, color, icon, label, muted, radius, space } from "./ui"
import type { Category, Observation } from "./recognition"

const names = { sofa: "Диван", chair: "Стул", bed: "Кровать", table: "Стол" }
const sizes = { sofa: [1.9, 0.85, 0.8], chair: [0.5, 0.5, 0.85], bed: [1.45, 1.95, 0.55], table: [1.05, 0.7, 0.75] }

export function reviewScreen(initial: Observation[], frame?: File) {
  const categories = signal<{ category: Category; bbox: Observation["bbox"] | null }[]>(
    initial.map(({ category, bbox }) => ({ category, bbox })),
  )
  const message = signal("")
  const ratio = signal(1.5)
  const frameReady = signal(false)
  const widthField = TextField("room-width", "Например, 5,4").style({ type: "decimal" })
  const depthField = TextField("room-depth", "Например, 4,2").style({ type: "decimal" })
  const build = () => {
    const width = Number(widthField.value.trim().replace(",", "."))
    const depth = Number(depthField.value.trim().replace(",", "."))
    if (![width, depth].every(n => Number.isFinite(n) && n >= 1.5 && n <= 16)) {
      message.value = "Укажите ширину и длину от 1,5 до 16 м."
      return
    }
    if (!categories.value.length) { message.value = "Добавьте в список хотя бы один предмет."; return }
    const objects: Furniture[] = []
    for (const [i, { category }] of categories.value.entries()) {
      const [width_m, depth_m, height_m] = sizes[category]
      const item: Furniture = { category, object_id: `scan_${i}`, name: names[category], x: 0, z: 0,
        yaw_deg: 0, width_m, height_m, depth_m, fixed: false }
      let placed = false
      for (let z = depth_m / 2 + 0.1; z < depth && !placed; z += 0.25) {
        for (let x = width_m / 2 + 0.1; x < width; x += 0.25) {
          const candidate = { ...item, x, z }
          if (fits(candidate, objects, width, depth)) { objects.push(candidate); placed = true; break }
        }
      }
      if (!placed) { message.value = "Часть мебели не помещается. Уточните размеры комнаты или список."; return }
    }
    void openEditor(objects, { title: "Новая комната", width, depth, height: 2.6, objects, demo: false })
  }
  return UIScreen(UIScrollable(UIColumn(
    SecondaryButton("Назад", "review-back", () => Router.pop(), "left").style({ alignSelf: "flex-start" }),
    label("Уточните комнату", 30),
    label("Проверьте список мебели. Размеры и начальное размещение предметов в сцене будут приблизительными.", 15, muted),
    UIRow(
      UIColumn(label("Ширина, м", 14), widthField).style({ width: "48%", gap: space.xs }),
      UIColumn(label("Длина, м", 14), depthField).style({ width: "48%", gap: space.xs }),
    ).style({ justifyContent: "space-between" }),
    label("Распознанная мебель", 20),
    ...(frame ? [UIColumn(UIImage(frame).onLoad(({ width, height }) => {
      if (width && height) { ratio.value = width / height; frameReady.value = true }
    }).style({ width: "100%", height: "100%", objectFit: "fill" }),
    UIColumn(() => frameReady.value ? categories.value.flatMap(({ bbox, category }) => bbox ?
      [UIColumn(label(names[category], 12, color.surface).style({ alignSelf: "flex-start", backgroundColor: color.accentPressed, px: 4 }))
        .style({ position: "absolute", top: `${bbox.y_min * 100}%`, left: `${bbox.x_min * 100}%`,
          width: `${(bbox.x_max - bbox.x_min) * 100}%`, height: `${(bbox.y_max - bbox.y_min) * 100}%`,
          borderWidth: 2, borderColor: color.accent, borderRadius: 4, pointerEvents: "none" })] : []) : [])
      .style({ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }),
    ).style({ width: "100%", aspectRatio: () => ratio.value, position: "relative", backgroundColor: color.sceneBackground,
      borderRadius: radius.card, overflow: "hidden" })] : []),
    EmptyState("Мебель не найдена", "Добавьте предметы в список вручную.", "scan")
      .style({ display: () => categories.value.length ? "none" : "flex" }),
    UIColumn(() => categories.value.map(({ category }, index) => card(UIRow(icon(category),
      label(names[category], 16).style({ flexGrow: 1 }),
      SecondaryButton("Убрать", `remove-detection-${index}`, () => { categories.value = categories.value.filter((_, i) => i !== index) }),
    ).style({ alignItems: "center", gap: space.xs })).style({ padding: space.xs }))).style({ gap: space.xs }),
    UIRow(...(Object.keys(names) as Category[]).map(category =>
      SecondaryButton(names[category], `add-${category}`, () => {
        if (categories.value.length < 12) categories.value = [...categories.value, { category, bbox: null }]
      }, "plus"))).style({ gap: space.xs, flexWrap: "wrap" }),
    ErrorState(() => message.value),
    PrimaryButton("Открыть 3D-сцену", "build-room", build, "brand"),
  ).style({ width: "100%", maxWidth: 610, alignSelf: "center", padding: space.lg, gap: space.sm })))
    .named("review").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
}
