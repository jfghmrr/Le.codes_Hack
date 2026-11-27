import { openEditor } from "./editor"
import { loadVariant, type Room } from "./room"
import { BottomNavigation, Brand, EmptyState, ErrorState, FilterChip, IconButton, PrimaryButton, SecondaryButton,
  TextField, card, color, icon, label, line, muted, radius, space } from "./ui"
import { apiOrigin, setApiOrigin } from "./planner"
import { scanScreen } from "./scan"
import { savedSpaces, type Space } from "./spaces"

const welcomeKey = "movelogic.welcome.v1"
const demoImage = () => asset("../assets/movelogic-room.jpg")
const heroImage = () => UIImage(demoImage()).style({ width: "100%", height: "100%", objectFit: "contain" })
const scan = () => { void Router.push(scanScreen()) }
const area = (room: Room) => (room.width * room.depth).toFixed(1).replace(".", ",")

export function welcome() {
  if (localStorage.getItem(welcomeKey)) return home()
  const start = () => {
    localStorage.setItem(welcomeKey, "1")
    void Router.replace(home(), { transition: "fade" })
  }
  return UIScreen(UIScrollable(UIColumn(
    Brand(),
    UIColumn(heroImage()).style({ width: "100%", height: 260, backgroundColor: color.sceneBackground,
      borderRadius: radius.card, overflow: "hidden" }),
    UIColumn(label("Ваше пространство.\nВаши правила", 34),
      label("Примерьте новую расстановку в 3D и узнайте, как переместить мебель.", 16, muted)).style({ gap: space.sm }),
    PrimaryButton("Продолжить", "welcome-continue", start, "right"),
    label("Пространства и варианты сохраняются на устройстве.", 13, muted),
  ).style({ width: "100%", maxWidth: 540, alignSelf: "center", gap: space.xl, padding: space.xl })))
    .named("welcome").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
}

function ProjectCard(project: Space) {
  const expanded = signal(false)
  const { room, id, variants } = project
  const updated = project.updated_at ? new Date(project.updated_at) : null
  const date = updated ? `${String(updated.getDate()).padStart(2, "0")}.${String(updated.getMonth() + 1).padStart(2, "0")}.${updated.getFullYear()}` : ""
  const preview = UIColumn(room.objects.map(item => UIColumn().style({
    position: "absolute", top: `${(item.z - item.depth_m / 2) / room.depth * 100}%`,
    left: `${(item.x - item.width_m / 2) / room.width * 100}%`, width: `${item.width_m / room.width * 100}%`,
    height: `${item.depth_m / room.depth * 100}%`, backgroundColor: "#A5AFBF",
    transform: `rotate(${-item.yaw_deg}deg)`, borderRadius: 3,
  }))).style({ position: "relative", width: 106, height: 84, borderWidth: 1, borderColor: "#68717F",
    backgroundColor: color.sceneBackground, borderRadius: radius.small })
  return card(
    UIRow(preview, UIColumn(label(room.title, 22), label(`1 комната · ${area(room)} м²`, 14, muted),
      ...(date ? [label(date, 12, muted)] : [])).style({ gap: space.xxs, flex: 1 }),
    ).style({ gap: space.sm, alignItems: "center" }),
    SecondaryButton("Последний вариант", `variant-${id}-0`, () => { void openEditor(variants[0] ?? room.objects, room, id) }, "right"),
    SecondaryButton("Расстановки", `project-menu-${id}`, () => { expanded.value = !expanded.value }),
    UIColumn([
      SecondaryButton("Открыть исходную расстановку", `base-${id}`, () => { void openEditor(room.objects, room, id) }),
      ...variants.slice(1).map((variant, i) => SecondaryButton(`Вариант ${variants.length - i - 1}`, `variant-${id}-${i + 1}`,
        () => { void openEditor(variant, room, id) })),
    ]).style({ gap: space.xs, display: () => expanded.value ? "flex" : "none" }),
  )
}

function InteriorCard(saved: () => boolean, showContinuation = false) {
  return card(
    UIColumn(heroImage()).style({ width: "100%", height: 210, borderRadius: radius.control,
      backgroundColor: color.sceneBackground, overflow: "hidden" }),
    label("Гостиная", 23), label("Демонстрационная комната · 22,7 м²", 14, muted),
    SecondaryButton("Открыть редактор", "open-editor", () => { void openEditor() }, "right"),
    ...(showContinuation ? [UIColumn(SecondaryButton("Продолжить свой вариант", "open-variant", () => {
      void openEditor(loadVariant() ?? undefined)
    })).style({ display: () => saved() ? "flex" : "none" })] : []),
  )
}

export function home() {
  const active = signal("spaces")
  const wide = signal(device.width >= 750)
  const resize = (width: number) => { wide.value = width >= 750 }
  const saved = signal(loadVariant() !== null)
  const spaces = signal(savedSpaces())
  const connecting = signal(false)
  const connection = signal("")
  const connectionError = signal("")
  const endpoint = TextField("backend-url", "https://api.example.ru")
  endpoint.value = apiOrigin()
  const search = TextField("gallery-search", "Поиск по названию")
  const query = signal("")
  const favoritesOnly = signal(false)
  const favorite = signal(localStorage.getItem("movelogic.gallery.demo-favorite") === "1")
  const matches = () => "гостиная демонстрационная комната современный интерьер".includes(query.value.trim().toLowerCase()) &&
    (!favoritesOnly.value || favorite.value)
  search.onChange(value => { query.value = value })
  const showSettings = () => { active.value = "profile"; connecting.value = true }
  const page = (key: string, ...contents: UINodeChild[]) =>
    UIColumn(contents).style({ display: () => active.value === key ? "flex" : "none", gap: space.lg })
  const library = page("spaces",
    UIRow(UIColumn(label("Мои пространства", 30),
      label("Спланируйте перестановку заранее.", 15, muted)).style({ gap: space.xxs, flex: 1 }),
    IconButton("Добавить пространство", "plus", "add-space", scan)).style({ alignItems: "center", gap: space.xs }),
    UIColumn(
      UIColumn(
        PrimaryButton("Сканировать пространство", "open-scan", scan, "scan"),
        label("Добавьте фото или снимите комнату камерой.", 13, muted),
        UIColumn(() => spaces.value.map(ProjectCard)).style({ gap: space.sm }),
      ).style({ gap: space.sm, width: () => wide.value ? "49%" : "100%" }),
      InteriorCard(() => saved.value, true).style({ width: () => wide.value ? "48%" : "100%" }),
    ).style({ gap: space.md, flexDirection: () => wide.value ? "row" : "column", alignItems: "flex-start" }),
  )
  const gallery = page("gallery", label("Галерея", 30),
    label("Демонстрационные интерьеры MoveLogic", 15, muted), search,
    UIRow(FilterChip("Все", "gallery-all", () => !favoritesOnly.value, () => { favoritesOnly.value = false }),
      FilterChip("Избранное", "gallery-favorites", () => favoritesOnly.value, () => { favoritesOnly.value = true })),
    UIColumn(InteriorCard(() => false),
      FilterChip("Сохранить в избранном", "favorite-demo", () => favorite.value, () => {
        favorite.value = !favorite.value
        localStorage.setItem("movelogic.gallery.demo-favorite", favorite.value ? "1" : "0")
      })).style({ display: () => matches() ? "flex" : "none", gap: space.xs, maxWidth: 510 }),
    EmptyState("Интерьеры не найдены", "Измените запрос или выберите «Все».")
      .style({ display: () => matches() ? "none" : "flex" }),
  )
  const profile = page("profile", label("Профиль", 30),
    card(UIRow(icon("user", color.accent, 24), label("Локальный профиль", 22)).style({ alignItems: "center", gap: space.sm }),
      label("Ваши проекты и избранное доступны на этом устройстве.", 15, muted)),
    card(label("Настройки подключения", 22),
      SecondaryButton("Адрес сервера планирования", "configure-api", () => { connecting.value = !connecting.value }, "settings"),
      UIColumn(endpoint, PrimaryButton("Применить", "save-api", () => {
        const accepted = setApiOrigin(endpoint.value)
        connection.value = accepted ? "Адрес сохранён" : ""
        connectionError.value = accepted ? "" : "Укажите HTTPS-адрес без пути"
      }), label(() => connection.value, 13, color.accentPressed), ErrorState(() => connectionError.value))
        .style({ gap: space.xs, display: () => connecting.value ? "flex" : "none" })),
  )
  // Адрес API остаётся доступен и в библиотеке через кнопку настроек.
  return UIScreen(UIColumn(
    UIColumn(UIRow(Brand(), IconButton("Настройки подключения", "settings", "open-settings", showSettings))
      .style({ width: "100%", maxWidth: 910, alignSelf: "center", justifyContent: "space-between", alignItems: "center",
        px: space.lg, py: space.xs })).style({ borderBottomWidth: 1, borderColor: line, backgroundColor: color.surface, pt: "safe-top" }),
    UIScrollable(UIColumn(library, gallery, profile).style({ width: "100%", maxWidth: 910, alignSelf: "center",
      padding: space.lg, pb: space.section })).style({ flex: 1 }),
    BottomNavigation([{ key: "spaces", title: "Пространства", glyph: "home" },
      { key: "gallery", title: "Галерея", glyph: "gallery" }, { key: "profile", title: "Профиль", glyph: "user" }],
    () => active.value, key => { active.value = key }),
  ).style({ flex: 1 })).named("spaces").style({ backgroundColor: color.background })
    .onOpen(() => { saved.value = loadVariant() !== null; spaces.value = savedSpaces(); resize(device.width); device.addEventListener("resize", resize) })
    .onClose(() => device.removeEventListener("resize", resize))
}
