/** Unit cases for src/api/rust.ts that need no network: error mapping, copy, base URL, ids, delays, token cache. */
import { ApiError, apiBase, backoffDelay, createTokenCache, errorFromResponse, errorMessage, expiryMs, normalizeApiBase, pollDelay, scanRetryDelay,
  setApiBaseOverride, toApiError, uuidV4, withAuthRetry } from "../src/api/rust"
import type { Suite } from "./suite"

const CONTRACT_CODES = ["INVALID_INPUT", "UNSUPPORTED_MEDIA", "PAYLOAD_TOO_LARGE", "PHOTO_LIMIT", "UNAUTHENTICATED", "NOT_FOUND",
  "CONFLICT", "RATE_LIMIT", "RECOGNITION_UNAVAILABLE", "TIMEOUT", "INTERNAL", "CANCELLED"]
const CLIENT_CODES = ["OFFLINE", "NOT_CONFIGURED", "BAD_RESPONSE"]
const CAPTURE_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function runErrorCases(s: Suite) {
  const envelope = errorFromResponse(503, JSON.stringify({ error: { code: "RECOGNITION_UNAVAILABLE", retryable: true, message: "worker down" } }))
  s.equal("error envelope", [envelope.code, envelope.retryable, envelope.status, envelope.message], ["RECOGNITION_UNAVAILABLE", true, 503, "worker down"])
  const byStatus: [number, string, boolean][] = [[400, "INVALID_INPUT", false], [401, "UNAUTHENTICATED", false], [403, "UNAUTHENTICATED", false],
    [404, "NOT_FOUND", false], [409, "CONFLICT", false], [413, "PAYLOAD_TOO_LARGE", false], [415, "UNSUPPORTED_MEDIA", false],
    [422, "INVALID_INPUT", false], [429, "RATE_LIMIT", true], [500, "INTERNAL", true], [502, "INTERNAL", true], [503, "INTERNAL", true],
    [504, "TIMEOUT", true], [0, "OFFLINE", true]]
  for (const [status, code, retryable] of byStatus) {
    const error = errorFromResponse(status, "<html>proxy error</html>")
    s.equal(`HTTP ${status} without envelope`, [error.code, error.retryable, error.status], [code, retryable, status])
  }
  s.equal("malformed code falls back to the status", errorFromResponse(409, JSON.stringify({ error: { code: "conflict" } })).code, "CONFLICT")
  s.equal("envelope decides retryable", errorFromResponse(500, JSON.stringify({ error: { code: "INTERNAL", retryable: false } })).retryable, false)
  s.equal("long message is cut", errorFromResponse(400, JSON.stringify({ error: { code: "INVALID_INPUT", retryable: false, message: "x".repeat(500) } })).message.length, 200)

  const generic = errorMessage(new ApiError("SOMETHING_ELSE", false, 0))
  const texts = new Set<string>()
  for (const code of [...CONTRACT_CODES, ...CLIENT_CODES]) {
    const text = errorMessage(new ApiError(code, false, 0))
    s.check(`russian copy for ${code}`, /^[А-ЯЁ]/.test(text) && text.endsWith(".") && text.length <= 90 && text !== generic, text)
    texts.add(text)
  }
  s.equal("one copy per code", texts.size, CONTRACT_CODES.length + CLIENT_CODES.length)
  s.check("generic copy is russian", /^[А-ЯЁ]/.test(generic) && generic.endsWith("."), generic)
  s.equal("plain error gets the generic copy", errorMessage(new Error("socket hang up")), generic)
  s.equal("non-error value gets the generic copy", errorMessage("boom"), generic)
  s.equal("RpcError without network", errorMessage(new RpcError(0, "fetch failed")), errorMessage(new ApiError("OFFLINE", true, 0)))
  s.equal("RpcError 429", errorMessage(new RpcError(429, "busy")), errorMessage(new ApiError("RATE_LIMIT", true, 429)))
  const rpc = toApiError(new RpcError(500, "boom"))
  s.equal("RpcError 500 as ApiError", [rpc.code, rpc.retryable, rpc.status], ["INTERNAL", true, 500])
  s.equal("exception as ApiError", [toApiError(new Error("x")).code, toApiError(new Error("x")).retryable], ["INTERNAL", false])
  const same = new ApiError("TIMEOUT", true, 504)
  s.check("ApiError passes through", toApiError(same) === same)

  s.equal("https base", normalizeApiBase(" https://api.movelogic.app/ "), "https://api.movelogic.app")
  s.equal("https base with port and path", normalizeApiBase("https://api.example.com:8443/movelogic/"), "https://api.example.com:8443/movelogic")
  s.equal("deployed API root removes a duplicate v2 prefix", normalizeApiBase("https://lecodes.lumnex.ru/api/v2/"), "https://lecodes.lumnex.ru")
  s.equal("localhost over http", normalizeApiBase("http://localhost:7318"), "http://localhost:7318")
  s.equal("loopback over http", normalizeApiBase("http://127.0.0.1"), "http://127.0.0.1")
  for (const bad of ["http://example.com", "ftp://example.com", "https://user@example.com", "https://example.com/?q=1",
    "https://example.com/#x", "https://exa mple.com", "https://example.com:99999", "", "localhost:7318", "https://-bad.com", "https://a..b"]) {
    s.equal(`base "${bad}" is refused`, normalizeApiBase(bad), null)
  }
  const before = apiBase()
  s.check("override accepted", setApiBaseOverride("https://dev.example.com/api/"))
  s.equal("override wins", apiBase(), "https://dev.example.com/api")
  s.check("plain http override refused", !setApiBaseOverride("http://dev.example.com"))
  s.equal("refused override keeps the previous one", apiBase(), "https://dev.example.com/api")
  s.check("override cleared", setApiBaseOverride(null))
  s.equal("cleared override restores the default", apiBase(), before)

  const ids = Array.from({ length: 200 }, () => uuidV4())
  s.check("request_id matches the capture schema", ids.every(id => CAPTURE_REQUEST_ID.test(id)), ids.find(id => !CAPTURE_REQUEST_ID.test(id)) ?? "")
  s.equal("request ids are unique", new Set(ids).size, ids.length)
  s.check("request_id with extreme randomness", CAPTURE_REQUEST_ID.test(uuidV4(() => 0)) && CAPTURE_REQUEST_ID.test(uuidV4(() => 0.9999999)))

  s.equal("poll delay, low jitter", pollDelay(4000, () => 0), 3600)
  s.equal("poll delay, high jitter", pollDelay(4000, () => 1), 4400)
  s.equal("poll delay floor", pollDelay(0, () => 0.5), 500)
  s.equal("poll delay cap", pollDelay(120000, () => 0.5), 60000)
  s.equal("scan cooldown follows active job quota", scanRetryDelay(new ApiError("RATE_LIMIT", true, 429, "scans already in progress")), 10000)
  s.equal("unknown rate limiter gets a cooldown", scanRetryDelay(new ApiError("RATE_LIMIT", true, 429)), 30000)
  s.equal("daily limit is not automatically retried", scanRetryDelay(new ApiError("RATE_LIMIT", false, 429, "daily scan limit reached")), 0)
  s.equal("backoff after the first failure", backoffDelay(1, () => 0.5), 1000)
  s.equal("backoff after the third failure", backoffDelay(3, () => 0.5), 4000)
  s.equal("backoff cap", backoffDelay(6, () => 0.5), 20000)
  s.equal("backoff jitter stays under the cap", backoffDelay(12, () => 1), 20000)
  s.equal("expiry in seconds", expiryMs(1999999999), 1999999999000)
  s.equal("expiry in milliseconds", expiryMs(1999999999000), 1999999999000)
}

export async function runTokenCases(s: Suite) {
  let clock = 1000000, calls = 0
  const cache = createTokenCache(async () => {
    calls++
    return { token: `mlt1.p${calls}.sig`, expires_at: clock / 1000 + 900, api_base: "https://api.test/" }
  }, () => clock)
  const first = await cache.get(), again = await cache.get()
  s.equal("token is cached", [first.token, again.token, calls], ["mlt1.p1.sig", "mlt1.p1.sig", 1])
  s.equal("grant base is normalized", first.api_base, "https://api.test")
  clock += 900000 - 60000 - 1
  s.equal("token kept until a minute before expiry", (await cache.get()).token, "mlt1.p1.sig")
  clock += 2
  s.equal("token refreshed a minute before expiry", (await cache.get()).token, "mlt1.p2.sig")
  s.equal("forced refresh", (await cache.get(true)).token, "mlt1.p3.sig")
  cache.forget()
  const [x, y] = await Promise.all([cache.get(), cache.get()])
  s.equal("one request while refreshing", [x.token, y.token, calls], ["mlt1.p4.sig", "mlt1.p4.sig", 4])

  await s.rejects("token request without network", () => createTokenCache(async () => { throw new RpcError(0, "offline") }).get(),
    error => error instanceof ApiError && error.code === "OFFLINE")
  await s.rejects("token request refused by the server", () => createTokenCache(async () => { throw new RpcError(500, "not implemented") }).get(),
    error => error instanceof ApiError && error.code === "INTERNAL")
  await s.rejects("malformed grant", () => createTokenCache(async () => ({ token: "abc", expires_at: 1, api_base: "" })).get(),
    error => error instanceof ApiError && error.code === "BAD_RESPONSE")
  const inMs = createTokenCache(async () => ({ token: "mlt1.a.b", expires_at: 1999999999000, api_base: "" }), () => clock)
  s.equal("grant expiry in milliseconds", (await inMs.get()).expires_at_ms, 1999999999000)

  calls = 0
  const retrying = createTokenCache(async () => {
    calls++
    return { token: `mlt1.r${calls}.sig`, expires_at: clock / 1000 + 900, api_base: "https://api.test" }
  }, () => clock)
  const sent: string[] = [], answers = [401, 200]
  const answered = await withAuthRetry(async token => { sent.push(token); return { status: answers.shift() ?? 500 } }, retrying)
  s.equal("401 mints a new token once", [answered.status, sent, calls], [200, ["mlt1.r1.sig", "mlt1.r2.sig"], 2])
  sent.length = 0
  const denied = await withAuthRetry(async token => { sent.push(token); return { status: 401 } }, retrying)
  s.equal("a second 401 is returned", [denied.status, sent], [401, ["mlt1.r2.sig", "mlt1.r3.sig"]])
}
