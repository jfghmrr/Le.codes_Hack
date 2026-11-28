/**
 * Unit cases for the opt-in SceneProposal v3 (extended furniture categories): negotiation flag, validation in both
 * versions, conversion into a SceneDocument draft. The same golden pair is checked by the Rust API and the Python
 * worker: the v3 fixture down-converts to exactly the v2 fixture.
 */
import { EXTENDED_PROPOSALS_ENABLED, problemsOf, validateProposal, validateScanStatus, validateSceneDocument,
  type Validated } from "../src/scene/validate"
import { proposalToDraft } from "../src/scene/convert"
import { proposalQuery } from "../src/api/rust"
import type { SceneObject, SceneProposal } from "../src/scene/types"
import type { Suite } from "./suite"

// Byte-identical copies of contracts/fixtures.
const V2: SceneProposal = asset("./fixtures/scene-proposal.valid.json")
const V3: SceneProposal = asset("./fixtures/scene-proposal-v3.valid.json")
const SCAN_ID = "6d0c4a7e-2f1b-4e8a-9c3d-5b7e1a2f9c04"

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const ON = { extended: true }

function valid(s: Suite, name: string, result: Validated<unknown>) {
  s.check(name, result.ok, problemsOf(result).slice(0, 3).join(" | "))
}

function invalid(s: Suite, name: string, result: Validated<unknown>, fragment: string) {
  const errors = problemsOf(result)
  s.check(name, !result.ok && errors.some(error => error.includes(fragment)),
    result.ok ? "accepted" : `no "${fragment}" in ${errors.slice(0, 3).join(" | ")}`)
}

const ready = (result: unknown) => ({
  schema_version: 2, scan_id: SCAN_ID, state: "ready", stage: null, frames_total: 2,
  created_at: "2026-11-28T18:00:00Z", updated_at: "2026-11-28T18:00:05Z", poll_after_ms: 0,
  error: null, result, previews: [],
})

function negotiationCases(s: Suite) {
  s.equal("the shipped app keeps v2", EXTENDED_PROPOSALS_ENABLED, false)
  s.equal("no query without the flag", proposalQuery(false), "")
  s.equal("the flag asks for v3", proposalQuery(true), "?proposal_version=3")
  s.equal("default query follows the flag", proposalQuery(), "")
}

function validationCases(s: Suite) {
  valid(s, "legacy v2 accepted by default", validateProposal(clone(V2)))
  valid(s, "legacy v2 accepted when v3 was asked for (older API)", validateProposal(clone(V2), ON))
  invalid(s, "v3 rejected when not negotiated", validateProposal(clone(V3)), "schema_version: ожидается 2")
  invalid(s, "v3 rejected with the flag off explicitly", validateProposal(clone(V3), { extended: false }), "schema_version")
  valid(s, "v3 accepted when negotiated", validateProposal(clone(V3), ON))
  invalid(s, "ready status with v3 rejected when not negotiated", validateScanStatus(ready(clone(V3))), "result.schema_version")
  valid(s, "ready status with v3 accepted when negotiated", validateScanStatus(ready(clone(V3)), ON))
  valid(s, "ready status with v2 accepted when negotiated", validateScanStatus(ready(clone(V2)), ON))

  const mutate = (name: string, change: (p: any) => void, fragment: string) => {
    const p: any = clone(V3)
    change(p)
    invalid(s, name, validateProposal(p, ON), fragment)
  }
  mutate("a table never becomes a v2 chair", p => { p.objects[1].v2_category = "chair" }, "objects[1].v2_category")
  mutate("an observation keeps its own v2 label", p => { p.observations[0].v2_category = "bed" }, "observations[0].v2_category")
  mutate("v2_category is required in v3", p => { delete p.objects[0].v2_category }, "objects[0].v2_category: обязательное поле")
  mutate("v2_category is a v2 category", p => { p.objects[2].v2_category = "armchair" }, "objects[2].v2_category")
  mutate("canonical category is a SceneDocument category", p => { p.objects[4].category = "television" }, "objects[4].category")
  mutate("subtype is snake_case", p => { p.objects[4].subtype = "Fridge XL" }, "objects[4].subtype")
  mutate("observations carry no visual model", p => { p.observations[0].visual_model = "sofa_3" }, "observations[0].visual_model: лишнее поле")
  mutate("visual model is an id", p => { p.objects[0].visual_model = "sofa 3" }, "objects[0].visual_model")
  mutate("references still resolve", p => { p.observations[3].object_id = "o9" }, "нет объекта «o9»")

  const v2: any = clone(V2)
  v2.objects[0].subtype = "corner"
  invalid(s, "v2 has no subtype", validateProposal(v2, ON), "objects[0].subtype: лишнее поле")
  const wardrobe: any = clone(V2)
  wardrobe.objects[0].category = "wardrobe"
  invalid(s, "v2 keeps its four categories", validateProposal(wardrobe, ON), "objects[0].category")
}

const byId = (objects: SceneObject[], id: string) => objects.find(object => object.object_id === id) as SceneObject

function conversionCases(s: Suite) {
  const source = clone(V3)
  const { scene, needs_room } = proposalToDraft(source, SCAN_ID, "Гостиная")
  s.equal("v3 proposal is not mutated", source, V3)
  s.equal("v3 draft has a floor", needs_room, false)
  valid(s, "v3 draft is a valid SceneDocument", validateSceneDocument(scene))
  const objects = scene.rooms[0].objects
  s.equal("every v3 object is kept", objects.map(object => object.object_id), ["o0", "o1", "o2", "o3", "o4", "o5"])
  s.equal("canonical categories", objects.map(object => object.category), ["sofa", "table", "armchair", "chair", "unknown", "unknown"])
  s.equal("names by subtype, then category", objects.map(object => object.name),
    ["Диван", "Журнальный стол", "Кресло", "Стул", "Холодильник", "Препятствие"])
  s.equal("mobility", objects.map(object => object.mobility), ["movable", "movable", "movable", "movable", "unknown", "unknown"])
  s.check("all existing", objects.every(object => object.physical_kind === "existing"))
  s.equal("geometry_status preserved", objects.map(object => object.geometry_status),
    V3.objects.map(object => object.geometry_status))
  s.check("no estimate becomes measured or confirmed",
    objects.every(object => object.geometry_status !== "measured" && object.geometry_status !== "user_confirmed"))
  s.equal("unknown obstacle keeps its estimated box", byId(objects, "o5").dimensions, V3.objects[5].dimensions)
  s.equal("uncertainty kept", byId(objects, "o4").uncertainty, V3.objects[4].uncertainty)
  s.equal("matching visual models become asset_id", objects.map(object => object.asset_id ?? null),
    ["sofa_3", "table_coffee", "armchair", null, null, null])

  const wrong: any = clone(V3)
  wrong.objects[4].visual_model = "table_coffee" // a refrigerator never gets a table model
  wrong.objects[0].visual_model = "no_such_asset"
  const guarded = proposalToDraft(wrong, SCAN_ID, "Кухня").scene.rooms[0].objects
  s.equal("visual model of another category is ignored", byId(guarded, "o4").asset_id, undefined)
  s.equal("unknown visual model is ignored", byId(guarded, "o0").asset_id, undefined)

  const two: any = clone(V3)
  two.objects[5].subtype = "refrigerator"
  const numbered = proposalToDraft(two, SCAN_ID, "Кухня").scene.rooms[0].objects
  s.equal("same names are numbered", [byId(numbered, "o4").name, byId(numbered, "o5").name], ["Холодильник 1", "Холодильник 2"])

  // A class or subtype this app does not know (a newer server) never crashes the conversion.
  const strange: any = clone(V3)
  strange.objects[4].category = "spaceship"
  strange.objects[4].subtype = "constructor"
  strange.objects[5].subtype = "toString"
  strange.objects[1].subtype = "__proto__"
  let converted: SceneObject[] = []
  s.check("unknown class strings convert", (() => {
    try { converted = proposalToDraft(strange, SCAN_ID, "Кухня").scene.rooms[0].objects; return true } catch { return false }
  })())
  s.equal("unknown class becomes unknown", byId(converted, "o4").category, "unknown")
  s.equal("unknown subtypes fall back to the category name",
    [byId(converted, "o4").name, byId(converted, "o5").name, byId(converted, "o1").name], ["Предмет 1", "Предмет 2", "Стол"])
  valid(s, "draft from unknown class strings is valid", validateSceneDocument(proposalToDraft(strange, SCAN_ID, "Кухня").scene))

  // v2 conversion is unchanged by the extension.
  const legacy = proposalToDraft(clone(V2), SCAN_ID, "Гостиная").scene.rooms[0].objects
  s.equal("v2 names", legacy.map(object => object.name), ["Диван", "Стол", "Стул 1", "Стул 2"])
  s.check("v2 objects have no asset_id", legacy.every(object => object.asset_id === undefined))
}

export function runProposalV3Cases(s: Suite) {
  s.group("v3 negotiation", () => negotiationCases(s))
  s.group("v3 validation", () => validationCases(s))
  s.group("v3 conversion", () => conversionCases(s))
}
