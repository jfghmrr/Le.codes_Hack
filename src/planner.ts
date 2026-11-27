import { depth, width, type Furniture, type Pose } from "./room"

const originKey = "movelogic.prototype.api-origin"
export const apiOrigin = () => localStorage.getItem(originKey) ?? ""
export function setApiOrigin(input: string): boolean {
  const url = input.trim().replace(/\/$/, "")
  if (url && !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(url) &&
      !/^http:\/\/(localhost|127\.0\.0\.1):[0-9]+$/.test(url)) return false
  localStorage.setItem(originKey, url)
  return true
}

const pose = ({ x, z, yaw_deg }: Pose): Pose => ({ x, z, yaw_deg })
const rectangle = (object: Furniture) => ({
  pose: pose(object), width_m: object.width_m, depth_m: object.depth_m,
})
export const angleTo = (a: number, b: number) => (b - a + 540) % 360 - 180

export type PathFrame = Pose & { object_id: string }

export async function getPath(goals: Furniture[], room: Furniture[], roomWidth = width, roomDepth = depth): Promise<PathFrame[]> {
  const origin = apiOrigin()
  if (!origin) throw new Error("Укажите адрес API в настройках пространства")
  const start = room.find(item => item.object_id === goals[0].object_id)!
  const dimensions = { schema_version: 1, room_width_m: roomWidth, room_depth_m: roomDepth }
  const body = goals.length > 1 ? { ...dimensions, objects: room.map(item => {
    const goal = goals.find(candidate => candidate.object_id === item.object_id)
    return { object_id: item.object_id, rect: rectangle(item), goal: goal ? pose(goal) : null }
  }) } : { ...dimensions, object_id: start.object_id, object: rectangle(start), goal: pose(goals[0]),
    obstacles: room.filter(item => item.object_id !== start.object_id).map(rectangle) }
  const response = await fetch(`${origin}/api/v1/planner${goals.length > 1 ? "/sequence" : ""}`, {
    method: "POST", timeout: 5000, headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (response.status === 429) throw new Error("Планировщик занят. Повторите попытку")
  if (response.status !== 200) throw new Error("Сервер планирования недоступен")
  const result = response.json<{ status: string; ordered_steps?: { object_id: string; waypoints: Pose[] }[] }>()
  const reasons: Record<string, string> = {
    insufficient_data: "Проверьте начальное положение",
    invalid_goal: "Мебель не помещается в целевой позиции",
    search_budget_exhausted: "Поиск остановился по лимиту. Попробуйте другую цель",
    no_path_in_model: "По этому плану комнаты путь не найден",
  }
  if (result.status !== "found") throw new Error(reasons[result.status] ?? "Не удалось рассчитать путь")
  const same = (a: Pose, b: Pose) => Math.hypot(a.x - b.x, a.z - b.z) < 0.0001 &&
    Math.abs(angleTo(a.yaw_deg, b.yaw_deg)) < 0.0001
  if (!Array.isArray(result.ordered_steps) || result.ordered_steps.length !== goals.length)
    throw new Error("Некорректный ответ планировщика")
  const seen = new Set<string>()
  return result.ordered_steps.flatMap(step => {
    const points = step?.waypoints
    const from = room.find(item => item.object_id === step?.object_id)
    const goal = goals.find(item => item.object_id === step?.object_id)
    if (!step || !from || !goal || seen.has(step.object_id) ||
      !Array.isArray(points) || points.length < 2 || points.length > 2000 ||
      !points.every(p => p && [p.x, p.z, p.yaw_deg].every(Number.isFinite) &&
        p.x >= 0 && p.x <= roomWidth && p.z >= 0 && p.z <= roomDepth && p.yaw_deg >= 0 && p.yaw_deg < 360) ||
      !same(points[0], from) || !same(points[points.length - 1], goal)) throw new Error("Некорректный ответ планировщика")
    seen.add(step.object_id)
    return points.map(point => ({ ...point, object_id: step.object_id }))
  })
}
