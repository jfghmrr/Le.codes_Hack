/**
 * Real CV worker output in the app's own pipeline: validate -> proposalToDraft -> review placement -> editor checks.
 *
 * Fixtures: byte-identical copies of contracts/fixtures/worker (numbers only). The worker ran with the GPU profile
 * (RF-DETR Seg Medium, extended categories on) on unrelated COCO val2017 photos, 1, 3, 6 and 8 per set; each set was
 * answered as v3 and as v2 for the same photos. Unrelated photos do not register, so these check how the app handles
 * real output (sizes, coordinates, orientation, ids, overlaps), not reconstruction accuracy.
 */
import { problemsOf, validateProposal, validateSceneDocument } from "../src/scene/validate"
import { proposalToDraft } from "../src/scene/convert"
import { DEFAULT_MARGIN_M, containsPoint, distanceToBoundary, overlaps } from "../src/scene/geometry"
import { outsideObjects, placeInside } from "../src/review-model"
import { scanIssues } from "../src/editor-model"
import type { SceneDocument, SceneProposal } from "../src/scene/types"
import type { Suite } from "./suite"

const FIXTURES: { name: string; v2: SceneProposal; v3: SceneProposal }[] = [
  { name: "1f", v2: asset("./fixtures/worker/gpu-1f.v2.json"), v3: asset("./fixtures/worker/gpu-1f.v3.json") },
  { name: "3f", v2: asset("./fixtures/worker/gpu-3f.v2.json"), v3: asset("./fixtures/worker/gpu-3f.v3.json") },
  { name: "6f", v2: asset("./fixtures/worker/gpu-6f.v2.json"), v3: asset("./fixtures/worker/gpu-6f.v3.json") },
  { name: "8f", v2: asset("./fixtures/worker/gpu-8f.v2.json"), v3: asset("./fixtures/worker/gpu-8f.v3.json") },
]
const SCAN_ID = "6d0c4a7e-2f1b-4e8a-9c3d-5b7e1a2f9c04"
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const finite = (...values: number[]) => values.every(v => typeof v === "number" && Number.isFinite(v))

function sceneChecks(s: Suite, name: string, proposal: SceneProposal, scene: SceneDocument) {
  const room = scene.rooms[0]
  const objects = room.objects
  s.equal(`${name}: one scene object per proposal object, same ids in order`, objects.map(o => o.object_id),
    proposal.objects.map(o => o.object_id))
  s.equal(`${name}: unique object ids`, new Set(objects.map(o => o.object_id)).size, objects.length)
  for (const object of objects) {
    const d = object.dimensions, p = object.position
    s.check(`${name}/${object.object_id}: finite positive size`, finite(d.width_m, d.depth_m, d.height_m)
      && d.width_m > 0 && d.depth_m > 0 && d.height_m > 0, JSON.stringify(d))
    s.check(`${name}/${object.object_id}: finite position`, finite(p.x, p.y, p.z), JSON.stringify(p))
    s.check(`${name}/${object.object_id}: yaw in [0, 360)`, object.yaw_deg >= 0 && object.yaw_deg < 360, String(object.yaw_deg))
    s.check(`${name}/${object.object_id}: never measured`, object.geometry_status !== "measured" as string
      && object.geometry_status !== "user_confirmed", object.geometry_status)
  }
  // Centres inside the floor, or the worker said the object is outside (it checks the centre with 5 cm slack).
  const flagged = new Set(proposal.warnings.filter(w => w.code === "object_outside_room").map(w => w.object_id))
  for (const object of objects) {
    const c = { x: object.position.x, z: object.position.z }
    const inside = containsPoint(room.floor_polygon_xz, c) || distanceToBoundary(room.floor_polygon_xz, c) <= 0.05
    s.check(`${name}/${object.object_id}: centre inside the room or flagged outside`, inside || flagged.has(object.object_id),
      JSON.stringify(c))
  }
  // Every overlapping pair is reported by the editor's own check (scanIssues), as the editor shows it.
  const issues = scanIssues(room)
  for (let i = 0; i < objects.length; i++) {
    for (let j = 0; j < i; j++) {
      if (overlaps(objects[i], objects[j], DEFAULT_MARGIN_M)) {
        s.check(`${name}: overlap ${objects[j].object_id}/${objects[i].object_id} reported`,
          issues.has(objects[i].object_id) && issues.has(objects[j].object_id))
      }
    }
  }
  // The review moves footprints that cross the room outline back inside; then the scene document is valid.
  const placed = placeInside(scene)
  const result = validateSceneDocument(placed)
  s.check(`${name}: valid SceneDocument after the review's placeInside`, result.ok, problemsOf(result).slice(0, 3).join(" | "))
  s.equal(`${name}: placeInside keeps every object`, placed.rooms[0].objects.map(o => o.object_id), objects.map(o => o.object_id))
  s.equal(`${name}: nothing outside after placeInside`, outsideObjects(placed).length, 0)
}

export function runWorkerOutputCases(s: Suite) {
  for (const { name, v2, v3 } of FIXTURES) {
    const asV2 = validateProposal(clone(v2))
    s.check(`${name}: worker v2 accepted by the shipped app`, asV2.ok, problemsOf(asV2).slice(0, 3).join(" | "))
    s.check(`${name}: worker v3 rejected without negotiation`, !validateProposal(clone(v3)).ok)
    const asV3 = validateProposal(clone(v3), { extended: true })
    s.check(`${name}: worker v3 accepted when negotiated`, asV3.ok, problemsOf(asV3).slice(0, 3).join(" | "))
    if (!asV2.ok || !asV3.ok) continue
    const draftV2 = proposalToDraft(asV2.value, SCAN_ID, "Комната")
    const draftV3 = proposalToDraft(asV3.value, SCAN_ID, "Комната")
    sceneChecks(s, `${name} v2`, asV2.value, draftV2.scene)
    sceneChecks(s, `${name} v3`, asV3.value, draftV3.scene)
    // The v2 objects keep exactly their geometry in the v3 draft; v3 only adds objects and finer categories.
    const byId = new Map(draftV3.scene.rooms[0].objects.map(o => [o.object_id, o]))
    for (const object of draftV2.scene.rooms[0].objects) {
      const twin = byId.get(object.object_id)
      s.check(`${name}: v2 object ${object.object_id} is in the v3 draft`, twin !== undefined)
      if (!twin) continue
      s.equal(`${name}/${object.object_id}: same pose and size in v2 and v3`,
        [twin.position, twin.yaw_deg, twin.dimensions], [object.position, object.yaw_deg, object.dimensions])
    }
    const extra = v3.objects.filter(o => (o as { v2_category?: string | null }).v2_category === null).length
    s.equal(`${name}: v3 adds only the extended objects`, draftV3.scene.rooms[0].objects.length,
      draftV2.scene.rooms[0].objects.length + extra)
  }
}
