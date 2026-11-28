import { formatNumber, summarizeChanges } from "./editor-model"
import { ACCESS_CELL, roomAccessibility, type RoomAccessibility } from "./scene/accessibility"
import type { PointXZ } from "./scene/types"
import { planPreview } from "./server/scene"
import type { SpaceDetail, VariantSummary } from "./server/types"
import { Badge, Content, DetailScreen, FilterChip, InteriorPreview, PrimaryButton, ScreenHeader, caption, card, color, label, radius, space } from "./ui"

const zones = [
  { value: ACCESS_CELL.connected, fill: "#DFD5C6" },
  { value: ACCESS_CELL.isolated, fill: "#EDE8E0" },
  { value: ACCESS_CELL.narrow, fill: "#D5A677" },
]

const accessPolygon = (points: PointXZ[]) =>
  points.map(({ x, z }) => `${x.toFixed(3)},${z.toFixed(3)}`).join(" ")

function accessMap(map: RoomAccessibility) {
  const { x, z, width, depth, step, cols, rows, cells } = map
  const num = (value: number) => value.toFixed(3)
  const bands = zones.map(({ value, fill }) => {
    const path: string[] = []
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols;) {
        if (cells[row * cols + col] !== value) { col++; continue }
        const start = col
        while (col < cols && cells[row * cols + col] === value) col++
        path.push(`M${num(x + start * step)} ${num(z + row * step)}h${num((col - start) * step)}v${num(step)}h-${num((col - start) * step)}Z`)
      }
    }
    return `<path d="${path.join("")}" fill="${fill}"/>`
  }).join("")
  const floor = accessPolygon(map.floor)
  const objects = map.footprints.map(item => `<polygon points="${accessPolygon(item)}" fill="#555151"/>`).join("")
  const doors = map.openings.map(item =>
    `<polygon points="${accessPolygon(item.points)}" fill="none" stroke="${item.blocked ? "#A14035" : "#70583F"}" stroke-width="${num(step * 0.45)}"/>`).join("")
  const pad = step * 2
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(x - pad)} ${num(z - pad)} ${num(width + 2 * pad)} ${num(depth + 2 * pad)}">
    <defs><clipPath id="floor"><polygon points="${floor}"/></clipPath></defs>
    <polygon points="${floor}" fill="#F5F4F1"/>
    <g clip-path="url(#floor)">${bands}${objects}${doors}</g>
    <polygon points="${floor}" fill="none" stroke="#252526" stroke-width="${num(step * 0.25)}"/>
  </svg>`
  return UIImage(SvgSource(svg)).named("access-map").style({
    width: "100%", height: 215, objectFit: "contain", borderRadius: radius.control, backgroundColor: color.sceneBackground, flexShrink: 0,
  })
}

const metric = (before: string, after: string) => `${before} → ${after}`
const blocked = (map: RoomAccessibility) => map.openings.length
  ? `${map.openings.filter(opening => opening.blocked).length} из ${map.openings.length}` : "нет данных"

export function spaceComparisonScreen(detail: SpaceDetail, open: (variant: VariantSummary) => void) {
  const before = signal<VariantSummary | null>(null)
  const variants = detail.variants.filter(variant => !variant.capture_id)
  const after = signal<VariantSummary | null>(variants[0] ?? null)
  const showAccess = signal(false)
  const roomOf = (variant: VariantSummary | null) => (variant?.scene ?? detail.source).rooms[0]
  const beforeAccess = computed(() => roomAccessibility(roomOf(before.value)))
  const afterAccess = computed(() => roomAccessibility(roomOf(after.value)))
  const options = [null, ...variants]
  const titleOf = (variant: VariantSummary | null) => variant?.title ?? "Исходная расстановка"
  const area = (side: "before" | "after", current: Signal<VariantSummary | null>, access: () => RoomAccessibility | null) => card(
    label(side === "before" ? "До" : "После", 20),
    UIScrollable(UIRow(options.map((variant, i) => FilterChip(titleOf(variant), `compare-${side}-${i}`,
      () => current.value === variant, () => { current.value = variant }))).style({ gap: space.xs }))
      .style({ scrollDirection: "horizontal", height: 45 }),
    UIColumn(() => {
      if (!showAccess.value) return [InteriorPreview(planPreview(current.value?.scene ?? detail.source), 174)]
      const map = access()
      return [map ? accessMap(map) : caption("Нет контура комнаты для карты проходов.")]
    }),
  )
  const close = () => Router.pop()
  return DetailScreen("space-comparison", ScreenHeader("Сравнение расстановок", "space-comparison-back", close), Content(700,
    label(detail.space.title, 25),
    UIRow(
      FilterChip("Интерьер", "comparison-interior", () => !showAccess.value, () => { showAccess.value = false }),
      FilterChip("Карта проходов", "comparison-access", () => showAccess.value, () => { showAccess.value = true }),
    ).style({ gap: space.xs, flexWrap: "wrap" }),
    UIColumn(() => showAccess.value ? [
      caption("Песочный — связная зона, кремовый — отдельные зоны, янтарный — узкие участки, графит — мебель. Красный контур отмечает перекрытый проём."),
    ] : []),
    area("before", before, () => beforeAccess.value), area("after", after, () => afterAccess.value),
    UIColumn(() => {
      const first = beforeAccess.value, second = afterAccess.value
      if (!first || !second) return []
      return [card(
        label("Доступность · до → после", 20),
        caption(`Наибольшая связная зона · ${metric(formatNumber(first.connectedAreaM2, 1), formatNumber(second.connectedAreaM2, 1))} м²`),
        caption(`Перекрытые проёмы · ${metric(blocked(first), blocked(second))}`),
        caption(`Пересечения мебели · ${metric(String(first.intersections), String(second.intersections))}`),
        caption("Площадь связной зоны оценена по модели для прохода шириной 60 см. Проёмы учитываются, если задана зона перед ними."),
      ).named("comparison-metrics")]
    }),
    UIColumn(() => {
      const first = (before.value?.scene ?? detail.source).rooms[0]
      const second = (after.value?.scene ?? detail.source).rooms[0]
      const summary = summarizeChanges(first, second)
      const rows = [["Перемещено", summary.moved], ["Добавлено", summary.added], ["Убрано", summary.removed],
        ["Размер изменён", summary.resized]] as const
      const different = rows.some(([, items]) => items.length)
      return [card(label("Что изменилось", 20), different
        ? UIColumn(rows.filter(([, items]) => items.length).map(([name, items]) => UIColumn(
          Badge(`${name} · ${items.length}`, "accent"), caption(items.map(item => item.name).join(", ")),
        ).style({ gap: space.xxs }))).style({ gap: space.sm })
        : caption("Положение и размеры мебели совпадают."))]
    }),
    UIColumn(PrimaryButton("Открыть вариант в 3D", "comparison-editor", () => {
      const variant = after.peek()
      if (variant) { Router.pop(undefined, { transition: "none" }); open(variant) }
    }, "cube")).style({ display: () => after.value ? "flex" : "none" }),
  ), true)
}
