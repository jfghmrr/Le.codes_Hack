import type { SceneObject } from "./scene/types"

export const furniturePaint = {
  bedFrame: "#B7AC9D",
  fabric: "#B9AFA1",
  fabricLight: "#CCC3B6",
  leather: "#9A6644",
  linen: "#F3F1EC",
  metal: "#2B2C30",
  neutral: "#BFC3CB",
  oak: "#C8B092",
  seam: "#8D8F95",
  storage: "#E3E1DC",
  wood: "#9B7556",
  woodDark: "#3E3C40",
} as const

type FurnitureMaterial = keyof typeof furniturePaint
type FurnitureBuilder = { box(material: FurnitureMaterial, x: number, y: number, z: number, width: number, height: number, depth: number): void }

const legs = (batch: FurnitureBuilder, material: FurnitureMaterial, w: number, d: number, inset: number, size: number, height: number) => {
  for (const x of [-1, 1]) for (const z of [-1, 1])
    batch.box(material, x * (w / 2 - inset - size / 2), height / 2, z * (d / 2 - inset - size / 2), size, height, size)
}

function sofaLike(batch: FurnitureBuilder, w: number, d: number, h: number, single: boolean, armchair: boolean) {
  const leg = Math.min(0.1, h * 0.12)
  const body = armchair ? "leather" : "fabric", cushion = armchair ? "leather" : "fabricLight", frame = armchair ? "wood" : "fabric"
  legs(batch, armchair ? "wood" : "metal", w, d, 0.05, armchair ? 0.045 : 0.05, leg)
  const seat = Math.max(leg + 0.12, h * 0.5)
  const back = Math.min(0.22, d * 0.26)
  const arm = Math.min(armchair ? 0.08 : 0.18, w * 0.12)
  const armTop = Math.max(seat + 0.08, h * 0.72)
  batch.box(frame, 0, (leg + seat - 0.1) / 2, 0.01, w, seat - 0.1 - leg, d - 0.02)
  batch.box(body, 0, (leg + h) / 2, -d / 2 + back / 2, w, h - leg, back)
  for (const side of [-1, 1]) batch.box(frame, side * (w / 2 - arm / 2), (leg + armTop) / 2, back / 2, arm, armTop - leg, d - back)
  const inner = w - 2 * arm
  const count = single ? 1 : inner > 1.5 ? 3 : 2
  const each = inner / count
  for (let i = 0; i < count; i++) {
    const x = -inner / 2 + each * (i + 0.5)
    batch.box(cushion, x, seat - 0.05, back / 2 + 0.01, each - 0.02, 0.14, d - back - 0.02)
    batch.box(cushion, x, seat + 0.02 + (h - seat) * 0.42, -d / 2 + back + 0.07, each - 0.03, (h - seat) * 0.8, 0.14)
  }
}

function chair(batch: FurnitureBuilder, w: number, d: number, h: number) {
  const seat = Math.min(0.47, h * 0.54)
  legs(batch, "wood", w, d, 0.02, 0.04, seat - 0.04)
  batch.box("wood", 0, seat - 0.02, 0, w, 0.04, d)
  batch.box("fabricLight", 0, seat + 0.02, 0.01, w - 0.04, 0.04, d - 0.06)
  for (const side of [-1, 1]) batch.box("wood", side * (w / 2 - 0.02), (seat + h) / 2, -d / 2 + 0.02, 0.04, h - seat, 0.04)
  batch.box("wood", 0, h - (h - seat) * 0.3, -d / 2 + 0.02, w - 0.04, (h - seat) * 0.45, 0.03)
}

function table(batch: FurnitureBuilder, w: number, d: number, h: number) {
  const top = Math.min(0.05, h * 0.12)
  batch.box("wood", 0, h - top / 2, 0, w, top, d)
  if (h < 0.55) {
    for (const side of [-1, 1]) batch.box("wood", side * (w / 2 - 0.16), (h - top) / 2, 0, 0.08, h - top, d * 0.7)
  } else legs(batch, "wood", w, d, 0.05, 0.06, h - top)
}

function desk(batch: FurnitureBuilder, w: number, d: number, h: number) {
  const top = 0.04
  batch.box("oak", 0, h - top / 2, 0, w, top, d)
  const drawers = Math.min(0.45, w * 0.38)
  batch.box("woodDark", w / 2 - drawers / 2 - 0.02, (h - top) / 2, 0.02, drawers, h - top, d - 0.06)
  for (let i = 1; i < 3; i++) batch.box("seam", w / 2 - drawers / 2 - 0.02, (h - top) * i / 3, d / 2 - 0.035, drawers - 0.04, 0.008, 0.012)
  for (const z of [-1, 1]) batch.box("metal", -w / 2 + 0.05, (h - top) / 2, z * (d / 2 - 0.05), 0.04, h - top, 0.04)
  batch.box("woodDark", -drawers / 2, h * 0.62, -d / 2 + 0.03, w - drawers - 0.12, h * 0.4, 0.02)
}

function bed(batch: FurnitureBuilder, w: number, d: number, h: number) {
  const head = 0.08, leg = 0.06, base = Math.min(0.34, h * 0.36), mattress = Math.min(0.24, h * 0.25)
  legs(batch, "metal", w, d, 0.06, 0.05, leg)
  batch.box("bedFrame", 0, (leg + base) / 2, head / 2, w, base - leg, d - head)
  batch.box("bedFrame", 0, h / 2, -d / 2 + head / 2, w, h, head)
  const top = base + mattress
  batch.box("linen", 0, base + mattress / 2, head / 2, w - 0.06, mattress, d - head - 0.04)
  const pillows = w > 1.2 ? 2 : 1
  for (let i = 0; i < pillows; i++) {
    const x = pillows === 1 ? 0 : (i ? 1 : -1) * (w / 4 - 0.02)
    batch.box("linen", x, top + 0.06, -d / 2 + head + 0.24, w / pillows - 0.16, 0.12, 0.36)
  }
  batch.box("fabric", 0, top + 0.015, d / 2 - d * 0.28 - 0.02, w - 0.04, 0.05, d * 0.56)
}

function cabinet(batch: FurnitureBuilder, body: FurnitureMaterial, w: number, d: number, h: number, leg: number, doors: number, rows: number) {
  if (leg > 0) legs(batch, "metal", w, d, 0.04, 0.04, leg)
  else batch.box("woodDark", 0, 0.03, 0, w - 0.04, 0.06, d - 0.04)
  const bottom = leg > 0 ? leg : 0.06
  batch.box(body, 0, (bottom + h) / 2, 0, w, h - bottom, d)
  const face = d / 2 + 0.004
  for (let i = 1; i < doors; i++) batch.box("seam", -w / 2 + w * i / doors, (bottom + h) / 2, face, 0.008, h - bottom - 0.04, 0.008)
  for (let i = 1; i < rows; i++) batch.box("seam", 0, bottom + (h - bottom) * i / rows, face, w - 0.04, 0.008, 0.008)
  const handles = rows > 1 ? rows : doors
  for (let i = 0; i < handles; i++) {
    const y = rows > 1 ? bottom + (h - bottom) * (i + 0.5) / rows : bottom + (h - bottom) * 0.55
    const x = rows > 1 ? 0 : -w / 2 + w * (i + 0.5) / doors + (i % 2 ? -1 : 1) * (w / doors / 2 - 0.06)
    batch.box("metal", x, y, face + 0.01, rows > 1 ? Math.min(0.16, w * 0.3) : 0.02, rows > 1 ? 0.02 : 0.18, 0.02)
  }
}

function shelf(batch: FurnitureBuilder, w: number, d: number, h: number) {
  const side = 0.025
  for (const x of [-1, 1]) batch.box("oak", x * (w / 2 - side / 2), h / 2, 0, side, h, d)
  batch.box("oak", 0, h / 2, -d / 2 + 0.006, w - 2 * side, h, 0.012)
  const levels = Math.max(2, Math.round(h / 0.36))
  for (let i = 0; i <= levels; i++) {
    const y = Math.min(h - 0.0125, 0.03 + (h - 0.05) * i / levels)
    batch.box("oak", 0, y, 0, w - 2 * side, 0.025, d - 0.01)
    if (i < levels && i % 2 === 0) {
      const gap = (h - 0.05) / levels
      batch.box(i % 4 ? "fabric" : "woodDark", -w / 4, y + Math.min(0.24, gap * 0.7) / 2 + 0.0125, 0, w * 0.3, Math.min(0.24, gap * 0.7), d * 0.7)
    }
  }
}

/** The visual model of one object in its local frame (base at y = 0, front towards +Z). */
export function buildFurnitureParts(object: Pick<SceneObject, "category" | "dimensions">, batch: FurnitureBuilder) {
  const { width_m: w, depth_m: d, height_m: h } = object.dimensions
  switch (object.category) {
    case "sofa": sofaLike(batch, w, d, h, w < 1.2, false); break
    case "armchair": sofaLike(batch, w, d, h, true, true); break
    case "chair": chair(batch, w, d, h); break
    case "table": table(batch, w, d, h); break
    case "desk": desk(batch, w, d, h); break
    case "bed": bed(batch, w, d, h); break
    case "wardrobe": cabinet(batch, "storage", w, d, h, 0, Math.max(2, Math.round(w / 0.5)), 1); break
    case "dresser": cabinet(batch, "woodDark", w, d, h, Math.min(0.12, h * 0.14), 1, 3); break
    case "nightstand": cabinet(batch, "woodDark", w, d, h, Math.min(0.1, h * 0.18), 1, 2); break
    case "shelf": shelf(batch, w, d, h); break
    default:
      batch.box("neutral", 0, h / 2, 0, w, h, d)
      batch.box("seam", 0, h + 0.004, 0, w * 0.96, 0.008, d * 0.96)
  }
}

