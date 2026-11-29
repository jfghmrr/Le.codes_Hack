import type { Dialogue, Intent } from "./assistant-intent"
import { formatCm, formatNumber, formatSize, scanIssues } from "./editor-model"
import { ACCESS_CELL, roomAccessibility } from "./scene/accessibility"
import { geometryUsable, isAxisAlignedRectangle, polygonArea, roomBounds } from "./scene/geometry"
import type { SceneDocument } from "./scene/types"

export function answerFromScene(source: SceneDocument, doc: SceneDocument, intent: Extract<Intent, { kind: "info" }>, keep: string[]) {
  const room = doc.rooms[0]
  const object = room.objects.find(item => item.object_id === intent.ids[0])
  const verifiedRoom = geometryUsable(source, room)
  const estimate = verifiedRoom ? "" : "По приблизительной модели. "
  const names = (items: typeof room.objects) => items.slice(0, 20).map(item => item.name).join(", ") +
    (items.length > 20 ? ` и ещё ${items.length - 20}` : "")
  switch (intent.topic) {
    case "area":
      return `${estimate}Площадь пола — ${formatNumber(polygonArea(room.floor_polygon_xz), 1)} м².`
    case "inventory":
      return room.objects.length ? `На плане: ${names(room.objects)}.` : "На плане пока нет мебели."
    case "size":
      return object ? `«${object.name}» — ${formatSize(object.dimensions)} (ширина × глубина × высота).${geometryUsable(source, object) ? "" : " Размеры оценочные."}`
        : "Размеры какого предмета нужно посмотреть?"
    case "movable": {
      const movable = room.objects.filter(item => item.physical_kind === "existing" && item.mobility !== "fixed" && !keep.includes(item.object_id))
      return movable.length ? `Могу проверить перестановку: ${names(movable)}.` : "На плане нет предметов, доступных для перестановки."
    }
    case "issues": {
      const issues = scanIssues(room)
      const issue = object && issues.get(object.object_id)
      if (issue) return `«${object.name}». ${issue.message}.`
      if (object) return `У «${object.name}» на текущем месте нет отмеченных пересечений. Укажите целевое положение, чтобы проверить перестановку.`
      return issues.size ? `${estimate}На плане есть проблемы с размещением: ${names(room.objects.filter(item => issues.has(item.object_id)))}.`
        : "В текущей расстановке пересечений и перекрытых зон проёмов не обнаружено."
    }
    case "door": {
      if (!object) return "Какой предмет нужно проверить?"
      const doors = room.openings.filter(opening => opening.kind !== "window")
      if (!doors.length) return "На плане нет дверного проёма. Добавьте его размеры и положение в редакторе."
      if (!geometryUsable(source, object)) return `Уточните размеры «${object.name}», чтобы сравнить их с проёмом.`
      const size = Math.min(object.dimensions.width_m, object.dimensions.depth_m)
      const comparisons = doors.slice(0, 6).map(door => {
        const clears = door.width_m >= size && door.height_m >= object.dimensions.height_m
        return `проём на стене ${door.wall_index + 1} (${formatCm(door.width_m)} × ${formatCm(door.height_m)}): ${clears ? "ширины и высоты проёма достаточно для вертикального положения боком" : "проём уже или ниже вертикального габарита мебели"}`
      })
      return `${estimate}«${object.name}» — ${comparisons.join("; ")}. Занос с наклоном и путь за проёмом не рассчитаны.`
    }
    case "fit": {
      if (intent.width === undefined || intent.width <= 0) return "Укажите ширину, глубину и высоту нового предмета."
      const { width, depth } = roomBounds(room)
      return intent.width > Math.hypot(width, depth)
        ? `${estimate}Ширина ${formatCm(intent.width)} больше диагонали габаритов комнаты.`
        : `Ширины ${formatCm(intent.width)} недостаточно для проверки. Каковы глубина и высота предмета и у какой стены он должен стоять?`
    }
    case "free":
    case "passage": {
      const map = roomAccessibility(room)
      if (!map) return "Уточните контур комнаты, чтобы оценить свободное место."
      let free = 0, narrow = 0
      for (const cell of map.cells) {
        if (cell >= ACCESS_CELL.narrow) free++
        if (cell === ACCESS_CELL.narrow) narrow++
      }
      const area = (cells: number) => formatNumber(cells * map.step ** 2, 1)
      return intent.topic === "free"
        ? `По плану свободно около ${area(free)} м². Самая большая связная зона с просветом 60 см — около ${formatNumber(map.connectedAreaM2, 1)} м².`
        : `По плану зоны с просветом меньше 60 см занимают около ${area(narrow)} м².${map.openings.some(item => item.blocked) ? " Есть перекрытые зоны проёмов." : ""}`
    }
  }
}

export function modelContext(source: SceneDocument, doc: SceneDocument, memory: Dialogue, revision: number) {
  const room = doc.rooms[0]
  const bounds = roomBounds(room)
  const round = (number: number) => Math.round(number * 100) / 100
  return JSON.stringify({
    room: { revision, demo: doc.reconstruction.level === "demo", confirmed: geometryUsable(source, room),
      rectangular: isAxisAlignedRectangle(room), area: round(polygonArea(room.floor_polygon_xz)),
      bounds: [round(bounds.width), round(bounds.depth), round(room.height_m)],
      floor: room.floor_polygon_xz.length <= 16 ? room.floor_polygon_xz.map(point => [round(point.x), round(point.z)]) : undefined },
    units: "m",
    furniture: room.objects.slice(0, 24).map((item, index) => ({ ref: index + 1, name: item.name.slice(0, 48),
      category: item.category, dimensions: [item.dimensions.width_m, item.dimensions.depth_m, item.dimensions.height_m],
      position: [round(item.position.x), round(item.position.z), item.yaw_deg], geometry: item.geometry_status,
      confirmed: geometryUsable(source, item), keep: item.mobility === "fixed" || memory.protectedIds.includes(item.object_id),
      virtual: item.physical_kind === "virtual", last: item.object_id === memory.target })),
    openings: room.openings.slice(0, 12).map(item => [item.kind, item.wall_index, item.offset_m, item.width_m, item.height_m]),
    omitted: room.objects.length > 24 || room.openings.length > 12,
    lastGoal: memory.plan?.goal,
    history: memory.messages.slice(-7, -1).map(message => ({ role: message.role, text: message.text.slice(0, 160) })),
  })
}

export function validateModelIntent(value: unknown, room: SceneDocument["rooms"][number], keep: string[]): import("./assistant-intent").PlanIntent | null | false {
  if (!value || typeof value !== "object") return false
  const { goal, target } = value as { goal?: unknown; target?: unknown }
  if (typeof target !== "number" || !Number.isInteger(target) || target < 0 || target > Math.min(room.objects.length, 24)) return false
  if (goal === "unknown") return target === 0 ? null : false
  if (goal !== "center" && goal !== "window" && goal !== "passage" && goal !== "free_window" && goal !== "wall") return false
  if (!target && goal === "wall") return false
  const item = target ? room.objects[target - 1] : undefined
  if (item && (item.mobility === "fixed" || item.physical_kind !== "existing" || keep.includes(item.object_id))) return false
  return { kind: "plan", goal, ids: item ? [item.object_id] : [] }
}

export function modelFailure(error: unknown) {
  const { status, ai, message } = (error ?? {}) as { status?: number; ai?: string; message?: string }
  const reason = status === 401 || status === 403 ? "Для языковой модели нет доступа."
    : status === 402 || status === 429 ? "Достигнут лимит запросов к языковой модели."
    : ai === "incomplete" || status === 502 ? "Языковая модель вернула неполный ответ."
    : status === 408 || status === 504 || /timeout|timed out/i.test(message ?? "") ? "Языковая модель не ответила вовремя."
    : status === 0 ? "Не удалось связаться с сервером."
    : "Языковая модель сейчас недоступна."
  return `${reason} Работаю в ограниченном режиме.`
}
