import { summarizeChanges } from "./editor-model"
import { planPreview } from "./server/scene"
import type { SpaceDetail, VariantSummary } from "./server/types"
import { Badge, Content, DetailScreen, FilterChip, PlanPreview, PrimaryButton, ScreenHeader, caption, card, label, space } from "./ui"

export function spaceComparisonScreen(detail: SpaceDetail, open: (variant: VariantSummary) => void) {
  const before = signal<VariantSummary | null>(null)
  const variants = detail.variants.filter(variant => !variant.capture_id)
  const after = signal<VariantSummary | null>(variants[0] ?? null)
  const options = [null, ...variants]
  const titleOf = (variant: VariantSummary | null) => variant?.title ?? "Исходная расстановка"
  const area = (side: "before" | "after", current: Signal<VariantSummary | null>) => card(
    label(side === "before" ? "До" : "После", 20),
    UIScrollable(UIRow(options.map((variant, i) => FilterChip(titleOf(variant), `compare-${side}-${i}`,
      () => current.value === variant, () => { current.value = variant }))).style({ gap: space.xs }))
      .style({ scrollDirection: "horizontal", height: 45 }),
    UIColumn(() => [PlanPreview(planPreview(current.value?.scene ?? detail.source), { height: 174 })]),
  )
  const close = () => Router.pop()
  return DetailScreen("space-comparison", ScreenHeader("Сравнение расстановок", "space-comparison-back", close), Content(700,
    label(detail.space.title, 25),
    area("before", before), area("after", after),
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
