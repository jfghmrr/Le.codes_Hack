/** The demo living room as a v2 scene, marked reconstruction.level = "demo" (never presented as a scan). */
import type { Category, SceneDocument, SceneObject } from "./types"
import { footprintFor } from "./geometry"

/** Same room as the pre-v2 prototype (src/room.ts): 5.4 × 4.2 × 2.7 m, the window on the back wall (z = 0). */
const WIDTH = 5.4, DEPTH = 4.2, HEIGHT = 2.7

function item(object_id: string, category: Category, name: string, x: number, z: number,
  width_m: number, depth_m: number, height_m: number, mobility: SceneObject["mobility"]): SceneObject {
  const dimensions = { width_m, depth_m, height_m }
  return {
    object_id, category, name, position: { x, y: 0, z }, yaw_deg: 0, dimensions, footprint_xz: footprintFor(dimensions),
    mobility, physical_kind: "existing", observation_ids: [], geometry_status: "user_confirmed",
  }
}

export function demoScene(): SceneDocument {
  return {
    schema_version: 2,
    units: "m",
    coordinate_system: "right_handed_y_up",
    rooms: [{
      room_id: "room_0",
      name: "Гостиная",
      height_m: HEIGHT,
      floor_polygon_xz: [{ x: 0, z: 0 }, { x: WIDTH, z: 0 }, { x: WIDTH, z: DEPTH }, { x: 0, z: DEPTH }],
      geometry_status: "user_confirmed",
      // Wall 0 joins (0, 0) and (5.4, 0); the glass spans x 1.4…3.4 m and y 0.9…2.15 m.
      openings: [{ opening_id: "window_0", wall_index: 0, kind: "window", offset_m: 1.4, width_m: 2, height_m: 1.25, sill_m: 0.9 }],
      objects: [
        item("sofa", "sofa", "Диван", 1.5, 0.75, 2, 0.88, 0.83, "movable"),
        item("table", "table", "Стол", 2.63, 2, 1.1, 0.68, 0.42, "movable"),
        item("chair", "armchair", "Кресло", 4.1, 2.85, 0.84, 0.85, 0.87, "movable"),
        item("cabinet", "wardrobe", "Шкаф", 4.62, 0.5, 1.05, 0.65, 1.85, "fixed"),
      ],
    }],
    calibration: { scale_method: "manual" },
    reconstruction: { level: "demo" },
  }
}
