/** Unit cases for src/scene: validators, geometry, conversions, demo scene. */
import { problemsOf, validatePlanResult, validateProposal, validateScanStatus, validateSceneDocument, type Validated } from "../src/scene/validate"
import { DEFAULT_MARGIN_M, fits, footprintFor, insideRoom, isAxisAlignedRectangle, isConvexPolygon, isSimplePolygon, overlaps,
  placeFootprint, polygonArea, roomBounds, worldFootprint } from "../src/scene/geometry"
import { legacyScenes, proposalToDraft, rescale, setRoomRectangle } from "../src/scene/convert"
import { ACCESS_CELL, roomAccessibility } from "../src/scene/accessibility"
import { demoScene } from "../src/scene/demo"
import { interpretResult, prepareRoute } from "../src/planner"
import { confirmObjectGeometry, confirmRoomGeometry, moveTo, resize as editorResize, withRoom } from "../src/editor-model"
import { addObject as addReviewObject, moveBy as moveReviewObject, resize as resizeReviewObject, setCategory, setRoomName } from "../src/review-model"
import { layoutCandidates } from "../src/recommendations"
import { asksForAlternative, newDialogue, readGoal, understand } from "../src/assistant-intent"
import { sceneView } from "../src/server/scene"
import type { PointXZ, SceneDocument, SceneObject, SceneProposal, SceneRoom } from "../src/scene/types"
import type { Suite } from "./suite"

// Byte-identical copies of contracts/fixtures (contracts/ is outside the LeCodes project, see .lecodesignore).
const DOCUMENT: SceneDocument = asset("./fixtures/scene-document.valid.json")
const PROPOSAL: SceneProposal = asset("./fixtures/scene-proposal.valid.json")
const REVIEWED_DOCUMENT: SceneDocument = asset("./fixtures/scene-document.reviewed.valid.json")
const SCAN_ID = "6d0c4a7e-2f1b-4e8a-9c3d-5b7e1a2f9c04"

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const doc = () => clone(DOCUMENT)
const proposal = () => clone(PROPOSAL)
const pts = (...values: [number, number][]): PointXZ[] => values.map(([x, z]) => ({ x, z }))

function box(id: string, x: number, z: number, width: number, depth: number, yaw = 0): SceneObject {
  const dimensions = { width_m: width, depth_m: depth, height_m: 0.8 }
  return {
    object_id: id, category: "unknown", name: id, position: { x, y: 0, z }, yaw_deg: yaw, dimensions,
    footprint_xz: footprintFor(dimensions), mobility: "movable", physical_kind: "existing", observation_ids: [],
    geometry_status: "user_confirmed",
  }
}

function room(points: PointXZ[], objects: SceneObject[] = []): SceneRoom {
  return { room_id: "r", name: "Комната", height_m: 2.6, floor_polygon_xz: points, geometry_status: "user_confirmed", openings: [], objects }
}

const RECT = pts([0, 0], [4, 0], [4, 3], [0, 3])
const L_SHAPE = pts([0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4])
const U_SHAPE = pts([0, 0], [5, 0], [5, 3], [3, 3], [3, 1], [2, 1], [2, 3], [0, 3])

function valid(s: Suite, name: string, result: Validated<unknown>) {
  s.check(name, result.ok, problemsOf(result).slice(0, 3).join(" | "))
}

function invalid(s: Suite, name: string, result: Validated<unknown>, fragment: string) {
  const errors = problemsOf(result)
  s.check(name, !result.ok && errors.some(error => error.includes(fragment)),
    result.ok ? "accepted" : `no "${fragment}" in ${errors.slice(0, 3).join(" | ")}`)
}

function documentCases(s: Suite) {
  valid(s, "golden legacy scene document still accepted", validateSceneDocument(doc()))
  valid(s, "golden reviewed scene document", validateSceneDocument(REVIEWED_DOCUMENT))
  const { geometry_reviewed: reviewedRoom, ...legacyRoom } = REVIEWED_DOCUMENT.rooms[0]
  s.equal("legacy response keeps the scene and strips explicit review fields", sceneView(REVIEWED_DOCUMENT), {
    ...REVIEWED_DOCUMENT,
    rooms: [{ ...legacyRoom, objects: legacyRoom.objects.map(({ geometry_reviewed, ...object }) => object) }],
  })
  s.equal("opt-in returns explicit review evidence", sceneView(REVIEWED_DOCUMENT, true), REVIEWED_DOCUMENT)
  const upper = doc()
  upper.reconstruction.scan_id = SCAN_ID.toUpperCase()
  valid(s, "uuid format accepts upper case", validateSceneDocument(upper))
  invalid(s, "not an object", validateSceneDocument(null), "ожидается объект")

  const mutate = (name: string, change: (d: any) => void, fragment: string) => {
    const d = doc()
    change(d)
    invalid(s, name, validateSceneDocument(d), fragment)
  }
  mutate("false room review marker rejected", d => { d.rooms[0].geometry_reviewed = false }, "geometry_reviewed")
  mutate("pending room cannot carry review marker", d => {
    d.rooms[0].geometry_status = "estimated"
    d.rooms[0].geometry_reviewed = true
  }, "geometry_reviewed")
  mutate("virtual object cannot carry review marker", d => { d.rooms[0].objects[2].geometry_reviewed = true }, "geometry_reviewed")
  mutate("schema_version 1", d => { d.schema_version = 1 }, "schema_version")
  mutate("unknown top-level key", d => { d.extra = true }, "extra: лишнее поле")
  mutate("no rooms", d => { d.rooms = [] }, "rooms: число элементов")
  mutate("base above 3 m", d => { d.rooms[0].objects[0].position.y = 3.5 }, "rooms[0].objects[0].position.y")
  mutate("yaw 360", d => { d.rooms[0].objects[0].yaw_deg = 360 }, "rooms[0].objects[0].yaw_deg")
  mutate("NaN width", d => { d.rooms[0].objects[0].dimensions.width_m = Number.NaN }, "dimensions.width_m: ожидается конечное число")
  mutate("infinite x", d => { d.rooms[0].objects[0].position.x = Infinity }, "position.x: ожидается конечное число")
  mutate("duplicate object id", d => { d.rooms[0].objects[1].object_id = "o0" }, "«o0» повторяется")
  mutate("concave footprint", d => {
    d.rooms[0].objects[0].footprint_xz = pts([-1, -0.4], [1, -0.4], [0, 0], [1, 0.4], [-1, 0.4])
  }, "выпуклым")
  mutate("clockwise footprint", d => { d.rooms[0].objects[0].footprint_xz.reverse() }, "площадь")
  mutate("self-intersecting floor", d => { d.rooms[0].floor_polygon_xz = pts([0, 0], [4.6, 3.8], [4.6, 0], [0, 3.8]) }, "самопересекается")
  mutate("repeated closing vertex", d => { d.rooms[0].floor_polygon_xz.push({ x: 0, z: 0 }) }, "повторяет вершину")
  mutate("33 floor vertices", d => {
    d.rooms[0].floor_polygon_xz = Array.from({ length: 33 }, (_, i) => ({ x: 2 + Math.cos(i / 33 * 2 * Math.PI), z: 2 + Math.sin(i / 33 * 2 * Math.PI) }))
  }, "floor_polygon_xz: число элементов")
  mutate("opening on a missing wall", d => { d.rooms[0].openings[0].wall_index = 4 }, "wall_index: стены 4 нет")
  mutate("opening longer than its wall", d => { d.rooms[0].openings[0].offset_m = 4 }, "не помещается на стене")
  mutate("opening above the ceiling", d => { d.rooms[0].openings[0].height_m = 2.7 }, "выше потолка")
  mutate("overlapping openings", d => {
    d.rooms[0].openings.push({ opening_id: "window_1", wall_index: 2, kind: "window", offset_m: 1, width_m: 0.8, height_m: 1.2, sill_m: 0.9 })
  }, "пересекаются")
  mutate("duplicate opening id", d => {
    d.rooms[0].openings.push({ ...d.rooms[0].openings[0], wall_index: 0 })
  }, "«door_0» повторяется")
  mutate("object 0.2 m outside", d => { d.rooms[0].objects[0].position.z = 0.26 }, "выходит за пределы комнаты")
  const nearWall = doc()
  nearWall.rooms[0].objects[0].position.z = 0.43
  valid(s, "object 3 cm outside is within tolerance", validateSceneDocument(nearWall))
  mutate("name of 61 characters", d => { d.rooms[0].objects[0].name = "Д".repeat(61) }, "rooms[0].objects[0].name")
  mutate("empty name", d => { d.rooms[0].objects[0].name = "" }, "rooms[0].objects[0].name")
  mutate("duplicate observation ids", d => { d.rooms[0].objects[0].observation_ids = ["f0-o0", "f0-o0"] }, "observation_ids")
  mutate("scan_id not a uuid", d => { d.reconstruction.scan_id = "scan-1" }, "reconstruction.scan_id")
  mutate("more registered frames than frames", d => { d.reconstruction.frames_registered = 3 }, "frames_registered")
  mutate("unknown scale method", d => { d.calibration.scale_method = "auto" }, "calibration.scale_method")
  mutate("zero scale factor", d => { d.calibration.scale_factor = 0 }, "calibration.scale_factor")
  mutate("unknown category", d => { d.rooms[0].objects[0].category = "lamp" }, "rooms[0].objects[0].category")
  mutate("missing mobility", d => { delete d.rooms[0].objects[0].mobility }, "rooms[0].objects[0].mobility: обязательное поле")
  mutate("room height below 1.8", d => { d.rooms[0].height_m = 1.5 }, "rooms[0].height_m")
  mutate("duplicate room id", d => {
    const second = clone(d.rooms[0])
    second.objects = []
    second.openings = []
    d.rooms.push(second)
  }, "«room_0» повторяется")

  const lShaped = doc()
  lShaped.rooms[0].floor_polygon_xz = L_SHAPE
  lShaped.rooms[0].openings = []
  lShaped.rooms[0].objects = [box("a", 1, 3, 1, 1), box("b", 3, 1, 1, 1, 30)]
  valid(s, "L-shaped room with objects inside", validateSceneDocument(lShaped))
  lShaped.rooms[0].objects.push(box("c", 3, 3, 1, 1))
  invalid(s, "object in the outer notch of an L-shaped room", validateSceneDocument(lShaped), "«c» выходит за пределы комнаты")
}

function proposalCases(s: Suite) {
  valid(s, "golden scene proposal", validateProposal(proposal()))
  const mutate = (name: string, change: (p: any) => void, fragment: string) => {
    const p = proposal()
    change(p)
    invalid(s, name, validateProposal(p), fragment)
  }
  mutate("wrong kind", p => { p.kind = "proposal" }, "kind")
  mutate("observation of a missing frame", p => { p.observations[0].frame_id = "f7" }, "нет кадра «f7»")
  mutate("object lists a missing observation", p => { p.objects[1].observation_ids = ["f0-o1", "zz"] }, "нет наблюдения «zz»")
  mutate("observation points to an object that does not list it", p => { p.observations[1].object_id = "o0" }, "не ссылается на это наблюдение")
  mutate("duplicate frame id", p => { p.frames[1].frame_id = "f0" }, "кадр «f0» повторяется")
  mutate("inverted bbox", p => { p.observations[0].bbox = [0.69, 0.41, 0.28, 0.66] }, "observations[0].bbox")
  mutate("sides do not match the walls", p => { p.room.sides.pop() }, "room.sides")
  mutate("unknown reference frame", p => { p.calibration.reference_frame_id = "f5" }, "calibration.reference_frame_id")
  mutate("warning about a missing object", p => { p.warnings[3].object_id = "o9" }, "warnings[3].object_id")
  mutate("reference_frame_id is required", p => { delete p.calibration.reference_frame_id }, "calibration.reference_frame_id: обязательное поле")
  mutate("level L3", p => { p.level = "L3" }, "level")
  mutate("uncertainty needs yaw_deg", p => { delete p.objects[0].uncertainty.yaw_deg }, "objects[0].uncertainty.yaw_deg: обязательное поле")
  mutate("pose matrix of 15 numbers", p => { p.frames[0].pose.world_from_camera.pop() }, "world_from_camera")
  mutate("mask point outside the image", p => { p.observations[0].mask.points[0] = [1.2, 0.4] }, "mask.points[0][0]")
  mutate("category outside the detector set", p => { p.objects[0].category = "wardrobe" }, "objects[0].category")
  mutate("frames_seen above the frame count", p => { p.objects[1].frames_seen = 3 }, "objects[1].frames_seen")
  const l0 = proposal()
  l0.level = "L0"
  l0.room.floor_polygon_xz = null
  l0.room.sides = []
  l0.room.geometry_status = "unknown"
  valid(s, "L0 proposal without a floor polygon", validateProposal(l0))
}

function status(patch: Record<string, unknown> = {}) {
  return {
    schema_version: 2, scan_id: SCAN_ID, state: "queued", stage: null, frames_total: 2, queue_position: 0,
    created_at: "2026-11-27T18:00:00Z", updated_at: "2026-11-27T18:00:01.250+03:00", poll_after_ms: 1500,
    error: null, result: null, previews: [], ...patch,
  }
}

function statusCases(s: Suite) {
  valid(s, "queued status", validateScanStatus(status()))
  valid(s, "running status", validateScanStatus(status({ state: "running", stage: "depth" })))
  valid(s, "ready status with the golden proposal", validateScanStatus(status({ state: "ready", stage: "fusion", result: proposal(),
    previews: [{ frame_id: "f0", url: "/api/v2/scans/x/frames/f0/preview?exp=1&sig=a", expires_at: "2026-11-27T19:00:00Z" }] })))
  invalid(s, "ready status without a result", validateScanStatus(status({ state: "ready" })), "result")
  invalid(s, "ready status with a broken proposal", validateScanStatus(status({ state: "ready", result: { ...proposal(), kind: "x" } })), "result.kind")
  invalid(s, "failed status without an error", validateScanStatus(status({ state: "failed" })), "error")
  valid(s, "failed status with an error", validateScanStatus(status({ state: "failed", error: { code: "RECOGNITION_UNAVAILABLE", retryable: true } })))
  invalid(s, "unknown state", validateScanStatus(status({ state: "done" })), "state")
  invalid(s, "unknown stage", validateScanStatus(status({ state: "running", stage: "upload" })), "stage")
  invalid(s, "result while running", validateScanStatus(status({ state: "running", result: proposal() })), "result")
  invalid(s, "created_at not a date-time", validateScanStatus(status({ created_at: "yesterday" })), "created_at")
  invalid(s, "date-time with month 13", validateScanStatus(status({ updated_at: "2026-13-45T99:00:00Z" })), "updated_at")
  invalid(s, "unknown status key", validateScanStatus(status({ progress: 0.5 })), "progress: лишнее поле")
  invalid(s, "preview of a bad frame id", validateScanStatus(status({ previews: [{ frame_id: "x", url: "/p", expires_at: "2026-11-27T19:00:00Z" }] })), "previews[0].frame_id")
  invalid(s, "poll_after_ms above 60 s", validateScanStatus(status({ poll_after_ms: 90000 })), "poll_after_ms")

  const plan = { status: "found", ordered_steps: [{ object_id: "sofa", waypoints: [{ x: 1, z: 1, yaw_deg: 0 }, { x: 1.1, z: 1, yaw_deg: 15 }] }], expanded: 3 }
  valid(s, "planner result", validatePlanResult(plan))
  valid(s, "planner result with extra fields", validatePlanResult({ ...plan, diagnostics: {}, ordered_steps: [{ ...plan.ordered_steps[0], estimated_duration_s: 2 }] }))
  valid(s, "planner failure without steps", validatePlanResult({ status: "invalid_goal", ordered_steps: [], expanded: 0 }))
  invalid(s, "planner status outside the enum", validatePlanResult({ ...plan, status: "error" }), "status")
  invalid(s, "waypoint yaw 360", validatePlanResult({ ...plan, ordered_steps: [{ object_id: "sofa", waypoints: [{ x: 1, z: 1, yaw_deg: 360 }] }] }), "yaw_deg")
  invalid(s, "found without steps", validatePlanResult({ ...plan, ordered_steps: [] }), "ordered_steps")
}

function geometryCases(s: Suite) {
  s.equal("rectangular footprint", footprintFor({ width_m: 2, depth_m: 1, height_m: 0.5 }), pts([-1, -0.5], [1, -0.5], [1, 0.5], [-1, 0.5]))
  s.near("footprint area", polygonArea(footprintFor({ width_m: 2, depth_m: 1, height_m: 0.5 })), 2)
  s.equal("yaw 90 maps local +X to world −Z", placeFootprint(pts([1, 0]), { x: 0, z: 0, yaw_deg: 90 }), pts([0, -1]))
  s.equal("yaw 90 maps local +Z to world +X", placeFootprint(pts([0, 1]), { x: 0, z: 0, yaw_deg: 90 }), pts([1, 0]))
  const turned = placeFootprint(pts([1, 0], [0, 1]), { x: 1, z: 2, yaw_deg: 30 })
  s.near("yaw 30: +X → (cos, −sin) x", turned[0].x, 1 + Math.cos(Math.PI / 6))
  s.near("yaw 30: +X → (cos, −sin) z", turned[0].z, 2 - 0.5)
  s.near("yaw 30: +Z → (sin, cos) x", turned[1].x, 1 + 0.5)
  s.near("yaw 30: +Z → (sin, cos) z", turned[1].z, 2 + Math.cos(Math.PI / 6))
  s.equal("world footprint at yaw 90", worldFootprint(box("a", 0, 0, 2, 1, 90)), pts([-0.5, 1], [-0.5, -1], [0.5, -1], [0.5, 1]))
  s.near("rotation keeps the area positive", polygonArea(worldFootprint(box("a", 3, 1, 2, 1, 137))), 2)
  s.near("room area", polygonArea(RECT), 12)
  s.near("reversed polygon has negative area", polygonArea([...RECT].reverse()), -12)
  s.equal("room bounds", roomBounds(room(pts([1, 2], [5, 2], [5, 6], [1, 6]))), { min_x: 1, min_z: 2, width: 4, depth: 4 })
  s.check("rectangle is axis-aligned", isAxisAlignedRectangle(room(RECT)))
  s.check("rectangle from another corner", isAxisAlignedRectangle(room(pts([4, 3], [0, 3], [0, 0], [4, 0]))))
  s.check("clockwise rectangle is rejected", !isAxisAlignedRectangle(room([...RECT].reverse())))
  s.check("diamond is not axis-aligned", !isAxisAlignedRectangle(room(pts([1, 0], [2, 1], [1, 2], [0, 1]))))
  s.check("L shape is not a rectangle", !isAxisAlignedRectangle(room(L_SHAPE)))

  s.check("bow tie is not simple", !isSimplePolygon(pts([0, 0], [2, 2], [2, 0], [0, 2])))
  s.check("spike is not simple", !isSimplePolygon(pts([0, 0], [2, 0], [1, 0])))
  s.check("repeated vertex is not simple", !isSimplePolygon(pts([0, 0], [2, 0], [2, 0], [2, 2])))
  s.check("L shape is simple", isSimplePolygon(L_SHAPE))
  s.check("U shape is simple", isSimplePolygon(U_SHAPE))
  s.check("rectangle is convex", isConvexPolygon(RECT))
  s.check("collinear vertex keeps convexity", isConvexPolygon(pts([0, 0], [2, 0], [4, 0], [4, 3], [0, 3])))
  s.check("L shape is not convex", !isConvexPolygon(L_SHAPE))

  // Separating axes with margin (planner.rs semantics: separated when some gap ≥ margin).
  const a = box("a", 0.5, 0.5, 1, 1)
  s.check("touching boxes are clear without margin", !overlaps(a, box("b", 1.5, 0.5, 1, 1), 0))
  s.check("touching boxes overlap within the default margin", overlaps(a, box("b", 1.5, 0.5, 1, 1)))
  s.check("gap equal to the margin is clear", !overlaps(a, box("b", 1.5 + DEFAULT_MARGIN_M, 0.5, 1, 1)))
  s.check("3 cm gap is clear", !overlaps(a, box("b", 1.53, 0.5, 1, 1)))
  s.check("2 cm gap overlaps", overlaps(a, box("b", 1.52, 0.5, 1, 1)))
  const corner = 1 + Math.SQRT2 / 2
  s.check("45° corner 5 cm away is clear", !overlaps(a, box("r", corner + 0.05, 0.5, 1, 1, 45)))
  s.check("45° corner 1 cm away overlaps", overlaps(a, box("r", corner + 0.01, 0.5, 1, 1, 45)))
  s.check("45° corner pushed in overlaps", overlaps(a, box("r", corner - 0.05, 0.5, 1, 1, 45), 0))
  s.check("contained box overlaps", overlaps(box("big", 2, 2, 3, 3), box("small", 2, 2, 0.5, 0.5), 0))
  s.check("overlap is symmetric", overlaps(box("r", corner + 0.01, 0.5, 1, 1, 45), a))

  const rect = room(RECT)
  s.check("box on the wall fails the default clearance", !insideRoom(box("w", 0.5, 1.5, 1, 1), rect))
  s.check("box on the wall is inside without clearance", insideRoom(box("w", 0.5, 1.5, 1, 1), rect, 0))
  s.check("clearance equal to the margin is enough", insideRoom(box("w", 0.5 + DEFAULT_MARGIN_M, 1.5, 1, 1), rect))
  s.check("3 cm overhang passes a 5 cm tolerance", insideRoom(box("w", 0.47, 1.5, 1, 1), rect, -0.05))
  s.check("7 cm overhang fails a 5 cm tolerance", !insideRoom(box("w", 0.43, 1.5, 1, 1), rect, -0.05))
  s.check("box far outside", !insideRoom(box("w", 10, 10, 1, 1), rect, -0.05))
  s.check("rotated box keeps 4 cm from the wall", insideRoom(box("w", 0.75, 1.5, 1, 1, 45), rect))
  s.check("rotated box corner too close to the wall", !insideRoom(box("w", 0.72, 1.5, 1, 1, 45), rect))
  const l = room(L_SHAPE)
  s.check("box inside the L arm", insideRoom(box("w", 1, 3, 1, 1), l))
  s.check("box in the L notch", !insideRoom(box("w", 3, 3, 1, 1), l, 0))
  s.check("box across the reflex corner", !insideRoom(box("w", 2.2, 2.2, 1, 1), l, 0))
  s.check("reflex corner inside a diamond", !insideRoom(box("w", 1.9, 1.9, Math.SQRT1_2, Math.SQRT1_2, 45), l, -0.05))
  const u = room(U_SHAPE)
  s.check("box inside the U arm", insideRoom(box("w", 1, 2, 1, 1), u))
  s.check("box bridging the U gap", !insideRoom(box("w", 2.5, 2, 2, 0.6), u, 0))
  s.check("box bridging the U gap, with tolerance", !insideRoom(box("w", 2.5, 2, 2, 0.6), u, -0.05))

  const first = box("first", 1, 1, 1, 1)
  s.check("fits ignores the object itself", fits(first, [first, box("other", 2.5, 1, 1, 1)], rect))
  s.check("fits sees an overlapping object", !fits(first, [first, box("other", 1.8, 1, 1, 1)], rect))
  s.check("fits sees the wall", !fits(box("first", 0.51, 1, 1, 1), [], rect))
}

function demoCases(s: Suite) {
  const demo = demoScene()
  valid(s, "demo scene", validateSceneDocument(demo))
  s.equal("demo level", demo.reconstruction.level, "demo")
  const space = demo.rooms[0]
  s.equal("demo room size", roomBounds(space), { min_x: 0, min_z: 0, width: 5.4, depth: 4.2 })
  s.equal("demo height", space.height_m, 2.7)
  s.equal("demo objects", space.objects.map(o => `${o.object_id}:${o.category}:${o.mobility}:${o.geometry_status}`),
    ["sofa:sofa:movable:user_confirmed", "table:table:movable:user_confirmed", "chair:armchair:movable:user_confirmed", "cabinet:wardrobe:fixed:user_confirmed"])
  s.equal("demo window", space.openings.map(o => [o.kind, o.wall_index, o.offset_m, o.width_m, o.sill_m, o.height_m]), [["window", 0, 1.4, 2, 0.9, 1.25]])
  s.check("demo layout is collision-free", space.objects.every(o => fits(o, space.objects, space)))
  const other = demoScene()
  other.rooms[0].objects[0].position.x = 3
  s.equal("demo scenes are independent copies", demoScene().rooms[0].objects[0].position.x, 1.5)
}

function convertCases(s: Suite) {
  const source = proposal()
  const { scene, needs_room } = proposalToDraft(source, SCAN_ID, "  Гостиная  ")
  s.equal("proposal is not mutated", source, PROPOSAL)
  s.equal("polygon proposal needs no room size", needs_room, false)
  valid(s, "draft from the golden proposal", validateSceneDocument(scene))
  const draftRoom = scene.rooms[0]
  s.equal("draft room", [draftRoom.name, draftRoom.geometry_status, draftRoom.height_m], ["Гостиная", "partial", 2.6])
  s.equal("draft floor", draftRoom.floor_polygon_xz, PROPOSAL.room.floor_polygon_xz)
  s.equal("russian names", draftRoom.objects.map(o => o.name), ["Диван", "Стол", "Стул 1", "Стул 2"])
  s.equal("geometry statuses kept", draftRoom.objects.map(o => o.geometry_status), ["estimated", "estimated", "partial", "prior"])
  s.equal("uncertainty kept", draftRoom.objects[0].uncertainty, PROPOSAL.objects[0].uncertainty)
  s.equal("observation ids kept", draftRoom.objects[2].observation_ids, ["f0-o2", "f1-o1"])
  s.equal("category confidence kept", draftRoom.objects[3].category_confidence, 0.52)
  s.check("existing movable objects", draftRoom.objects.every(o => o.physical_kind === "existing" && o.mobility === "movable"))
  s.equal("footprint from dimensions", draftRoom.objects[0].footprint_xz, footprintFor(PROPOSAL.objects[0].dimensions))
  s.equal("reconstruction", scene.reconstruction, { level: "L2", scan_id: SCAN_ID, frames_total: 2, frames_registered: 2 })
  s.equal("calibration", scene.calibration, { scale_method: "monocular_metric_prior", scale_factor: 1 })
  s.equal("empty room name", proposalToDraft(proposal(), SCAN_ID, "   ").scene.rooms[0].name, "Комната")
  s.equal("long room name is cut", Array.from(proposalToDraft(proposal(), SCAN_ID, "К".repeat(80)).scene.rooms[0].name).length, 60)

  const saved = setRoomName(scene, "Кабинет")
  s.equal("saving draft preserves room estimate", saved.rooms[0].geometry_status, "partial")
  s.equal("saving draft preserves object geometry statuses", saved.rooms[0].objects.map(o => o.geometry_status), ["estimated", "estimated", "partial", "prior"])
  s.equal("saving keeps uncertainty", saved.rooms[0].objects[0].uncertainty, PROPOSAL.objects[0].uncertainty)
  s.equal("saving renames only the copy", saved.rooms[0].name, "Кабинет")
  s.equal("saving does not mutate room name", scene.rooms[0].name, "Гостиная")
  const roundTrip = JSON.parse(JSON.stringify(saved))
  valid(s, "proposal → draft → save → JSON round trip", validateSceneDocument(roundTrip))
  s.equal("round trip keeps the scene", roundTrip, saved)
  const folder = saved.rooms[0].objects[0]
  const categorized = setCategory(saved, folder.object_id, "armchair").rooms[0].objects[0]
  s.equal("category edit preserves estimate", categorized.geometry_status, folder.geometry_status)
  s.equal("category edit preserves geometry uncertainty", categorized.uncertainty, folder.uncertainty)
  const edited = resizeReviewObject(saved, folder.object_id, { ...folder.dimensions, width_m: folder.dimensions.width_m - 0.1 })
    .rooms[0].objects[0]
  s.equal("one review dimension keeps object estimate", edited.geometry_status, folder.geometry_status)
  const { width_m: _changed, ...rest } = folder.uncertainty!
  s.equal("one review dimension only clears corresponding uncertainty", edited.uncertainty, rest)
  const moved = moveReviewObject(saved, folder.object_id, 0.1, 0).rooms[0].objects[0]
  const { position_m: _moved, ...poseRest } = folder.uncertainty!
  s.equal("review position edit only clears position uncertainty", moved.uncertainty, poseRest)
  s.equal("review position edit preserves geometry estimate", moved.geometry_status, folder.geometry_status)

  const l0 = proposal()
  l0.level = "L0"
  l0.room.floor_polygon_xz = null
  l0.room.sides = []
  l0.room.geometry_status = "unknown"
  const provisional = proposalToDraft(l0, SCAN_ID, "Спальня")
  s.equal("L0 needs the room size", provisional.needs_room, true)
  s.equal("L0 room status", provisional.scene.rooms[0].geometry_status, "unknown")
  s.check("L0 provisional floor is a rectangle at the origin", isAxisAlignedRectangle(provisional.scene.rooms[0]) &&
    roomBounds(provisional.scene.rooms[0]).min_x === 0 && roomBounds(provisional.scene.rooms[0]).min_z === 0)
  valid(s, "L0 provisional draft contains every object", validateSceneDocument(provisional.scene))
  const sized = setRoomRectangle(provisional.scene, 3.4, 2.8)
  s.equal("entered room size", sized.rooms[0].floor_polygon_xz, pts([0, 0], [3.4, 0], [3.4, 2.8], [0, 2.8]))
  s.equal("entered room is confirmed", sized.rooms[0].geometry_status, "user_confirmed")
  s.check("objects moved inside the entered room", sized.rooms[0].objects.every(o => insideRoom(o, sized.rooms[0])))
  s.equal("moving keeps statuses", sized.rooms[0].objects.map(o => o.geometry_status), ["estimated", "estimated", "partial", "prior"])
  valid(s, "sized L0 draft", validateSceneDocument(sized))
  s.throws("room size must be positive", () => setRoomRectangle(provisional.scene, 0, 3), error => error instanceof RangeError)
  s.throws("room size must be finite", () => setRoomRectangle(provisional.scene, Number.NaN, 3), error => error instanceof RangeError)

  const empty = proposal()
  empty.level = "L0"
  empty.room.floor_polygon_xz = null
  empty.room.sides = []
  empty.objects = []
  empty.observations = empty.observations.map(o => ({ ...o, object_id: null }))
  empty.warnings = [{ code: "no_objects" }]
  valid(s, "L0 proposal without objects", validateProposal(empty))
  const placeholder = proposalToDraft(empty, SCAN_ID, "Кухня")
  s.equal("placeholder room without objects", roomBounds(placeholder.scene.rooms[0]), { min_x: 0, min_z: 0, width: 4, depth: 3 })
  valid(s, "placeholder draft", validateSceneDocument(placeholder.scene))

  const offset = proposal()
  offset.room.floor_polygon_xz = offset.room.floor_polygon_xz!.map(p => ({ x: p.x + 1, z: p.z + 0.5 }))
  offset.objects.forEach(o => { o.position.x += 1; o.position.z += 0.5 })
  const shifted = proposalToDraft(offset, SCAN_ID, "Гостиная").scene.rooms[0]
  s.equal("floor moved to the origin", roomBounds(shifted).min_x + roomBounds(shifted).min_z, 0)
  s.near("objects move with the floor", shifted.objects[0].position.x, 2.2)

  const scaled = rescale(scene, 1.1, "user_reference")
  s.near("rescaled floor", scaled.rooms[0].floor_polygon_xz[1].x, 4.6 * 1.1)
  s.near("rescaled room height", scaled.rooms[0].height_m, 2.6 * 1.1)
  s.near("rescaled position", scaled.rooms[0].objects[0].position.x, 2.2 * 1.1)
  s.near("rescaled width", scaled.rooms[0].objects[0].dimensions.width_m, 2.05 * 1.1)
  s.near("rescaled footprint", scaled.rooms[0].objects[0].footprint_xz[1].x, 1.025 * 1.1)
  s.near("rescaled position uncertainty", scaled.rooms[0].objects[0].uncertainty!.position_m!, 0.18 * 1.1)
  s.equal("yaw uncertainty is not a length", scaled.rooms[0].objects[0].uncertainty!.yaw_deg, 8)
  s.equal("rescale records the factor", scaled.calibration, { scale_method: "user_reference", scale_factor: 1.1 })
  s.equal("rescale does not mutate", scene.rooms[0].objects[0].position.x, 2.2)
  valid(s, "rescaled draft", validateSceneDocument(scaled))
  const scaledDocument = rescale(doc(), 1.1, "manual")
  s.near("rescaled opening offset", scaledDocument.rooms[0].openings[0].offset_m, 0.44)
  s.near("rescaled keep-clear zone", scaledDocument.rooms[0].openings[0].keep_clear_m!, 0.88)
  s.equal("virtual object keeps catalog size", scaledDocument.rooms[0].objects[2].dimensions, DOCUMENT.rooms[0].objects[2].dimensions)
  s.near("virtual object position scales", scaledDocument.rooms[0].objects[2].position.x, 0.385)
  s.near("accumulated scale factor", scaledDocument.calibration.scale_factor!, 1.04 * 1.1)
  valid(s, "rescaled golden document", validateSceneDocument(scaledDocument))
  for (const factor of [0, -1, Number.NaN, Infinity, 20]) {
    s.throws(`rescale refuses ${factor}`, () => rescale(doc(), factor, "manual"), error => error instanceof RangeError)
  }
}

const LEGACY_SPACES = "movelogic.prototype.spaces.v1"
const LEGACY_DEMO = "movelogic.prototype.demo.v1"

function legacyCases(s: Suite) {
  const sofa = { object_id: "scan_0", name: "Диван", category: "sofa", x: 1.2, z: 0.6, yaw_deg: 0, width_m: 1.9, depth_m: 0.85, height_m: 0.8, fixed: false }
  const chair = { object_id: "scan_1", name: "Стул", category: "chair", x: 3, z: 2.5, yaw_deg: 90, width_m: 0.5, depth_m: 0.5, height_m: 0.85, fixed: true }
  const armchair = { object_id: "extra_1", name: "Кресло", category: "chair", x: 3, z: 1, yaw_deg: 0, width_m: 0.84, depth_m: 0.85, height_m: 0.87, fixed: false }
  localStorage.setItem(LEGACY_SPACES, JSON.stringify([{
    id: "room_1", updated_at: 1,
    room: { title: "Новая комната", width: 4, depth: 3.5, height: 2.6, demo: false, objects: [sofa, chair] },
    variants: [[{ ...sofa, z: 1.6 }, armchair]],
  }]))
  localStorage.setItem(LEGACY_DEMO, JSON.stringify([
    { object_id: "sofa", name: "Диван", category: "sofa", x: 1.5, z: 1.25, yaw_deg: 0, width_m: 2, depth_m: 0.88, height_m: 0.83, fixed: false },
    { object_id: "table", name: "Стол", category: "table", x: 2.63, z: 2, yaw_deg: 0, width_m: 1.1, depth_m: 0.68, height_m: 0.42, fixed: false },
    { object_id: "chair", name: "Кресло", category: "chair", x: 4.1, z: 2.85, yaw_deg: 0, width_m: 0.84, depth_m: 0.85, height_m: 0.87, fixed: false },
    { object_id: "cabinet", name: "Шкаф", category: "wardrobe", x: 4.62, z: 0.5, yaw_deg: 0, width_m: 1.05, depth_m: 0.65, height_m: 1.85, fixed: true },
    { object_id: "extra_2", name: "Кровать", category: "bed", x: 1, z: 3.1, yaw_deg: 0, width_m: 1.45, depth_m: 1.95, height_m: 0.68, fixed: false },
  ]))
  const spaces = legacyScenes()
  s.equal("legacy spaces found", spaces.map(space => [space.title, space.variants.length]), [["Новая комната", 1], ["Гостиная", 1]])
  const [scanned, demo] = spaces
  if (scanned && demo) {
    valid(s, "legacy source", validateSceneDocument(scanned.source))
    s.equal("legacy room", [roomBounds(scanned.source.rooms[0]), scanned.source.rooms[0].height_m, scanned.source.reconstruction.level,
      scanned.source.calibration.scale_method], [{ min_x: 0, min_z: 0, width: 4, depth: 3.5 }, 2.6, "manual", "manual"])
    s.equal("legacy objects", scanned.source.rooms[0].objects.map(o => `${o.object_id}:${o.category}:${o.mobility}:${o.physical_kind}:${o.yaw_deg}`),
      ["scan_0:sofa:movable:existing:0", "scan_1:chair:fixed:existing:90"])
    valid(s, "legacy variant", validateSceneDocument(scanned.variants[0]))
    s.equal("legacy variant objects", scanned.variants[0].rooms[0].objects.map(o => `${o.object_id}:${o.category}:${o.physical_kind}:${o.position.z}`),
      ["scan_0:sofa:existing:1.6", "extra_1:armchair:virtual:1"])
    s.equal("legacy demo source is the demo scene", demo.source, demoScene())
    valid(s, "legacy demo variant", validateSceneDocument(demo.variants[0]))
    const variant = demo.variants[0].rooms[0]
    s.equal("legacy demo variant keeps the window", variant.openings.map(o => o.opening_id), ["window_0"])
    s.equal("legacy demo variant objects", variant.objects.map(o => `${o.object_id}:${o.category}:${o.mobility}:${o.physical_kind}`),
      ["sofa:sofa:movable:existing", "table:table:movable:existing", "chair:armchair:movable:existing", "cabinet:wardrobe:fixed:existing", "extra_2:bed:movable:virtual"])
  }
  localStorage.setItem(LEGACY_SPACES, "{not json")
  localStorage.removeItem(LEGACY_DEMO)
  s.equal("broken legacy data is skipped", legacyScenes(), [])
  localStorage.removeItem(LEGACY_SPACES)
  s.equal("no legacy data", legacyScenes(), [])
}

export function runSceneCases(s: Suite) {
  s.group("documents", () => documentCases(s))
  s.group("proposals", () => proposalCases(s))
  s.group("statuses", () => statusCases(s))
  s.group("geometry", () => geometryCases(s))
  s.group("manual placement of a photo observation", () => {
    const scene = demoScene()
    const observation = { id: "f1-o9", confidence: 0.61, point: { x: 1, y: 0, z: 3 } }
    const result = addReviewObject(scene, "chair", observation)
    const object = result.scene.rooms[0].objects.find(item => item.object_id === result.id)
    s.check("manual placement succeeds at a free point", result.placed)
    s.equal("keeps observation and tentative geometry", [object?.position, object?.observation_ids, object?.category_confidence, object?.geometry_status],
      [observation.point, [observation.id], observation.confidence, "prior"])
    const outside = addReviewObject(scene, "chair", { ...observation, point: { x: -1, y: 0, z: 3 } })
    s.check("rejects positioning outside the room without mutating the original", !outside.placed && outside.scene === scene)
  })
  s.group("editor overlap recovery", () => {
    const room = demoScene().rooms[0]
    room.openings = []
    room.objects = [box("moving", 1.7, 2, 1, 1), box("first", 2.4, 2, 1, 1), box("second", 4.2, 2, 1, 1)]
    s.check("cannot deepen the overlap with the same object", !moveTo(room, "moving", 2, 2).ok)
    s.check("cannot exchange one overlap for another", !moveTo(room, "moving", 3.8, 2).ok)
    s.check("cannot keep a collision unchanged", !moveTo(room, "moving", 1.7, 2.05).ok)
    const easing = moveTo(room, "moving", 1.6, 2)
    s.check("can improve an existing overlap", easing.ok && easing.warning?.kind === "object")
    const clear = moveTo(room, "moving", 1.2, 2)
    s.check("can fully clear an existing overlap", clear.ok && clear.warning === null)
    room.objects.push(box("third", 1.7, 2.9, 1, 1))
    s.check("cannot deepen one of two existing overlaps", !moveTo(room, "moving", 1.6, 2.1).ok)
    room.objects = [box("moving", 0.25, 2, 1, 1)]
    s.check("cannot worsen wall overhang", !moveTo(room, "moving", 0.15, 2).ok)
    s.check("cannot trade one wall for another", !moveTo(room, "moving", 5.05, 2).ok)
    const inward = moveTo(room, "moving", 0.35, 2)
    s.check("can move inward while still crossing the wall", inward.ok && inward.warning?.kind === "wall")

    room.objects = [box("moving", 2.7, 0.8, 0.4, 0.4), box("first", 2.7, 1.1, 0.4, 0.4)]
    room.openings = [{ opening_id: "door", wall_index: 0, kind: "door", offset_m: 1.6,
      width_m: 0.8, height_m: 2, sill_m: 0, keep_clear_m: 0.8 }]
    s.check("cannot exchange a furniture overlap for a blocked door", !moveTo(room, "moving", 2, 0.6).ok)
  })
  s.group("accessibility", () => {
    const empty = room(RECT)
    empty.openings = [{ opening_id: "door", wall_index: 0, kind: "door", offset_m: 1.5,
      width_m: 1, height_m: 2, sill_m: 0, keep_clear_m: 0.9 }]
    const clear = roomAccessibility(empty)!
    s.equal("clear doorway", clear.openings.map(item => item.blocked), [false])
    const obstructed = roomAccessibility({ ...empty, objects: [
      box("partition", 2, 1.5, 0.4, 2.7),
      box("overlap", 2, 0.6, 0.3, 0.4),
    ] })!
    s.equal("blocked doorway", obstructed.openings.map(item => item.blocked), [true])
    s.equal("overlapping pair counted once", obstructed.intersections, 1)
    s.check("partition splits accessible floor", obstructed.cells.includes(ACCESS_CELL.isolated))
    s.check("connected area decreases", obstructed.connectedAreaM2 < clear.connectedAreaM2 / 2)
    s.equal("no geometry returns no map", roomAccessibility(room([])), null)
  })
  s.group("demo", () => demoCases(s))
  s.group("convert", () => convertCases(s))
  s.group("legacy", () => legacyCases(s))
  s.group("playback", () => {
    const source = demoScene(), edited = demoScene()
    edited.rooms[0].objects[0].position.x = 1.75
    const prepared = prepareRoute(source, edited)
    if (!s.check("prepare a direct route", prepared.ok) || prepared.ok === false) return
    const start = { x: 1.5, z: 0.75, yaw_deg: 0 }, goal = { x: 1.75, z: 0.75, yaw_deg: 0 }
    const route = (points: typeof start[]) => interpretResult(prepared.request, { status: "found", expanded: 0,
      ordered_steps: [{ object_id: "sofa", waypoints: points }] })
    s.check("direct route passes playback check", route([start, goal]).ok)
    s.check("a route crossing the table is rejected", !route([start, { x: 1.5, z: 3.2, yaw_deg: 0 }, goal]).ok)
  })
  s.group("scan review gates", () => {
    const source = demoScene()
    source.reconstruction = { level: "L1", scan_id: SCAN_ID }
    source.calibration = { scale_method: "monocular_metric_prior" }
    source.rooms[0].geometry_status = "partial"
    const [sofa, table, chair, cabinet] = source.rooms[0].objects
    chair.geometry_reviewed = true
    cabinet.geometry_reviewed = true
    sofa.geometry_status = "estimated"
    sofa.uncertainty = { position_m: 0.45, width_m: 0.3, depth_m: 0.2, height_m: 0.1, yaw_deg: 15 }
    table.geometry_status = "prior"
    const variant = clone(source)
    variant.rooms[0].objects[0].position.x += 0.25
    const tryRoute = (doc: SceneDocument) => {
      const result = prepareRoute(source, doc)
      return result.ok === false ? [result.block.code, ...result.block.object_ids] : result.request
    }
    s.equal("unreviewed room is blocked", tryRoute(variant), ["room_unconfirmed"])
    const reviewedRoom = withRoom(variant, confirmRoomGeometry(variant.rooms[0]))
    s.equal("unreviewed objects are still blocked", tryRoute(reviewedRoom), ["unconfirmed", "sofa", "table"])
    const correction = editorResize(reviewedRoom.rooms[0], "sofa", { ...sofa.dimensions, width_m: sofa.dimensions.width_m - 0.05 }, true)
    if (!s.check("dimension correction accepted", correction.ok) || correction.ok === false) return
    s.equal("editor width does not approve other fields", correction.object.uncertainty,
      { position_m: 0.45, depth_m: 0.2, height_m: 0.1, yaw_deg: 15 })
    s.equal("one measured dimension does not clear planner gate", tryRoute(withRoom(reviewedRoom, correction.room)), ["unconfirmed", "sofa", "table"])
    const reviewedSofa = withRoom(reviewedRoom, confirmObjectGeometry(reviewedRoom.rooms[0], "sofa"))
    s.equal("confirming sofa does not confirm table", tryRoute(reviewedSofa), ["unconfirmed", "table"])
    s.equal("individual confirmation preserves estimate history", reviewedSofa.rooms[0].objects[0].uncertainty, sofa.uncertainty)
    const confirmed = withRoom(reviewedSofa, confirmObjectGeometry(reviewedSofa.rooms[0], "table"))
    const planned = prepareRoute(source, confirmed)
    if (!s.check("explicitly verified room and both objects permit model route", planned.ok) || planned.ok === false) return
    s.equal("source pose remains the route start", planned.request.starts.sofa, { x: sofa.position.x, z: sofa.position.z, yaw_deg: sofa.yaw_deg })
    s.equal("edited pose remains the route goal", planned.request.goals.sofa, { x: sofa.position.x + 0.25, z: sofa.position.z, yaw_deg: sofa.yaw_deg })
    s.check("photo-derived route warns about missed obstacles", planned.request.notes.some(note => note.includes("за кадром")))
    const legacy = clone(confirmed)
    delete legacy.rooms[0].geometry_reviewed
    delete legacy.rooms[0].objects[0].geometry_reviewed
    delete legacy.rooms[0].objects[1].geometry_reviewed
    valid(s, "historical mass-confirmed source still loads", validateSceneDocument(legacy))
    s.equal("legacy false confirmations cannot start a route", tryRoute(legacy), ["room_unconfirmed"])
    const legacyRoomReviewed = withRoom(legacy, confirmRoomGeometry(legacy.rooms[0]))
    s.equal("legacy items still need explicit individual reviews", tryRoute(legacyRoomReviewed), ["unconfirmed", "sofa", "table"])
    s.equal("AI cannot bypass legacy room proof", layoutCandidates(source, legacy, "center"), [])
    const scaled = rescale(REVIEWED_DOCUMENT, 1.2, "user_reference")
    s.equal("changing scale invalidates room verification", scaled.rooms[0].geometry_reviewed, undefined)
    s.equal("changing scale invalidates object verification", scaled.rooms[0].objects[0].geometry_reviewed, undefined)

    s.equal("legacy-confirmed manual data still opens", demoScene().rooms[0].geometry_status, "user_confirmed")
  })
  s.group("route diagnostics", () => {
    const source = demoScene(), target = demoScene()
    const requestAt = (x: number, z: number) => {
      target.rooms[0].objects[0].position = { x, y: 0, z }
      const prepared = prepareRoute(source, target)
      if (!prepared.ok) throw new Error("Expected a planner request")
      return prepared.request
    }
    const denied = (request: ReturnType<typeof requestAt>, status: "invalid_goal" | "no_path_in_model" | "search_budget_exhausted") => {
      const outcome = interpretResult(request, { status, ordered_steps: [], expanded: 0 })
      if (outcome.ok === true) throw new Error("Expected a rejected route")
      return outcome
    }
    const table = denied(requestAt(2.63, 2), "invalid_goal")
    s.equal("goal collision identifies the moving sofa and the table", [table.problem?.phase, table.problem?.object_id, table.problem?.obstacle_id],
      ["goal", "sofa", "table"])
    s.check("both colliding footprints are present in the report", table.problem?.footprint.length === 4 && table.problem?.obstacle_footprint?.length === 4)
    const wall = denied(requestAt(0.1, 0.75), "invalid_goal")
    s.check("goal outside the wall has no named furniture", wall.message.includes("со стеной") && !wall.problem?.obstacle_id)
    const direct = requestAt(1.5, 3.4)
    s.equal("direct collision names the obstacle without claiming all routes are blocked",
      [denied(direct, "no_path_in_model").problem?.phase, denied(direct, "no_path_in_model").problem?.obstacle_id], ["direct", "table"])
    s.check("budget exhaustion never claims a confirmed obstacle", !denied(direct, "search_budget_exhausted").problem)
  })
  s.group("recommendations", () => {
    const source = demoScene(), current = demoScene()
    s.equal("free-form window request", readGoal("Поставь стол к окну"), "window")
    s.equal("window access differs from a window-side desk", readGoal("Освободи доступ к окну"), "free_window")
    s.equal("sofa can target another wall", readGoal("Переставь диван к другой стене"), "sofa_wall")
    s.equal("keeping a sofa near the wall does not change the goal",
      readGoal("Освободи проход, оставь диван у стены"), "passage")
    s.check("plain language asks for an alternative", asksForAlternative("Предложи еще вариант"))
    s.equal("movement imperative does not lock furniture", understand("Поставь стол к окну", current.rooms[0], newDialogue()).keep, [])
    s.equal("explicit furniture constraint ends at punctuation", understand("Не трогай диван, подвинь стол", current.rooms[0], newDialogue()).keep, ["sofa"])
    const candidates = layoutCandidates(source, current, "center")
    s.check("center has suggestions", candidates.length > 0 && candidates.length <= 4)
    const blockedKeys = new Set(candidates.map(candidate => candidate.key))
    s.check("follow-up suppresses already shown proposals", layoutCandidates(source, current, "center", [], blockedKeys)
      .every(candidate => !blockedKeys.has(candidate.key)))
    const sofaMoves = layoutCandidates(source, current, "sofa_wall")
    s.check("other-wall goal only moves the sofa away from its current wall",
      sofaMoves.length > 0 && sofaMoves.every(candidate => candidate.name === "Диван" && candidate.location !== "к дальней стене"))
    s.check("window access has candidates with a marked window", layoutCandidates(source, current, "free_window").length > 0)
    s.equal("window access requires a marked window",
      layoutCandidates(source, { ...current, rooms: [{ ...current.rooms[0], openings: [] }] }, "free_window"), [])
    s.check("recommendation keeps the fixed cabinet", candidates.every(candidate =>
      candidate.doc.rooms[0].objects.find(object => object.object_id === "cabinet")?.position.x === 4.62))
    s.equal("recommendation leaves current scene intact", current, source)
    current.rooms[0].geometry_status = "estimated"
    s.equal("no recommendations with unconfirmed room", layoutCandidates(source, current, "center"), [])
  })
}
