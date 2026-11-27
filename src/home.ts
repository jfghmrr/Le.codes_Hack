/**
 * App shell: the first screen, the bottom tabs (Пространства / Галерея / Профиль) and the way between the welcome
 * screen and the app. Each tab keeps its own stack; Router.push opens over the bar (editor, camera, sign-in, publishing).
 */
import { refreshAccount, welcomeScreen } from "./auth"
import { assistantHome } from "./assistant-home"
import { galleryPage } from "./gallery"
import { profilePage } from "./profile"
import { spacesPage } from "./spaces"
import { BottomNavigation, color, icon, label, space, type IconName } from "./ui"

const onboardedKey = "movelogic.onboarded.v2"

type Tab = "spaces" | "assistant" | "gallery" | "profile"
const tabs: { key: Tab; title: string; glyph: IconName }[] = [
  { key: "spaces", title: "Пространства", glyph: "home" },
  { key: "assistant", title: "Ассистент", glyph: "ideas" },
  { key: "gallery", title: "Галерея", glyph: "gallery" },
  { key: "profile", title: "Профиль", glyph: "user" },
]

/** The welcome screen until the person chose how to enter (guest or account), then the tabs. */
export function startScreen() {
  void refreshAccount()
  return localStorage.getItem(onboardedKey) ? appShell() : welcomeScreen(enterApp)
}

/** From the welcome screen (or a sign-in pushed over it) to the tabs, with nothing left to go back to. */
function enterApp() {
  localStorage.setItem(onboardedKey, "1")
  Router.pop(0, { transition: "none" })
  void Router.replace(appShell(), { transition: "fade" })
}

/** After a sign-out or an account deletion. */
function leaveToWelcome() {
  localStorage.removeItem(onboardedKey)
  Router.pop(0, { transition: "none" })
  void Router.replace(welcomeScreen(enterApp), { transition: "fade" })
}

export function appShell() {
  const keys = tabs.map(tab => tab.key)
  const active = signal<Tab>("spaces")
  const pager = UIPager(spacesPage(), assistantHome(), galleryPage(), profilePage({ signedOut: leaveToWelcome })).style({ flexGrow: 1 })
  pager.onSelect(index => { active.value = keys[index] ?? "spaces" })
  const select = (key: string) => {
    const index = keys.indexOf(key as Tab)
    if (index < 0) return
    // A tap on the open tab returns it to its first screen.
    if (active.peek() === key) { if (pager.depth > 1) pager.popToRoot(); return }
    active.value = key as Tab
    pager.select(index)
  }
  const offline = UIRow(icon("alert", color.warning, 16),
    label("Нет связи с сервером. Показываем то, что уже загружено.", 13).style({ flex: 1, flexShrink: 1 }))
    .named("offline").style({ display: () => online.value ? "none" : "flex", gap: space.xs, alignItems: "center",
      px: space.md, py: space.xs, backgroundColor: color.warningSoft })
  return UIScreen(pager, offline, BottomNavigation(tabs, () => active.value, select))
    .named("home").style({ backgroundColor: color.background })
}
