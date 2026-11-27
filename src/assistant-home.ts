import { openSceneEditor } from "./editor"
import { recommendationsScreen } from "./recommendations"
import { demoScene } from "./scene/demo"
import { getRoomScan, getSpace, listSpaces } from "./server/spaces.server"
import type { SpaceDetail, SpaceSummary, VariantSummary } from "./server/types"
import { CardGrid, Content, ErrorState, InlineLoading, LoadFailed, MoreButton, ProjectCard, SecondaryButton,
  caption, card, color, describeError, heading, icon, label, pagedList, space } from "./ui"

export async function openSpaceAssistant(spaceDetail: SpaceDetail, variant: VariantSummary | null = null) {
  const { space: summary } = spaceDetail
  try {
    const capture = variant?.capture_id ? await getRoomScan(summary.space_id, variant.capture_id) : null
    const source = capture?.scene ?? spaceDetail.source
    void Router.push(recommendationsScreen(source, variant?.scene ?? source, (doc, plan) => () => {
      void openSceneEditor({ space_id: summary.space_id, capture_id: capture?.capture_id,
        title: capture?.title ?? summary.title, source, variant: null, read_only: false, draft: { doc, plan } })
    }))
  } catch (failure) { toast(describeError(failure, "Не удалось открыть планировку.")) }
}

export function assistantHome() {
  const list = pagedList<SpaceSummary>(after => listSpaces({ search: null, sort: "updated", after }))
  const opening = signal(false), error = signal("")
  const select = async (summary: SpaceSummary) => {
    if (opening.peek()) return
    opening.value = true
    error.value = ""
    try { await openSpaceAssistant(await getSpace(summary.space_id)) }
    catch (failure) { error.value = describeError(failure, "Не удалось открыть комнату.") }
    finally { opening.value = false }
  }
  const demo = () => {
    const source = demoScene()
    void Router.push(recommendationsScreen(source, source, (doc, plan) => () => {
      void openSceneEditor({ space_id: null, title: "Демо-комната", source, variant: null, read_only: false, draft: { doc, plan } })
    }))
  }
  const page = UIScreen(UIScrollable(Content(960,
    heading("Ассистент"),
    card(UIRow(icon("ideas", color.accentPressed, 27), label("Подобрать расстановку", 21)).style({ gap: space.sm, alignItems: "center" }),
      caption("Выберите комнату и опишите задачу. Ассистент покажет варианты с проверенными маршрутами."),
      SecondaryButton("Попробовать в демо-комнате", "assistant-demo", demo, "cube")),
    label("Ваши пространства", 20), ErrorState(() => error.value),
    UIColumn(InlineLoading("Открываем планировку…")).style({ display: () => opening.value ? "flex" : "none" }),
    UIColumn(() => {
      if (list.status.value === "loading" && !list.items.value.length) return [InlineLoading("Загружаем пространства…")]
      if (list.error.value && !list.items.value.length) return [LoadFailed(list.error.value, "assistant-retry", () => { void list.reload() })]
      if (!list.items.value.length) return [caption("Создайте пространство во вкладке «Пространства», чтобы работать со своей комнатой.")]
      return [CardGrid(list.items.value.map(summary => ProjectCard(summary, () => { void select(summary) }))), MoreButton(list, "assistant-more")]
    }),
  )).style({ flex: 1 })).named("assistant-home").style({ backgroundColor: color.background, pt: "safe-top" })
  return page.onOpen(() => { void list.reload(true) })
}
