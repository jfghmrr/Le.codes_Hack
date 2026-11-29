/** Capture of one room: 1–8 photos from the camera or the gallery, short tips, an optional known room size and the
 *  privacy notice, then processing (src/scanning.ts). An unfinished scan of this device is offered for resuming. */
import { ApiError, deleteScan, type FrameUpload } from "./api/rust"
import type { ScanCapture } from "./scene/types"
import { describeError, metres, parseMetres, plural } from "./review-copy"
import { activeScan, forgetScan, processingScreen } from "./scanning"
import type { ScanDestination } from "./server/types"
import { glyph } from "./review-ui"
import { Content, DetailScreen, Notice, PrimaryButton, ScreenHeader, SecondaryButton, StudioRoom, TextButton, TextField, card, color, icon, label, radius, space, type IconName } from "./ui"

export const MAX_PHOTOS = 8
/** Limits of POST /api/v2/scans (contracts/README.md). */
export const MAX_PHOTO_BYTES = 12 * 1024 * 1024
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024
/** Formats the server refuses; a name without an extension is left to the server to judge. */
const UNSUPPORTED = /\.(heic|heif|gif|bmp|tiff?|svg|avif|pdf|dng)$/i

const retakeIcon = assetIcon("lucide:refresh-cw")
/** cameraBackground with transparency: the camera preview shows through the controls. */
const overlay = "rgba(16, 17, 20, 0.72)"
const blank = SvgSource('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"></svg>')

export const captureTips = [
  "Идите вдоль стен и снимайте с разных точек.",
  "Соседние кадры должны перекрываться примерно на треть.",
  "Держите в кадре пол и углы стен.",
  "Включите свет и держите телефон неподвижно до конца съёмки.",
  "Уберите из кадра людей и избегайте бликов.",
]

type Photo = { file: File; source: "camera" | "gallery" }

const photosText = (n: number) => `${n} ${plural(n, ["снимок", "снимка", "снимков"])}`
const mebibytes = (bytes: number) => bytes < 0.1 * 1024 * 1024 ? "меньше 0,1" : (bytes / 1024 / 1024).toFixed(1).replace(".", ",")

function countHint(n: number): string {
  if (n === 0) return "Добавьте снимки комнаты"
  if (n < 3) return "Для точности лучше 3–6 снимков"
  if (n <= 6) return "Хорошее число снимков"
  return n < MAX_PHOTOS ? "Можно отправлять" : "Это предел — 8 снимков"
}

export function scanScreen(target?: ScanDestination, fromGallery = false) {
  const photos = signal<Photo[]>([])
  const notice = signal("")
  const error = signal<{ source: "size" | "scan"; text: string } | null>(null)
  const errorText = computed(() => error.value?.text ?? "")
  const setScanError = (text: string) => { error.value = text ? { source: "scan", text } : null }
  const hintOn = signal(false)
  const tipsOn = signal(false)
  const privacyOn = signal(false)
  const resume = signal(activeScan())
  const askDrop = signal(false)
  const dropping = signal(false)
  const cameraDenied = signal(false)
  const cameraHint = signal("")
  const wide = signal(device.width >= 768)

  const sizeDraft = ["", "", ""]
  const sizeSummary = signal("Необязательно")
  let sizeFields: UIInput[] = []
  const refreshSize = () => {
    const parts = sizeDraft.map(value => parseMetres(value))
    sizeSummary.value = parts[0] && parts[1]
      ? `${metres(parts[0], 1)} × ${metres(parts[1], 1)} м${parts[2] ? ` · высота ${metres(parts[2])} м` : ""}`
      : parts.map((value, index) => value ? `${["Ширина", "Длина", "Высота"][index]} ${metres(value)} м` : "").filter(Boolean).join(" · ") || "Необязательно"
  }
  const closeSize = () => {
    sizeFields.forEach((field, index) => { sizeDraft[index] = field.value; field.blur() })
    sizeFields = []
    refreshSize()
    revalidateSize()
  }
  const measurements = () => {
    const fieldFor = (id: string, example: string, index: number) => TextField(id, example, { value: sizeDraft[index] })
      .style({ type: "decimal", minHeight: 51, borderRadius: 10, fontSize: 15, px: 14 })
      .onChange(value => {
        sizeDraft[index] = value
        refreshSize()
        revalidateSize()
      })
    const width = fieldFor("hint-width", "4,6", 0)
    const depth = fieldFor("hint-depth", "3,8", 1)
    const height = fieldFor("hint-height", "2,7", 2)
    sizeFields = [width, depth, height]
    width.style({ enterKey: "next" }).onSubmit(() => depth.focus())
    depth.style({ enterKey: "next" }).onSubmit(() => height.focus())
    height.style({ enterKey: "done" })
    return UIColumn(
      label("Размер поможет точнее задать масштаб. Заполните то, что знаете.", 14, color.textSecondary),
      UIRow(
        UIColumn(label("Ширина, м", 13, color.textSecondary), width).style({ flex: 1, gap: space.xxs }),
        UIColumn(label("Длина, м", 13, color.textSecondary), depth).style({ flex: 1, gap: space.xxs }),
      ).style({ gap: space.xs }),
      UIColumn(label("Высота, м", 13, color.textSecondary), height).style({ gap: space.xxs }),
    ).style({ gap: space.xs })
  }

  const totalBytes = (list = photos.peek()) => list.reduce((sum, photo) => sum + photo.file.size, 0)

  /** The camera's corner shows the last photo: one image whose source follows the list. */
  const lastPhoto = UIImage(blank).style({ width: 52, height: 52, borderRadius: radius.control, objectFit: "cover",
    display: () => photos.value.length ? "flex" : "none" })
  const setPhotos = (next: Photo[]) => {
    photos.value = next
    lastPhoto.src = next.length ? next[next.length - 1].file : blank
  }

  /** Why a file cannot be sent, or null. `budget` is what is left of the 64 MiB of one scan. */
  const problemWith = (file: File, budget: number): string | null => {
    if (!(file.size > 0)) return "файл пустой"
    if (UNSUPPORTED.test(file.name)) return "формат не подходит, нужен JPEG, PNG или WebP"
    if (file.size > MAX_PHOTO_BYTES) return "больше 12 МиБ, выберите снимок поменьше"
    if (file.size > budget) return "вместе снимки весят больше 64 МиБ"
    return null
  }

  const append = (files: File[], source: Photo["source"]) => {
    const accepted: Photo[] = []
    const refused: string[] = []
    let budget = MAX_TOTAL_BYTES - totalBytes()
    let free = MAX_PHOTOS - photos.peek().length
    let overflow = 0
    for (const file of files) {
      if (free <= 0) { overflow++; continue }
      const reason = problemWith(file, budget)
      if (reason) { refused.push(`${file.name || "Снимок"}: ${reason}`); continue }
      accepted.push({ file, source })
      budget -= file.size
      free--
    }
    if (accepted.length) setPhotos([...photos.peek(), ...accepted])
    const shown = refused.slice(0, 2)
    if (refused.length > 2) shown.push(`Не подошли ещё ${refused.length - 2}`)
    if (overflow) shown.push(`Больше ${MAX_PHOTOS} снимков нельзя — не добавлено: ${overflow}`)
    setScanError(shown.join(". "))
    notice.value = accepted.length ? `Добавлено: ${photosText(accepted.length)}` : ""
  }

  const replaceAt = (index: number, file: File, source: Photo["source"]) => {
    const list = photos.peek()
    if (index < 0 || index >= list.length) { append([file], source); return }
    const reason = problemWith(file, MAX_TOTAL_BYTES - totalBytes() + list[index].file.size)
    if (reason) { setScanError(`${file.name || "Снимок"}: ${reason}`); return }
    setPhotos(list.map((photo, i) => i === index ? { file, source } : photo))
    setScanError("")
    notice.value = `Снимок ${index + 1} заменён`
  }

  const removeAt = (index: number) => {
    setPhotos(photos.peek().filter((_, i) => i !== index))
    setScanError("")
    notice.value = "Снимок убран"
  }

  const pickFromGallery = async (replace: number | null = null) => {
    setScanError("")
    notice.value = ""
    if (replace === null && photos.peek().length >= MAX_PHOTOS) {
      setScanError(`Уже ${MAX_PHOTOS} снимков — уберите один, чтобы добавить другой.`)
      return
    }
    try {
      if (replace !== null) {
        const file = await openFilePicker({ accept: "image/*" })
        if (file) replaceAt(replace, file, "gallery")
        else notice.value = "Выбор отменён"
        return
      }
      const files = await openFilePicker({ accept: "image/*", multiple: true })
      if (files.length) append(files, "gallery")
      else notice.value = "Выбор отменён"
    } catch {
      setScanError("Не удалось открыть галерею.")
    }
  }

  // ---- fullscreen camera --------------------------------------------------------------------------------------
  const camera = CameraView.supported ? CameraView() : null
  let cameraOpen = false, shooting = false
  const retakeAt = signal<number | null>(null)
  camera?.onOpen(() => { cameraOpen = true })
  camera?.onClose(() => { cameraOpen = false; retakeAt.value = null })

  const shoot = async () => {
    if (!camera || shooting || (retakeAt.peek() === null && photos.peek().length >= MAX_PHOTOS)) return
    shooting = true
    try {
      const file = await camera.takePhoto()
      if (!cameraOpen) return
      const index = retakeAt.peek()
      if (index !== null) {
        retakeAt.value = null
        replaceAt(index, file, "camera")
        Router.pop()
        return
      }
      append([file], "camera")
      const n = photos.peek().length
      cameraHint.value = n >= MAX_PHOTOS ? "Это 8-й снимок — больше нельзя" : captureTips[n % captureTips.length]
    } catch {
      cameraHint.value = "Камера не дала кадр. Попробуйте ещё раз."
    } finally {
      shooting = false
    }
  }

  camera?.widgets(
    UIWidget(UIRow(
      UIButton(icon("x", color.surface, 22)).named("camera-close").onClick(() => Router.pop())
        .style({ width: 48, height: 48, borderRadius: 24, backgroundColor: overlay, justifyContent: "center", alignItems: "center" }),
      label(() => retakeAt.value !== null ? `Переснимаем снимок ${retakeAt.value + 1}` : `${photos.value.length} из ${MAX_PHOTOS}`, 16, color.surface)
        .named("camera-count").style({ backgroundColor: overlay, px: space.sm, py: space.xs, borderRadius: radius.control, fontWeight: "600" }),
    ).style({ justifyContent: "space-between", alignItems: "center" })).style({ top: "safe-top", left: 16, right: 16, paddingTop: 8 }),
    UIWidget(UIColumn(
      label(() => cameraHint.value || captureTips[0], 14, color.surface).style({ textAlign: "center" }),
      UIRow(
        UIColumn(lastPhoto).style({ width: 56, height: 56, justifyContent: "center", alignItems: "center" }),
        UIButton(UIColumn().style({ width: 58, height: 58, borderRadius: 29, backgroundColor: color.surface, pointerEvents: "none" }))
          .named("camera-shutter").onClick(() => { void shoot() })
          .style({ width: 78, height: 78, borderRadius: 39, borderWidth: 4, borderColor: color.surface, justifyContent: "center",
            alignItems: "center", $pressed: { opacity: 0.6 },
            display: () => retakeAt.value !== null || photos.value.length < MAX_PHOTOS ? "flex" : "none" }),
        UIButton(label("Готово", 16, color.surface).style({ fontWeight: "600" })).named("camera-done").onClick(() => Router.pop())
          .style({ minWidth: 76, minHeight: 48, px: space.sm, borderRadius: radius.control, borderWidth: 1, borderColor: color.surface,
            justifyContent: "center", alignItems: "center" }),
      ).style({ justifyContent: "space-between", alignItems: "center" }),
    ).style({ width: "100%", maxWidth: 480, alignSelf: "center", padding: space.md, gap: space.sm, borderRadius: radius.sheet,
      backgroundColor: overlay })).style({ left: 12, right: 12, bottom: "safe-bottom", paddingBottom: 12 }),
  )

  const openCamera = async (retake: number | null = null) => {
    if (!camera) return
    setScanError("")
    notice.value = ""
    if (retake === null && photos.peek().length >= MAX_PHOTOS) {
      setScanError(`Уже ${MAX_PHOTOS} снимков — уберите один, чтобы снять другой.`)
      return
    }
    retakeAt.value = retake
    cameraHint.value = retake === null ? "" : "Снимите этот ракурс ещё раз"
    try {
      await Router.push(camera)
      cameraDenied.value = false
    } catch {
      retakeAt.value = null
      let denied = false
      try { denied = (await permissions.query("camera")) === "denied" } catch { denied = false }
      cameraDenied.value = denied
      setScanError(denied ? "Нет доступа к камере. Разрешите его в настройках или выберите снимки из галереи."
        : "Камера не открылась. Выберите снимки из галереи.")
    }
  }
  const retake = (index: number) => { if (camera) void openCamera(index); else void pickFromGallery(index) }
  const openGuide = () => {
    void Router.push(DetailScreen("scan-guide", ScreenHeader("Как снимать комнату", "scan-guide-back", () => Router.pop()), Content(620,
      label("Снимите комнату с 3–6 точек", 22),
      ...captureTips.map((tip, index) => card(label(`${index + 1}. ${tip}`, 16))),
      Notice("Известный размер одной стены или предмета поможет уточнить масштаб.", "ruler"),
      PrimaryButton("К съёмке", "scan-guide-done", () => Router.pop(), "right"),
    ), true))
  }
  const openPermission = () => {
    const useGallery = () => { Router.pop(undefined, { transition: "none" }); void pickFromGallery() }
    void Router.push(DetailScreen("camera-permission", ScreenHeader("Доступ к камере", "camera-permission-back", () => Router.pop()), Content(580,
      Notice("Разрешите доступ к камере в настройках, чтобы снимать комнату. Можно продолжить со снимками из галереи.", "camera"),
      PrimaryButton("Открыть настройки", "camera-settings", () => permissions.openSettings(), "settings"),
      SecondaryButton("Выбрать из галереи", "camera-permission-gallery", useGallery, "photos"),
    ), true))
  }

  // ---- known room size, sending -------------------------------------------------------------------------------
  type Hint = { ok: true; hint: ScanCapture["room_hint"] | null } | { ok: false; error: string }
  const roomHint = (): Hint => {
    const [width, depth, height] = sizeDraft.map((value, i) => sizeFields[i]?.value ?? value)
      .map(value => value.trim() ? parseMetres(value) : undefined)
    if (width === null || depth === null || height === null) return { ok: false, error: "Введите размеры числами, например 4,6." }
    if ([width, depth].some(v => v !== undefined && (v < 1 || v > 30))) return { ok: false, error: "Ширина и длина — от 1 до 30 м." }
    if (height !== undefined && (height < 1.8 || height > 6)) return { ok: false, error: "Высота — от 1,8 до 6 м." }
    const hint: NonNullable<ScanCapture["room_hint"]> = {}
    if (width !== undefined) hint.width_m = width
    if (depth !== undefined) hint.depth_m = depth
    if (height !== undefined) hint.height_m = height
    return { ok: true, hint: Object.keys(hint).length ? hint : null }
  }

  function revalidateSize() {
    if (error.peek()?.source !== "size") return
    const checked = roomHint()
    error.value = "error" in checked ? { source: "size", text: checked.error } : null
  }

  let openingProcessing = false
  const send = () => {
    if (openingProcessing) return
    const existing = activeScan()
    if (existing) {
      resume.value = existing
      setScanError("Сначала продолжите или удалите незавершённый скан.")
      return
    }
    setScanError("")
    notice.value = ""
    const list = photos.peek()
    if (!list.length) { setScanError("Добавьте хотя бы один снимок."); return }
    const checked = roomHint()
    if ("error" in checked) { error.value = { source: "size", text: checked.error }; return }
    const frames: FrameUpload[] = list.map((photo, i) => ({ frame_id: `f${i}`, file: photo.file, source: photo.source }))
    openingProcessing = true
    void Promise.resolve(Router.push(processingScreen({ kind: "new", frames, roomHint: checked.hint, target })))
      .catch(() => { openingProcessing = false })
  }

  const continueScan = () => {
    const scan = resume.peek()
    if (scan) void Router.push(processingScreen({ kind: "resume", scan_id: scan.scan_id, target: scan.target }))
  }
  const dropScan = async () => {
    const scan = resume.peek()
    if (!scan || dropping.peek()) return
    dropping.value = true
    try {
      await deleteScan(scan.scan_id)
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.code === "NOT_FOUND")) {
        setScanError(describeError(failure, "Не удалось удалить скан. Попробуйте ещё раз."))
        dropping.value = false
        askDrop.value = false
        return
      }
    }
    forgetScan(scan.scan_id)
    resume.value = null
    dropping.value = false
    askDrop.value = false
    notice.value = "Скан удалён с сервера"
  }

  // ---- layout -------------------------------------------------------------------------------------------------
  const resumeCard = card(
    UIRow(icon("scan", color.accent, 24), UIColumn(
      label("Есть незавершённый скан", 18),
      label(() => resume.value ? `${photosText(resume.value.frames_total)} на обработке или уже готовы к проверке` : "", 14, color.textSecondary),
    ).style({ flex: 1, gap: 2 })).style({ gap: space.sm, alignItems: "center" }),
    PrimaryButton("Продолжить", "resume-scan", continueScan, "right"),
    UIColumn(SecondaryButton("Удалить скан", "drop-scan", () => { askDrop.value = true }, "trash"))
      .style({ display: () => askDrop.value ? "none" : "flex" }),
    UIColumn(
      label("Удалить снимки и результат этого скана с сервера?", 14),
      UIRow(
        PrimaryButton("Удалить", "drop-scan-yes", () => { void dropScan() }).style({ flex: 1 }),
        SecondaryButton("Отмена", "drop-scan-no", () => { askDrop.value = false }).style({ flex: 1 }),
      ).style({ gap: space.xs }),
    ).style({ gap: space.xs, display: () => askDrop.value ? "flex" : "none" }),
  ).named("resume-card").style({ display: () => resume.value ? "flex" : "none", borderColor: color.accent })

  // A 44 px touch target around a small dark circle: the controls stay easy to hit and cover less of the photo.
  const tileButton = (child: UINode, name: string, action: () => void, place: "top" | "bottom") => UIButton(
    UIColumn(child).style({ width: 30, height: 30, borderRadius: 15, backgroundColor: overlay, justifyContent: "center",
      alignItems: "center", pointerEvents: "none" }),
  ).named(name).onClick(action).style({ position: "absolute", right: 0, ...(place === "top" ? { top: 0 } : { bottom: 0 }),
    width: 44, height: 44, justifyContent: "center", alignItems: "center", $pressed: { opacity: 0.6 } })

  const showPhoto = (photo: Photo, index: number) => {
    void Router.push(UIScreen(
      ScreenHeader(`Снимок ${index + 1}`, "scan-photo-back", () => Router.pop()),
      UIImage(photo.file).style({ width: "100%", flex: 1, objectFit: "contain", backgroundColor: color.sceneBackground }),
    ).named("scan-photo-preview").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" }))
  }
  const tile = (photo: Photo, i: number) => UIColumn(
    UIButton(UIColumn(UIImage(photo.file).style({ width: "100%", height: "100%", objectFit: "cover" }))
      .style({ width: "100%", height: "100%", pointerEvents: "none" }))
      .named(`preview-photo-${i}`).onClick(() => showPhoto(photo, i)).style({ width: "100%", height: "100%" }),
    label(`${i + 1}`, 12, color.surface).style({ position: "absolute", left: 8, top: 8, backgroundColor: overlay, px: 6, py: 1,
      borderRadius: 6, fontWeight: "700" }),
    tileButton(icon("x", color.surface, 16), `remove-photo-${i}`, () => removeAt(i), "top"),
    tileButton(glyph(retakeIcon, color.surface, 15), `retake-photo-${i}`, () => retake(i), "bottom"),
  ).named(`photo-${i}`).style({ position: "relative", aspectRatio: 168 / 124, overflow: "hidden", borderRadius: radius.control,
    backgroundColor: color.sceneBackground, width: () => wide.value ? "31.5%" : "48%" })

  const capture = UIColumn(
    UIColumn(StudioRoom(186)).style({ display: () => photos.value.length ? "none" : "flex" }),
    UIColumn(
      label(() => photos.value.length
        ? `${photos.value.length} ${plural(photos.value.length, ["ракурс", "ракурса", "ракурсов"])}`
        : "Снимите комнату", 27).style({ fontWeight: "700", lineHeight: 34 }),
      label(() => photos.value.length ? "Убедитесь, что мебель и стены хорошо видны."
        : "Можно добавить от 1 до 8 снимков. Для нескольких ракурсов лучше 3–6.", 14, color.textSecondary),
    ).style({ gap: 4 }),
    UIColumn(
      camera ? PrimaryButton("Открыть камеру", "scan-camera", () => { void openCamera() }, "camera") : null,
      (camera ? SecondaryButton : PrimaryButton)("Выбрать из галереи", "scan-pick", () => { void pickFromGallery() }, "photos"),
    ).style({ gap: space.xs, display: () => photos.value.length ? "none" : "flex" }),
    UIRow(
      label(() => `${photos.value.length} из ${MAX_PHOTOS}`, 20).named("scan-count"),
      label(() => countHint(photos.value.length), 14, () => photos.value.length > 0 && photos.value.length < 3 ? color.warning : color.textSecondary)
        .named("scan-count-hint").style({ flex: 1, textAlign: "right" }),
    ).style({ alignItems: "center", gap: space.sm }),
    // A loop, not .map: a mapped children binding keeps nodes per item, and a tile's number, name and handlers follow
    // its position, so every change renders the tiles anew.
    UIRow(() => {
      const tiles: UINode[] = []
      photos.value.forEach((photo, i) => { tiles.push(tile(photo, i)) })
      return tiles
    }).style({ gap: space.xs, flexWrap: "wrap" }),
    UIColumn(TextButton("Добавить кадры", "scan-add-gallery", () => { void pickFromGallery() }),
      camera ? TextButton("Снять ещё", "scan-add-camera", () => { void openCamera() }) : null)
      .style({ display: () => photos.value.length ? "flex" : "none" }),
    label(() => errorText.value, 14, color.error).named("scan-error").style({ display: () => errorText.value ? "flex" : "none" }),
    label(() => notice.value, 14, color.textSecondary).named("scan-notice").style({ display: () => notice.value && !errorText.value ? "flex" : "none" }),
    UIColumn(SecondaryButton("Как разрешить доступ", "open-camera-permission", openPermission, "settings"))
      .style({ display: () => cameraDenied.value ? "flex" : "none" }),
  ).style({ gap: space.md, width: () => wide.value ? "54%" : "100%" })

  const accordion = (title: string, id: string, glyph: IconName, open: Signal<boolean>, body: () => UINode,
    subtitle?: () => string, beforeClose?: () => void) => UIColumn(
    UIButton(UIRow(
      icon(glyph, color.accent, 18),
      UIColumn(label(title, 14).style({ fontWeight: "600" }), subtitle ? label(subtitle, 12, color.textSecondary) : null)
        .style({ flex: 1, gap: 2 }),
      UIColumn(icon("chevronDown", color.textSecondary, 12)).style({ display: () => open.value ? "none" : "flex" }),
      UIColumn(icon("chevronUp", color.textSecondary, 12)).style({ display: () => open.value ? "flex" : "none" }),
    ).style({ width: "100%", gap: space.sm, alignItems: "center" })).named(id)
      .onClick(() => {
        if (open.peek()) beforeClose?.()
        open.value = !open.peek()
      })
      .style({ minHeight: 48, alignItems: "center", justifyContent: "center", $pressed: { opacity: 0.66 } }),
    UIColumn(() => open.value ? [UIColumn(body()).style({ pb: space.sm })] : []),
  ).style({ borderBottomWidth: 1, borderColor: color.borderSubtle })

  const details = UIColumn(
    accordion("Как правильно снимать", "scan-tips", "lightbulb", tipsOn, () => UIColumn(
      ...captureTips.map(tip => label(tip, 14, color.textSecondary)),
      SecondaryButton("Подробная инструкция", "open-scan-guide", openGuide, "right"),
    ).style({ gap: space.xs })),
    accordion("Размеры комнаты", "room-hint-toggle", "ruler", hintOn, measurements, () => sizeSummary.value, closeSize),
    accordion("Что будет со снимками", "scan-privacy-toggle", "shield", privacyOn, () =>
      label("Снимки уйдут на сервер MoveLogic только для обработки. Оригиналы удаляются после неё, уменьшенные превью хранятся до 7 дней. "
        + "Фотографии и результат сканирования приватны. В галерею можно опубликовать только выбранный вариант расстановки без исходных снимков.",
      14, color.textSecondary).named("scan-privacy")),
  ).style({ width: () => wide.value ? "42%" : "100%", borderTopWidth: 1, borderColor: color.border })
  const footer = UIColumn(UIColumn(
    PrimaryButton("Обработать фотографии", "scan-send", send),
    label(() => `${photosText(photos.value.length)} · ${mebibytes(totalBytes(photos.value))} МиБ из 64`, 12, color.textSecondary)
      .style({ textAlign: "center" }),
  ).style({ width: "100%", maxWidth: 1040, alignSelf: "center", gap: space.xxs }))
    .style({ display: () => photos.value.length ? "flex" : "none", px: space.xl, py: space.xs,
      backgroundColor: color.background, borderTopWidth: 1, borderColor: color.borderSubtle })

  const onResize = (width: number) => { wide.value = width >= 768 }
  let openPicker = fromGallery
  return UIScreen(
    UIColumn(ScreenHeader(() => photos.value.length ? "Проверка кадров" : "Съёмка комнаты", "scan-back", () => Router.pop())).style({ pt: "safe-top" }),
    UIScrollable(UIColumn(
      resumeCard,
      UIColumn(capture, details).style({ gap: space.md, alignItems: "flex-start", justifyContent: "space-between",
        flexDirection: () => wide.value ? "row" : "column" }),
    ).style({ width: "100%", maxWidth: 1040, alignSelf: "center", padding: space.xl, gap: space.md, pb: space.lg }))
      .named("scan-scroll").style({ flex: 1, minHeight: 0, keyboardDismissMode: "interactive" }),
    footer,
  ).named("scan").style({ backgroundColor: color.background, pb: "safe-bottom" })
    .onOpen(() => {
      openingProcessing = false
      resume.value = activeScan()
      askDrop.value = false
      onResize(device.width)
      device.addEventListener("resize", onResize)
      if (openPicker) { openPicker = false; void pickFromGallery() }
    })
    .onClose(() => device.removeEventListener("resize", onResize))
}
