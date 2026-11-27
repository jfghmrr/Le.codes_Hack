import type { PathFrame } from "./planner"
import type { Furniture } from "./room"
import { color } from "./ui"

/** Uses the planner’s x/z waypoints without smoothing through obstacles. */
export function routeGuide(points: PathFrame[], objects: Furniture[]) {
  const guide = new Node()
  const blue = Material.unlit({ color: color.accent, doubleSided: true })
  const ghost = Material.unlit({ color: "#3455F54D", transparent: true })
  const vertices: number[] = [], normals: number[] = [], indices: number[] = []
  const face = (corners: number[][], y: number) => {
    const start = vertices.length / 3
    for (const [x, z] of corners) { vertices.push(x, y, z); normals.push(0, 1, 0) }
    indices.push(start, start + 1, start + 2)
    if (corners.length === 4) indices.push(start, start + 2, start + 3)
  }
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1], to = points[index]
    if (from.object_id !== to.object_id) continue
    const dx = to.x - from.x, dz = to.z - from.z
    const length = Math.hypot(dx, dz)
    if (length < 0.001) continue
    const nx = -dz / length, nz = dx / length
    // Keep the horizontal path exact while lifting the guide above the moving furniture.
    const y = (objects.find(item => item.object_id === to.object_id)?.height_m ?? 0) + 0.12
    const corner = (t: number, offset: number) => [from.x + dx * t + nx * offset, from.z + dz * t + nz * offset]
    face([corner(0, 0.025), corner(1, 0.025), corner(1, -0.025), corner(0, -0.025)], y)
    const next = points[index + 1]
    const lastLeg = !next || next.object_id !== to.object_id || Math.hypot(next.x - to.x, next.z - to.z) < 0.001
    if (length >= 0.12 && (index % 3 === 0 || lastLeg)) {
      face([corner(0.98, 0), corner(0.98 - 0.11 / length, 0.075), corner(0.98 - 0.11 / length, -0.075)], y)
    }
  }
  if (vertices.length) guide.add(new Mesh(new Geometry(new Float32Array(vertices), new Float32Array(normals),
    new Uint16Array(indices), new Float32Array(vertices.length / 3 * 2)), blue))
  for (const [id, target] of new Map(points.map(point => [point.object_id, point]))) {
    const item = objects.find(object => object.object_id === id)
    if (!item) continue
    const marker = Mesh.box({ size: [item.width_m, item.height_m, item.depth_m],
      position: [target.x, item.height_m / 2, target.z], material: ghost })
    marker.eulerAngles = [0, target.yaw_deg, 0]
    guide.add(marker)
  }
  return guide
}
