/** Publish-to-gallery screen: preview of the sanitized snapshot, title, room type, explicit confirmation. */
import { account, handleSessionLoss, openSignIn } from "./auth"
import { publicationScreen } from "./gallery"
import type { SceneDocument } from "./scene/types"
import { publish } from "./server/gallery.server"
import { planPreview } from "./server/scene"
import type { RoomType } from "./server/types"
import { Badge, Content, ErrorState, Field, FilterChip, InteriorPreview, Notice, PrimaryButton, ScreenHeader, SecondaryButton,
  TextArea, TextField, caption, card, color, describeError, icon, label, radius, roomTypeTitle, roomTypes, space } from "./ui"

export type PublishScreenInput = { space_id: string; variant_id: string | null; scene: SceneDocument; title: string }

const bullet = (glyph: "globe" | "lock", text: string) =>
  UIRow(icon(glyph, glyph === "globe" ? color.accentPressed : color.textSecondary, 18), label(text, 15).style({ flex: 1, flexShrink: 1 }))
    .style({ gap: space.xs, alignItems: "flex-start" })

function visibilityDetails(title: string, id: string, glyph: "globe" | "lock", entries: string[]) {
  const expanded = signal(false)
  return card(
    UIButton(UIRow(icon(glyph, color.accentPressed, 18),
      label(title, 15).style({ flex: 1, flexShrink: 1, fontWeight: "600" }),
      icon("chevronRight", color.textSecondary, 18).style({ transform: () => expanded.value ? "rotate(90deg)" : "rotate(0deg)" }),
    ).style({ width: "100%", gap: space.xs, alignItems: "center", pointerEvents: "none" }))
      .named(id).onClick(() => { expanded.value = !expanded.peek() }).style({ minHeight: 46, px: space.sm,
        justifyContent: "center", borderRadius: radius.control, $pressed: { backgroundColor: color.surfaceSecondary } }),
    UIColumn(entries.map(entry => bullet(glyph, entry))).named(`${id}-details`)
      .style({ display: () => expanded.value ? "flex" : "none", px: space.sm, pb: space.sm, gap: space.xs }),
  ).style({ padding: 0, gap: 0 })
}

const publicationFooter = (...children: UINodeChild[]) =>
  Content(720, ...children).style({ flexShrink: 0, gap: space.xs, py: space.sm })

export function publishScreen(input: PublishScreenInput): ReturnType<typeof UIScreen> {
  const title = TextField("publish-title", "Название публикации", { maxLength: 60, value: input.title.slice(0, 60) })
  const description = TextArea("publish-description", "Что изменили и почему так удобнее", 500)
  const roomType = signal<RoomType | null>(null)
  const busy = signal(false)
  const error = signal("")
  const unverifiedScale = input.scene.calibration.scale_method === "monocular_metric_prior" || input.scene.calibration.scale_method === "none"

  const openPreview = () => {
    const name = title.value.trim()
    if (!name) { error.value = "Введите название."; return }
    const type = roomType.peek()
    if (!type) { error.value = "Выберите тип комнаты."; return }
    error.value = ""
    const text = description.value.trim(), previewError = signal("")
    const submit = async () => {
      if (busy.peek()) return
      busy.value = true
      previewError.value = ""
      try {
        const summary = await publish({ space_id: input.space_id, variant_id: input.variant_id, title: name,
          description: text, room_type: type })
        toast("Опубликовано в галерее")
        if (Router.current === preview) {
          Router.pop(undefined, { transition: "none" })
          void Router.replace(publicationScreen(summary.publication_id))
        }
      } catch (failure) {
        handleSessionLoss(failure)
        previewError.value = failure instanceof RpcError && failure.status === 401 ? "Войдите, чтобы опубликовать." : describeError(failure)
      } finally { busy.value = false }
    }
    const preview = UIScreen(ScreenHeader("Предпросмотр", "publish-preview-back", () => Router.pop()),
      UIScrollable(Content(720,
        InteriorPreview(planPreview(input.scene), 240),
        card(Badge(roomTypeTitle[type]), label(name, 25), caption(account.peek()?.nickname ?? "Автор"), text ? label(text, 15) : null),
        Notice("Галерея получит копию плана, названия и описания. Изменения в личном проекте останутся отдельными.", "shield"),
      )).named("publication-preview-scroll").style({ flex: 1 }),
      publicationFooter(ErrorState(() => previewError.value),
        PrimaryButton(() => busy.value ? "Публикуем…" : "Подтвердить публикацию", "publish-submit", () => { void submit() }, "globe", () => busy.value),
      ),
    ).named("publication-preview").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
    void Router.push(preview)
  }

  const action = publicationFooter(UIColumn(() => account.value === null
    ? [Notice("Публиковать могут только вошедшие пользователи. Пространство останется приватным, пока вы не опубликуете его.", "lock"),
      PrimaryButton("Войти по почте", "publish-signin", () => openSignIn("code"), "mail"),
      SecondaryButton("Войти с паролем", "publish-signin-password", () => openSignIn("password"), "key")]
    : [ErrorState(() => error.value),
      PrimaryButton("Предпросмотр публикации", "publish-confirm", openPreview, "right", () => busy.value)]).style({ gap: space.xs }))

  return UIScreen(ScreenHeader("Публикация в галерее", "publish-back"), UIScrollable(Content(720,
    InteriorPreview(planPreview(input.scene), 240),
    unverifiedScale ? Notice("Размеры в плане оценены по фото. В галерее площадь будет показана как приблизительная.", "ruler", "warning") : null,
    UIColumn(
      visibilityDetails("Станет публичным", "publish-public", "globe",
        ["План комнаты и расстановка мебели", "Название, тип комнаты и описание", "Ваш никнейм"]),
      visibilityDetails("Останется приватным", "publish-private", "lock",
        ["Фото комнаты и их превью", "Данные распознавания и точность оценок", "Почта, исходный скан и другие варианты"]),
    ).style({ gap: space.xs }),
    Field("Название", title),
    UIColumn(label("Тип комнаты", 14).style({ fontWeight: "600" }),
      UIRow(roomTypes.map(type => FilterChip(roomTypeTitle[type], `publish-room-${type}`, () => roomType.value === type,
        () => { roomType.value = type; if (error.peek() === "Выберите тип комнаты.") error.value = "" })))
        .style({ gap: space.xs, flexWrap: "wrap" })).style({ gap: 6 }),
    Field("Описание", description, "Необязательно. До 500 символов."),
  )).named("publish-scroll").style({ flex: 1 }), action)
    .named("publish").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
}
