/**
 * Procedural 3D content of the editor: furniture per category, outlines and the room shell. Boxes are merged
 * per material into one Mesh each (two to four meshes per piece of furniture), and every material is shared by
 * the whole scene. The visual mesh is decoration only; collisions use the footprint (editor-model.ts).
 */
import type { PointXZ, SceneObject, SceneRoom } from "./scene/types"
import { color } from "./ui"
import { buildFurnitureParts, furniturePaint } from "./furniture-model"
import { openingSpan, pointOnWall, wallSegments, wallYaw, type WallSegment } from "./room"

type Part = { vertices: number[]; normals: number[]; indices: number[] }

/** Collects boxes and flat triangles per material and emits one Mesh per material. */
export class Batch {
  private parts = new Map<Material, Part>()

  private part(material: Material): Part {
    let part = this.parts.get(material)
    if (!part) { part = { vertices: [], normals: [], indices: [] }; this.parts.set(material, part) }
    return part
  }

  /** Box with full sizes, centred at (cx, cy, cz), turned by `yaw` degrees about +Y (contract direction). */
  box(material: Material, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, yaw = 0) {
    if (sx <= 0 || sy <= 0 || sz <= 0) return
    const part = this.part(material)
    const r = yaw * Math.PI / 180, c = Math.cos(r), s = Math.sin(r)
    const hx = sx / 2, hy = sy / 2, hz = sz / 2
    // normal, t1, t2 with t1 × t2 = normal: counter-clockwise corners seen from outside
    const faces: number[][][] = [
      [[1, 0, 0], [0, 0, -hz], [0, hy, 0]], [[-1, 0, 0], [0, 0, hz], [0, hy, 0]],
      [[0, 1, 0], [hx, 0, 0], [0, 0, -hz]], [[0, -1, 0], [hx, 0, 0], [0, 0, hz]],
      [[0, 0, 1], [hx, 0, 0], [0, hy, 0]], [[0, 0, -1], [-hx, 0, 0], [0, hy, 0]],
    ]
    for (const [n, t1, t2] of faces) {
      const start = part.vertices.length / 3
      const centre = [n[0] * hx, n[1] * hy, n[2] * hz]
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const x = centre[0] + a * t1[0] + b * t2[0], y = centre[1] + a * t1[1] + b * t2[1], z = centre[2] + a * t1[2] + b * t2[2]
        part.vertices.push(cx + x * c + z * s, cy + y, cz - x * s + z * c)
        part.normals.push(n[0] * c + n[2] * s, n[1], -n[0] * s + n[2] * c)
      }
      part.indices.push(start, start + 1, start + 2, start, start + 2, start + 3)
    }
  }

  /** Flat triangle facing up at height y (route arrows, floor marks). */
  triangle(material: Material, a: PointXZ, b: PointXZ, c: PointXZ, y: number) {
    const part = this.part(material)
    const start = part.vertices.length / 3
    const clockwise = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x) > 0
    for (const point of clockwise ? [a, c, b] : [a, b, c]) { part.vertices.push(point.x, y, point.z); part.normals.push(0, 1, 0) }
    part.indices.push(start, start + 1, start + 2)
  }

  /** Simple polygon (either orientation, convex or not) facing up at height y, triangulated by ear clipping. */
  polygon(material: Material, points: PointXZ[], y: number) {
    const n = points.length
    if (n < 3) return
    const area = points.reduce((sum, a, i) => sum + a.x * points[(i + 1) % n].z - points[(i + 1) % n].x * a.z, 0)
    const ring = points.map((_, i) => area >= 0 ? i : n - 1 - i)
    const turn = (o: PointXZ, a: PointXZ, b: PointXZ) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x)
    const inside = (p: PointXZ, a: PointXZ, b: PointXZ, c: PointXZ) => turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0
    while (ring.length > 3) {
      const ear = ring.findIndex((index, i) => {
        const a = points[ring[(i + ring.length - 1) % ring.length]], b = points[index], c = points[ring[(i + 1) % ring.length]]
        return turn(a, b, c) > 1e-12 && !ring.some(other => other !== index && points[other] !== a && points[other] !== c &&
          inside(points[other], a, b, c))
      })
      if (ear < 0) return
      const i = ear
      this.triangle(material, points[ring[(i + ring.length - 1) % ring.length]], points[ring[i]], points[ring[(i + 1) % ring.length]], y)
      ring.splice(i, 1)
    }
    this.triangle(material, points[ring[0]], points[ring[1]], points[ring[2]], y)
  }

  /** Thin bar along a → b at height y (outlines, paths, wall pieces when `height` is large). */
  bar(material: Material, a: PointXZ, b: PointXZ, y: number, width: number, height: number) {
    const length = Math.hypot(b.x - a.x, b.z - a.z)
    if (length < 1e-4) return
    const yaw = Math.atan2(-(b.z - a.z), b.x - a.x) * 180 / Math.PI
    this.box(material, (a.x + b.x) / 2, y, (a.z + b.z) / 2, length, height, width, yaw)
  }

  get empty() { return this.parts.size === 0 }

  /** Adds the meshes to `parent` (or a new node) and returns it. */
  build(parent = new Node(), options: { shadows?: boolean; priority?: number } = {}): Node {
    for (const [material, part] of this.parts) {
      if (part.vertices.length > 65535 * 3) continue
      const geometry = new Geometry(new Float32Array(part.vertices), new Float32Array(part.normals),
        new Uint16Array(part.indices), new Float32Array(part.vertices.length / 3 * 2))
      parent.add(Mesh.from(geometry, {
        material, castShadows: options.shadows ?? false, receiveShadows: options.shadows ?? false,
        renderPriority: options.priority,
      }))
    }
    return parent
  }
}

export type Palette = ReturnType<typeof createPalette>

/** One set of materials per scene, shared by every mesh. */
export function createPalette() {
  const lit = (hex: string, roughness = 0.85, metallic = 0) => Material.lit({ color: hex, roughness, metallic })
  const overlay = (hex: string, transparent = false) =>
    Material.unlit({ color: hex, transparent, depthTest: false, depthWrite: false, doubleSided: true })
  return {
    floor: lit(color.floor, 0.9), wall: lit("#F5F2ED", 0.95), wallCut: lit(color.sand, 0.9), frame: lit("#685E54", 0.5),
    glass: Material.unlit({ color: "#CBDCEE80", transparent: true, doubleSided: true }),
    fabric: lit(furniturePaint.fabric, 0.95), fabricLight: lit(furniturePaint.fabricLight, 0.95), leather: lit(furniturePaint.leather, 0.6),
    wood: lit(furniturePaint.wood, 0.7), woodDark: lit(furniturePaint.woodDark, 0.65), oak: lit(furniturePaint.oak, 0.75),
    metal: lit(furniturePaint.metal, 0.4, 0.6), linen: lit(furniturePaint.linen, 0.95), bedFrame: lit(furniturePaint.bedFrame, 0.9),
    storage: lit(furniturePaint.storage, 0.8), seam: lit(furniturePaint.seam, 0.6), neutral: lit(furniturePaint.neutral, 0.85),
    selected: overlay(color.accent), blocked: overlay(color.error), plan: overlay(color.textSecondary),
    estimate: overlay(`${color.warning}B3`, true), zoneFill: Material.unlit({ color: `${color.accent}1A`, transparent: true, depthWrite: false, doubleSided: true }),
    zoneLine: overlay(`${color.accent}99`, true), swing: overlay("#82786D"),
    ghost: Material.unlit({ color: `${color.accent}33`, transparent: true, depthWrite: false, doubleSided: true }),
    route: overlay(color.accent),
  }
}

// ---- Furniture -------------------------------------------------------------------------------------------------

/** The visual model of one object in its local frame (base at y = 0, front towards +Z). */
export function buildFurniture(object: SceneObject, p: Palette): Node {
  const batch = new Batch()
  buildFurnitureParts(object, { box: (material, x, y, z, width, height, depth) =>
    batch.box(p[material], x, y, z, width, height, depth) })
  return batch.build(new Node(), { shadows: true })
}

// ---- Outlines --------------------------------------------------------------------------------------------------

/** Selection cage over the footprint: floor ring, top ring and corner posts. */
export function selectionCage(footprint: PointXZ[], height: number, material: Material): Node {
  const batch = new Batch()
  footprint.forEach((a, i) => {
    const b = footprint[(i + 1) % footprint.length]
    batch.bar(material, a, b, 0.006, 0.03, 0.012)
    batch.bar(material, a, b, height + 0.004, 0.018, 0.012)
    batch.box(material, a.x, height / 2, a.z, 0.016, height, 0.016)
  })
  return batch.build(new Node(), { priority: 7 })
}

/** Plain footprint ring (the 2D plan look, the planner's ghost targets). */
export function footprintRing(footprint: PointXZ[], material: Material, width = 0.02, y = 0.008): Node {
  const batch = new Batch()
  footprint.forEach((a, i) => batch.bar(material, a, footprint[(i + 1) % footprint.length], y, width, 0.008))
  return batch.build(new Node(), { priority: 6 })
}

/** Dashed ring around the footprint, grown by the position uncertainty: "this place is an estimate". */
export function estimateRing(object: SceneObject, material: Material): Node {
  const grow = Math.min(0.5, Math.max(0.05, object.uncertainty?.position_m ?? 0.1))
  const hx = Math.max(...object.footprint_xz.map(point => Math.abs(point.x))) || 0.01
  const hz = Math.max(...object.footprint_xz.map(point => Math.abs(point.z))) || 0.01
  const sx = (hx + grow) / hx, sz = (hz + grow) / hz
  const ring = object.footprint_xz.map(point => ({ x: point.x * sx, z: point.z * sz }))
  const batch = new Batch()
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]
    const length = Math.hypot(b.x - a.x, b.z - a.z)
    for (let t = 0; t < length; t += 0.2) {
      const t1 = Math.min(length, t + 0.12)
      const at = (k: number) => ({ x: a.x + (b.x - a.x) * k / length, z: a.z + (b.z - a.z) * k / length })
      batch.bar(material, at(t), at(t1), 0.01, 0.025, 0.01)
    }
  })
  return batch.build(new Node(), { priority: 6 })
}

/** Translucent box at a target pose (route playback). */
export function ghostBox(object: SceneObject, p: Palette): Node {
  const batch = new Batch()
  const { width_m: w, depth_m: d, height_m: h } = object.dimensions
  batch.box(p.ghost, 0, h / 2, 0, w, h, d)
  const node = batch.build(new Node(), { priority: 5 })
  node.add(footprintRing(object.footprint_xz, p.route, 0.025, 0.012))
  return node
}

// ---- Room shell ------------------------------------------------------------------------------------------------

const WALL = 0.1
const LOW_WALL = 0.1

export type Shell = { root: Node; walls: { segment: WallSegment; tall: Node; low: Node }[] }

/** Floor, walls with their openings, keep-clear zones and door swings. Every wall has a tall and a low version. */
export function buildShell(room: SceneRoom, p: Palette): Shell {
  const root = new Node()
  const floor = new Batch()
  floor.polygon(p.floor, room.floor_polygon_xz, 0)
  const segments = wallSegments(room)
  for (const wall of segments) {
    // floor slab edge below the floor line, a "cut model" base
    const outward = { x: -wall.nx * WALL, z: -wall.nz * WALL }
    floor.box(p.wallCut, (wall.a.x + wall.b.x) / 2 + outward.x / 2, -0.04, (wall.a.z + wall.b.z) / 2 + outward.z / 2,
      wall.length + 2 * WALL, 0.08, WALL, wallYaw(wall))
  }
  floor.build(root, { shadows: true })

  const marks = new Batch()
  const walls = segments.map(segment => {
    const tall = new Batch(), low = new Batch()
    const spans = room.openings.filter(opening => opening.wall_index === segment.index)
      .map(opening => openingSpan(room, opening, segments)).filter(span => span !== null)
      .sort((a, b) => a.start - b.start)
    const yaw = wallYaw(segment)
    const piece = (batch: Batch, from: number, to: number, bottom: number, top: number, extendStart = 0, extendEnd = 0) => {
      const a = from - extendStart, b = to + extendEnd
      if (b - a < 0.005 || top - bottom < 0.005) return
      const centre = pointOnWall(segment, (a + b) / 2, -WALL / 2)
      batch.box(p.wall, centre.x, (bottom + top) / 2, centre.z, b - a, top - bottom, WALL, yaw)
    }
    let cursor = 0
    for (const span of spans) {
      const { opening } = span
      piece(tall, cursor, span.start, 0, room.height_m, cursor === 0 ? WALL : 0, 0)
      piece(low, cursor, span.start, 0, LOW_WALL, cursor === 0 ? WALL : 0, 0)
      const top = Math.min(room.height_m, opening.sill_m + opening.height_m)
      piece(tall, span.start, span.end, top, room.height_m)
      if (opening.kind === "window") {
        piece(tall, span.start, span.end, 0, opening.sill_m)
        piece(low, span.start, span.end, 0, Math.min(LOW_WALL, opening.sill_m))
        const centre = pointOnWall(segment, (span.start + span.end) / 2, -WALL / 2)
        tall.box(p.glass, centre.x, (opening.sill_m + top) / 2, centre.z, span.end - span.start, top - opening.sill_m, 0.02, yaw)
        for (const along of [span.start, span.end]) {
          const post = pointOnWall(segment, along, -WALL / 2)
          tall.box(p.frame, post.x, (opening.sill_m + top) / 2, post.z, 0.04, top - opening.sill_m, WALL + 0.02, yaw)
        }
        for (const y of [opening.sill_m, top]) tall.box(p.frame, centre.x, y, centre.z, span.end - span.start + 0.04, 0.04, WALL + 0.02, yaw)
      } else {
        for (const along of [span.start, span.end]) {
          const jamb = pointOnWall(segment, along, -WALL / 2)
          tall.box(p.frame, jamb.x, top / 2, jamb.z, 0.03, top, WALL + 0.03, yaw)
        }
        if (opening.kind === "door") {
          // swing of a leaf hinged at the start side, opening into the room
          const radius = span.end - span.start
          let previous = pointOnWall(segment, span.end, 0)
          for (let i = 1; i <= 12; i++) {
            const angle = (Math.PI / 2) * i / 12
            const next = pointOnWall(segment, span.start + radius * Math.cos(angle), radius * Math.sin(angle))
            marks.bar(p.swing, previous, next, 0.004, 0.012, 0.004)
            previous = next
          }
        }
      }
      cursor = span.end
    }
    piece(tall, cursor, segment.length, 0, room.height_m, cursor === 0 ? WALL : 0, WALL)
    piece(low, cursor, segment.length, 0, LOW_WALL, cursor === 0 ? WALL : 0, WALL)
    const tallNode = tall.build(new Node(), { shadows: true }), lowNode = low.build(new Node(), { shadows: true })
    root.add(tallNode, lowNode)
    return { segment, tall: tallNode, low: lowNode }
  })

  for (const opening of room.openings) {
    if (opening.kind === "window" || !opening.keep_clear_m || opening.keep_clear_m <= 0) continue
    const span = openingSpan(room, opening, segments)
    if (!span) continue
    const corners = [pointOnWall(span.wall, span.start, 0.01), pointOnWall(span.wall, span.end, 0.01),
      pointOnWall(span.wall, span.end, opening.keep_clear_m), pointOnWall(span.wall, span.start, opening.keep_clear_m)]
    marks.polygon(p.zoneFill, corners, 0.003)
    corners.forEach((a, i) => marks.bar(p.zoneLine, a, corners[(i + 1) % 4], 0.005, 0.015, 0.004))
  }
  if (!marks.empty) marks.build(root, { priority: 5 })
  return { root, walls }
}
