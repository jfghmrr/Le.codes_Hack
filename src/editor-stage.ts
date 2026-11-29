/**
 * The editor's 3D stage: room shell, one Node per object keyed by object_id, selection and collision colours,
 * dragging on the floor, the camera (3D orbit, 2D top view, zoom) and the route overlay. It renders what the
 * controller (editor.ts) gives it and reports gestures back; it owns no editing rules.
 *
 * Gestures: a finger on the selected, movable object drags it; a finger anywhere else orbits (3D) or pans (2D);
 * two fingers zoom (and turn the view in 3D). A tap selects. A gesture that moved never counts as a tap.
 */
import type { Pose, SceneObject, SceneRoom } from "./scene/types"
import { buildFurniture, buildShell, createPalette, estimateRing, footprintRing, selectionCage, type Palette, type Shell } from "./editor-meshes"
import { routeGuide } from "./scene-guide"
import type { RoutePlan, RouteProblem } from "./planner"
import { color } from "./ui"

export type ViewMode = "3d" | "2d"
export type Insets = { top: number; bottom: number; left: number; right: number }
export type ObjectState = { object: SceneObject; selected: boolean; blocked: boolean; estimate: boolean; visible: boolean }
export type StageHandlers = {
  select(id: string | null): void
  /** A drag that starts on this object moves it (selected and allowed to move). */
  canDrag(id: string): boolean
  /** The finger is over a new place; true when the object fits there. */
  dragMove(id: string, x: number, z: number): boolean
  dragEnd(id: string, x: number, z: number): void
  dragCancel(id: string): void
}

type View = {
  root: Node
  shape: Shape
  model: Node
  ring: Node
  halo: Node | null
  /** Red footprint of an object that breaks a rule while another one is selected. */
  alert: Node | null
  cage: Node | null
  cageBlocked: boolean
  key: string
  object: SceneObject
}

const ROOT_PREFIX = "obj:"
const snap = (value: number) => Math.round(value * 100) / 100
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export class Stage {
  readonly scene: Scene
  private readonly palette: Palette
  private shell: Shell | null = null
  private readonly views = new Map<string, View>()
  private guide: Node | null = null
  private bounds = { min_x: 0, min_z: 0, width: 4, depth: 4, height: 2.7 }
  private polygon: { x: number; z: number }[] = []
  private mode: ViewMode = "3d"
  private yaw = 32
  private pitch = 50
  private zoom = 1
  private pan = { x: 0, z: 0 }
  private insets: Insets = { top: 0, bottom: 0, left: 0, right: 0 }
  private suppressClick = false
  private dragging: { object: SceneObject } | null = null
  private ignoreGesture = false
  private readonly poses = new Map<string, Pose>()

  constructor(private readonly handlers: StageHandlers, wide: boolean) {
    this.scene = new Scene({ skybox: color.sceneBackground, environmentIntensity: 17000, antialias: 2 })
    this.palette = createPalette()
    this.scene.add(Light.sun({ direction: [-0.45, -1, -0.55], intensity: 36000, shadowsQuality: wide ? 2 : 1, shadowDistance: 24 }))
    this.scene.addEventListener("click", event => {
      if (this.suppressClick) { this.suppressClick = false; return }
      if (this.overPanels(event.clientX, event.clientY)) return
      this.handlers.select(this.objectIdOf(event.target))
    })
    trackGesture(this.scene, {
      onStart: g => { this.suppressClick = false; this.ignoreGesture = this.overPanels(g.centerX, g.centerY) },
      onMove: g => { if (!this.ignoreGesture) this.onGesture(g) },
    })
  }

  /** Plain text on the panels lets touches through to the scene; those must not select, drag or turn anything. */
  private overPanels(x: number, y: number) {
    const [w, h] = this.viewport()
    return y < this.insets.top || y > h - this.insets.bottom || x < this.insets.left || x > w - this.insets.right
  }

  // ---- Room ----------------------------------------------------------------------------------------------------

  setRoom(room: SceneRoom, bounds: { min_x: number; min_z: number; width: number; depth: number }) {
    this.shell?.root.destroy()
    this.shell = buildShell(room, this.palette)
    this.scene.add(this.shell.root)
    this.bounds = { ...bounds, height: room.height_m }
    this.polygon = room.floor_polygon_xz.map(point => ({ ...point }))
    this.aim()
  }

  // ---- Objects -------------------------------------------------------------------------------------------------

  private objectIdOf(target: Node | null): string | null {
    for (let node = target; node; node = node.parent) {
      if (node.name.startsWith(ROOT_PREFIX)) return node.name.slice(ROOT_PREFIX.length)
    }
    return null
  }

  private create(object: SceneObject): View {
    const root = new Node()
    root.name = ROOT_PREFIX + object.object_id
    const { width_m: w, depth_m: d, height_m: h } = object.dimensions
    const shaped = root.aspect(Shape, { box: [w / 2, h / 2, d / 2], origin: [0, h / 2, 0] })
    const view: View = { root, shape: shaped.shape, model: new Node(), ring: new Node(), halo: null, alert: null, cage: null, cageBlocked: false, key: "", object }
    root.addEventListener("touchstart", event => this.startDrag(view, event))
    this.scene.add(root)
    return view
  }

  cancelDrag() {
    const drag = this.dragging
    if (!drag) return
    this.dragging = null
    this.handlers.dragCancel(drag.object.object_id)
  }

  private startDrag(view: View, event: TouchStartEvent<Node | null>) {
    const id = view.object.object_id
    this.suppressClick = false
    if (this.dragging || this.overPanels(event.clientX, event.clientY) || !this.handlers.canDrag(id)) return
    const start = this.floorPoint(event.clientX, event.clientY)
    if (!start) return
    const origin = { x: view.object.position.x, z: view.object.position.z }
    let last = origin, moved = false
    const drag = { object: view.object }
    this.dragging = drag
    event.track({
      onMove: point => {
        if (this.dragging !== drag) return
        if (!this.handlers.canDrag(id)) {
          this.cancelDrag()
          return
        }
        if (!moved && Math.hypot(point.clientX - event.clientX, point.clientY - event.clientY) < 6) return
        const hit = this.floorPoint(point.clientX, point.clientY)
        if (!hit) return
        moved = true
        this.suppressClick = true
        last = { x: snap(origin.x + hit.x - start.x), z: snap(origin.z + hit.z - start.z) }
        view.root.position = [last.x, 0, last.z]
        this.setCage(view, !this.handlers.dragMove(id, last.x, last.z))
      },
      onEnd: () => {
        if (this.dragging !== drag) return
        this.dragging = null
        if (moved && this.handlers.canDrag(id)) this.handlers.dragEnd(id, last.x, last.z)
        else this.handlers.dragCancel(id)
      },
      onCancel: () => { if (this.dragging === drag) this.cancelDrag() },
    })
  }

  private rebuild(view: View, object: SceneObject) {
    const { width_m: w, depth_m: d, height_m: h } = object.dimensions
    view.model.destroy()
    view.ring.destroy()
    view.model = buildFurniture(object, this.palette)
    view.ring = footprintRing(object.footprint_xz, this.palette.plan)
    view.root.add(view.model, view.ring)
    view.shape.box = [w / 2, h / 2, d / 2]
    view.shape.origin = [0, h / 2, 0]
    view.halo?.destroy()
    view.alert?.destroy()
    view.alert = null
    view.halo = null
    if (view.cage) { view.cage.destroy(); view.cage = null }
  }

  private setCage(view: View, blocked: boolean | null) {
    if (blocked === null) {
      view.cage?.destroy()
      view.cage = null
      return
    }
    if (view.cage && view.cageBlocked === blocked) return
    view.cage?.destroy()
    view.cage = selectionCage(view.object.footprint_xz, view.object.dimensions.height_m, blocked ? this.palette.blocked : this.palette.selected)
    view.cageBlocked = blocked
    view.root.add(view.cage)
  }

  /** Shows `states` (order does not matter); objects not listed are removed. */
  sync(states: ObjectState[]) {
    const dragging = this.dragging?.object
    if (dragging && (!this.handlers.canDrag(dragging.object_id)
      || !states.some(state => state.selected && state.object === dragging))) this.dragging = null
    const keep = new Set(states.map(state => state.object.object_id))
    for (const [id, view] of this.views) {
      if (!keep.has(id)) { view.root.destroy(); this.views.delete(id) }
    }
    for (const state of states) {
      const { object } = state
      let view = this.views.get(object.object_id)
      if (!view) { view = this.create(object); this.views.set(object.object_id, view) }
      const key = JSON.stringify([object.category, object.dimensions, object.footprint_xz])
      view.object = object
      if (view.key !== key) { this.rebuild(view, object); view.key = key }
      if (this.dragging?.object.object_id !== object.object_id) {
        const pose = this.poses.get(object.object_id)
        view.root.position = [pose ? pose.x : object.position.x, 0, pose ? pose.z : object.position.z]
        view.root.eulerAngles = [0, pose ? pose.yaw_deg : object.yaw_deg, 0]
      }
      view.root.visible = state.visible
      view.shape.raycast = state.visible
      view.ring.visible = this.mode === "2d"
      if (state.estimate && !view.halo) { view.halo = estimateRing(object, this.palette.estimate); view.root.add(view.halo) }
      if (!state.estimate && view.halo) { view.halo.destroy(); view.halo = null }
      const alert = state.blocked && !state.selected
      if (alert && !view.alert) { view.alert = footprintRing(object.footprint_xz, this.palette.blocked, 0.03, 0.012); view.root.add(view.alert) }
      if (!alert && view.alert) { view.alert.destroy(); view.alert = null }
      if (this.dragging?.object.object_id !== object.object_id) this.setCage(view, state.selected ? state.blocked : null)
    }
  }

  /** Direct pose for playback; the next `sync` restores the model's pose. */
  setPose(id: string, pose: Pose) {
    this.poses.set(id, pose)
    const view = this.views.get(id)
    if (!view) return
    view.root.position = [pose.x, 0, pose.z]
    view.root.eulerAngles = [0, pose.yaw_deg, 0]
  }

  // ---- Route overlay -------------------------------------------------------------------------------------------

  showRoute(plan: RoutePlan, objects: Map<string, SceneObject>) {
    this.clearRoute()
    this.guide = routeGuide(plan, objects, this.palette)
    this.scene.add(this.guide)
  }

  showRouteProblem(problem: RouteProblem) {
    this.clearRoute()
    const guide = new Node()
    guide.add(footprintRing(problem.footprint, this.palette.blocked, 0.032, 0.035))
    if (problem.obstacle_footprint)
      guide.add(footprintRing(problem.obstacle_footprint, this.palette.blocked, 0.032, 0.035))
    this.scene.add(guide)
    this.guide = guide
  }

  clearRoute() {
    this.guide?.destroy()
    this.guide = null
  }

  /** Playback poses survive `sync` until cleared; the caller re-syncs afterwards. */
  clearPoses() {
    this.poses.clear()
  }

  // ---- Camera --------------------------------------------------------------------------------------------------

  get view() { return this.mode }

  setView(mode: ViewMode) {
    this.mode = mode
    this.pan = { x: 0, z: 0 }
    for (const view of this.views.values()) view.ring.visible = mode === "2d"
    this.aim()
  }

  /** Quarter turn of the 3D view around the room. */
  turn() {
    if (this.mode === "2d") this.setView("3d")
    this.yaw = (this.yaw + 90) % 360
    this.aim()
  }

  zoomBy(factor: number) {
    this.zoom = clamp(this.zoom * factor, 0.4, 2.2)
    this.aim()
  }

  setInsets(insets: Insets) {
    this.insets = insets
    this.aim()
  }

  /** The room axis closest to an on-screen arrow (x to the right, y down the screen) in the current view. */
  floorAxis(screenX: number, screenY: number): { x: number; z: number } {
    const yaw = this.mode === "2d" ? 0 : this.yaw * Math.PI / 180
    const right = { x: Math.cos(yaw), z: -Math.sin(yaw) }, away = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
    const x = right.x * screenX - away.x * screenY, z = right.z * screenX - away.z * screenY
    return Math.abs(x) >= Math.abs(z) ? { x: Math.sign(x), z: 0 } : { x: 0, z: Math.sign(z) }
  }

  private viewport(): [number, number] {
    const [w, h] = this.scene.camera.displaySize
    return w > 0 && h > 0 ? [w, h] : [Math.max(1, device.width), Math.max(1, device.height)]
  }

  private onGesture(g: { deltaX: number; deltaY: number; scale: number; rotation: number; pointers: number }) {
    if (this.dragging) return
    if (Math.abs(g.deltaX) + Math.abs(g.deltaY) > 0.5 || Math.abs(g.scale - 1) > 0.01) this.suppressClick = true
    if (g.pointers >= 2) {
      if (g.scale > 0) this.zoom = clamp(this.zoom / g.scale, 0.4, 2.2)
      if (this.mode === "3d") this.yaw = (this.yaw + g.rotation * 180 / Math.PI + 360) % 360
    } else if (this.mode === "3d") {
      this.yaw = (this.yaw - g.deltaX * 0.4 + 360) % 360
      this.pitch = clamp(this.pitch + g.deltaY * 0.25, 18, 82)
    } else {
      const perPixel = this.metersPerPixel()
      const limit = Math.max(this.bounds.width, this.bounds.depth) / 2
      this.pan = { x: clamp(this.pan.x - g.deltaX * perPixel, -limit, limit), z: clamp(this.pan.z - g.deltaY * perPixel, -limit, limit) }
    }
    this.aim()
  }

  private lastDistance = 10
  private metersPerPixel() {
    const [, h] = this.viewport()
    return 2 * this.lastDistance * Math.tan(this.scene.camera.fov * Math.PI / 360) / h
  }

  private floorPoint(x: number, y: number) {
    const ray = this.scene.camera.getRay(x, y)
    if (Math.abs(ray.dir.y) < 1e-4) return null
    const t = -ray.origin.y / ray.dir.y
    return t > 0 ? { x: ray.origin.x + ray.dir.x * t, z: ray.origin.z + ray.dir.z * t } : null
  }

  /** Places the camera so the room fills the part of the screen the panels leave free. */
  private aim() {
    const camera = this.scene.camera
    const [vw, vh] = this.viewport()
    const { top, bottom, left, right } = this.insets
    const fx = Math.max(80, vw - left - right) / vw, fy = Math.max(80, vh - top - bottom) / vh
    const fov = this.mode === "2d" ? 32 : 42
    camera.fov = fov
    const vHalf = Math.tan(fov * Math.PI / 360), hHalf = vHalf * vw / vh
    const { min_x, min_z, width, depth, height } = this.bounds
    const target = [min_x + width / 2 + this.pan.x, this.mode === "2d" ? 0 : 0.3, min_z + depth / 2 + this.pan.z]
    // the 2D plan is the same camera looking straight down, screen up = -Z
    const y = (this.mode === "2d" ? 0 : this.yaw) * Math.PI / 180, p = (this.mode === "2d" ? 89.9 : this.pitch) * Math.PI / 180
    const toCamera = [Math.cos(p) * Math.sin(y), Math.sin(p), Math.cos(p) * Math.cos(y)]
    const up = [-Math.sin(p) * Math.sin(y), Math.cos(p), -Math.sin(p) * Math.cos(y)]
    const side = [Math.cos(y), 0, -Math.sin(y)]
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    // smallest distance keeping every room corner (wall thickness and the drawn wall height included) in the free area
    const cut = this.cutWalls()
    const n = this.polygon.length
    const corners = n ? this.polygon : [{ x: min_x, z: min_z }, { x: min_x + width, z: min_z }, { x: min_x + width, z: min_z + depth }, { x: min_x, z: min_z + depth }]
    let fit = 1.5
    corners.forEach((corner, i) => {
      const ox = corner.x - (min_x + width / 2), oz = corner.z - (min_z + depth / 2), length = Math.hypot(ox, oz) || 1
      const x = corner.x + ox / length * 0.14, z = corner.z + oz / length * 0.14
      const top = n && cut[i] && cut[(i - 1 + n) % n] ? 0.1 : height
      for (const h of [0, top]) {
        const offset = [x - target[0], h - target[1], z - target[2]]
        const a = dot(offset, side), b = dot(offset, up), c = -dot(offset, toCamera)
        fit = Math.max(fit, Math.abs(a) / (fx * hHalf) - c, Math.abs(b) / (fy * vHalf) - c)
      }
    })
    const distance = fit * 1.03 * this.zoom
    this.lastDistance = distance
    // shift along the image plane so the room centre lands in the middle of the free area
    const perPixel = 2 * distance * vHalf / vh
    const dy = (top - bottom) / 2 * perPixel, dx = (right - left) / 2 * perPixel
    const at = [0, 1, 2].map(i => target[i] + up[i] * dy + side[i] * dx)
    camera.position = [at[0] + toCamera[0] * distance, at[1] + toCamera[1] * distance, at[2] + toCamera[2] * distance]
    camera.lookAt([at[0], at[1], at[2]])
    this.updateWalls()
  }

  /** Per wall: true when it stands between the camera and the room, so it is drawn as a low edge. */
  private cutWalls(): boolean[] {
    if (!this.shell) return []
    const y = this.yaw * Math.PI / 180
    const toCamera = { x: Math.sin(y), z: Math.cos(y) }
    return this.shell.walls.map(wall => this.mode === "3d" && -wall.segment.nx * toCamera.x - wall.segment.nz * toCamera.z > 0.25)
  }

  private updateWalls() {
    if (!this.shell) return
    const cut = this.cutWalls()
    this.shell.walls.forEach((wall, i) => {
      wall.tall.visible = !cut[i]
      wall.low.visible = cut[i]
    })
  }
}
