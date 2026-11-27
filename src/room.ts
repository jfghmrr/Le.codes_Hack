export type Pose = { x: number; z: number; yaw_deg: number }
export type Furniture = Pose & {
  object_id: string; name: string; category: "sofa" | "table" | "chair" | "wardrobe" | "bed"
  width_m: number; height_m: number; depth_m: number; fixed: boolean
}
export const width = 5.4, depth = 4.2, height = 2.7
export const original: Furniture[] = [
  { object_id: "sofa", name: "Диван", category: "sofa", x: 1.5, z: 0.75, yaw_deg: 0, width_m: 2, depth_m: 0.88, height_m: 0.83, fixed: false },
  { object_id: "table", name: "Стол", category: "table", x: 2.63, z: 2, yaw_deg: 0, width_m: 1.1, depth_m: 0.68, height_m: 0.42, fixed: false },
  { object_id: "chair", name: "Кресло", category: "chair", x: 4.1, z: 2.85, yaw_deg: 0, width_m: 0.84, depth_m: 0.85, height_m: 0.87, fixed: false },
  { object_id: "cabinet", name: "Шкаф", category: "wardrobe", x: 4.62, z: 0.5, yaw_deg: 0, width_m: 1.05, depth_m: 0.65, height_m: 1.85, fixed: true },
]
export const copy = (objects: Furniture[]) => objects.map(object => ({ ...object }))
export type Room = { title: string; width: number; depth: number; height: number; objects: Furniture[]; demo: boolean }
export const demo: Room = { title: "Гостиная", width, depth, height, objects: original, demo: true }

/** Быстрая проверка нового положения для прямоугольных оснований. */
export function fits(candidate: Furniture, objects: Furniture[], roomWidth = width, roomDepth = depth): boolean {
  const axes = (item: Furniture) => {
    const angle = item.yaw_deg * Math.PI / 180
    return [[Math.cos(angle), -Math.sin(angle)], [Math.sin(angle), Math.cos(angle)]]
  }
  const reach = (item: Furniture, [x, z]: number[]) => {
    const [[ux, uz], [vx, vz]] = axes(item)
    return (Math.abs(x * ux + z * uz) * item.width_m + Math.abs(x * vx + z * vz) * item.depth_m) / 2
  }
  const dx = reach(candidate, [1, 0]), dz = reach(candidate, [0, 1])
  const margin = 0.025
  if (candidate.x - dx < margin || candidate.x + dx > roomWidth - margin ||
      candidate.z - dz < margin || candidate.z + dz > roomDepth - margin) return false
  return objects.every(other => other.object_id === candidate.object_id ||
    [...axes(candidate), ...axes(other)].some(axis => {
      const distance = Math.abs((other.x - candidate.x) * axis[0] + (other.z - candidate.z) * axis[1])
      return distance >= reach(candidate, axis) + reach(other, axis) + margin
    }))
}

const key = "movelogic.prototype.demo.v1"

export function loadVariant(): Furniture[] | null {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) ?? "null")
    if (!Array.isArray(values) || values.length < 1 || values.length > 12) return null
    const ids = new Set<string>()
    for (const item of values) {
      if (!item || typeof item.object_id !== "string" || ids.has(item.object_id)) return null
      ids.add(item.object_id)
      const base = original.find(object => object.object_id === item.object_id)
      if (!base && !/^extra_[0-9]+$/.test(item.object_id)) return null
      if (!original.some(object => object.category === item.category) && item.category !== "bed") return null
      if (typeof item.name !== "string" ||
          typeof item.fixed !== "boolean" || ![item.x, item.z, item.yaw_deg].every(Number.isFinite) ||
          item.yaw_deg < 0 || item.yaw_deg >= 360 ||
          ![item.width_m, item.depth_m, item.height_m].every(n => Number.isFinite(n) && n >= 0.25 && n <= 3)) return null
      if (base?.fixed && Object.keys(base).some(field => base[field as keyof Furniture] !== item[field])) return null
    }
    if (original.some(item => item.fixed && !ids.has(item.object_id))) return null
    return values.every(item => fits(item, values)) ? values : null
  } catch { return null }
}

export const saveVariant = (objects: Furniture[]) => localStorage.setItem(key, JSON.stringify(objects))
