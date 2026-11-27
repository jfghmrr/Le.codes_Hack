import { BottomSheet, ErrorState, LoadingState, PrimaryButton, SecondaryButton, card, color, icon, label, muted, radius, space } from "./ui"
import { recognize } from "./recognition"
import { reviewScreen } from "./review"

export function scanScreen() {
  const photos = signal<File[]>([])
  const notice = signal("Выберите до трёх ракурсов одной комнаты.")
  const errorText = signal("")
  const busy = signal(false)
  let generation = 0
  let animation: ReturnType<ReturnType<typeof LoadingState>["animate"]> | undefined
  const stopWaiting = () => { busy.value = false; animation?.cancel(); animation = undefined }
  const loading = LoadingState(() => notice.value, SecondaryButton("Прекратить ожидание", "scan-cancel", () => {
    generation++
    stopWaiting()
    notice.value = "Ожидание прекращено. Сервер может завершить текущую обработку."
  }, "x"))
  const processPhotos = async () => {
    if (!photos.value.length || busy.value) return
    const id = ++generation
    busy.value = true
    animation = loading.animate()
    errorText.value = ""
    try {
      const frames = photos.value
      const observations = await recognize(frames, () => id === generation, value => {
        if (id === generation) notice.value = value
      })
      if (id !== generation) return
      notice.value = observations.length ? "Мебель распознана." : "Мебель не найдена. Проверьте ракурс или добавьте предметы вручную."
      await Router.push(reviewScreen(observations, frames[observations[0]?.photo_index ?? 0]), { transition: "fade" })
    } catch (error) {
      if (id === generation) { errorText.value = error instanceof Error ? error.message : "Не удалось обработать снимки."; notice.value = "" }
    } finally {
      if (id === generation) stopWaiting()
    }
  }
  const append = (files: File[]) => {
    const available = 3 - photos.value.length
    const accepted = files.filter(file => file.size > 0 && file.size <= 8 * 1024 * 1024).slice(0, available)
    photos.value = [...photos.value, ...accepted]
    notice.value = accepted.length < files.length ? "Можно добавить до трёх снимков, каждый до 8 МиБ." : "Снимки готовы для проверки."
  }
  const pick = async () => {
    errorText.value = ""
    if (photos.value.length >= 3) { notice.value = "Сначала удалите один из снимков."; return }
    try {
      const files = await openFilePicker({ accept: "image/*", multiple: true })
      if (!files.length) { notice.value = "Выбор отменён."; return }
      append(files)
    } catch { errorText.value = "Не удалось открыть галерею." }
  }
  const camera = CameraView.supported ? CameraView() : null
  let shooting = false
  let cameraGeneration = 0
  camera?.onClose(() => { cameraGeneration++ })
  const take = () => {
    if (!camera || shooting || photos.value.length >= 3) return
    shooting = true
    const activeCamera = cameraGeneration
    void camera.takePhoto().then(file => {
      if (activeCamera !== cameraGeneration) return
      append([file])
    }).catch(() => { if (activeCamera === cameraGeneration) toast("Камера не получила кадр") })
      .finally(() => { shooting = false })
  }
  const frame = SvgSource('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 220" fill="none"><path d="M36 6H6v30m258-30h30v30M6 184v30h30m258-30v30h-30" stroke="#0F1116" stroke-width="7"/><path d="M36 6H6v30m258-30h30v30M6 184v30h30m258-30v30h-30" stroke="#FFFFFF" stroke-width="3"/></svg>')
  camera?.widgets(
    UIWidget(UIImage(frame).style({ width: "100%", height: "100%", objectFit: "contain" }))
      .style({ width: "82%", maxWidth: 450, height: "54%", pointerEvents: "none" }),
    UIWidget(UIRow(SecondaryButton("Закрыть", "camera-back", () => Router.pop(), "x"),
      label(() => `${photos.value.length} / 3`, 16, color.surface).style({
        backgroundColor: color.cameraBackground, px: space.sm, py: space.xs, borderRadius: radius.small,
      })).style({ justifyContent: "space-between", alignItems: "center", gap: space.xs }))
      .style({ left: 16, right: 16, top: "safe-top", paddingTop: 10 }),
    UIWidget(UIColumn(
      label("Держите мебель в кадре. Снимите комнату с разных углов.", 14, color.surface),
      UIRow(PrimaryButton("Снять фото", "take-photo", take, "camera")
        .style({ display: () => photos.value.length < 3 ? "flex" : "none" }),
        SecondaryButton("Готово", "finish-camera", () => Router.pop(), "check")),
    ).style({ backgroundColor: color.cameraBackground, maxWidth: 420, alignSelf: "center", padding: space.md, gap: space.sm,
      borderRadius: radius.card })).style({ left: 16, right: 16, bottom: "safe-bottom", paddingBottom: 10 }),
  )
  const capture = async () => {
    if (photos.value.length >= 3) { notice.value = "Сначала удалите один из снимков."; return }
    if (!camera) { notice.value = "На этом устройстве используйте галерею."; return }
    errorText.value = ""
    try { await Router.push(camera) } catch {
      errorText.value = "Камера недоступна. Проверьте разрешение и попробуйте снова."
    }
  }
  return UIScreen(UIScrollable(UIColumn(
    SecondaryButton("Назад", "scan-back", () => { generation++; stopWaiting(); Router.pop() }, "left").style({ alignSelf: "flex-start" }),
    label("Фотографии комнаты", 30),
    UIColumn(
      BottomSheet(icon("scan", color.accent, 28),
        label("Снимите комнату с разных углов, чтобы мебель была хорошо видна.", 16, muted),
        ...(camera ? [PrimaryButton("Открыть камеру", "scan-camera", () => { void capture() }, "camera")] : []),
        (camera ? SecondaryButton : PrimaryButton)("Выбрать из галереи", "scan-pick", () => { void pick() }, "photos")),
      label(() => `Добавлено ${photos.value.length} из 3`, 18).named("scan-count"),
      UIColumn(() => photos.value.map((file, index) => card(UIRow(
      UIImage(file).style({ width: 74, height: 64, borderRadius: 9 }),
      label(`Ракурс ${index + 1}`, 15).style({ flexGrow: 1 }),
      SecondaryButton("Убрать", `remove-photo-${index}`, () => {
        photos.value = photos.value.filter((_, i) => i !== index)
        notice.value = "Снимок убран."
      }, "trash"),
    ).style({ gap: 10, alignItems: "center" })).style({ padding: space.xs }))).style({ gap: space.xs }),
    label(() => notice.value, 14, muted),
    ErrorState(() => errorText.value),
    UIColumn(PrimaryButton("Отправить на распознавание", "recognize", () => { void processPhotos() }, "scan"),
      label("Снимки будут переданы настроенному серверу для расчёта.", 13, muted),
    ).style({ gap: 6, display: () => photos.value.length ? "flex" : "none" }),
    ).style({ gap: space.md, display: () => busy.value ? "none" : "flex" }),
    loading.frame.style({ display: () => busy.value ? "flex" : "none" }),
  ).style({ width: "100%", maxWidth: 610, alignSelf: "center", padding: 20, gap: 14 })))
    .named("scan").onClose(() => { generation++; stopWaiting() })
    .style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
}
