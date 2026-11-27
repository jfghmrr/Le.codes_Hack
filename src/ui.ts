export const color = {
  background: "#F7F8FA", surface: "#FFFFFF", surfaceSecondary: "#E9EBEF",
  textPrimary: "#171717", textSecondary: "#777777", textMuted: "#5F646E",
  accent: "#3455F5", accentPressed: "#2744D9", accentSoft: "#E8EDFF",
  border: "#E2E4E9", disabled: "#B8BDC7", error: "#E5484D", errorText: "#A5262E",
  warning: "#B7791F", warningText: "#774900", sceneBackground: "#ECEEF2", cameraBackground: "#101114",
} as const
export const space = { xxs: 4, xs: 8, sm: 12, md: 16, lg: 20, xl: 24, section: 32, hero: 40 } as const
export const radius = { small: 8, control: 12, card: 16, sheet: 24 } as const
export const motion = { tap: 160, panel: 200 } as const
export const ink = color.textPrimary, muted = color.textMuted, paper = color.background, line = color.border

const icons = {
  brand: assetIcon("lucide:box"), scan: assetIcon("lucide:scan-line"), home: assetIcon("lucide:house"),
  gallery: assetIcon("lucide:layout-grid"), user: assetIcon("lucide:user-round"), camera: assetIcon("lucide:camera"),
  photos: assetIcon("lucide:images"), left: assetIcon("lucide:arrow-left"), right: assetIcon("lucide:arrow-right"),
  up: assetIcon("lucide:arrow-up"), down: assetIcon("lucide:arrow-down"), plus: assetIcon("lucide:plus"),
  x: assetIcon("lucide:x"), minus: assetIcon("lucide:minus"), check: assetIcon("lucide:check"), rotate: assetIcon("lucide:rotate-cw"),
  undo: assetIcon("lucide:undo-2"), redo: assetIcon("lucide:redo-2"), route: assetIcon("lucide:route"),
  play: assetIcon("lucide:play"), pause: assetIcon("lucide:pause"), search: assetIcon("lucide:search"),
  settings: assetIcon("lucide:settings-2"), sofa: assetIcon("lucide:sofa"), bed: assetIcon("lucide:bed-double"),
  table: assetIcon("lucide:table-2"), chair: assetIcon("lucide:armchair"), wardrobe: assetIcon("lucide:panels-top-left"),
  alert: assetIcon("lucide:circle-alert"), loader: assetIcon("lucide:loader-circle"),
  ruler: assetIcon("lucide:ruler"), lock: assetIcon("lucide:lock"), trash: assetIcon("lucide:trash-2"),
  replace: assetIcon("lucide:repeat-2"), save: assetIcon("lucide:bookmark"),
  orbit: assetIcon("lucide:orbit"), zoom: assetIcon("lucide:zoom-in"),
} as const
export type IconName = keyof typeof icons
export const icon = (name: IconName, tint: string | (() => string) = ink, size = 18) =>
  UIImage(icons[name]).style({ width: size, height: size, tintColor: tint, flexShrink: 0 })

export const label = (value: string | (() => string), size = 15, tint: string | (() => string) = ink) =>
  UIText(value).style({ color: tint, fontSize: size, fontWeight: size >= 28 ? "700" : size >= 18 ? "600" : "400" })

export const button = (title: string, id: string, action: () => void, primary = false, glyph?: IconName) =>
  UIButton(UIRow([
    ...(glyph ? [icon(glyph, primary ? color.surface : ink)] : []),
    label(title, 14, primary ? color.surface : ink).style({ fontWeight: "600", flexShrink: 1 }),
  ]).style({ justifyContent: "center", alignItems: "center", gap: space.xs, pointerEvents: "none" }))
    .named(id).onClick(action)
    .style({ minHeight: 46, px: space.sm, py: space.xs, borderRadius: radius.control,
      alignItems: "center", justifyContent: "center", borderWidth: 1,
      borderColor: primary ? color.accent : color.border,
      backgroundColor: primary ? color.accent : color.surface,
      $pressed: { backgroundColor: primary ? color.accentPressed : color.surfaceSecondary, duration: motion.tap },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } })

export const PrimaryButton = (title: string, id: string, action: () => void, glyph?: IconName) =>
  button(title, id, action, true, glyph)
export const SecondaryButton = (title: string, id: string, action: () => void, glyph?: IconName) =>
  button(title, id, action, false, glyph)

export function IconButton(title: string, glyph: IconName, id: string, action: () => void) {
  return UIButton(UIRow(icon(glyph, ink, 21)).style({ pointerEvents: "none" })).named(id)
    .onClick(action).style({ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center",
      borderWidth: 1, borderRadius: radius.control, borderColor: line, backgroundColor: color.surface,
      $hovered: { backgroundColor: color.surfaceSecondary }, $pressed: { backgroundColor: color.accentSoft },
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
    .onLongPress(() => toast(title))
}

export function TextField(id: string, placeholder: string) {
  return UIInput().named(id).style({ minHeight: 48, width: "100%", px: space.sm,
    borderWidth: 1, borderColor: line, borderRadius: radius.control, fontSize: 16,
    placeholder, placeholderColor: muted, color: ink, backgroundColor: color.surface,
    $focused: { borderColor: color.accentPressed, borderWidth: 2 } })
}

export const card = (...children: UINodeChild[]) => UIColumn(children).style({
  padding: space.md, gap: space.sm, backgroundColor: color.surface, borderColor: line,
  borderWidth: 1, borderRadius: radius.card,
})

export const BottomSheet = (...children: UINodeChild[]) => card(...children).style({ borderRadius: radius.sheet })

export function FilterChip(title: string, id: string, selected: () => boolean, onClick: () => void) {
  return UIButton(label(title, 13, () => selected() ? color.accentPressed : ink).style({ fontWeight: "600" }))
    .named(id).style({ minHeight: 42, px: space.sm, borderRadius: radius.small, borderWidth: 1,
      borderColor: () => selected() ? color.accent : line, justifyContent: "center",
      backgroundColor: () => selected() ? color.accentSoft : color.surface,
      $focused: { borderColor: color.accentPressed, borderWidth: 2 } }).onClick(onClick)
}

export const SegmentedControl = (children: UINodeChild[]) =>
  UIRow(children).style({ gap: 4, flexWrap: "wrap", padding: 4, borderRadius: radius.control, backgroundColor: color.surfaceSecondary })

export const EmptyState = (title: string, detail: string, glyph: IconName = "gallery") =>
  card(icon(glyph, color.accent, 26), label(title, 20), label(detail, 14, muted))

export const ErrorState = (message: () => string) =>
  UIRow(icon("alert", color.errorText), label(message, 14, color.errorText).style({ flex: 1 }))
    .style({ display: () => message() ? "flex" : "none", gap: space.xs, alignItems: "center",
      backgroundColor: "#FFF1F2", padding: space.sm, borderRadius: radius.control })

export function LoadingState(current: () => string, cancel: UINodeChild) {
  const spinner = UIRow(icon("loader", color.accent, 24)).style({ width: 24, height: 24 })
  const frame = BottomSheet(UIRow(spinner, label(current, 16, ink).style({ flex: 1 }))
    .style({ alignItems: "center", gap: space.sm }), cancel)
  return { frame, animate: () => spinner.animateTo({ transform: ["rotate(0deg)", "rotate(360deg)"],
    duration: 950, easing: "linear", loop: true }) }
}

export function BottomNavigation(items: { title: string; key: string; glyph: IconName }[],
  active: () => string, select: (key: string) => void) {
  return UIRow(items.map(item => UIButton(UIColumn(
    icon(item.glyph, () => active() === item.key ? color.accentPressed : muted, 21),
    label(item.title, 12, () => active() === item.key ? color.accentPressed : muted).style({ fontWeight: "600" }),
  ).style({ alignItems: "center", gap: space.xxs, pointerEvents: "none" }))
    .named(`tab-${item.key}`).onClick(() => select(item.key))
    .style({ flex: 1, minHeight: 58, justifyContent: "center", alignItems: "center",
      $pressed: { backgroundColor: color.accentSoft }, $focused: { borderColor: color.accentPressed, borderWidth: 2 } })))
    .style({ borderTopWidth: 1, borderColor: line, backgroundColor: color.surface, pb: "safe-bottom" })
}

export const Brand = () => UIRow(
  UIColumn(icon("brand", color.surface, 21)).style({ width: 36, height: 36, borderRadius: radius.control,
    backgroundColor: color.accent, justifyContent: "center", alignItems: "center" }),
  label("MoveLogic", 20),
).style({ gap: space.xs, alignItems: "center" })
