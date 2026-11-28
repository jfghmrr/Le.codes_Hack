import { keepClearZones } from "../room"
import { polygonsOverlap, roomBounds, signedDistance, worldFootprint } from "./geometry"
import type { SceneRoom } from "./types"

export const PASSAGE_WIDTH_M = 0.6
export const ACCESS_CELL = { outside: 0, furniture: 1, narrow: 2, isolated: 3, connected: 4 } as const

export function roomAccessibility(room: SceneRoom) {
  const floor = room.floor_polygon_xz
  const { min_x: x, min_z: z, width, depth } = roomBounds(room)
  if (floor.length < 3 || !Number.isFinite(width + depth) || width <= 0 || depth <= 0) return null
  const step = Math.max(0.1, Math.max(width, depth) / 120)
  const cols = Math.ceil(width / step), rows = Math.ceil(depth / step)
  const passRadius = PASSAGE_WIDTH_M / 2
  const footprints = room.objects.map(worldFootprint)
  const obstacles = footprints.map(points => ({
    points,
    left: Math.min(...points.map(p => p.x)) - passRadius,
    right: Math.max(...points.map(p => p.x)) + passRadius,
    top: Math.min(...points.map(p => p.z)) - passRadius,
    bottom: Math.max(...points.map(p => p.z)) + passRadius,
  }))
  const cells = new Uint8Array(rows * cols)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const point = { x: x + (col + 0.5) * step, z: z + (row + 0.5) * step }
      let clearance = signedDistance(floor, point)
      if (clearance < 0) continue
      let occupied = false
      for (const obstacle of obstacles) {
        if (point.x < obstacle.left || point.x > obstacle.right || point.z < obstacle.top || point.z > obstacle.bottom) continue
        const gap = -signedDistance(obstacle.points, point)
        if (gap <= 0) {
          occupied = true
          break
        }
        clearance = Math.min(clearance, gap)
      }
      cells[row * cols + col] = occupied ? ACCESS_CELL.furniture
        : clearance < passRadius ? ACCESS_CELL.narrow : ACCESS_CELL.isolated
    }
  }

  // Four-way connectivity avoids joining cells through a shared corner.
  const visited = new Uint8Array(cells.length)
  let largest: number[] = []
  for (let i = 0; i < cells.length; i++) {
    if (visited[i] || cells[i] !== ACCESS_CELL.isolated) continue
    const component = [i]
    visited[i] = 1
    for (let head = 0; head < component.length; head++) {
      const cell = component[head]
      for (const next of [
        cell >= cols ? cell - cols : -1,
        cell < cells.length - cols ? cell + cols : -1,
        cell % cols !== 0 ? cell - 1 : -1,
        (cell + 1) % cols !== 0 ? cell + 1 : -1,
      ]) {
        if (next < 0 || visited[next] || cells[next] !== ACCESS_CELL.isolated) continue
        visited[next] = 1
        component.push(next)
      }
    }
    if (component.length > largest.length) largest = component
  }
  for (const index of largest) cells[index] = ACCESS_CELL.connected

  const openings = keepClearZones(room).map(({ zone }) => {
    const points = worldFootprint(zone)
    return { points, blocked: footprints.some(item => polygonsOverlap(item, points, 0)) }
  })
  let intersections = 0
  for (let i = 0; i < footprints.length; i++) {
    for (let j = i + 1; j < footprints.length; j++) {
      if (polygonsOverlap(footprints[i], footprints[j], 0)) intersections++
    }
  }
  return { x, z, width, depth, step, rows, cols, cells, floor, footprints, openings, intersections,
    connectedAreaM2: largest.length * step * step }
}

export type RoomAccessibility = NonNullable<ReturnType<typeof roomAccessibility>>
