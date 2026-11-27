/** Small UI pieces shared by capture, processing and review. Colours and sizes come from the tokens in src/ui.ts. */
import type { GeometryStatus } from "./scene/types"
import { statusBadge } from "./review-copy"
import { color, label, space } from "./ui"

/**
 * Children for a reactive container that are built again only when `key()` changes; otherwise the same elements are
 * returned and stay mounted. `key()` must read every signal the children depend on: `build()` runs only on a new key.
 */
export function keyed(key: () => string, build: () => UINode[]): () => UINode[] {
  let last: string | null = null
  let nodes: UINode[] = []
  return () => {
    const next = key()
    if (next !== last) { last = next; nodes = build() }
    return nodes
  }
}

export const glyph = (source: SvgSource, tint: string, size = 20) =>
  UIImage(source).style({ width: size, height: size, tintColor: tint, flexShrink: 0 })

/** Geometry status as a badge: estimates in the warning colour, confirmed geometry in the accent. */
export function badge(status: GeometryStatus) {
  const { text, tone } = statusBadge(status)
  return label(text, 12, tone === "warning" ? color.warning : color.accentPressed).style({
    fontWeight: "600", textWrap: "nowrap", px: space.xs, py: 2, borderRadius: 6, borderWidth: 1,
    borderColor: tone === "warning" ? color.warning : color.accent,
    backgroundColor: tone === "warning" ? color.surface : color.accentSoft,
  })
}

/** A red line of text that is there only while `text()` is not empty. */
export const errorLine = (text: () => string, name: string) => label(text, 14, color.error).named(name)
  .style({ display: () => text() ? "flex" : "none" })

/** A labelled input. `inRow`: share a row's width with its neighbours (in a column, flex would collapse its height). */
export const field = (title: string, input: UIInput, inRow = false) =>
  UIColumn(label(title, 13, color.textSecondary), input).style({ gap: space.xxs, flex: inRow ? 1 : undefined })
