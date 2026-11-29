/** Client of the MoveLogic Rust API v2 (contracts/README.md). Bearer tokens come from the LeCodes server function apiToken(). */
import type { PlanResult, PlannerRect, Pose, ScanCapture, ScanStatus } from "../scene/types"
import type { ApiTokenGrant } from "../server/types"
import { apiToken } from "../server/auth.server"
import { planInPreview } from "../server/planner.server"
import { EXTENDED_PROPOSALS_ENABLED, problemsOf, validatePlanResult, validateScanStatus, type Validated } from "../scene/validate"
import { UUID_PATTERN, isObject } from "../scene/check"
import { DEFAULT_API_BASE, normalizeApiBase } from "./address"

export { normalizeApiBase } from "./address"

/** Typed failure of an API call; `code` follows contracts/README.md, status 0 = network. */
export class ApiError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly status: number, message?: string) { super(message ?? code) }
}

/*
 * Codes beyond contracts/README.md, all with status 0 unless the server answered:
 *   OFFLINE         no answer: no connection, unreachable host, request timeout
 *   BAD_RESPONSE    the answer is not JSON or does not match the contract
 *   CANCELLED       scan error code of contracts/scan-status.schema.json; also waitForScan stopped before any status
 */

const OVERRIDE_KEY = "movelogic.api.base"
const UPLOAD_TIMEOUT_MS = 120000
const REQUEST_TIMEOUT_MS = 10000
const PLANNER_TIMEOUT_MS = 15000
const TOKEN_REFRESH_MARGIN_MS = 60000
const MAX_FRAME_BYTES = 12 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_POLL_FAILURES = 8
const FRAME_ID = /^f[0-9]{1,2}$/

const STATUS_CODES: Record<number, string> = {
  400: "INVALID_INPUT", 401: "UNAUTHENTICATED", 403: "UNAUTHENTICATED", 404: "NOT_FOUND", 408: "TIMEOUT", 409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE", 415: "UNSUPPORTED_MEDIA", 422: "INVALID_INPUT", 429: "RATE_LIMIT", 504: "TIMEOUT",
}
const RETRYABLE = new Set(["OFFLINE", "RATE_LIMIT", "TIMEOUT", "RECOGNITION_UNAVAILABLE", "INTERNAL"])

// ---- Base URL ---------------------------------------------------------------------------------------------------

function overrideBase(): string | null {
  try {
    const value = localStorage.getItem(OVERRIDE_KEY)
    return value ? normalizeApiBase(value) : null
  } catch { return null }
}

function configuredBase(): string | null {
  try { return normalizeApiBase(env.PUBLIC_MOVELOGIC_API) } catch { return null }
}

/** Base URL: the PUBLIC_MOVELOGIC_API project key, overridable on this device for development. */
export function apiBase(): string {
  return overrideBase() ?? configuredBase() ?? tokens.peek()?.api_base ?? ""
}

export function setApiBaseOverride(url: string | null): boolean {
  try {
    if (url === null || url.trim() === "") {
      localStorage.removeItem(OVERRIDE_KEY)
      return true
    }
    const normalized = normalizeApiBase(url)
    if (!normalized) return false
    localStorage.setItem(OVERRIDE_KEY, normalized)
    return true
  } catch { return false }
}

// ---- Errors -----------------------------------------------------------------------------------------------------

/** ApiError from an HTTP answer: the contract's error envelope when present, else the status. */
export function errorFromResponse(status: number, text: string): ApiError {
  if (status === 0) return new ApiError("OFFLINE", true, 0, "no response")
  let envelope: unknown = null
  try { envelope = JSON.parse(text) } catch { /* not JSON: fall back to the status */ }
  const error = isObject(envelope) && isObject(envelope.error) ? envelope.error : null
  const fallback = STATUS_CODES[status] ?? (status >= 500 ? "INTERNAL" : "INVALID_INPUT")
  const code = error && typeof error.code === "string" && /^[A-Z][A-Z_]{1,39}$/.test(error.code) ? error.code : fallback
  const retryable = error && typeof error.retryable === "boolean" ? error.retryable : RETRYABLE.has(code)
  const message = error && typeof error.message === "string" ? error.message.slice(0, 200) : `HTTP ${status}`
  return new ApiError(code, retryable, status, message)
}

/** Any failure as an ApiError: server-function RpcError by its status, other exceptions as INTERNAL. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (error instanceof RpcError) {
    const code = error.status === 0 ? "OFFLINE" : STATUS_CODES[error.status] ?? (error.status >= 500 ? "INTERNAL" : "INVALID_INPUT")
    return new ApiError(code, RETRYABLE.has(code), error.status, error.message)
  }
  return new ApiError("INTERNAL", false, 0, error instanceof Error ? error.message : String(error))
}

/** The LeCodes fetch response has no headers. Use conservative delays for known admission failures. */
export function scanRetryDelay(error: ApiError): number {
  if (error.code !== "RATE_LIMIT" || !error.retryable) return 0
  if (error.message === "scans already in progress") return 10_000
  if (error.message === "too many uploads in progress") return 2_000
  return 30_000
}

const COPY: Record<string, string> = {
  INVALID_INPUT: "Сервер не принял данные. Проверьте их и повторите.",
  UNSUPPORTED_MEDIA: "Не удалось прочитать снимок. Подойдут JPEG, PNG или WebP.",
  PAYLOAD_TOO_LARGE: "Снимки слишком большие: до 12 МБ каждый и до 64 МБ вместе.",
  PHOTO_LIMIT: "Нужно от 1 до 8 снимков.",
  UNAUTHENTICATED: "Не удалось подтвердить доступ. Повторите попытку.",
  NOT_FOUND: "Данные не найдены. Возможно, они удалены или устарели.",
  CONFLICT: "Этот запрос уже отправлен с другими данными. Начните заново.",
  RATE_LIMIT: "Слишком много запросов. Подождите минуту и повторите.",
  RECOGNITION_UNAVAILABLE: "Распознавание сейчас недоступно. Повторите позже.",
  TIMEOUT: "Сервер не успел обработать запрос. Повторите попытку.",
  INTERNAL: "Сервер не смог выполнить запрос. Повторите позже.",
  CANCELLED: "Обработка отменена.",
  OFFLINE: "Сервер MoveLogic недоступен. Повторите попытку чуть позже.",
  NOT_CONFIGURED: "Адрес сервера не настроен.",
  BAD_RESPONSE: "Сервер прислал неожиданный ответ. Повторите позже.",
}
const UNKNOWN_FAILURE = "Что-то пошло не так. Повторите попытку."

/** Short Russian message for any error thrown by this module or the network. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof RpcError) {
    const code = toApiError(error).code
    if (code === "OFFLINE" && !online.value) return "Нет подключения к интернету. Подключитесь и повторите."
    return COPY[code] ?? UNKNOWN_FAILURE
  }
  return UNKNOWN_FAILURE
}

// ---- API token --------------------------------------------------------------------------------------------------

export type TokenGrant = { token: string; expires_at_ms: number; api_base: string | null }

/** The grant's expires_at is unix seconds (the mlt1 payload's exp); a value in milliseconds is accepted too. */
export function expiryMs(expires_at: number): number {
  return expires_at > 1e11 ? expires_at : expires_at * 1000
}

/** Token cache: reused until a minute before expiry, one shared request while refreshing. */
export function createTokenCache(source: () => Promise<ApiTokenGrant>, now: () => number = () => Date.now()) {
  let current: TokenGrant | null = null
  let pending: Promise<TokenGrant> | null = null
  const load = (): Promise<TokenGrant> => {
    if (pending) return pending
    const request = (async () => {
      let grant: ApiTokenGrant
      try { grant = await source() } catch (error) { throw toApiError(error) }
      if (!isObject(grant) || typeof grant.token !== "string" || !/^mlt1\.\S{1,4090}$/.test(grant.token) ||
          typeof grant.expires_at !== "number" || !Number.isFinite(grant.expires_at)) {
        throw new ApiError("BAD_RESPONSE", false, 0, "invalid API token grant")
      }
      current = {
        token: grant.token,
        expires_at_ms: expiryMs(grant.expires_at),
        api_base: typeof grant.api_base === "string" ? normalizeApiBase(grant.api_base) : null,
      }
      return current
    })()
    pending = request
    const settle = () => { if (pending === request) pending = null }
    request.then(settle, settle)
    return request
  }
  return {
    get(force = false): Promise<TokenGrant> {
      if (!force && current && now() < current.expires_at_ms - TOKEN_REFRESH_MARGIN_MS) return Promise.resolve(current)
      if (force) current = null
      return load()
    },
    forget(): void { current = null },
    peek(): TokenGrant | null { return current },
  }
}

/** Sends with the cached token; on 401 forgets it, mints a new one and sends once more. */
export async function withAuthRetry<R extends { status: number }>(send: (token: string) => Promise<R>,
  cache: { get(force?: boolean): Promise<{ token: string }>; forget(): void }): Promise<R> {
  const first = await send((await cache.get()).token)
  if (first.status !== 401) return first
  cache.forget()
  return send((await cache.get(true)).token)
}

const tokens = createTokenCache(() => apiToken())

/** Drops the cached API token, e.g. after sign-in or sign-out; the next call mints a new one. */
export function forgetApiToken(): void { tokens.forget() }

// ---- Transport --------------------------------------------------------------------------------------------------

async function resolveBase(): Promise<string> {
  const known = apiBase()
  if (known) return known
  const grant = await tokens.get()
  return grant.api_base ?? DEFAULT_API_BASE
}

export const apiHealth = signal<"checking" | "ready" | "unavailable">("checking")
let healthCheck = 0
/** Public startup health check. It never sends an auth token or blocks navigation. */
export async function refreshApiHealth() {
  const id = ++healthCheck
  apiHealth.value = "checking"
  let ready = false
  try {
    const response = await fetch(`${apiBase() || DEFAULT_API_BASE}/health`, { timeout: 5_000 })
    ready = response.status === 200
  } catch { /* a failed probe stays separate from account and routing state */ }
  if (id === healthCheck) apiHealth.value = ready ? "ready" : "unavailable"
}

const bodyText = (response: FetchResponse) => {
  try { return response.text() } catch { return "" }
}

async function send(method: "GET" | "POST" | "DELETE", path: string, body: (() => string | FormData) | null,
  timeout: number, accepted: number[]): Promise<{ response: FetchResponse; base: string }> {
  const base = await resolveBase()
  const response = await withAuthRetry(async token => {
    const payload = body ? body() : undefined
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" }
    if (typeof payload === "string") headers["Content-Type"] = "application/json"
    try {
      return await fetch(base + path, { method, headers, body: payload, timeout })
    } catch (error) {
      throw new ApiError("OFFLINE", true, 0, error instanceof Error ? error.message : String(error))
    }
  }, tokens)
  if (!accepted.includes(response.status)) throw errorFromResponse(response.status, bodyText(response))
  return { response, base }
}

function parseText<T>(text: string, status: number, validate: (value: unknown) => Validated<T>): T {
  let value: unknown
  try { value = JSON.parse(text) } catch {
    throw new ApiError("BAD_RESPONSE", false, status, "response is not JSON")
  }
  const checked = validate(value)
  if (!checked.ok) throw new ApiError("BAD_RESPONSE", false, status, problemsOf(checked).slice(0, 3).join("; "))
  return (checked as { ok: true; value: T }).value
}

const parse = <T>(response: FetchResponse, validate: (value: unknown) => Validated<T>): T =>
  parseText(bodyText(response), response.status, validate)

// ---- Scans ------------------------------------------------------------------------------------------------------

/** UUID v4 text. The app runtime has no crypto API; Math.random is the randomness it offers. */
export function uuidV4(random: () => number = Math.random): string {
  const bytes: number[] = []
  for (let i = 0; i < 16; i++) bytes.push(Math.floor(random() * 256) & 255)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.map(byte => byte.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function scanPath(scan_id: string, suffix = ""): string {
  if (typeof scan_id !== "string" || !UUID_PATTERN.test(scan_id)) throw new ApiError("INVALID_INPUT", false, 0, "scan_id is not a UUID")
  return `/api/v2/scans/${scan_id}${suffix}`
}

/**
 * Query of every request answered with a ScanStatus: asks for SceneProposal v3 (extended categories) when the flag is
 * on. An API that predates v3 ignores the parameter and answers v2, which the app still accepts.
 */
export function proposalQuery(extended: boolean = EXTENDED_PROPOSALS_ENABLED): string {
  return extended ? "?proposal_version=3" : ""
}

/** Preview URLs relative to the API become absolute, so image views can load them. */
function withPreviews(status: ScanStatus, base: string): ScanStatus {
  return {
    ...status,
    previews: status.previews.map(preview => ({
      ...preview,
      url: /^https?:\/\//i.test(preview.url) ? preview.url : `${base}${preview.url.startsWith("/") ? "" : "/"}${preview.url}`,
    })),
  }
}

function readStatus(response: FetchResponse, base: string, scan_id?: string): ScanStatus {
  const status = parse(response, validateScanStatus)
  if (scan_id !== undefined && status.scan_id.toLowerCase() !== scan_id.toLowerCase()) {
    throw new ApiError("BAD_RESPONSE", false, response.status, "scan_id differs from the request")
  }
  return withPreviews(status, base)
}

function roomHintOf(hint: ScanCapture["room_hint"] | null): ScanCapture["room_hint"] | undefined {
  if (!hint) return undefined
  const out: NonNullable<ScanCapture["room_hint"]> = {}
  const take = (key: "width_m" | "depth_m" | "height_m", min: number, max: number) => {
    const value = hint[key]
    if (value === undefined || value === null) return
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      throw new ApiError("INVALID_INPUT", false, 0, `room_hint.${key} out of range`)
    }
    out[key] = value
  }
  take("width_m", 1, 30)
  take("depth_m", 1, 30)
  take("height_m", 1.8, 6)
  return Object.keys(out).length ? out : undefined
}

function checkFrames(frames: FrameUpload[]) {
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > 8) throw new ApiError("PHOTO_LIMIT", false, 0, "1 to 8 frames")
  const ids = new Set<string>()
  let total = 0
  for (const frame of frames) {
    if (!frame || typeof frame.frame_id !== "string" || !FRAME_ID.test(frame.frame_id) || ids.has(frame.frame_id)) {
      throw new ApiError("INVALID_INPUT", false, 0, "frame_id must be unique and match f0…f99")
    }
    if (frame.source !== "camera" && frame.source !== "gallery" && frame.source !== "ar") {
      throw new ApiError("INVALID_INPUT", false, 0, "unknown frame source")
    }
    const size = frame.file ? frame.file.size : 0
    if (!Number.isInteger(size) || size < 1) throw new ApiError("UNSUPPORTED_MEDIA", false, 0, "empty frame file")
    if (size > MAX_FRAME_BYTES) throw new ApiError("PAYLOAD_TOO_LARGE", false, 0, "frame over 12 MiB")
    total += size
    ids.add(frame.frame_id)
  }
  if (total > MAX_TOTAL_BYTES) throw new ApiError("PAYLOAD_TOO_LARGE", false, 0, "frames over 64 MiB in total")
}

/** request_id of the last upload that failed with a retryable error, reused when the same frames are sent again. */
let pendingUpload: { frames: FrameUpload[]; hint: string; request_id: string } | null = null
let activeUpload: Promise<ScanStatus> | null = null

export type FrameUpload = { frame_id: string; file: File; source: "camera" | "gallery" | "ar" }
export async function submitScan(frames: FrameUpload[], roomHint: ScanCapture["room_hint"] | null): Promise<ScanStatus> {
  checkFrames(frames)
  const room_hint = roomHintOf(roomHint)
  const hint = JSON.stringify(room_hint ?? null)
  const same = pendingUpload?.hint === hint && pendingUpload.frames.length === frames.length
    && frames.every((frame, i) => {
      const previous = pendingUpload?.frames[i]
      return previous?.frame_id === frame.frame_id && previous.source === frame.source && previous.file === frame.file
    })
  if (activeUpload) {
    if (same) return activeUpload
    throw new ApiError("RATE_LIMIT", true, 429, "too many uploads in progress")
  }
  const request_id = same && pendingUpload ? pendingUpload.request_id : uuidV4()
  pendingUpload = { frames: [...frames], hint, request_id }
  const capture: ScanCapture = {
    schema_version: 2,
    request_id,
    frames: frames.map((frame, order) => ({ frame_id: frame.frame_id, order, source: frame.source, byte_size: frame.file.size })),
    ...(room_hint ? { room_hint } : {}),
  }
  const form = () => {
    const data = new FormData()
    data.append("capture", JSON.stringify(capture))
    for (const frame of frames) data.append("frame", frame.file, frame.frame_id)
    return data
  }
  activeUpload = (async () => {
    try {
      const { response, base } = await send("POST", `/api/v2/scans${proposalQuery()}`, form, UPLOAD_TIMEOUT_MS, [200, 202])
      const status = readStatus(response, base)
      pendingUpload = null
      return status
    } catch (error) {
      const failure = toApiError(error)
      if (!failure.retryable) pendingUpload = null
      throw failure
    } finally { activeUpload = null }
  })()
  return activeUpload
}

export async function getScan(scan_id: string): Promise<ScanStatus> {
  const path = scanPath(scan_id) + proposalQuery()
  const { response, base } = await send("GET", path, null, REQUEST_TIMEOUT_MS, [200])
  return readStatus(response, base, scan_id)
}

/** Delay before the next poll: the server's poll_after_ms (at least 0.5 s) with ±10 % jitter. */
export function pollDelay(poll_after_ms: number, random: () => number = Math.random): number {
  const base = Math.min(60000, Math.max(500, poll_after_ms))
  return Math.round(base * (0.9 + 0.2 * random()))
}

/** Delay after the n-th consecutive failure: 1, 2, 4, 8, 16 s, then 20 s, with jitter, never above 20 s. */
export function backoffDelay(failures: number, random: () => number = Math.random): number {
  const base = Math.min(20000, 1000 * 2 ** Math.max(0, failures - 1))
  return Math.round(Math.min(20000, base * (0.8 + 0.4 * random())))
}

function sleep(ms: number, isCurrent: () => boolean): Promise<void> {
  const end = Date.now() + ms
  return new Promise(resolve => {
    const tick = () => {
      const left = end - Date.now()
      if (left <= 0 || !isCurrent()) resolve()
      else setTimeout(tick, Math.min(250, left))
    }
    tick()
  })
}

const TERMINAL = new Set(["ready", "failed", "cancelled"])

/**
 * Polls with the server's poll_after_ms plus jitter and backoff on network errors until a terminal state or !isCurrent().
 * Resolves with the terminal status, or with the last status seen once isCurrent() turns false (it rejects with
 * CANCELLED if no status came before that). A non-retryable error, or the 8th retryable failure in a row, rejects.
 */
export async function waitForScan(scan_id: string, options: { onUpdate: (status: ScanStatus) => void; isCurrent: () => boolean; initial?: ScanStatus }): Promise<ScanStatus> {
  scanPath(scan_id)
  let last: ScanStatus | null = options.initial ?? null
  if (last && TERMINAL.has(last.state)) return last
  if (last) await sleep(pollDelay(last.poll_after_ms), options.isCurrent)
  let failures = 0
  while (options.isCurrent()) {
    let status: ScanStatus | null = null
    let throttleDelay = 0
    try {
      status = await getScan(scan_id)
    } catch (error) {
      const failure = toApiError(error)
      failures++
      if (!failure.retryable || failures >= MAX_POLL_FAILURES) throw failure
      throttleDelay = scanRetryDelay(failure)
    }
    if (status) {
      failures = 0
      last = status
      if (!options.isCurrent()) break
      options.onUpdate(status)
      if (TERMINAL.has(status.state)) return status
    }
    await sleep(status ? pollDelay(status.poll_after_ms) : Math.max(throttleDelay, backoffDelay(failures)), options.isCurrent)
  }
  if (last) return last
  throw new ApiError("CANCELLED", false, 0, "polling stopped before the first status")
}

export async function cancelScan(scan_id: string): Promise<ScanStatus> {
  const path = scanPath(scan_id, "/cancel") + proposalQuery()
  const { response, base } = await send("POST", path, null, REQUEST_TIMEOUT_MS, [200, 202])
  return readStatus(response, base, scan_id)
}

/** Deletes frames, previews and the result; a scan that is already gone counts as deleted. */
export async function deleteScan(scan_id: string): Promise<void> {
  const path = scanPath(scan_id)
  await send("DELETE", path, null, REQUEST_TIMEOUT_MS, [200, 202, 204, 404])
}

/** Moves this session's guest scans to the signed-in account; mints a fresh token first (it must carry the uid). */
export async function claimScans(): Promise<number> {
  tokens.forget()
  const { response } = await send("POST", "/api/v2/scans/claim", null, REQUEST_TIMEOUT_MS, [200])
  return parse(response, (value): Validated<number> =>
    isObject(value) && typeof value.claimed === "number" && Number.isInteger(value.claimed) && value.claimed >= 0
      ? { ok: true, value: value.claimed } : { ok: false, errors: ["claimed: ожидается целое число ≥ 0"] })
}

// ---- Planner ----------------------------------------------------------------------------------------------------

export type PlanMoveInput = { room_width_m: number; room_depth_m: number; object_id: string; object: PlannerRect; goal: Pose; obstacles: PlannerRect[] }
export type PlanSequenceInput = { room_width_m: number; room_depth_m: number; objects: { object_id: string; rect: PlannerRect; goal: Pose | null }[] }

const pose = (value: Pose): Pose => ({ x: value.x, z: value.z, yaw_deg: value.yaw_deg })
const rect = (value: PlannerRect): PlannerRect => ({ pose: pose(value.pose), width_m: value.width_m, depth_m: value.depth_m })

function allFinite(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(allFinite)
  if (isObject(value)) return Object.keys(value).every(key => allFinite(value[key]))
  return true
}

/** Bodies follow backend/src/planner.rs, which reads `schema_version: 1` and refuses unknown fields. */
async function plan(operation: "move" | "sequence", body: Record<string, unknown>): Promise<PlanResult> {
  if (!allFinite(body)) throw new ApiError("INVALID_INPUT", false, 0, "planner input has a non-finite number")
  const json = JSON.stringify({ schema_version: 1, ...body })
  const path = operation === "move" ? "/api/v2/planner/plan" : "/api/v2/planner/sequence"
  try {
    const { response } = await send("POST", path, () => json, PLANNER_TIMEOUT_MS, [200])
    return parse(response, validatePlanResult)
  } catch (error) {
    if (device.platform !== "web" || overrideBase() || !(error instanceof ApiError) || error.code !== "OFFLINE") throw error
  }
  const result = await withAuthRetry(token => planInPreview(operation, json, token), tokens)
  if (result.status !== 200) throw errorFromResponse(result.status, result.text)
  return parseText(result.text, result.status, validatePlanResult)
}

export async function planMove(input: PlanMoveInput): Promise<PlanResult> {
  return plan("move", {
    room_width_m: input.room_width_m, room_depth_m: input.room_depth_m, object_id: input.object_id,
    object: rect(input.object), goal: pose(input.goal), obstacles: input.obstacles.map(rect),
  })
}

export async function planSequence(input: PlanSequenceInput): Promise<PlanResult> {
  return plan("sequence", {
    room_width_m: input.room_width_m, room_depth_m: input.room_depth_m,
    objects: input.objects.map(item => ({ object_id: item.object_id, rect: rect(item.rect), goal: item.goal ? pose(item.goal) : null })),
  })
}
