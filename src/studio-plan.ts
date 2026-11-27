import type { PlanPreview } from "./server/types"

type Point = { x: number; z: number }
type Projected = [number, number]

const material: Record<string, [string, string, string]> = {
  sofa: ["#DFD5C6", "#B5A695", "#C4B8A8"], armchair: ["#DACBB9", "#A59685", "#BCAF9E"],
  bed: ["#EEE9E0", "#AA9C8C", "#CABFAF"], table: ["#AB9579", "#75624C", "#927B62"],
  wardrobe: ["#B6A28A", "#87715B", "#9D876E"],
}
const neutral = ["#D4C8B8", "#A39583", "#B8AC9C"] as const

/** An isometric thumbnail of a saved plan. Extrusion heights are illustrative; X/Z geometry comes from the plan. */
export function studioPlanSvg(plan: PlanPreview): string | null {
  const outline = plan.polygon.filter(p => Number.isFinite(p.x) && Number.isFinite(p.z))
  if (outline.length < 3) return null
  const items = plan.items.filter(item => [item.x, item.z, item.width_m, item.depth_m, item.yaw_deg].every(Number.isFinite) &&
    item.width_m > 0 && item.depth_m > 0)
  const span = Math.max(1, Math.max(...outline.map(p => p.x)) - Math.min(...outline.map(p => p.x)),
    Math.max(...outline.map(p => p.z)) - Math.min(...outline.map(p => p.z)))
  const wall = Math.min(2.4, span * 0.38)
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
  const wallFace = (start: Point, end: Point, height: number, paint: string) =>
    polygon([project(start, height), project(end, height), project(end), project(start)], paint)
  const walls = edges.filter(back).map(({ start, end }) => wallFace(start, end, wall, end.x > start.x ? "#E3DDD3" : "#CBC2B6"))
  const base = polygon(outline.map(point => project(point)), "#D3C2AD")
  const ledge = edges.filter(edge => !back(edge)).map(({ start, end }) => polygon([
    project(start), project(end), project(end, -span * 0.026), project(start, -span * 0.026),
  ], "#AB9780"))
  const furniture = [...items].sort((a, b) => a.x + a.z - b.x - b.z).map(item => {
    const yaw = item.yaw_deg * Math.PI / 180
    const cosine = Math.cos(yaw), sine = Math.sin(yaw)
    const w = item.width_m / 2, d = item.depth_m / 2
    const footprint = [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, z]) =>
      ({ x: item.x + x * cosine + z * sine, z: item.z - x * sine + z * cosine }))
    const height = item.category === "wardrobe" ? wall * 0.85 : wall * 0.34
    const [top, right, left] = material[item.category] ?? neutral
    const sides = footprint.map((start, index) => ({ start, end: footprint[(index + 1) % footprint.length] })).filter(edge => sideDepth(edge) <= 0)
    return [...sides.map(({ start, end }, index) => wallFace(start, end, height, index ? left : right)),
      polygon(footprint.map(point => project(point, height)), top)].join("")
  })
  const minX = Math.min(...bounds.map(([x]) => x)), maxX = Math.max(...bounds.map(([x]) => x))
  const minY = Math.min(...bounds.map(([, y]) => y)), maxY = Math.max(...bounds.map(([, y]) => y))
  const pad = span * 0.08
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[minX - pad, minY - pad, maxX - minX + 2 * pad, maxY - minY + 2 * pad].map(number).join(" ")}">${[...walls, base, ...ledge, ...furniture].join("")}</svg>`
}
