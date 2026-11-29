import { newDialogue } from "./assistant-intent"
import type { RoutePlan } from "./planner"
import type { SceneDocument } from "./scene/types"
import { sameScene } from "./editor-model"
import { openSceneEditor } from "./editor"
import { recommendationsScreen } from "./recommendations"
import { demoScene } from "./scene/demo"
import { getRoomScan, getSpace, listSpaces } from "./server/spaces.server"
import type { SpaceDetail, SpaceSummary, VariantSummary } from "./server/types"
import { CardGrid, CenteredScreenHeader, Content, DetailScreen, Dialog, ErrorState, HeaderIconButton, InlineLoading, LoadFailed, MoreButton, ProjectCard, SecondaryButton,
  caption, card, color, describeError, icon, label, pagedList, space } from "./ui"

export function latestVariant(detail: SpaceDetail): VariantSummary | null {
  return detail.variants.reduce<VariantSummary | null>((latest, variant) =>
    !latest || variant.updated_at >= latest.updated_at ? variant : latest, null)
}

export async function openSpaceAssistant(spaceDetail: SpaceDetail, variant: VariantSummary | null = null, changeRoom?: () => void) {
  const { space: summary } = spaceDetail
  try {
    let selected = variant
    const currentCapture = async (id: string | undefined) => id ? await getRoomScan(summary.space_id, id, true) : null
    let capture = await currentCapture(selected?.capture_id)
    let source = capture?.scene ?? spaceDetail.source
    const dialogue = newDialogue()
    let acceptedRoute: { doc: SceneDocument; plan: RoutePlan | null } | null = null
    void Router.push(recommendationsScreen(source, variant?.scene ?? source, async (_before, doc, plan) => {
      const latest = await getSpace(summary.space_id, true)
      if (!capture && !sameScene(latest.source, source)) return false
      if (capture) {
        const latestCapture = await getRoomScan(summary.space_id, capture.capture_id, true)
        if (!sameScene(latestCapture.scene, source)) return false
      }
      if (selected && !latest.variants.some(item => item.variant_id === selected?.variant_id && item.revision === selected.revision)) return false
      acceptedRoute = { doc, plan }
      return true
    }, { changeRoom, variantTitle: variant?.title, revision: variant?.revision, dialogue,
      refresh: async () => {
        const latest = await getSpace(summary.space_id, true)
        const freshVariant = selected ? latest.variants.find(item => item.variant_id === selected?.variant_id) : null
        if (selected && !freshVariant) throw new Error("Вариант удалён")
        const freshCapture = await currentCapture(freshVariant?.capture_id)
        capture = freshCapture
        selected = freshVariant ?? null
        source = capture?.scene ?? latest.source
        acceptedRoute = null
        return { source, doc: selected?.scene ?? source }
      },
      edit: (tool, doc, onExit) => openSceneEditor({ space_id: summary.space_id, capture_id: capture?.capture_id,
        title: capture?.title ?? summary.title, source, variant: selected, read_only: false, assistantTool: tool, onExit,
        draft: { doc, plan: acceptedRoute?.doc === doc ? acceptedRoute.plan : null, dialogue } }),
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
    try {
      const detail = await getSpace(summary.space_id, true)
      await openSpaceAssistant(detail, latestVariant(detail), () => Router.pop())
    }
    catch (failure) { error.value = describeError(failure, "Не удалось открыть комнату.") }
    finally { opening.value = false }
  }
  const demo = () => {
    const source = demoScene()
    const dialogue = newDialogue()
    let acceptedRoute: { doc: SceneDocument; plan: RoutePlan | null } | null = null
    void Router.push(recommendationsScreen(source, source, (_before, doc, plan) => {
      acceptedRoute = { doc, plan }
      return true
    }, { changeRoom: () => Router.pop(), dialogue,
      edit: (tool, doc, onExit) => openSceneEditor({ space_id: null, title: "Демо-комната", source, variant: null,
        read_only: false, assistantTool: tool, onExit, draft: { doc, plan: acceptedRoute?.doc === doc ? acceptedRoute.plan : null, dialogue } }),
    }))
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
