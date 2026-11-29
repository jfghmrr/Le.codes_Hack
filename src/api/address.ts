export const DEFAULT_API_BASE = "https://lecodes.lumnex.ru"

const HOST = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*"
const PATH = "(?:/[A-Za-z0-9._~-]+)*"
const SECURE_BASE = new RegExp(`^https://${HOST}(?::(\\d{1,5}))?${PATH}$`, "i")
const LOCAL_BASE = new RegExp(`^http://(?:localhost|127\\.0\\.0\\.1)(?::(\\d{1,5}))?${PATH}$`, "i")

/** `https://host[:port][/path]`, or plain http to localhost / 127.0.0.1 for development; trailing slashes dropped. */
export function normalizeApiBase(input: string): string | null {
  if (typeof input !== "string") return null
  const url = input.trim().replace(/\/+$/, "")
  const match = SECURE_BASE.exec(url) ?? LOCAL_BASE.exec(url)
  if (!match) return null
  if (match[1] !== undefined && (Number(match[1]) < 1 || Number(match[1]) > 65535)) return null
  return /^https:\/\/lecodes\.lumnex\.ru\/api(?:\/v2)?$/i.test(url) ? DEFAULT_API_BASE : url
}
