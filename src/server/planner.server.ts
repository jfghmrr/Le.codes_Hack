import { normalizeApiBase } from "../api/address"
import { fail } from "./access.server"
import { utf8 } from "./crypto"

/** Fixed JSON planner routes for the web preview. Photos still go directly to the MoveLogic API. */
export async function planInPreview(operation: "move" | "sequence", body: string, token: string): Promise<{ status: number; text: string }> {
  if (operation !== "move" && operation !== "sequence") fail(400, "Неизвестная операция планировщика")
  if (typeof body !== "string" || utf8(body).length > 16 * 1024) fail(400, "Некорректные данные планировщика")
  if (typeof token !== "string" || !/^mlt1\.[A-Za-z0-9_.-]{1,4090}$/.test(token)) fail(401, "Проверьте доступ к планировщику")
  const base = "PUBLIC_MOVELOGIC_API" in env ? normalizeApiBase(env.PUBLIC_MOVELOGIC_API) : null
  if (!base) fail(503, "Адрес сервера MoveLogic не настроен")
  const path = operation === "move" ? "plan" : "sequence"
  try {
    const response = await fetch(`${base}/api/v2/planner/${path}`, {
      method: "POST", body, timeout: 15_000,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    })
    return { status: response.status, text: await response.text() }
  } catch {
    fail(503, "Планировщик MoveLogic сейчас недоступен")
  }
}
