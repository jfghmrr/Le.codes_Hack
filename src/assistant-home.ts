import { sameScene } from "./editor-model"
import { openSceneEditor } from "./editor"
import { recommendationsScreen } from "./recommendations"
import { demoScene } from "./scene/demo"
import { getRoomScan, getSpace, listSpaces } from "./server/spaces.server"
import type { SpaceDetail, SpaceSummary, VariantSummary } from "./server/types"
import { CardGrid, CenteredScreenHeader, Content, DetailScreen, Dialog, ErrorState, HeaderIconButton, InlineLoading, LoadFailed, MoreButton, ProjectCard, SecondaryButton,
  caption, card, color, describeError, icon, label, pagedList, space } from "./ui"

export async function openSpaceAssistant(spaceDetail: SpaceDetail, variant: VariantSummary | null = null, changeRoom?: () => void) {
  const { space: summary } = spaceDetail
  try {
    const capture = variant?.capture_id ? await getRoomScan(summary.space_id, variant.capture_id, true) : null
    const source = capture?.scene ?? spaceDetail.source
    void Router.push(recommendationsScreen(source, variant?.scene ?? source, async (doc, plan, dialogue) => {
      const latest = await getSpace(summary.space_id, true)
      if (!capture && !sameScene(latest.source, source)) return false
      if (capture) {
        const latestCapture = await getRoomScan(summary.space_id, capture.capture_id, true)
        if (!sameScene(latestCapture.scene, source)) return false
      }
      if (variant && !latest.variants.some(item => item.variant_id === variant.variant_id && item.revision === variant.revision)) return false
      return () => { void openSceneEditor({ space_id: summary.space_id, capture_id: capture?.capture_id,
        title: capture?.title ?? latest.space.title, source, variant: null, read_only: false, draft: { doc, plan, dialogue } }) }
    }, { changeRoom, variantTitle: variant?.title, revision: variant?.revision }))
  } catch (failure) { toast(describeError(failure, "Не удалось открыть планировку.")) }
}

export function assistantHome() {
  const list = pagedList<SpaceSummary>(after => listSpaces({ search: null, sort: "updated", after }))
  const opening = signal(false), error = signal("")
  const select = async (summary: SpaceSummary) => {
    if (opening.peek()) return
    opening.value = true
    error.value = ""
    try { await openSpaceAssistant(await getSpace(summary.space_id, true), null, () => Router.pop()) }
    catch (failure) { error.value = describeError(failure, "Не удалось открыть комнату.") }
    finally { opening.value = false }
  }
  const demo = () => {
    const source = demoScene()
    void Router.push(recommendationsScreen(source, source, (doc, plan, dialogue) => () => {
      void openSceneEditor({ space_id: null, title: "Демо-комната", source, variant: null, read_only: false, draft: { doc, plan, dialogue } })
    }, { changeRoom: () => Router.pop() }))
  }
  const actions = () => {
    const menu = Dialog("assistant-home-actions", "Действия ассистента",
      SecondaryButton("Обновить список комнат", "assistant-refresh-rooms", () => { menu.hide(); void list.reload(true) }),
      SecondaryButton("Закрыть", "assistant-home-actions-close", () => menu.hide()))
    menu.show()
  }
  const page = DetailScreen("assistant-home", CenteredScreenHeader("AI-ассистент", "assistant-home-back", () => Router.pop(),
    HeaderIconButton("Действия ассистента", "more", "assistant-home-more-actions", actions)), Content(760,
    card(UIRow(icon("ideas", color.accentPressed, 24), label("Подобрать расстановку", 19)
      .named("assistant-arrangement-title").style({ flex: 1, minWidth: 0 })).style({ gap: space.xs, alignItems: "center" }),
      caption("Выберите комнату и опишите задачу. Ассистент покажет варианты с проверенными маршрутами."),
      SecondaryButton("Открыть демо-комнату", "assistant-demo", demo, "cube")),
    label("Ваши пространства", 20), ErrorState(() => error.value),
    UIColumn(InlineLoading("Открываем планировку…")).style({ display: () => opening.value ? "flex" : "none" }),
    UIColumn(() => {
      if (list.status.value === "loading" && !list.items.value.length) return [InlineLoading("Загружаем пространства…")]
      if (list.error.value && !list.items.value.length) return [LoadFailed(list.error.value, "assistant-retry", () => { void list.reload() })]
      if (!list.items.value.length) return [caption("Добавьте пространство на вкладке «Дом», чтобы работать со своей комнатой.")]
      return [CardGrid(list.items.value.map(summary => ProjectCard(summary, () => { void select(summary) }))), MoreButton(list, "assistant-more")]
    }),
  ), true)
  return page.onOpen(() => { void list.reload(true) })
}
