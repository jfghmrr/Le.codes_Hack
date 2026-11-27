import { openEditor } from "./editor"
import { fits, type Furniture } from "./room"
import { button, green, label, line, muted, paper } from "./ui"
import type { Category } from "./recognition"

const names = { sofa: "Диван", chair: "Стул", bed: "Кровать", table: "Стол" }
const sizes = { sofa: [1.9, 0.85, 0.8], chair: [0.5, 0.5, 0.85], bed: [1.45, 1.95, 0.55], table: [1.05, 0.7, 0.75] }

export function reviewScreen(initial: Category[]) {
  const categories = signal(initial)
  const message = signal("")
  const dimension = (id: string, placeholder: string) => UIInput().named(id).style({
    minHeight: 48, width: "100%", px: 12, backgroundColor: "#FFFFFF",
    borderWidth: 1, borderColor: line, borderRadius: 8, placeholder, color: green,
  })
  const widthField = dimension("room-width", "Например, 5,4")
  const depthField = dimension("room-depth", "Например, 4,2")
  const build = () => {
    const width = Number(widthField.value.trim().replace(",", "."))
    const depth = Number(depthField.value.trim().replace(",", "."))
    if (![width, depth].every(n => Number.isFinite(n) && n >= 1.5 && n <= 16)) {
      message.value = "Укажите ширину и длину от 1,5 до 16 м."
      return
    }
    if (!categories.value.length) { message.value = "Добавьте в список хотя бы один предмет."; return }
    const objects: Furniture[] = []
    for (const [i, category] of categories.value.entries()) {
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
    button("Назад", "review-back", () => Router.pop()),
    label("Уточните комнату", 28),
    label("Проверьте мебель по одному ракурсу. Размеры и начальное размещение предметов в сцене будут приблизительными.", 15, muted),
    label("Ширина, м", 15), widthField, label("Длина, м", 15), depthField,
    UIColumn(() => categories.value.map((category, index) => UIRow(
      label(names[category], 16).style({ flexGrow: 1 }),
      button("Убрать", `remove-detection-${index}`, () => { categories.value = categories.value.filter((_, i) => i !== index) }),
    ).style({ alignItems: "center", gap: 8 }))).style({ gap: 6 }),
    UIRow(...(Object.keys(names) as Category[]).map(category =>
      button(`+ ${names[category]}`, `add-${category}`, () => {
        if (categories.value.length < 12) categories.value = [...categories.value, category]
      }))).style({ gap: 6, flexWrap: "wrap" }),
    button("Открыть 3D-сцену", "build-room", build, true),
    label(() => message.value, 14, muted),
  ).style({ width: "100%", maxWidth: 610, alignSelf: "center", padding: 20, gap: 11 })))
    .named("review").style({ backgroundColor: paper, pt: "safe-top", pb: "safe-bottom" })
}
