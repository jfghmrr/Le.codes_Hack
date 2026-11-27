import { fits, type Room, type Furniture } from "./room"

const key = "movelogic.prototype.spaces.v1"
export type Space = { id: string; room: Room; variants: Furniture[][]; updated_at?: number }

function validLayout(value: unknown, room: Room): value is Furniture[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item.object_id !== "string" || seen.has(item.object_id) ||
        !["chair", "table", "sofa", "bed", "wardrobe"].includes(item.category) ||
        typeof item.name !== "string" || typeof item.fixed !== "boolean" ||
        ![item.x, item.z, item.yaw_deg].every(Number.isFinite) || item.yaw_deg < 0 || item.yaw_deg >= 360 ||
        ![item.width_m, item.depth_m, item.height_m].every(n => Number.isFinite(n) && n >= 0.25 && n <= 3)) return false
    seen.add(item.object_id)
  }
  return value.every(item => fits(item, value, room.width, room.depth))
}

export function savedSpaces(): Space[] {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    if (!Array.isArray(records)) return []
    return records.slice(0, 20).filter((entry): entry is Space => {
      const room: Room = entry?.room
      return typeof entry?.id === "string" && !!room && room.demo === false &&
        typeof room.title === "string" && [room.width, room.depth].every(n => Number.isFinite(n) && n >= 1.5 && n <= 16) &&
        Number.isFinite(room.height) && room.height > 0 && validLayout(room.objects, room) &&
        Array.isArray(entry.variants) && entry.variants.length <= 8 &&
        entry.variants.every((variant: unknown) => validLayout(variant, room))
    })
  } catch { return [] }
}

export function storeSpace(id: string, room: Room, variant: Furniture[]) {
  const current = savedSpaces()
  const previous = current.find(space => space.id === id)
  if (!previous && current.length >= 20) throw new Error("Достигнут лимит в 20 пространств")
  if ((previous?.variants.length ?? 0) >= 8) throw new Error("Достигнут лимит в 8 вариантов")
  const variants = [variant, ...(previous?.variants ?? [])]
  localStorage.setItem(key, JSON.stringify([{ id, room, variants, updated_at: Date.now() }, ...current.filter(space => space.id !== id)]))
}
