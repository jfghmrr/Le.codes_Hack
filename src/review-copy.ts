/** Russian copy and number formatting for capture, processing and review. Pure functions, no SDK globals. */
import { ApiError, errorMessage } from "./api/rust"
import type { Category, Dimensions, GeometryStatus, ProposalFrame, ProposalWarningCode, ScaleMethod, ScanStatus, SceneProposal } from "./scene/types"

/** errorMessage() of the API client, never throwing: the fallback covers an error it cannot describe. */
export function describeError(error: unknown, fallback = "Не удалось связаться с сервером. Попробуйте ещё раз."): string {
  try {
    const text = errorMessage(error)
    if (typeof text === "string" && text.trim()) return text
  } catch {
    // the fallback below is the message
  }
  return fallback
}

/** The error of a failed scan, in the same words as an API error with that code. */
export const scanFailure = (status: ScanStatus) => describeError(
  new ApiError(status.error?.code ?? "INTERNAL", status.error?.retryable ?? true, 200, status.error?.message),
  "Не удалось обработать снимки.")

export const categoryNames: Record<Category, string> = {
  sofa: "Диван", armchair: "Кресло", chair: "Стул", table: "Стол", desk: "Письменный стол", bed: "Кровать",
  wardrobe: "Шкаф", dresser: "Комод", nightstand: "Тумба", shelf: "Стеллаж", unknown: "Предмет",
}

/** Categories the person can pick for an object, in the order of the chips. */
export const pickableCategories: Category[] = ["sofa", "armchair", "chair", "table", "desk", "bed", "wardrobe", "dresser", "nightstand", "shelf"]

/** Typical sizes for an object the person adds by hand. It stays "по типовому размеру" until the person edits it. */
export const typicalSize: Record<Category, Dimensions> = {
  sofa: { width_m: 2.0, depth_m: 0.9, height_m: 0.85 },
  armchair: { width_m: 0.85, depth_m: 0.85, height_m: 0.9 },
  chair: { width_m: 0.5, depth_m: 0.52, height_m: 0.85 },
  table: { width_m: 1.2, depth_m: 0.75, height_m: 0.75 },
  desk: { width_m: 1.2, depth_m: 0.6, height_m: 0.75 },
  bed: { width_m: 1.6, depth_m: 2.05, height_m: 0.5 },
  wardrobe: { width_m: 1.2, depth_m: 0.6, height_m: 2.1 },
  dresser: { width_m: 1.0, depth_m: 0.5, height_m: 0.9 },
  nightstand: { width_m: 0.5, depth_m: 0.4, height_m: 0.55 },
  shelf: { width_m: 0.8, depth_m: 0.35, height_m: 1.8 },
  unknown: { width_m: 0.6, depth_m: 0.6, height_m: 0.8 },
}

export type Tone = "warning" | "accent"

/** Badge of a geometry status. Only measured or person-confirmed geometry is shown as reliable. */
export function statusBadge(status: GeometryStatus): { text: string; tone: Tone } {
  switch (status) {
    case "prior": return { text: "по типовому размеру", tone: "warning" }
    case "estimated": return { text: "оценка", tone: "warning" }
    case "partial": return { text: "частично", tone: "warning" }
    case "measured": return { text: "измерено", tone: "accent" }
    case "user_confirmed": return { text: "подтверждено", tone: "accent" }
    default: return { text: "нет данных", tone: "warning" }
  }
}

export const isUncertain = (status: GeometryStatus) => status !== "measured" && status !== "user_confirmed"

/** 2.05 → "2,05". */
export function metres(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits).replace(".", ",") : "—"
}

export const sizeText = (d: Dimensions) => `${metres(d.width_m)} × ${metres(d.depth_m)} × ${metres(d.height_m)} м`

/** "4,6", "4.6", " 4 " → number; anything else → null. */
export function parseMetres(text: string): number | null {
  const value = text.trim().replace(/\s+/g, "").replace(",", ".")
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(value)) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/** Russian plural: plural(3, ["предмет", "предмета", "предметов"]) → "предмета". */
export function plural(n: number, forms: [string, string, string]): string {
  const tens = Math.abs(n) % 100, ones = tens % 10
  if (tens > 10 && tens < 20) return forms[2]
  if (ones === 1) return forms[0]
  if (ones >= 2 && ones <= 4) return forms[1]
  return forms[2]
}

/** "по 1 снимку", "по 3 снимкам". */
const byFrames = (n: number) => `по ${n} ${n % 10 === 1 && n % 100 !== 11 ? "снимку" : "снимкам"}`

export const framesUsed = (proposal: SceneProposal) => proposal.frames.filter(frame => frame.pose.status !== "unregistered").length

export function reconstructionSummary(proposal: SceneProposal): string {
  const total = proposal.frames.length
  if (proposal.level === "L0" || !proposal.room.floor_polygon_xz) return "Пол и стены не восстановлены — укажите размер комнаты"
  if (proposal.level === "L1") return total > 1 ? `Комната оценена по одному снимку из ${total}` : "Комната оценена по одному снимку"
  return `Комната восстановлена ${byFrames(framesUsed(proposal))} из ${total}`
}

export function objectsSummary(count: number): string {
  return count ? `Найдено ${count} ${plural(count, ["предмет", "предмета", "предметов"])}` : "Мебель не найдена"
}

export function scaleSummary(method: ScaleMethod): string {
  switch (method) {
    case "monocular_metric_prior": return "Размер оценён по модели глубины — уточните одну длину"
    case "user_reference": return "Масштаб задан по вашему замеру"
    case "ar_session": return "Масштаб получен из AR-сессии"
    case "manual": return "Размер комнаты указан вами"
    default: return "Масштаб неизвестен — укажите размер комнаты"
  }
}

export function heightSummary(source: SceneProposal["room"]["height_source"], height: number): string {
  if (source === "ceiling_plane") return `Высота ${metres(height)} м — по потолку на снимках`
  if (source === "room_hint") return `Высота ${metres(height)} м — из ваших данных`
  return `Высота ${metres(height)} м — типовая, потолок не найден`
}

const qualityAdvice: Partial<Record<ProposalFrame["quality"]["flags"][number], string>> = {
  dark: "Добавьте света.",
  blurry: "Держите телефон неподвижно до окончания съёмки.",
  overexposed: "Смените угол, чтобы в кадре было меньше бликов.",
  no_floor: "Оставьте в кадре часть пола.",
  low_texture: "Включите в кадр угол комнаты и заметные детали.",
}

export function captureAdvice(code: ProposalWarningCode, frame?: ProposalFrame): string {
  switch (code) {
    case "duplicate_frames": return "Сделайте следующий снимок с другой точки."
    case "frames_unregistered": return "Оставьте на новом снимке часть того же пола и мебели, что на соседнем кадре."
    case "room_partial": return "Если часть комнаты не попала в кадр, снимите её, захватив часть предыдущего ракурса."
    case "low_quality_frame": return frame?.quality.flags.map(flag => qualityAdvice[flag]).filter(Boolean).join(" ") ?? ""
    default: return ""
  }
}

/** Plain-words text of a CV warning. `frame` is 1-based for people, `name` is the object's name. */
export function warningText(code: ProposalWarningCode, frame: number | null, name: string | null): string {
  const item = name ? `«${name}»` : "Предмет"
  switch (code) {
    case "no_objects": return "Мебель не найдена. Добавьте предметы вручную или переснимите комнату."
    case "scale_unverified": return "Масштаб не проверен. Измерьте одну стену рулеткой и введите длину."
    case "intrinsics_assumed": return "Параметры камеры неизвестны, поэтому размеры приблизительные."
    case "frames_unregistered": return frame
      ? `Снимок ${frame}: не удалось определить его положение относительно остальных. Некоторые предметы могут отсутствовать на плане.`
      : "Не удалось определить положение части снимков относительно остальных. Некоторые предметы могут отсутствовать на плане."
    case "floor_not_found": return "Пол не найден. Укажите размер комнаты."
    case "walls_not_found": return "Стены не найдены. Укажите размер комнаты."
    case "room_partial": return "Модель комнаты неполная. Проверьте, все ли препятствия есть на плане."
    case "duplicate_frames": return frame ? `Снимок ${frame} почти повторяет другой.` : "Есть почти одинаковые снимки."
    case "low_quality_frame": return frame ? `Качество снимка ${frame} снижено.` : "У части снимков снижено качество."
    case "object_outside_room": return `${item} оказался за стеной. Передвиньте его.`
    case "object_from_prior": return name ? `Размер «${name}» взят типовой. Уточните его.` : "Размер предмета взят типовой. Уточните его."
    case "possible_duplicate": return `${item} может быть найден дважды.`
  }
}
