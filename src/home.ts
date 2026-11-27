import { openEditor } from "./editor"
import { width, depth, original, loadVariant } from "./room"
import { button, green, label, line, muted, paper } from "./ui"
import { apiOrigin, setApiOrigin } from "./planner"
import { scanScreen } from "./scan"
import { savedSpaces } from "./spaces"

export function home() {
  const saved = signal(loadVariant() !== null)
  const spaces = signal(savedSpaces())
  const connecting = signal(false)
  const connection = signal("")
  const endpoint = UIInput().named("backend-url").style({
    minHeight: 46, width: "100%", px: 10, borderWidth: 1, borderColor: line,
    borderRadius: 8, placeholder: "https://api.example.ru", color: green,
  })
  endpoint.value = apiOrigin()
  const plan = UIColumn(original.map((item, i) =>
    UIColumn().style({ position: "absolute", top: `${(item.z - item.depth_m / 2) / depth * 100}%`,
      left: `${(item.x - item.width_m / 2) / width * 100}%`, width: `${item.width_m / width * 100}%`,
      height: `${item.depth_m / depth * 100}%`, borderRadius: 7,
      backgroundColor: ["#7D9D89", "#A88969", "#D3AA75", "#AE927D"][i] })
  )).style({ position: "relative", height: 179, borderRadius: 12, borderWidth: 3, borderColor: "#B4BEB1", backgroundColor: "#E6DDCD" })
  return UIScreen(UIScrollable(UIColumn(
    label("MoveLogic", 20, green).style({ marginTop: 15 }),
    UIColumn(label("Мои пространства", 32), label("Проверьте новую расстановку прежде, чем двигать мебель.", 16, muted)).style({ gap: 6 }),
    UIColumn(
      plan, label("Гостиная", 22), label("Демонстрационная комната · 22,7 м²", 14, muted),
      button("Открыть редактор", "open-editor", () => { void openEditor() }, true),
      UIColumn(() => saved.value ? [button("Продолжить свой вариант", "open-variant", () => {
        void openEditor(loadVariant() ?? undefined)
      })] : []),
    ).style({ padding: 18, gap: 13, borderRadius: 20, borderWidth: 1, borderColor: line, backgroundColor: "#FFFFFF" }),
    button("Добавить фото комнаты", "open-scan", () => { void Router.push(scanScreen()) }),
    UIColumn(() => spaces.value.map(space => UIColumn(
      label(space.room.title, 20), label(`${(space.room.width * space.room.depth).toFixed(1)} м²`, 14, muted),
      button("Открыть исходную расстановку", `base-${space.id}`, () => { void openEditor(space.room.objects, space.room, space.id) }),
      ...space.variants.map((variant, i) => button(i === 0 ? "Последний вариант" : `Вариант ${space.variants.length - i}`,
        `variant-${space.id}-${i}`, () => { void openEditor(variant, space.room, space.id) })),
    ).style({ borderRadius: 14, padding: 13, gap: 7, backgroundColor: "#FFFFFF" }))).style({ gap: 9 }),
    button("Адрес сервера планирования", "configure-api", () => { connecting.value = !connecting.value }),
    UIColumn(endpoint, button("Применить", "save-api", () => {
      connection.value = setApiOrigin(endpoint.value) ? "Адрес сохранён" : "Укажите HTTPS-адрес без пути"
    }), label(() => connection.value, 13, muted)).style({ gap: 8, display: () => connecting.value ? "flex" : "none" }),
  ).style({ width: "100%", maxWidth: 610, alignSelf: "center", gap: 22, px: 22, pt: "safe-top", pb: "safe-bottom" })))
    .named("spaces").style({ backgroundColor: paper }).onOpen(() => {
      saved.value = loadVariant() !== null
      spaces.value = savedSpaces()
    })
}
