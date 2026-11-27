/**
 * Route overlay for plan playback. Draws the planner's waypoints exactly: a straight bar between each pair of
 * consecutive points (no smoothing through obstacles), arrows along the way and a translucent ghost at every goal.
 */
import type { PointXZ, SceneObject } from "./scene/types"
import type { RoutePlan } from "./planner"
import { Batch, ghostBox, type Palette } from "./editor-meshes"

const ARROW_EVERY_M = 0.6
const ARROW_SIZE_M = 0.13

function arrow(batch: Batch, material: Material, tip: PointXZ, dx: number, dz: number, y: number) {
  const length = Math.hypot(dx, dz)
  if (length < 1e-6) return
  const ux = dx / length, uz = dz / length
  const base = { x: tip.x - ux * ARROW_SIZE_M, z: tip.z - uz * ARROW_SIZE_M }
  const side = ARROW_SIZE_M * 0.55
  batch.triangle(material, tip, { x: base.x - uz * side, z: base.z + ux * side }, { x: base.x + uz * side, z: base.z - ux * side }, y)
}

export type RouteGuide = { root: Node; paths: Map<string, Node> }

/** `objects` gives each moving object's size: the path is drawn just above it, the ghost matches it. */
export function routeGuide(plan: RoutePlan, objects: Map<string, SceneObject>, palette: Palette): RouteGuide {
  const root = new Node()
  const paths = new Map<string, Node>()
  for (const step of plan.steps) {
    const object = objects.get(step.object_id)
    const y = (object?.dimensions.height_m ?? 0.5) + 0.05
    const batch = new Batch()
    let travelled = 0, nextArrow = ARROW_EVERY_M
    for (let i = 1; i < step.waypoints.length; i++) {
      const from = step.waypoints[i - 1], to = step.waypoints[i]
      const dx = to.x - from.x, dz = to.z - from.z, length = Math.hypot(dx, dz)
      if (length < 1e-4) continue
      batch.bar(palette.route, from, to, y, 0.035, 0.01)
      while (travelled + length >= nextArrow) {
        const k = (nextArrow - travelled) / length
        arrow(batch, palette.route, { x: from.x + dx * k, z: from.z + dz * k }, dx, dz, y + 0.006)
        nextArrow += ARROW_EVERY_M
      }
      travelled += length
      const last = step.waypoints.length - 1
      if (i === last) arrow(batch, palette.route, to, dx, dz, y + 0.006)
    }
    const path = batch.empty ? new Node() : batch.build(new Node(), { priority: 7 })
    root.add(path)
    paths.set(step.object_id, path)
    if (object) {
      const goal = step.waypoints[step.waypoints.length - 1]
      const ghost = ghostBox(object, palette)
      ghost.position = [goal.x, 0, goal.z]
      ghost.eulerAngles = [0, goal.yaw_deg, 0]
      root.add(ghost)
    }
  }
  return { root, paths }
}
