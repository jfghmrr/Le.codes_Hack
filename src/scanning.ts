/** Processing of a scan: upload, the real CV stages from ScanStatus, queue position, elapsed time, stop waiting
 *  (the job keeps running), cancel, and resuming after the app is reopened (the active scan_id is kept on the device). */
import { ApiError, cancelScan, scanRetryDelay, submitScan, toApiError, waitForScan, type FrameUpload } from "./api/rust"
import { validateProposal } from "./scene/validate"
import type { ScanCapture, ScanStage, ScanStatus } from "./scene/types"
import { describeError, plural, scanFailure } from "./review-copy"
import { reviewScreen } from "./review"
import type { ScanDestination } from "./server/types"
import { keyed } from "./review-ui"
import { PrimaryButton, ScreenHeader, SecondaryButton, card, color, icon, label, space } from "./ui"

const ACTIVE_KEY = "movelogic.scan.active.v2"

/** A scan this device submitted and has not finished with: it can be resumed after the app is reopened. */
export type ActiveScan = { scan_id: string; frames_total: number; created_at: string; target?: ScanDestination }

export function activeScan(): ActiveScan | null {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY)
    if (!raw) return null
    const value = JSON.parse(raw)
    if (!value || typeof value.scan_id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value.scan_id)) return null
    const target = value.target
    const validTarget = target && typeof target.space_id === "string" && typeof target.title === "string" &&
      (target.room_key === null || typeof target.room_key === "string")
    return { scan_id: value.scan_id, frames_total: Number(value.frames_total) || 0, created_at: String(value.created_at ?? ""),
      ...(validTarget ? { target } : {}) }
  } catch {
    return null
  }
}

export function rememberScan(status: ScanStatus, target?: ScanDestination): void {
  localStorage.setItem(ACTIVE_KEY, JSON.stringify({ scan_id: status.scan_id, frames_total: status.frames_total, created_at: status.created_at, target }))
}

/** Forgets the active scan (all of them, or only `scan_id` when it is the active one). */
export function forgetScan(scan_id?: string): void {
  if (!scan_id || activeScan()?.scan_id === scan_id) localStorage.removeItem(ACTIVE_KEY)
}

export const stageOrder: ScanStage[] = ["decode", "segmentation", "depth", "geometry", "registration", "fusion"]
export const stageNames: Record<ScanStage, string> = {
  decode: "Читаем снимки", segmentation: "Находим мебель", depth: "Оцениваем глубину",
  geometry: "Восстанавливаем пол и стены", registration: "Совмещаем ракурсы", fusion: "Собираем комнату",
}

const photos = (n: number) => `${n} ${plural(n, ["снимок", "снимка", "снимков"])}`

function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60
  const ss = String(s).padStart(2, "0")
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`
}

function queueText(status: ScanStatus | null): string {
  if (!status || status.state !== "queued") return ""
  if (status.queue_position === undefined) return "В очереди на обработку"
  return status.queue_position === 0 ? "Вы следующий в очереди" : `Перед вами в очереди: ${status.queue_position}`
}

type Phase = "upload" | "wait" | "error" | "failed" | "cancelled"
type Step = "done" | "current" | "pending"

export type ProcessingInput =
  | { kind: "new"; frames: FrameUpload[]; roomHint: ScanCapture["room_hint"] | null; target?: ScanDestination }
  | { kind: "resume"; scan_id: string; target?: ScanDestination }

export function processingScreen(input: ProcessingInput) {
  const files: Record<string, File> = {}
  if (input.kind === "new") for (const frame of input.frames) files[frame.frame_id] = frame.file
  let scanId: string | null = input.kind === "resume" ? input.scan_id : null
  const total = signal(input.kind === "new" ? input.frames.length : activeScan()?.frames_total ?? 0)
  const phase = signal<Phase>(input.kind === "new" ? "upload" : "wait")
  const status = signal<ScanStatus | null>(null)
  const errorText = signal("")
  const askCancel = signal(false)
  const retryAt = signal(0), retryAllowed = signal(true)
  const cancelling = signal(false)
  const startedAt = signal(Date.now())
  const now = signal(Date.now())
  const known = signal(scanId !== null)
  let generation = 0
  let submitting = false
  let alive = false, started = false
  let ticker: number | undefined
  let spin: { cancel(): void } | undefined

  const active = () => phase.value === "upload" || phase.value === "wait"
  const leave = () => { generation++; Router.pop() }

  const adopt = (next: ScanStatus) => {
    status.value = next
    total.value = next.frames_total
    const created = Date.parse(next.created_at)
    if (input.kind === "resume" && Number.isFinite(created) && created <= Date.now() && Date.now() - created < 86400000) startedAt.value = created
  }

  const openReview = (ready: ScanStatus) => {
    try {
      const checked = validateProposal(ready.result)
      if ("errors" in checked) {
        console.warn("scan result rejected", checked.errors.slice(0, 5).join("; "))
        errorText.value = "Сервер вернул результат, который приложение не может прочитать. Попробуйте позже или переснимите комнату."
        phase.value = "error"
        return
      }
      const scan_id = ready.scan_id
      void Router.replace(reviewScreen({ status: { ...ready, result: checked.value }, files, finish: () => forgetScan(scan_id), target: input.target }),
        { transition: "fade" })
    } catch (error) {
      console.warn("review did not open", String(error))
      errorText.value = "Не удалось открыть результат обработки. Попробуйте ещё раз."
      phase.value = "error"
    }
  }

  const finish = (final: ScanStatus) => {
    if (final.state === "ready") { openReview(final); return }
    if (final.state === "failed") { forgetScan(final.scan_id); errorText.value = scanFailure(final); phase.value = "failed" }
    if (final.state === "cancelled") { forgetScan(final.scan_id); phase.value = "cancelled" }
  }

  const run = async () => {
    if (submitting || !retryAllowed.peek() || Date.now() < retryAt.peek()) return
    const mine = ++generation
    const current = () => alive && mine === generation
    errorText.value = ""
    askCancel.value = false
    retryAt.value = 0
    try {
      let initial: ScanStatus | undefined
      if (!scanId) {
        if (input.kind !== "new") return
        phase.value = "upload"
        startedAt.value = Date.now()
        submitting = true
        let created: ScanStatus
        try { created = await submitScan(input.frames, input.roomHint) } finally { submitting = false }
        // The job exists even if the person left meanwhile: keep it so the scan screen can offer to resume it.
        rememberScan(created, input.target)
        scanId = created.scan_id
        known.value = true
        if (!current()) return
        adopt(created)
        initial = created
      }
      phase.value = "wait"
      const final = await waitForScan(scanId, { isCurrent: current, initial, onUpdate: next => { if (current()) adopt(next) } })
      if (!current()) return
      adopt(final)
      finish(final)
    } catch (error) {
      if (!current()) return
      if (error instanceof ApiError && error.code === "NOT_FOUND" && scanId) {
        forgetScan(scanId)
        errorText.value = "Скан не найден: его удалили или срок хранения истёк. Снимите комнату заново."
        phase.value = "failed"
        return
      }
      const failure = toApiError(error)
      if (failure.code === "RATE_LIMIT") {
        const delay = scanRetryDelay(failure)
        now.value = Date.now()
        retryAt.value = Date.now() + delay
        retryAllowed.value = failure.retryable
        errorText.value = !failure.retryable ? "Достигнут лимит сканирований. Снимки останутся на экране съёмки."
          : failure.message === "scans already in progress" ? "Предыдущее сканирование ещё выполняется. Вернитесь к снимкам, чтобы продолжить его, если оно доступно."
          : "Сервис занят. Повторить можно после паузы."
        phase.value = "error"
        return
      }
      errorText.value = input.kind === "new" && !scanId
        ? describeError(error, "Не удалось отправить снимки. Проверьте интернет и попробуйте ещё раз.")
        : describeError(error)
      phase.value = "error"
    }
  }

  const cancel = async () => {
    if (!scanId || cancelling.peek()) return
    const id = scanId
    generation++
    cancelling.value = true
    try {
      const after = await cancelScan(id)
      adopt(after)
      // Finished before the cancel arrived: the result exists, so show it (the review can delete the scan).
      if (after.state === "ready") { finish(after); return }
      forgetScan(id)
      phase.value = "cancelled"
    } catch (error) {
      errorText.value = describeError(error, "Не удалось отменить обработку. Попробуйте ещё раз.")
      phase.value = "error"
    } finally {
      cancelling.value = false
      askCancel.value = false
    }
  }

  const resend = () => { retryAllowed.value = true; retryAt.value = 0; scanId = null; known.value = false; status.value = null; void run() }

  const spinner = UIRow(icon("loader", color.accent, 26)).style({ width: 26, height: 26 })
  const headline = () => {
    const s = status.value
    switch (phase.value) {
      case "upload": return "Загружаем фотографии"
      case "wait": return !s ? "Проверяем состояние обработки" : s.state === "queued" ? "Ждём очереди" : "Создаём модель"
      case "error": return "Обработка прервалась"
      case "failed": return "Не удалось обработать снимки"
      case "cancelled": return "Обработка отменена"
    }
  }

  const stepRow = (title: string, step: Step, name: string, image: Parameters<typeof UIImage>[0]) => UIRow(
    UIImage(image).style({ width: 40, height: 40, flexShrink: 0 }),
    UIColumn(
      label(title, 14).style({ fontWeight: "600" }),
      label(step === "done" ? "Готово" : step === "current" ? "В процессе" : "Ожидает", 12, color.textSecondary),
    ).style({ flex: 1, gap: space.xxs }),
    step === "done" ? icon("check", color.textSecondary, 18) : null,
  ).named(name).style({ gap: space.sm, alignItems: "center", minHeight: 66, py: space.sm, borderBottomWidth: 1, borderColor: color.border })

  const stepStates = computed(() => {
    const s = status.value, p = phase.value
    const at = s?.stage ? stageOrder.indexOf(s.stage) : -1
    const uploaded: Step = p === "upload" ? "current" : known.value || s ? "done" : "pending"
    const buildingAt = stageOrder.indexOf("geometry")
    const recognition: Step = s?.state === "ready" || at >= buildingAt ? "done" : at >= 0 ? "current" : "pending"
    const building: Step = s?.state === "ready" ? "done" : at >= buildingAt ? "current" : "pending"
    return [uploaded, recognition, building]
  })
  const steps = UIColumn(keyed(() => stepStates.value.join(","), () => {
    const [uploaded, recognition, building] = stepStates.peek()
    return [
      stepRow("Загрузка фотографий", uploaded, "step-upload", asset("../assets/v64/processing-upload.svg")),
      stepRow("Распознавание мебели", recognition, "step-recognition", asset("../assets/v64/processing-recognition.svg")),
      stepRow("Построение сцены", building, "step-scene", asset("../assets/v64/processing-scene.svg")),
    ]
  })).style({ display: () => active() ? "flex" : "none" })

  const progress = UIColumn(
    UIImage(asset("../assets/v64/processing-room.svg")).style({ width: "100%", height: 218, objectFit: "contain",
      display: () => active() ? "flex" : "none" }),
    UIRow(
      UIColumn(
        label(headline, 27).named("processing-title").style({ fontWeight: "700" }),
        label("Обработка идёт на сервере.", 14, color.textSecondary).style({ display: () => active() ? "flex" : "none" }),
        label(() => {
          const current = status.value?.stage
          return [photos(total.value), current && stageNames[current], queueText(status.value), elapsed(now.value - startedAt.value)].filter(Boolean).join(" · ")
        }, 12, color.textSecondary)
          .named("processing-meta").style({ display: () => active() ? "flex" : "none" }),
      ).style({ flex: 1, gap: space.xxs }),
      UIColumn(spinner).style({ display: () => active() ? "flex" : "none" }),
    ).style({ gap: space.sm, alignItems: "center" }),
    steps,
  ).style({ gap: space.md })

  const waiting = UIColumn(
    UIColumn(SecondaryButton("Отменить", "processing-cancel", () => { askCancel.value = true }).style({ minHeight: 52 }))
      .style({ display: () => askCancel.value ? "none" : "flex" }),
    card(
      label(() => known.value ? "Что сделать с обработкой?" : "Снимки отправляются. Если покинуть экран, загрузка может завершиться в фоне.", 15),
      UIColumn(PrimaryButton("Отменить обработку", "processing-cancel-yes", () => { void cancel() }, "trash"))
        .style({ display: () => known.value && !cancelling.value ? "flex" : "none" }),
      UIColumn(SecondaryButton("Уйти, продолжить в фоне", "processing-stop", leave))
        .style({ display: () => cancelling.value ? "none" : "flex" }),
      SecondaryButton("Остаться", "processing-cancel-no", () => { askCancel.value = false }),
    ).style({ display: () => askCancel.value ? "flex" : "none", gap: space.xs }),
  ).style({ gap: space.sm, display: () => active() ? "flex" : "none" })

  const backTitle = input.kind === "new" ? "К снимкам" : "Назад"
  const problem = card(
    label(() => errorText.value, 15, color.error).named("processing-error"),
    UIColumn(PrimaryButton("Повторить", "processing-retry", () => { void run() }, "replace"))
      .style({ display: () => phase.value === "error" && retryAllowed.value && now.value >= retryAt.value ? "flex" : "none" }),
    label(() => retryAt.value > now.value ? `Фотографии и размеры сохранены. Повтор через ${Math.ceil((retryAt.value - now.value) / 1000)} с` : "",
      13, color.textSecondary).named("processing-cooldown"),
    UIColumn(PrimaryButton("Отправить снова", "processing-resend", resend, "replace"))
      .style({ display: () => phase.value === "failed" && input.kind === "new" ? "flex" : "none" }),
    UIColumn(SecondaryButton("Отменить обработку", "processing-cancel-error", () => { void cancel() }, "trash"))
      .style({ display: () => phase.value === "error" && known.value ? "flex" : "none" }),
    SecondaryButton(backTitle, "processing-leave", leave, "left"),
  ).style({ display: () => phase.value === "error" || phase.value === "failed" ? "flex" : "none", gap: space.sm })

  const cancelled = card(
    label("Обработка остановлена, результат не сохранится.", 15),
    label(input.kind === "new" ? "Снимки остались на экране съёмки — их можно отправить снова." : "Снимите комнату заново, когда будете готовы.",
      14, color.textSecondary),
    SecondaryButton(backTitle, "processing-done", leave, "left"),
  ).style({ display: () => phase.value === "cancelled" ? "flex" : "none", gap: space.sm })

  return UIScreen(
    ScreenHeader("Обработка", "processing-back", leave),
    UIScrollable(UIColumn(progress, waiting, problem, cancelled)
      .style({ width: "100%", maxWidth: 640, alignSelf: "center", padding: space.xl, gap: space.md, pb: space.section }))
      .style({ flex: 1 }),
  ).named("scan-processing").style({ backgroundColor: color.background, pt: "safe-top", pb: "safe-bottom" })
    .onOpen(() => {
      alive = true
      ticker = setInterval(() => { if (active() || retryAt.peek() > now.peek()) now.value = Date.now() }, 1000)
      spin = spinner.animateTo({ transform: ["rotate(0deg)", "rotate(360deg)"], duration: 950, easing: "linear", loop: true })
      if (!started) { started = true; void run() }
      else if (phase.peek() === "wait") void run()
    })
    .onClose(() => {
      alive = false
      generation++
      if (ticker !== undefined) clearInterval(ticker)
      spin?.cancel()
    })
}
