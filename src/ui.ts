/**
 * MoveLogic Studio V6.4 design system.
 * Tokens, the app theme, base controls, states, cards, dialogs, plan previews and Russian formatting helpers.
 * Every screen of the app builds on these; keep the exported names stable.
 */
import type { GeometryStatus } from "./scene/types"
import type { PlanPreview as PlanPreviewData, PublicationSummary, RoomType, SpaceSummary } from "./server/types"
import { studioPlanSvg } from "./studio-plan"

export const color = {
  background: "#F5F4F1", surface: "#FFFFFF", surfaceSecondary: "#F0EFEC",
  textPrimary: "#252526", textSecondary: "#686664", textMuted: "#686664",
  primary: "#252526", primaryPressed: "#151517",
  accent: "#70583F", accentPressed: "#70583F", accentSoft: "#EDE8E0",
  border: "#DEDCD7", borderSubtle: "#E8E6E1", disabled: "#8A8885",
  error: "#9F3934", errorText: "#9F3934", errorSoft: "#F4E4DF",
  warning: "#70583F", warningText: "#70583F", warningSoft: "#EDE8E0",
  sceneBackground: "#EDE8E0", sand: "#DFD5C6", floor: "#D3C2AD", cameraBackground: "#28282B",
} as const
export const space = { xxs: 4, xs: 8, sm: 12, md: 16, lg: 20, xl: 24, section: 32, hero: 40 } as const
export const radius = { small: 8, control: 12, card: 16, sheet: 20 } as const
export const motion = { tap: 160, panel: 200 } as const
export const ink = color.textPrimary, muted = color.textSecondary, paper = color.background, line = color.border

/** The V6.4 interface uses the Cyrillic and Latin faces of Inter. */
export const fontFamily = font("inter", { weights: [400, 500, 600, 700] })

/** App-wide roles: default text, the font and the platform's light look. Call once before the first screen. */
export function applyTheme() {
  theme({ bg: color.background, surface: color.surface, border: color.border, text: color.textPrimary,
    textMuted: color.textSecondary, accent: color.accent, fontFamily, colorScheme: "light" })
}

const viewportWidth = signal(device.width)
device.addEventListener("resize", width => { viewportWidth.value = width })
/** Tablet layout from 768 logical px; phones are 360–430. */
export const isWide = () => viewportWidth.value >= 768

const icons = {
  brand: assetIcon("lucide:box"), scan: assetIcon("lucide:scan-line"), home: assetIcon("lucide:house"),
  gallery: assetIcon("lucide:layout-grid"), user: assetIcon("lucide:user-round"), camera: asset("../assets/v64/camera.svg"),
  photos: asset("../assets/v64/photos.svg"), left: asset("../assets/v64/back.svg"), right: asset("../assets/v64/next.svg"),
  more: asset("../assets/v64/more.svg"), lightbulb: asset("../assets/v64/lightbulb.svg"),
  spaceAdd: asset("../assets/v64/space-add.svg"), galleryFilters: asset("../assets/v64/gallery-filters.svg"),
  gallerySearch: asset("../assets/v64/gallery-search.svg"), profileMenu: asset("../assets/v64/profile-menu.svg"),
  assistantSpark: asset("../assets/v64/assistant-spark.svg"), assistantSend: asset("../assets/v64/assistant-send.svg"),
  tabHome: asset("../assets/v64/tab-home.svg"), tabGallery: asset("../assets/v64/tab-gallery.svg"), tabProfile: asset("../assets/v64/tab-profile.svg"),
  chevronDown: asset("../assets/v64/chevron-down.svg"), chevronUp: asset("../assets/v64/chevron-up.svg"),
  up: assetIcon("lucide:arrow-up"), down: assetIcon("lucide:arrow-down"), plus: assetIcon("lucide:plus"),
  x: assetIcon("lucide:x"), minus: assetIcon("lucide:minus"), check: assetIcon("lucide:check"), rotate: assetIcon("lucide:rotate-cw"),
  undo: assetIcon("lucide:undo-2"), redo: assetIcon("lucide:redo-2"), route: assetIcon("lucide:route"),
  play: assetIcon("lucide:play"), pause: assetIcon("lucide:pause"), search: assetIcon("lucide:search"),
  settings: assetIcon("lucide:settings-2"), sofa: assetIcon("lucide:sofa"), bed: assetIcon("lucide:bed-double"),
  table: assetIcon("lucide:table-2"), chair: assetIcon("lucide:armchair"), wardrobe: assetIcon("lucide:panels-top-left"),
  alert: assetIcon("lucide:circle-alert"), loader: assetIcon("lucide:loader-circle"),
  ruler: asset("../assets/v64/ruler.svg"), lock: asset("../assets/v64/lock.svg"), trash: assetIcon("lucide:trash-2"),
  replace: assetIcon("lucide:repeat-2"), save: assetIcon("lucide:bookmark"),
  orbit: assetIcon("lucide:orbit"), zoom: assetIcon("lucide:zoom-in"),
  mail: assetIcon("lucide:mail"), key: assetIcon("lucide:key-round"), logout: assetIcon("lucide:log-out"),
  heart: assetIcon("lucide:heart"), heartFilled: asset("../assets/v64/heart-filled.svg"),
  saveFilled: asset("../assets/v64/bookmark-filled.svg"), comment: assetIcon("lucide:message-circle"), flag: assetIcon("lucide:flag"),
  edit: assetIcon("lucide:pencil"), chevronRight: assetIcon("lucide:chevron-right"), cube: assetIcon("lucide:rotate-3d"),
  shield: asset("../assets/v64/shield-halved.svg"), info: assetIcon("lucide:info"), code: assetIcon("lucide:code-xml"),
  layers: assetIcon("lucide:layers"), globe: assetIcon("lucide:globe"), refresh: assetIcon("lucide:refresh-cw"),
  send: assetIcon("lucide:send"), warning: assetIcon("lucide:triangle-alert"), userOff: assetIcon("lucide:user-round-x"),
  ideas: assetIcon("lucide:wand-sparkles"), clock: assetIcon("lucide:clock"),
  eye: assetIcon("lucide:eye"), eyeOff: assetIcon("lucide:eye-off"),
} as const
export type IconName = keyof typeof icons
export const icon = (name: IconName, tint: string | (() => string) = ink, size = 18) =>
  UIImage(icons[name]).style({ width: size, height: size, objectFit: "contain", tintColor: tint, flexShrink: 0 })

// ---- Text ---------------------------------------------------------------------------------------------------

export const label = (value: string | (() => string), size = 15, tint: string | (() => string) = ink) =>
  UIText(value).style({ color: tint, fontSize: size, lineHeight: Math.round(size * 1.38),
    fontWeight: size >= 28 ? "700" : size >= 18 ? "600" : "400" })

/** Screen title: 30 px on tablets, 28 px on phones. */
export const heading = (value: string | (() => string)) =>
  label(value, 28).style({ fontSize: () => isWide() ? 30 : 28, lineHeight: () => isWide() ? 38 : 35, letterSpacing: -0.3 })
export const caption = (value: string | (() => string), tint: string | (() => string) = muted) => label(value, 13, tint)

// ---- Buttons ------------------------------------------------------------------------------------------------

type Tone = "primary" | "secondary" | "danger" | "ghost"
type Title = string | (() => string)

function makeButton(title: Title, id: string, action: () => void, tone: Tone, glyph?: IconName, disabled?: () => boolean) {
  const off = () => !!disabled?.()
  const primary = tone === "primary"
  const fg = () => off() ? (primary ? color.surface : color.disabled)
    : tone === "primary" ? color.surface : tone === "danger" ? color.error : tone === "ghost" ? color.accentPressed : ink
  return UIButton(UIRow(
    primary && glyph ? UIColumn().style({ width: 20, flexShrink: 0 }) : null,
    !primary && glyph ? icon(glyph, fg, 20) : null,
    label(title, 14, fg).style({ fontWeight: "600", lineHeight: 20, flex: primary ? 1 : undefined, flexShrink: 1, minWidth: 0, textAlign: "center" }),
    primary && glyph ? icon(glyph, fg, 20) : null,
  ).style({ width: primary ? "100%" : undefined, maxWidth: "100%", minWidth: 0, justifyContent: "center", alignItems: "center", gap: space.xs, pointerEvents: "none" }))
    .named(id).onClick(() => { if (!off()) action() })
    .style({ minHeight: tone === "ghost" ? 44 : 52, px: space.md, py: space.xs, borderRadius: radius.control, alignItems: "center", justifyContent: "center",
      borderWidth: tone === "ghost" ? 0 : 1,
      borderColor: () => primary ? (off() ? color.disabled : color.primary) : tone === "danger" ? color.error : line,
      backgroundColor: () => primary ? (off() ? color.disabled : color.primary) : tone === "ghost" ? "transparent" : color.surface,
      $pressed: { backgroundColor: primary ? color.primaryPressed : tone === "danger" ? color.errorSoft : color.surfaceSecondary,
        duration: motion.tap },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
}

export const button = (title: Title, id: string, action: () => void, primary = false, glyph?: IconName) =>
  makeButton(title, id, action, primary ? "primary" : "secondary", glyph)
export const PrimaryButton = (title: Title, id: string, action: () => void, glyph?: IconName, disabled?: () => boolean) =>
  makeButton(title, id, action, "primary", glyph, disabled)
export const SecondaryButton = (title: Title, id: string, action: () => void, glyph?: IconName, disabled?: () => boolean) =>
  makeButton(title, id, action, "secondary", glyph, disabled)
export const DangerButton = (title: Title, id: string, action: () => void, glyph?: IconName, disabled?: () => boolean) =>
  makeButton(title, id, action, "danger", glyph, disabled)
/** Borderless accent action for tertiary choices ("Попробовать без входа", "Изменить почту"). */
export const TextButton = (title: Title, id: string, action: () => void, glyph?: IconName, disabled?: () => boolean) =>
  makeButton(title, id, action, "ghost", glyph, disabled)

export function IconButton(title: string, glyph: IconName, id: string, action: () => void, tint: string | (() => string) = ink) {
  return UIButton(UIRow(icon(glyph, tint, 22)).style({ pointerEvents: "none" })).named(id)
    .onClick(action).style({ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center",
      borderWidth: 1, borderRadius: radius.control, borderColor: line, backgroundColor: color.surface,
      $hovered: { backgroundColor: color.surfaceSecondary }, $pressed: { backgroundColor: color.accentSoft },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
    .onLongPress(() => toast(title))
}

// ---- Fields -------------------------------------------------------------------------------------------------

type FieldOptions = { type?: "text" | "password" | "email" | "number" | "search" | "url"; maxLength?: number; value?: string }

export function TextField(id: string, placeholder: string, options: FieldOptions = {}) {
  const field = UIInput().named(id).style({ minHeight: 48, width: "100%", px: space.sm,
    borderWidth: 1, borderColor: line, borderRadius: radius.control, fontSize: 16,
    placeholder, placeholderColor: muted, color: ink, backgroundColor: color.surface,
    type: options.type, maxLength: options.maxLength,
    autocapitalize: options.type && options.type !== "text" ? "none" : undefined,
    autocorrect: options.type && options.type !== "text" ? false : undefined,
    $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
  if (options.value) field.value = options.value
  return field
}

export function TextArea(id: string, placeholder: string, maxLength: number, value = "") {
  const area = UITextArea().named(id).style({ minHeight: 96, maxHeight: 200, width: "100%", padding: space.sm,
    borderWidth: 1, borderColor: line, borderRadius: radius.control, fontSize: 16, placeholder, placeholderColor: muted,
    color: ink, backgroundColor: color.surface, maxLength, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
  if (value) area.value = value
  return area
}

export function PasswordControl(field: ReturnType<typeof TextField>, id: string) {
  const visible = signal(false)
  field.style({ pr: 52, type: () => visible.value ? "text" : "password", autocapitalize: "none", autocorrect: false })
  const toggle = UIButton(UIRow(
    icon("eye", muted).style({ display: () => visible.value ? "none" : "flex" }),
    icon("eyeOff", muted).style({ display: () => visible.value ? "flex" : "none" }),
  ).style({ pointerEvents: "none" })).named(id).onClick(() => { visible.value = !visible.peek() })
    .onLongPress(() => toast(visible.peek() ? "Скрыть пароль" : "Показать пароль"))
    .style({ position: "absolute", top: 2, right: 2, width: 44, height: 44, alignItems: "center", justifyContent: "center",
      borderRadius: radius.small, $pressed: { backgroundColor: color.accentSoft }, $focused: { borderWidth: 1, borderColor: color.accent } })
  return UIColumn(field, toggle).style({ position: "relative" })
}

/** A caption above a control, with an optional hint below it. */
export const Field = (title: string, control: UINodeChild, hint?: string) =>
  UIColumn(label(title, 14, ink).style({ fontWeight: "600" }), control, hint ? caption(hint) : null).style({ gap: 6 })

// ---- Containers ---------------------------------------------------------------------------------------------

export const card = (...children: UINodeChild[]) => UIColumn(children).style({
  padding: space.md, gap: space.sm, backgroundColor: color.surface, borderColor: line,
  borderWidth: 1, borderRadius: radius.card,
})

export const BottomSheet = (...children: UINodeChild[]) => card(...children).style({ borderRadius: radius.sheet })

export const SectionHeader = (title: string, trailing?: UINodeChild) =>
  UIRow(label(title, 20).style({ flex: 1, flexShrink: 1 }), trailing ? UIRow(trailing).style({ alignItems: "center", flexShrink: 0 }) : null)
    .style({ alignItems: "center", gap: space.xs, minHeight: 44 })

export const Divider = () => UIColumn().style({ height: 1, width: "100%", backgroundColor: line })

type NoticeTone = "neutral" | "accent" | "warning"
/** A short explanation on a tinted panel: privacy, estimates, what a guest can do. */
export function Notice(text: string | (() => string), glyph: IconName = "info", tone: NoticeTone = "neutral") {
  const fg = tone === "warning" ? color.warning : tone === "accent" ? color.accentPressed : muted
  return UIRow(icon(glyph, fg, 18), label(text, 14, tone === "neutral" ? muted : ink).style({ flex: 1, flexShrink: 1 }))
    .style({ gap: space.xs, alignItems: "flex-start", padding: space.sm, borderRadius: radius.control,
      backgroundColor: tone === "warning" ? color.warningSoft : tone === "accent" ? color.accentSoft : color.surfaceSecondary })
}

// ---- Chips and segments -------------------------------------------------------------------------------------

export function FilterChip(title: string, id: string, selected: () => boolean, onClick: () => void) {
  return UIButton(label(title, 13, () => selected() ? color.surface : ink).style({ fontWeight: "600" }))
    .named(id).style({ minHeight: 44, px: space.sm, borderRadius: 24, borderWidth: 1,
      borderColor: () => selected() ? color.primary : line, alignItems: "center", justifyContent: "center", flexShrink: 0,
      backgroundColor: () => selected() ? color.primary : color.surface,
      $pressed: { opacity: 0.78 },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } }).onClick(onClick)
}

/** A horizontally scrolling row of chips. */
export const ChipRow = (chips: UINodeChild[]) =>
  UIScrollable(UIRow(chips).style({ gap: space.xs, pr: space.md }))
    .style({ scrollDirection: "horizontal", showScrollbar: false, width: "100%", flexShrink: 0 })

export const SegmentedControl = (children: UINodeChild[]) =>
  UIRow(children).style({ gap: 4, flexWrap: "wrap", padding: 4, borderRadius: radius.card, backgroundColor: color.surfaceSecondary })

/** One option of a SegmentedControl; 44 px tall with the control's padding. */
export const Segment = (title: string, id: string, selected: () => boolean, onClick: () => void) =>
  UIButton(label(title, 14, () => selected() ? ink : muted).style({ fontWeight: "600" })).named(id).onClick(onClick)
    .style({ flex: 1, minHeight: 44, px: space.sm, borderRadius: radius.control, justifyContent: "center",
      backgroundColor: () => selected() ? color.surface : "transparent", $pressed: { backgroundColor: color.surface } })

// ---- States -------------------------------------------------------------------------------------------------

export const EmptyState = (title: string, detail: string, glyph: IconName = "gallery", ...actions: UINodeChild[]) =>
  card(UIColumn(icon(glyph, color.accent, 26)).style({ width: 52, height: 52, borderRadius: radius.control,
    backgroundColor: color.accentSoft, alignItems: "center", justifyContent: "center" }),
  label(title, 20), label(detail, 15, muted), ...actions).style({ padding: space.xl, gap: space.sm })

export const ErrorState = (message: () => string) =>
  UIRow(icon("alert", color.error), label(message, 14, ink).style({ flex: 1, flexShrink: 1 }))
    .style({ display: () => message() ? "flex" : "none", gap: space.xs, alignItems: "flex-start",
      backgroundColor: color.errorSoft, borderWidth: 1, borderColor: color.error, padding: space.sm, borderRadius: radius.control })

/** A failed load with its reason and a retry. */
export const LoadFailed = (message: string, id: string, retry: () => void) =>
  card(UIRow(icon("alert", color.error, 20), label(message, 15, ink).style({ flex: 1, flexShrink: 1 }))
    .style({ gap: space.xs, alignItems: "flex-start" }),
  SecondaryButton("Повторить", id, retry, "refresh")).named(`${id}-state`)

export const InlineLoading = (text: string) =>
  UIRow(icon("loader", color.accent, 20), label(text, 15, muted)).style({ gap: space.xs, alignItems: "center", py: space.md })

export type Paged<T> = { items: T[]; next: string | null }

/**
 * A server list with cursor pages. `reload(true)` refreshes in place and keeps the shown items on failure;
 * answers to an older reload are dropped.
 */
export function pagedList<T>(load: (after: string | null) => Promise<Paged<T>>) {
  const status = signal<"idle" | "loading" | "ready" | "failed">("idle")
  const items = signal<T[]>([])
  const next = signal<string | null>(null)
  const error = signal("")
  const moreError = signal("")
  const loadingMore = signal(false)
  let generation = 0
  const reload = async (quiet = false) => {
    const id = ++generation
    const keep = quiet && status.peek() === "ready"
    if (!keep) status.value = "loading"
    error.value = ""
    moreError.value = ""
    loadingMore.value = false
    try {
      const page = await load(null)
      if (id !== generation) return
      items.value = page.items
      next.value = page.next
      status.value = "ready"
    } catch (failure) {
      if (id !== generation) return
      error.value = describeError(failure)
      if (!keep) status.value = "failed"
    }
  }
  const more = async () => {
    const after = next.peek()
    if (!after || loadingMore.peek()) return
    const id = generation
    loadingMore.value = true
    moreError.value = ""
    try {
      const page = await load(after)
      if (id !== generation) return
      items.value = [...items.peek(), ...page.items]
      next.value = page.next
    } catch (failure) {
      if (id === generation) moreError.value = describeError(failure)
    } finally {
      if (id === generation) loadingMore.value = false
    }
  }
  return { status, items, next, error, moreError, loadingMore, reload, more }
}

/** "Показать ещё" under a paged list, with its own error line. */
export const MoreButton = (list: { next: { value: string | null }; loadingMore: { value: boolean }; moreError: { value: string };
  more: () => Promise<void> }, id: string) =>
  UIColumn(
    SecondaryButton(() => list.loadingMore.value ? "Загружаем…" : "Показать ещё", id, () => { void list.more() }, "down",
      () => list.loadingMore.value),
    ErrorState(() => list.moreError.value),
  ).style({ gap: space.xs, display: () => list.next.value ? "flex" : "none" })

export function LoadingState(current: () => string, cancel: UINodeChild) {
  const spinner = UIRow(icon("loader", color.accent, 24)).style({ width: 24, height: 24 })
  const frame = BottomSheet(UIRow(spinner, label(current, 16, ink).style({ flex: 1 }))
    .style({ alignItems: "center", gap: space.sm }), cancel)
  return { frame, animate: () => spinner.animateTo({ transform: ["rotate(0deg)", "rotate(360deg)"],
    duration: 950, easing: "linear", loop: true }) }
}

// ---- Badges and identity ------------------------------------------------------------------------------------

type BadgeTone = "neutral" | "accent" | "warning" | "error"
export function Badge(text: string, tone: BadgeTone = "neutral", glyph?: IconName) {
  const fg = tone === "accent" ? color.accentPressed : tone === "warning" ? color.warning : tone === "error" ? color.error : muted
  const bg = tone === "accent" ? color.accentSoft : tone === "warning" ? color.warningSoft : tone === "error" ? color.errorSoft
    : color.surfaceSecondary
  return UIRow(glyph ? icon(glyph, fg, 14) : null, label(text, 12, fg).style({ fontWeight: "600" }))
    .style({ gap: 4, alignItems: "center", alignSelf: "flex-start", px: space.xs, py: 4, borderRadius: radius.control, backgroundColor: bg })
}

const statusText: Record<GeometryStatus, [string, BadgeTone]> = {
  unknown: ["Нет данных", "neutral"],
  prior: ["Типовой размер", "warning"],
  estimated: ["Оценка по фото", "warning"],
  partial: ["Видно частично", "warning"],
  measured: ["Измерено датчиком", "accent"],
  user_confirmed: ["Подтверждено вами", "accent"],
}
/** Geometry status of a room or an object. Drafts (prior, estimated, partial) are never shown as measurements. */
export function StatusBadge(status: GeometryStatus) {
  const [text, tone] = statusText[status] ?? statusText.unknown
  return Badge(text, tone, tone === "warning" ? "warning" : tone === "accent" ? "check" : "info")
}

export function Avatar(name: string, size = 40, image?: string | File | null) {
  const initial = (name.trim()[0] ?? "?").toUpperCase()
  const failed = signal(false)
  const photo = image ? UIImage(image).cache("force-cache").named("avatar-image")
    .onError(() => { failed.value = true })
    .style({ position: "absolute", top: 0, left: 0, width: size, height: size, objectFit: "cover",
      display: () => failed.value ? "none" : "flex" }) : null
  return UIColumn(label(initial, Math.round(size * 0.42), color.accentPressed).style({ fontWeight: "700" }), photo)
    .style({ position: "relative", width: size, height: size, borderRadius: size / 2, overflow: "hidden",
      backgroundColor: color.accentSoft, alignItems: "center", justifyContent: "center", flexShrink: 0 })
}

export const Brand = () => label("MoveLogic", 30).style({ fontWeight: "700", letterSpacing: -0.8 })

export function StudioRoom(height: number) {
  return UIImage(asset("../assets/studio-room.svg")).style({ width: "100%", height, flexShrink: 0,
    borderRadius: radius.card, backgroundColor: color.sceneBackground, objectFit: "contain" })
}

export function ActionRow(title: string, detail: string, glyph: IconName, id: string, action: () => void, compact = false) {
  return UIButton(UIRow(
    UIColumn(icon(glyph, color.accent, 18)).style({ width: compact ? 24 : 40, height: compact ? 24 : 40, borderRadius: 10,
      backgroundColor: compact ? "transparent" : color.accentSoft, alignItems: "center", justifyContent: "center", flexShrink: 0 }),
    UIColumn(label(title, 14).style({ fontWeight: "600" }), detail ? label(detail, 12, muted) : null).style({ flex: 1, flexShrink: 1 }),
    compact ? null : icon("right", muted, 18),
  ).style({ width: "100%", alignItems: "center", gap: space.sm, pointerEvents: "none" }))
    .named(id).onClick(action).style({ width: "100%", minHeight: compact ? 44 : 66, py: space.xs, borderBottomWidth: compact ? 0 : 1, borderColor: line,
      alignItems: "stretch", $pressed: { backgroundColor: color.surfaceSecondary }, $focused: { borderColor: color.accent } })
}

// ---- Plan preview -------------------------------------------------------------------------------------------

const num = (value: number) => (Math.round(value * 1000) / 1000).toString()

/** Top view as SVG: +X to the right, +Z down the screen, yaw as in contracts/README.md. Null when there is nothing to draw. */
export function planSvg(plan: PlanPreviewData): string | null {
  const points = plan.polygon.filter(point => Number.isFinite(point.x) && Number.isFinite(point.z))
  const items = plan.items.filter(item => [item.x, item.z, item.width_m, item.depth_m, item.yaw_deg].every(Number.isFinite) &&
    item.width_m > 0 && item.depth_m > 0)
  const xs: number[] = [], zs: number[] = []
  for (const point of points) { xs.push(point.x); zs.push(point.z) }
  for (const item of items) {
    const reach = Math.hypot(item.width_m, item.depth_m) / 2
    xs.push(item.x - reach, item.x + reach); zs.push(item.z - reach, item.z + reach)
  }
  if (!xs.length) return null
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
  const size = Math.max(maxX - minX, maxZ - minZ, 0.5)
  const pad = size * 0.06
  const floor = points.length >= 3
    ? `<path d="M${points.map(point => `${num(point.x)} ${num(point.z)}`).join("L")}Z" fill="#FFFFFF" stroke="${color.textPrimary}" stroke-width="${num(size * 0.014)}" stroke-linejoin="round"/>`
    : ""
  const furniture = items.map(item => `<g transform="translate(${num(item.x)} ${num(item.z)}) rotate(${num(-item.yaw_deg)})"><rect x="${num(-item.width_m / 2)}" y="${num(-item.depth_m / 2)}" width="${num(item.width_m)}" height="${num(item.depth_m)}" rx="${num(Math.min(item.width_m, item.depth_m) * 0.12)}" fill="${color.accentSoft}" stroke="${color.accent}" stroke-width="${num(size * 0.008)}"/></g>`).join("")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(maxX - minX + pad * 2)} ${num(maxZ - minZ + pad * 2)}"><g transform="translate(${num(pad - minX)} ${num(pad - minZ)})">${floor}${furniture}</g></svg>`
}

/** The PlanPreview DTO as a picture; a neutral placeholder when the plan is empty. */
export function PlanPreview(plan: PlanPreviewData | null, size: { width?: number | `${number}%`; height: number } = { height: 160 }) {
  const svg = plan ? planSvg(plan) : null
  return UIColumn(svg
    ? UIImage(SvgSource(svg)).style({ width: "100%", height: "100%", objectFit: "contain" })
    : icon("layers", color.disabled, 28),
  ).style({ width: size.width ?? "100%", height: size.height, padding: space.xs, borderRadius: radius.control,
    backgroundColor: color.sceneBackground, alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden" })
}

export function InteriorPreview(plan: PlanPreviewData | null, height: number) {
  const svg = plan ? studioPlanSvg(plan) : null
  return svg ? UIImage(SvgSource(svg)).style({ width: "100%", height, objectFit: "contain", borderRadius: radius.control,
    backgroundColor: color.sceneBackground, flexShrink: 0 }) : PlanPreview(plan, { height })
}

// ---- Cards --------------------------------------------------------------------------------------------------

const cardButtonStyle = {
  padding: space.sm, borderRadius: radius.card, borderWidth: 1, borderColor: line, backgroundColor: color.surface,
  alignItems: "stretch" as const, $pressed: { backgroundColor: color.surfaceSecondary, duration: motion.tap },
  $focused: { borderColor: color.accentPressed, borderWidth: 2 },
}

/** A private space in the library: plan, title, area, objects, variants, last change. */
export function ProjectCard(summary: SpaceSummary, open: () => void) {
  const history = [count(summary.rooms, ["комната", "комнаты", "комнат"]),
    `изменено ${formatDate(summary.updated_at)}`].join(" · ")
  return UIButton(UIColumn(
    UIColumn(InteriorPreview(summary.preview, 233),
      summary.area_m2 !== null ? UIColumn(label(formatArea(summary.area_m2), 12).style({ fontWeight: "600" }))
        .style({ position: "absolute", left: 14, top: 14, minWidth: 80, height: 27, borderRadius: 13,
          backgroundColor: color.surface, alignItems: "center", justifyContent: "center" }) : null,
    ).style({ width: "100%", position: "relative", borderRadius: 14, overflow: "hidden" }),
    UIRow(UIColumn(label(summary.title, 24).style({ lineClamp: 2, fontWeight: "700" }), label(history, 12, muted))
      .style({ flex: 1, flexShrink: 1, gap: 2 }), UIColumn(icon("right", color.surface, 20))
      .style({ width: 44, height: 44, borderRadius: radius.control, backgroundColor: color.primary, alignItems: "center",
        justifyContent: "center", flexShrink: 0 })).style({ width: "100%", gap: space.sm, alignItems: "center" }),
  ).style({ gap: space.sm, pointerEvents: "none", width: "100%" }))
    .named(`space-${summary.space_id}`).onClick(open).style(cardButtonStyle)
}

/** A public layout in the gallery: cover or plan, room type, title, author, area, rooms, likes. */
export function InteriorCard(publication: PublicationSummary, open: () => void, featured = false) {
  const coverFailed = signal(false)
  const coverHeight = featured ? 238 : 168
  const cover = publication.cover_url
    ? UIColumn(
      UIImage(publication.cover_url).onError(() => { coverFailed.value = true })
        .style({ width: "100%", height: coverHeight, objectFit: "cover", borderRadius: radius.control,
          display: () => coverFailed.value ? "none" : "flex" }),
      UIColumn(InteriorPreview(publication.preview, coverHeight)).style({ display: () => coverFailed.value ? "flex" : "none" }))
    : InteriorPreview(publication.preview, coverHeight)
  const meta = [formatArea(publication.area_m2), count(publication.rooms, ["комната", "комнаты", "комнат"])].join(" · ")
  return UIButton(UIColumn(
    cover,
    UIColumn(
      UIRow(Badge(roomTypeTitle[publication.room_type] ?? roomTypeTitle.other),
        UIRow(icon("heart", publication.liked ? color.accent : muted, 16), caption(String(publication.likes)))
          .style({ gap: 4, alignItems: "center" })).style({ justifyContent: "space-between", alignItems: "center" }),
      label(publication.title, featured ? 22 : 16).style({ lineClamp: 2, fontWeight: "700" }),
      UIRow(Avatar(publication.author.nickname, 24), caption(publication.author.nickname).style({ flexShrink: 1, lineClamp: 1 }))
        .style({ gap: space.xs, alignItems: "center" }),
      caption(meta),
    ).style({ gap: space.xs, px: 4 }),
  ).style({ gap: space.sm, pointerEvents: "none", width: "100%" }))
    .named(`publication-${publication.publication_id}`).onClick(open).style(cardButtonStyle)
}

/** Cards in one column on phones and two on tablets. */
export const CardGrid = (cards: UINodeChild[], compact = false) =>
  UIRow(cards.map(cardNode => UIColumn(cardNode).style({ width: () => compact || isWide() ? "calc(50% - 6px)" : "100%" })))
    .style({ flexWrap: "wrap", gap: space.sm, width: "100%" })

// ---- Dialogs ------------------------------------------------------------------------------------------------

/** A centred dialog over a scrim. Show it with `.show()`; it needs no parent screen. */
export function Dialog(id: string, title: string, ...content: UINodeChild[]) {
  const panel = UIColumn(label(title, 20), ...content).style({ backgroundColor: color.surface, borderRadius: radius.sheet,
    padding: space.xl, gap: space.md, width: "100%", maxWidth: 460, alignSelf: "center" })
  const dialog = UIModal(panel).named(`${id}-dialog`).style({ left: space.md, right: space.md })
    .transition({ opacity: 0, transform: "translateY(12px)", duration: motion.panel })
  dialog.onClose(() => { setTimeout(() => dialog.destroy(), motion.panel + 100) })
  return dialog
}

export type ConfirmOptions = { id: string; title: string; message: string; confirm: string; cancel?: string; destructive?: boolean }
/** Resolves true on the confirm button, false on cancel or dismissal. Buttons are named `<id>-confirm` and `<id>-cancel`. */
export function confirmSheet(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    let answered = false
    const answer = (value: boolean) => {
      if (answered) return
      answered = true
      dialog.hide()
      resolve(value)
    }
    const dialog = Dialog(options.id, options.title, label(options.message, 15, muted),
      UIColumn((options.destructive ? DangerButton : PrimaryButton)(options.confirm, `${options.id}-confirm`, () => answer(true)),
        SecondaryButton(options.cancel ?? "Отмена", `${options.id}-cancel`, () => answer(false))).style({ gap: space.xs }))
      .onDismiss(() => answer(false))
    dialog.show()
  })
}

// ---- Screens and navigation ---------------------------------------------------------------------------------

/** Back from a pushed screen: inside a tab it pops the tab's stack, over the tabs it pops the router. */
export function goBack() {
  const pager = UIPager.current
  if (pager && pager.depth > 1) pager.pop()
  else Router.pop()
}

export const HeaderIconButton = (title: string, glyph: IconName, id: string, action: () => void) =>
  UIButton(icon(glyph, ink, 18)).named(id).onClick(action)
    .style({ width: 44, height: 44, flexShrink: 0, alignItems: "center", justifyContent: "center", $pressed: { opacity: 0.6 } })
    .onLongPress(() => toast(title))

export const TabHeader = (title: string, glyph: IconName, id: string, action: () => void) =>
  UIColumn(UIRow(
    UIRow(heading(title).style({ flexShrink: 1 }))
      .style({ px: 18, py: 6, borderRadius: 999, backgroundColor: color.accentSoft, flexShrink: 1, minWidth: 0, alignItems: "center" }),
    UISpacer(),
    UIButton(icon(glyph, ink, 36)).named(id).onClick(action)
      .style({ width: 44, height: 48, alignItems: "center", justifyContent: "center", $pressed: { opacity: 0.6 } }),
  ).style({ width: "100%", maxWidth: 960, px: 24, alignSelf: "center", alignItems: "center", justifyContent: "space-between", height: 68 }))
    .named("tab-header").style({ width: "100%", pt: "safe-top", borderBottomWidth: 1, borderColor: line, backgroundColor: paper, flexShrink: 0 })

export const ScreenHeader = (title: string | (() => string), backId: string, back: () => void = goBack, ...trailing: UINodeChild[]) =>
  UIRow(HeaderIconButton("Назад", "left", backId, back),
    label(title, 21).style({ flex: 1, flexShrink: 1, lineClamp: 1, fontWeight: "700" }), ...trailing)
    .style({ gap: space.xxs, alignItems: "center", px: space.xl, minHeight: 68, flexShrink: 0,
      backgroundColor: color.background, borderBottomWidth: 1, borderColor: line })

export const CenteredScreenHeader = (title: string, backId: string, back: () => void, trailing?: UINode) =>
  UIRow(HeaderIconButton("Назад", "left", backId, back),
    label(title, 19).style({ flex: 1, minWidth: 0, textAlign: "center", lineClamp: 1, fontWeight: "600" }),
    trailing ?? UIColumn().style({ width: 44, flexShrink: 0 }),
  ).style({ minHeight: 68, px: space.xl, gap: space.xxs, alignItems: "center", flexShrink: 0,
    backgroundColor: color.background, borderBottomWidth: 1, borderColor: line })

/** The centred, width-limited content column every screen scrolls. */
export const Content = (maxWidth: number, ...children: UINodeChild[]) =>
  UIColumn(children).style({ width: "100%", maxWidth, alignSelf: "center", gap: space.lg,
    px: space.xl, pt: space.md, pb: space.section })

/** A pushed screen: fixed header, one scrolling body. `safeBottom` for screens over the tab bar. */
export function DetailScreen(name: string, header: UINodeChild, body: UINodeChild, safeBottom = false) {
  return UIScreen(header, UIScrollable(body).named(`${name}-scroll`).style({ flexGrow: 1 }))
    .named(name).style({ backgroundColor: color.background, pt: "safe-top", pb: safeBottom ? "safe-bottom" : 0 })
}

export function BottomNavigation(items: { title: string; key: string; glyph: IconName }[],
  active: () => string, select: (key: string) => void) {
  return UIRow(items.map(item => UIButton(UIColumn(
    UIColumn(icon(item.glyph, () => active() === item.key ? ink : muted, 22))
      .style({ width: 68, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center",
        backgroundColor: () => active() === item.key ? color.accentSoft : "transparent" }),
    label(item.title, 11, () => active() === item.key ? ink : muted).style({ fontWeight: () => active() === item.key ? "600" : "400" }),
  ).style({ alignItems: "center", gap: 4, pointerEvents: "none" }))
    .named(`tab-${item.key}`).onClick(() => select(item.key))
    .style({ flex: 1, minHeight: 66, justifyContent: "center", alignItems: "center",
      $pressed: { opacity: 0.7 }, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })))
    .named("tabbar").style({ borderTopWidth: 1, borderColor: line, backgroundColor: color.surface, pb: "safe-bottom" })
}

// ---- Russian formatting -------------------------------------------------------------------------------------

export function plural(n: number, forms: [string, string, string]) {
  const tens = Math.abs(n) % 100, units = tens % 10
  if (tens > 10 && tens < 20) return forms[2]
  if (units === 1) return forms[0]
  return units > 1 && units < 5 ? forms[1] : forms[2]
}
export const count = (n: number, forms: [string, string, string]) => `${n} ${plural(n, forms)}`

/** Areas come from plans that may be estimates, so they are always shown as approximate. */
export function formatArea(m2: number | null) {
  if (m2 === null || !Number.isFinite(m2) || m2 <= 0) return "площадь не указана"
  return `≈ ${(m2 >= 100 ? Math.round(m2).toString() : m2.toFixed(1)).replace(".", ",")} м²`
}

/** Accepts unix seconds or milliseconds. */
export function formatDate(at: number) {
  const date = new Date(at < 1e12 ? at * 1000 : at)
  const two = (n: number) => String(n).padStart(2, "0")
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()}`
}

export const roomTypeTitle: Record<RoomType, string> = {
  living: "Гостиная", bedroom: "Спальня", kitchen: "Кухня", office: "Кабинет", kids: "Детская", other: "Другое",
}
export const roomTypes = Object.keys(roomTypeTitle) as RoomType[]

const cyrillic = /[А-Яа-яЁё]/
/** Short Russian text for a failed server call (RpcError) or an action's failure. Russian server messages pass through. */
export function describeError(error: unknown, fallback = "Не получилось. Повторите попытку.") {
  const failure = error as { status?: number; message?: string; offline?: boolean } | null
  if (!failure || typeof failure !== "object") return fallback
  if (failure.offline || (error instanceof RpcError && error.status === 0)) {
    return online.value ? "Сервис не ответил. Повторите чуть позже." : "Нет подключения к интернету. Подключитесь и повторите."
  }
  if (typeof failure.message === "string" && cyrillic.test(failure.message)) return failure.message
  switch (failure.status) {
    case 401: return "Войдите, чтобы продолжить."
    case 403: return "Нет доступа."
    case 404: return "Не найдено. Возможно, это уже удалили."
    case 409: return "Данные уже изменились. Обновите экран."
    case 429: return "Слишком много запросов. Подождите немного."
    default: return typeof failure.status === "number" && failure.status >= 500 ? "Сервер не ответил. Повторите позже." : fallback
  }
}
