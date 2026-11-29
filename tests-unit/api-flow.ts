/**
 * src/api/rust.ts against canned answers (tests-unit/api.fixtures.json): the apiToken() server function and the
 * Rust API at https://api.test. Headless fetches outside the fixtures answer status 0, which the client reports as
 * OFFLINE. This checks the client's handling of the contract, not the real Rust service.
 */
import { ApiError, apiBase, cancelScan, claimScans, deleteScan, errorMessage, getScan, planMove, planSequence, setApiBaseOverride,
  submitScan, waitForScan, type PlanMoveInput } from "../src/api/rust"
import { proposalToDraft } from "../src/scene/convert"
import { validateSceneDocument } from "../src/scene/validate"
import type { Suite } from "./suite"

const READY = "11111111-1111-4111-8111-111111111111"
const FAILED = "22222222-2222-4222-8222-222222222222"
const MISSING = "33333333-3333-4333-8333-333333333333"
const BROKEN = "44444444-4444-4444-8444-444444444444"
const GONE = "55555555-5555-4555-8555-555555555555"
const DENIED = "66666666-6666-4666-8666-666666666666"

const failsWith = (code: string, status?: number) => (error: unknown) =>
  error instanceof ApiError && error.code === code && (status === undefined || error.status === status)

const MOVE: PlanMoveInput = {
  room_width_m: 5.4, room_depth_m: 4.2, object_id: "sofa",
  object: { pose: { x: 1.5, z: 0.75, yaw_deg: 0 }, width_m: 2, depth_m: 0.88 },
  goal: { x: 1.5, z: 1.25, yaw_deg: 0 }, obstacles: [],
}

export async function runApiFlow(s: Suite, photo: File | null): Promise<void> {
  if (!s.check("photo picked", photo !== null) || !photo) return
  const file = photo
  s.check("no device override", setApiBaseOverride(null))
  if (apiBase() === "") {
    // This build has no PUBLIC_MOVELOGIC_API: the address comes from the token grant.
    const queued = await submitScan([{ frame_id: "f0", file, source: "gallery" }], { width_m: 4.6 })
    s.equal("upload through the grant address", [queued.state, queued.scan_id], ["queued", READY])
    s.equal("grant address becomes the base", apiBase(), "https://api.test")
  }
  s.check("device override", setApiBaseOverride("https://api.test/"))
  const queued = await submitScan([{ frame_id: "f0", file, source: "camera" }, { frame_id: "f1", file, source: "gallery" }], { width_m: 4.6, height_m: 2.6 })
  s.equal("upload answers queued", [queued.state, queued.scan_id, queued.poll_after_ms], ["queued", READY, 1000])

  const updates: string[] = []
  const ready = await waitForScan(READY, { onUpdate: status => updates.push(status.state), isCurrent: () => true })
  s.equal("ready after one poll", [ready.state, updates], ["ready", ["ready"]])
  s.equal("proposal objects", ready.result ? ready.result.objects.length : -1, 4)
  s.equal("preview address is absolute", ready.previews.map(preview => preview.url),
    [`https://api.test/api/v2/scans/${READY}/frames/f0/preview?exp=1&sig=abc`])
  if (ready.result) {
    const draft = proposalToDraft(ready.result, ready.scan_id, "Гостиная")
    s.check("draft from the API result", validateSceneDocument(draft.scene).ok)
  }
  const failed = await waitForScan(FAILED, { onUpdate: () => undefined, isCurrent: () => true })
  s.equal("failed scan", [failed.state, failed.error ? failed.error.code : null], ["failed", "RECOGNITION_UNAVAILABLE"])

  await s.rejects("missing scan", () => getScan(MISSING), failsWith("NOT_FOUND", 404))
  await s.rejects("answer that is not JSON", () => getScan(BROKEN), failsWith("BAD_RESPONSE", 200))
  await s.rejects("401 after a fresh token", () => getScan(DENIED), failsWith("UNAUTHENTICATED", 401))
  await s.rejects("scan id with a path", () => getScan("../../health"), failsWith("INVALID_INPUT", 0))
  await s.rejects("nine frames", () => submitScan(Array.from({ length: 9 }, (_, i) => ({ frame_id: `f${i}`, file, source: "camera" as const })), null),
    failsWith("PHOTO_LIMIT", 0))
  await s.rejects("repeated frame id", () => submitScan([{ frame_id: "f0", file, source: "camera" }, { frame_id: "f0", file, source: "camera" }], null),
    failsWith("INVALID_INPUT", 0))
  await s.rejects("room hint out of range", () => submitScan([{ frame_id: "f0", file, source: "camera" }], { width_m: 0.2 }), failsWith("INVALID_INPUT", 0))

  s.equal("cancel", (await cancelScan(READY)).state, "cancelled")
  await deleteScan(GONE)
  s.check("delete answers 204", true)
  s.equal("claim guest scans", await claimScans(), 2)

  const plan = await planMove(MOVE)
  s.equal("plan", [plan.status, plan.ordered_steps.length, plan.ordered_steps[0] ? plan.ordered_steps[0].waypoints.length : 0], ["found", 1, 2])
  await s.rejects("planner busy", () => planSequence({ room_width_m: 5.4, room_depth_m: 4.2, objects: [
    { object_id: "sofa", rect: MOVE.object, goal: MOVE.goal },
    { object_id: "table", rect: { pose: { x: 2.63, z: 2, yaw_deg: 0 }, width_m: 1.1, depth_m: 0.68 }, goal: null },
  ] }), failsWith("RATE_LIMIT", 429))
  await s.rejects("non-finite planner input", () => planMove({ ...MOVE, goal: { x: Number.NaN, z: 1, yaw_deg: 0 } }), failsWith("INVALID_INPUT", 0))

  s.check("override to an unreachable host", setApiBaseOverride("https://offline.test"))
  let failure: unknown = null
  try { await getScan(READY) } catch (error) { failure = error }
  s.check("unreachable host is OFFLINE", failsWith("OFFLINE", 0)(failure))
  s.equal("offline copy", errorMessage(failure), "Сервер MoveLogic недоступен. Повторите попытку чуть позже.")
  let checks = 0
  await s.rejects("polling stops when the screen is gone", () => waitForScan(READY, { onUpdate: () => undefined, isCurrent: () => checks++ < 1 }),
    failsWith("CANCELLED", 0))
  s.check("override cleared", setApiBaseOverride(null))
}
