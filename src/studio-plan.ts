import type { PlanPreview } from "./server/types"
import type { Category } from "./scene/types"
import { buildFurnitureParts, furniturePaint } from "./furniture-model"
import { openingSpan, pointOnWall, wallSegments } from "./room"

type Point = { x: number; z: number }
type Projected = [number, number]

const thumbnails = new WeakMap<PlanPreview, string>()
const defaultHeights: Partial<Record<string, number>> = {
  sofa: 0.84, armchair: 0.86, chair: 0.86, bed: 0.9, table: 0.74, desk: 0.74,
  wardrobe: 2.1, nightstand: 0.54, dresser: 0.86, shelf: 1.8,
}

/** Draw the editor's visual parts at the saved positions using an isometric camera. */
export function studioPlanSvg(plan: PlanPreview): string | null {
  const previous = thumbnails.get(plan)
  if (previous) return previous
  const outline = plan.polygon.filter(p => Number.isFinite(p.x) && Number.isFinite(p.z))
  if (outline.length < 3) return null
  const items = plan.items.filter(item => [item.x, item.z, item.width_m, item.depth_m, item.yaw_deg].every(Number.isFinite) &&
    item.width_m > 0 && item.depth_m > 0)
  const span = Math.max(1, Math.max(...outline.map(p => p.x)) - Math.min(...outline.map(p => p.x)),
    Math.max(...outline.map(p => p.z)) - Math.min(...outline.map(p => p.z)))
  const wall = plan.room_height_m ?? Math.min(2.4, span * 0.38)
  const bounds: Projected[] = []
  const project = ({ x, z }: Point, lift = 0): Projected => [(x - z) * 0.866, (x + z) * 0.5 - lift]
  const number = (value: number) => value.toFixed(3)
  const polygon = (vertices: Projected[], paint: string) => {
    bounds.push(...vertices)
    return `<polygon fill="${paint}" points="${vertices.map(([x, y]) => `${number(x)},${number(y)}`).join(" ")}"/>`
  }
  const edges = outline.map((start, index) => ({ start, end: outline[(index + 1) % outline.length] }))
  const winding = Math.sign(edges.reduce((sum, { start, end }) => sum + start.x * end.z - end.x * start.z, 0)) || 1
  const sideDepth = ({ start, end }: { start: Point; end: Point }) => end.x - start.x - end.z + start.z
  const back = (edge: { start: Point; end: Point }) => sideDepth(edge) * winding > 0
  const room = { floor_polygon_xz: outline }
  const segments = wallSegments(room)
  const walls = edges.flatMap(({ start, end }, index) => {
    if (!back({ start, end })) return []
    const wallSegment = segments[index]
    const paint = end.x > start.x ? "#E3DDD3" : "#CBC2B6"
    const openings = (plan.openings ?? []).filter(opening => opening.wall_index === index)
      .flatMap(opening => openingSpan(room, opening, segments) ?? []).sort((a, b) => a.start - b.start)
    const strip = (from: number, to: number, bottom: number, top: number, fill = paint) => {
      if (to <= from || top <= bottom) return []
      const a = pointOnWall(wallSegment, from), b = pointOnWall(wallSegment, to)
      return [polygon([project(a, top), project(b, top), project(b, bottom), project(a, bottom)], fill)]
    }
    let cursor = 0
    const panels = openings.flatMap(({ opening, start: from, end: to }) => {
      const sill = Math.min(wall, opening.sill_m)
      const top = Math.min(wall, sill + opening.height_m)
      const result = [...strip(cursor, from, 0, wall), ...strip(from, to, 0, sill), ...strip(from, to, top, wall)]
      if (opening.kind === "window") result.push(...strip(from, to, sill, top, "#CBDCEE"))
      cursor = Math.max(cursor, to)
      return result
    })
    return [...panels, ...strip(cursor, wallSegment.length, 0, wall)]
  })
  const base = polygon(outline.map(point => project(point)), "#D3C2AD")
  const ledge = edges.filter(edge => !back(edge)).map(({ start, end }) => polygon([
    project(start), project(end), project(end, -span * 0.026), project(start, -span * 0.026),
  ], "#AB9780"))
  const faces: { depth: number; vertices: Projected[]; paint: string }[] = []
  const shade = (hex: string, factor: number) => "#" + [1, 3, 5].map(at =>
    Math.round(parseInt(hex.slice(at, at + 2), 16) * factor).toString(16).padStart(2, "0")).join("")
  for (const item of items) {
    const yaw = item.yaw_deg * Math.PI / 180
    const cosine = Math.cos(yaw), sine = Math.sin(yaw)
    buildFurnitureParts({
      category: item.category as Category,
      dimensions: { width_m: item.width_m, depth_m: item.depth_m,
        height_m: item.height_m ?? defaultHeights[item.category] ?? 0.8 },
    }, { box: (material, cx, cy, cz, sx, sy, sz) => {
      if (sx <= 0 || sy <= 0 || sz <= 0) return
      const lift = cy + (item.y ?? 0)
      const footprint = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => {
        const localX = cx + x * sx / 2, localZ = cz + z * sz / 2
        return { x: item.x + localX * cosine + localZ * sine, z: item.z - localX * sine + localZ * cosine }
      })
      const top = lift + sy / 2
      const bottom = lift - sy / 2
      const paint = furniturePaint[material]
      faces.push({ depth: footprint.reduce((sum, p) => sum + (p.x + p.z) / 4, top), vertices: footprint.map(point => project(point, top)), paint })
      for (const [index, start] of footprint.entries()) {
        const end = footprint[(index + 1) % footprint.length]
        if (sideDepth({ start, end }) >= 0) continue
        faces.push({ depth: (start.x + start.z + end.x + end.z) / 2 + lift,
          vertices: [project(start, top), project(end, top), project(end, bottom), project(start, bottom)],
          paint: shade(paint, end.x > start.x ? 0.88 : 0.78) })
      }
    } })
  }
  const furniture = faces.sort((a, b) => a.depth - b.depth).map(face => polygon(face.vertices, face.paint))
  const minX = Math.min(...bounds.map(([x]) => x)), maxX = Math.max(...bounds.map(([x]) => x))
  const minY = Math.min(...bounds.map(([, y]) => y)), maxY = Math.max(...bounds.map(([, y]) => y))
  const pad = span * 0.08
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[minX - pad, minY - pad, maxX - minX + 2 * pad, maxY - minY + 2 * pad].map(number).join(" ")}">${[...walls, base, ...ledge, ...furniture].join("")}</svg>`
  thumbnails.set(plan, svg)
  return svg
}
