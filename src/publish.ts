/** Publish-to-gallery screen: preview of the sanitized snapshot, title, room type, explicit confirmation. */
import { account, handleSessionLoss, openSignIn } from "./auth"
import { publicationScreen } from "./gallery"
import type { SceneDocument } from "./scene/types"
import { publish } from "./server/gallery.server"
import type { PlanPreview as PlanPreviewData, RoomType } from "./server/types"
import { Content, DetailScreen, ErrorState, Field, FilterChip, Notice, PlanPreview, PrimaryButton, ScreenHeader, SecondaryButton,
  SectionHeader, TextArea, TextField, caption, card, color, describeError, icon, label, roomTypeTitle, roomTypes, space } from "./ui"

export type PublishScreenInput = { space_id: string; variant_id: string | null; scene: SceneDocument; title: string }

/** The plan the gallery will show: the first room's outline and every object's footprint. */
function planOf(scene: SceneDocument): PlanPreviewData {
  return {
    polygon: scene.rooms[0]?.floor_polygon_xz ?? [],
    items: scene.rooms.flatMap(room => room.objects.map(object => ({ x: object.position.x, z: object.position.z,
      width_m: object.dimensions.width_m, depth_m: object.dimensions.depth_m, yaw_deg: object.yaw_deg, category: object.category }))),
  }
}

const bullet = (glyph: "globe" | "lock", text: string) =>
  UIRow(icon(glyph, glyph === "globe" ? color.accentPressed : color.textSecondary, 18), label(text, 15).style({ flex: 1, flexShrink: 1 }))
    .style({ gap: space.xs, alignItems: "flex-start" })

export function publishScreen(input: PublishScreenInput): ReturnType<typeof UIScreen> {
  const title = TextField("publish-title", "Название публикации", { maxLength: 80, value: input.title.slice(0, 80) })
  const description = TextArea("publish-description", "Что изменили и почему так удобнее", 1000)
  const roomType = signal<RoomType | null>(null)
  const busy = signal(false)
  const error = signal("")
  const unverifiedScale = input.scene.calibration.scale_method === "monocular_metric_prior" || input.scene.calibration.scale_method === "none"

  const showPublication = (publicationId: string) => {
    const pager = UIPager.current
    if (pager && pager.depth > 1) pager.replace(publicationScreen(publicationId))
    else void Router.replace(publicationScreen(publicationId))
  }
  const submit = async () => {
    const name = title.value.trim()
    if (!name) { error.value = "Введите название."; return }
    const type = roomType.peek()
    if (!type) { error.value = "Выберите тип комнаты."; return }
    if (busy.peek()) return
    busy.value = true
    error.value = ""
    try {
      const summary = await publish({ space_id: input.space_id, variant_id: input.variant_id, title: name,
        description: description.value.trim(), room_type: type })
      toast("Опубликовано в галерее")
      showPublication(summary.publication_id)
    } catch (failure) {
      handleSessionLoss(failure)
      error.value = failure instanceof RpcError && failure.status === 401 ? "Войдите, чтобы опубликовать." : describeError(failure)
    } finally {
      busy.value = false
    }
  }

  const action = UIColumn(() => account.value === null
    ? [Notice("Публиковать могут только вошедшие пользователи. Пространство останется приватным, пока вы не опубликуете его.", "lock"),
      PrimaryButton("Войти по почте", "publish-signin", () => openSignIn("code"), "mail"),
      SecondaryButton("Войти с паролем", "publish-signin-password", () => openSignIn("password"), "key")]
    : [ErrorState(() => error.value),
      PrimaryButton(() => busy.value ? "Публикуем…" : "Опубликовать", "publish-confirm", () => { void submit() }, "globe", () => busy.value),
      caption("Публикацию можно снять в любой момент на её странице.")]).style({ gap: space.xs })

  return DetailScreen("publish", ScreenHeader("Публикация в галерее", "publish-back"), Content(720,
    PlanPreview(planOf(input.scene), { height: 240 }),
    unverifiedScale ? Notice("Размеры в плане оценены по фото. В галерее площадь будет показана как приблизительная.", "ruler", "warning") : null,
    card(
      SectionHeader("Станет публичным"),
      bullet("globe", "План комнаты и расстановка мебели"),
      bullet("globe", "Название, тип комнаты и описание"),
      bullet("globe", "Ваш никнейм"),
    ),
    card(
      SectionHeader("Останется приватным"),
      bullet("lock", "Фото комнаты и их превью"),
      bullet("lock", "Данные распознавания и точность оценок"),
      bullet("lock", "Почта, исходный скан и другие варианты"),
    ),
    Field("Название", title),
    UIColumn(label("Тип комнаты", 14).style({ fontWeight: "600" }),
      UIRow(roomTypes.map(type => FilterChip(roomTypeTitle[type], `publish-room-${type}`, () => roomType.value === type,
        () => { roomType.value = type; if (error.peek() === "Выберите тип комнаты.") error.value = "" })))
        .style({ gap: space.xs, flexWrap: "wrap" })).style({ gap: 6 }),
    Field("Описание", description, "Необязательно. До 1000 символов."),
    action,
  ), true)
}
