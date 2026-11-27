import { button, label, line, muted, paper } from "./ui"
import { recognize } from "./recognition"
import { reviewScreen } from "./review"

export function scanScreen() {
  const photos = signal<File[]>([])
  const notice = signal("Выберите до трёх ракурсов одной комнаты.")
  const busy = signal(false)
  let generation = 0
  const processPhotos = async () => {
    if (!photos.value.length || busy.value) return
    const id = ++generation
    busy.value = true
    try {
      const categories = await recognize(photos.value, () => id === generation, value => { notice.value = value })
      if (id !== generation) return
      notice.value = categories.length ? "Мебель распознана." : "Мебель не найдена. Проверьте ракурс или добавьте предметы вручную."
      await Router.push(reviewScreen(categories))
    } catch (error) {
      if (id === generation) notice.value = error instanceof Error ? error.message : "Не удалось обработать снимки."
    } finally {
      if (id === generation) busy.value = false
    }
  }
  const append = (files: File[]) => {
    const available = 3 - photos.value.length
    const accepted = files.filter(file => file.size > 0 && file.size <= 8 * 1024 * 1024).slice(0, available)
    photos.value = [...photos.value, ...accepted]
    notice.value = accepted.length < files.length ? "Можно добавить до трёх снимков, каждый до 8 МиБ." : "Снимки готовы для проверки."
  }
  const pick = async () => {
    if (photos.value.length >= 3) { notice.value = "Сначала удалите один из снимков."; return }
    try {
      const files = await openFilePicker({ accept: "image/*", multiple: true })
      if (!files.length) { notice.value = "Выбор отменён."; return }
      append(files)
    } catch { notice.value = "Не удалось открыть галерею." }
  }
  const camera = CameraView.supported ? CameraView() : null
  let shooting = false
  let cameraGeneration = 0
  camera?.onClose(() => { cameraGeneration++ })
  camera?.widgets(UIWidget(
    UIRow(
      button("Закрыть", "camera-back", () => Router.pop()),
      button("Снять фото", "take-photo", () => {
        if (!camera || shooting) return
        shooting = true
        const activeCamera = cameraGeneration
        void camera.takePhoto().then(file => {
          if (activeCamera !== cameraGeneration) return
          append([file])
          Router.pop()
        }).catch(() => { toast("Камера не получила кадр") }).finally(() => { shooting = false })
      }, true),
    ).style({ gap: 8, justifyContent: "center" }),
  ).style({ left: 14, right: 14, bottom: "safe-bottom" }))
  const capture = async () => {
    if (photos.value.length >= 3) { notice.value = "Сначала удалите один из снимков."; return }
    if (!camera) { notice.value = "На этом устройстве используйте галерею."; return }
    try { await Router.push(camera) } catch {
      notice.value = "Камера недоступна. Проверьте разрешение и попробуйте снова."
    }
  }
  return UIScreen(UIScrollable(UIColumn(
    button("Назад", "scan-back", () => { generation++; busy.value = false; Router.pop() }),
    label("Фотографии комнаты", 28),
    label("Снимите комнату с разных углов, чтобы мебель была хорошо видна.", 16, muted),
    button("Выбрать из галереи", "scan-pick", () => { void pick() }, true),
    ...(camera ? [button("Открыть камеру", "scan-camera", () => { void capture() })] : []),
    label(() => `Добавлено ${photos.value.length} из 3`, 17).named("scan-count"),
    UIColumn(() => photos.value.map((file, index) => UIRow(
      UIImage(file).style({ width: 74, height: 64, borderRadius: 9 }),
      label(`Ракурс ${index + 1}`, 15).style({ flexGrow: 1 }),
      button("Убрать", `remove-photo-${index}`, () => {
        photos.value = photos.value.filter((_, i) => i !== index)
        notice.value = "Снимок убран."
      }),
    ).style({ gap: 10, padding: 8, alignItems: "center", borderWidth: 1, borderColor: line, borderRadius: 11 }))).style({ gap: 8 }),
    label(() => notice.value, 14, muted),
    UIColumn(button("Отправить на распознавание", "recognize", () => { void processPhotos() }, true),
      label("Снимки будут переданы настроенному серверу для расчёта.", 13, muted),
    ).style({ gap: 6, display: () => photos.value.length && !busy.value ? "flex" : "none" }),
    UIColumn(button("Прекратить ожидание", "scan-cancel", () => {
      generation++; busy.value = false; notice.value = "Ожидание прекращено. Сервер может завершить текущую обработку."
    })).style({ display: () => busy.value ? "flex" : "none" }),
  ).style({ width: "100%", maxWidth: 610, alignSelf: "center", padding: 20, gap: 14 })))
    .named("scan").onClose(() => { generation++; busy.value = false })
    .style({ backgroundColor: paper, pt: "safe-top", pb: "safe-bottom" })
}
