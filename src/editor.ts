import { copy, demo, fits, original as catalog, saveVariant, type Furniture, type Pose, type Room } from "./room"
import { button, green, label, line, muted } from "./ui"
import { angleTo, getPath, type PathFrame } from "./planner"
import { storeSpace } from "./spaces"

const categoryColors = { sofa: "#709585", chair: "#BD8B59", table: "#9C7254", wardrobe: "#8C796C", bed: "#8694A5" }
const row = (...children: UINodeChild[]) => UIRow(children).style({ gap: 6, flexWrap: "wrap" })

export async function openEditor(initial = demo.objects, room: Room = demo, existingId?: string) {
  if (!Scene.supported) { toast("Для редактора откройте MoveLogic в LeCodes Viewer"); return }
  const { width, depth, height } = room
  let original = copy(room.objects)
  const confirmed = signal(room.demo || !!existingId)
  const spaceId = existingId ?? `room_${Date.now()}_${Math.floor(Math.random() * 1000000)}`
  const scene = new Scene({ skybox: "#DFE9E3", environmentIntensity: 17000, antialias: 2 })
  const floor = Material.lit({ color: "#D9BA93", roughness: 0.85 })
  const wall = Material.lit({ color: "#E3E3D4", roughness: 0.85 })
  const glass = Material.lit({ color: "#90B4BB", roughness: 0.4 })
  const box = (size: [number, number, number], position: [number, number, number], material: Material, name?: string) =>
    Mesh.box({ size, position, material, name })
  const side = box([0.1, height, depth], [0, height / 2, depth / 2], wall, "left-wall")
  const back = new Node()
  back.name = "window-wall"
  if (room.demo) back.add(box([1.4, height, 0.1], [0.7, height / 2, 0], wall),
    box([2.0, height, 0.1], [4.4, height / 2, 0], wall),
    box([2, 0.9, 0.1], [2.4, 0.45, 0], wall),
    box([2, 0.55, 0.1], [2.4, 2.425, 0], wall),
    box([2, 1.25, 0.045], [2.4, 1.525, 0], glass, "window"))
  else back.add(box([width, height, 0.1], [width / 2, height / 2, 0], wall))
  scene.add(Light.sun({ intensity: 45000, shadowsQuality: 1 }), side, back,
    box([width, 0.08, depth], [width / 2, -0.04, depth / 2], floor, "floor"),
    box([width, 0.14, 0.09], [width / 2, 0.07, depth], wall),
    ...(room.demo ? [box([0.09, 0.14, 1.0], [width, 0.07, 0.5], wall),
      box([0.09, 0.14, 2.25], [width, 0.07, 3.075], wall)] :
      [box([0.09, 0.14, depth], [width, 0.07, depth / 2], wall)]))

  const items = signal(copy(initial))
  const selected = signal(initial[0]?.object_id ?? "")
  const notice = signal(room.demo ? "Выберите предмет, чтобы изменить его положение" : "Уточните примерные размеры и положение мебели")
  const poseText = () => {
    const item = items.value.find(object => object.object_id === selected.value)
    return item ? `${item.name} · ${item.fixed ? "закреплён" : `${item.x.toFixed(2)} × ${item.z.toFixed(2)} м · ${item.yaw_deg}°`}` : "Выберите предмет"
  }
  const nodes = new Map<string, { root: Node; model: Node; material: Material }>()
  const past: Furniture[][] = [], future: Furniture[][] = []
  const path = signal<PathFrame[]>([])
  const comparing = signal(false)
  let segment = 0, progress = 0, requestVersion = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let nextId = Math.max(0, ...initial.map(item => Number(item.object_id.slice(6)) || 0))
  let top = false, orbit = 0, zoom = 1
  const aim = () => {
    side.visible = !top
    back.visible = !top
    const angle = [0.57, 0.15, 0.88][orbit]
    const viewportFit = device.width / Math.max(1, device.height) < 0.63 ? 1.28 : 1
    const scale = Math.max(width, depth) / 5.4 * viewportFit
    scene.camera.position = top ? [width / 2, 10 * zoom * scale, depth / 2 + 0.001] :
      [width / 2 + 7 * zoom * scale * Math.sin(angle), 5.8 * zoom * scale, depth / 2 + 7 * zoom * scale * Math.cos(angle)]
    scene.camera.lookAt([width / 2, top ? 0 : -1.10, depth / 2])
  }

  /** Обновляет трансформации и сохраняет ID существующих узлов. */
  const sync = () => {
    const active = new Set(items.value.map(item => item.object_id))
    for (const [id, node] of nodes) if (!active.has(id)) { node.root.destroy(); nodes.delete(id) }
    for (const item of items.value) {
      let node = nodes.get(item.object_id)
      if (!node) {
        const root = new Node(), model = new Node()
        root.name = item.object_id
        const material = Material.lit({ color: categoryColors[item.category], roughness: 0.75 })
        if (item.category === "table") {
          model.add(box([1, 0.2, 1], [0, 0.9, 0], material))
          for (const x of [-0.37, 0.37]) for (const z of [-0.35, 0.35]) model.add(box([0.1, 0.85, 0.12], [x, 0.425, z], material))
        } else if (item.category === "wardrobe" || item.category === "bed") model.add(box([1, 1, 1], [0, 0.5, 0], material))
        else model.add(box([1, 0.5, 1], [0, 0.25, 0], material),
          box([1, 0.52, 0.25], [0, 0.74, -0.375], material),
          box([0.12, 0.25, 0.72], [0.44, 0.58, 0.08], material),
          box([0.12, 0.25, 0.72], [-0.44, 0.58, 0.08], material))
        model.add(box([1, 0.01, 1], [0, 0, 0], Material.unlit({ color: "#334D3E" })))
        root.add(model)
        model.aspect(Shape, { box: [0.5, 0.5, 0.5], origin: [0, 0.5, 0] })
        model.addEventListener("click", () => { selected.value = item.object_id; sync() })
        model.addEventListener("touchstart", event => {
          selected.value = item.object_id
          if (item.fixed || path.value.length) return
          const start = floorPoint(event.clientX, event.clientY)
          const current = items.value.find(entry => entry.object_id === item.object_id)
          if (!start || !current) return
          let pending: Furniture | null = null
          event.track({
            onMove(point) {
              const world = floorPoint(point.clientX, point.clientY)
              if (!world || !items.value.includes(current)) return
              const candidate = { ...current, x: current.x + world.x - start.x, z: current.z + world.z - start.z }
              if (!fits(candidate, items.value, width, depth)) { notice.value = "Мешает стена или другой предмет"; return }
              pending = candidate
              root.position = [candidate.x, 0, candidate.z]
            },
            onEnd() {
              if (pending && items.value.includes(current)) commit(items.value.map(entry => entry === current ? pending as Furniture : entry))
              else sync()
            },
            onCancel: sync,
          })
        })
        scene.add(root)
        node = { root, model, material }
        nodes.set(item.object_id, node)
      }
      const base = original.find(object => object.object_id === item.object_id)
      const visual = comparing.value && base ? base : item
      node.root.visible = !(comparing.value || path.value.length) || !!base
      if (!path.value.length) {
        node.root.position = [visual.x, 0, visual.z]
        node.root.eulerAngles = [0, visual.yaw_deg, 0]
      }
      const dimensions = path.value.length && base ? base : visual
      node.model.scale = [dimensions.width_m, dimensions.height_m, dimensions.depth_m]
      node.material.color = item.object_id === selected.value ? "#4F8872" : categoryColors[item.category]
    }
  }

  const floorPoint = (x: number, y: number) => {
    const ray = scene.camera.getRay(x, y)
    if (Math.abs(ray.dir.y) < 0.001) return null
    const t = -ray.origin.y / ray.dir.y
    return t >= 0 ? { x: ray.origin.x + ray.dir.x * t, z: ray.origin.z + ray.dir.z * t } : null
  }

  const commit = (next: Furniture[]) => {
    clearPath()
    past.push(items.value)
    future.length = 0
    items.value = next
    notice.value = "Изменение применено"
    sync()
  }
  const edit = (patch: Partial<Furniture>) => {
    const item = items.value.find(object => object.object_id === selected.value)
    if (!item || item.fixed) { notice.value = "Этот предмет закреплён"; return }
    const candidate = { ...item, ...patch }
    candidate.yaw_deg = (candidate.yaw_deg + 360) % 360
    if (!fits(candidate, items.value, width, depth)) { notice.value = "Мешает стена или другой предмет"; return }
    commit(items.value.map(object => object === item ? candidate : object))
  }
  const nudge = (x: number, z: number) => {
    const item = items.value.find(object => object.object_id === selected.value)
    if (item) edit({ x: item.x + x, z: item.z + z })
  }
  const adjust = (delta: number) => {
    const item = items.value.find(object => object.object_id === selected.value)
    if (item) edit({ width_m: Math.min(3, Math.max(0.25, item.width_m + delta)) })
  }
  const add = () => {
    if (items.value.length >= 12) { notice.value = "В этой комнате можно разместить до 12 предметов"; return }
    const item = { ...catalog[2], object_id: `extra_${nextId + 1}`, name: "Новое кресло" }
    for (let z = 0.65; z < depth; z += 0.25) for (let x = 0.65; x < width; x += 0.25) {
      const candidate = { ...item, x, z }
      if (!fits(candidate, items.value, width, depth)) continue
      nextId++
      selected.value = item.object_id
      commit([...items.value, candidate])
      return
    }
    notice.value = "Для кресла нет свободного места"
  }
  const history = (from: Furniture[][], to: Furniture[][], message: string) => {
    const value = from.pop()
    if (!value) { notice.value = "Нет изменений"; return }
    clearPath()
    to.push(items.value)
    items.value = value
    if (!value.some(item => item.object_id === selected.value)) selected.value = value[0]?.object_id ?? ""
    sync()
    notice.value = message
  }

  function pause() {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  function clearPath() {
    pause()
    requestVersion++
    comparing.value = false
    path.value = []
    segment = 0
    progress = 0
    sync()
  }
  const displayPose = (id: string, pose: Pose) => {
    const view = nodes.get(id)?.root
    if (!view) return
    view.position = [pose.x, 0, pose.z]
    view.eulerAngles = [0, pose.yaw_deg, 0]
  }
  const jump = (index: number) => {
    pause()
    segment = Math.max(0, Math.min(index, path.value.length - 1))
    progress = 0
    for (const object of original) displayPose(object.object_id, object)
    for (let i = 0; i <= segment; i++) {
      const point = path.value[i]
      if (point) displayPose(point.object_id, point)
    }
    notice.value = `Точка ${segment + 1} из ${path.value.length}`
  }
  const play = () => {
    if (timer !== undefined || path.value.length < 2) return
    if (segment >= path.value.length - 1) jump(0)
    timer = setInterval(() => {
      const from = path.value[segment], to = path.value[segment + 1]
      if (!from || !to) { pause(); return }
      if (from.object_id !== to.object_id) {
        segment++
        displayPose(to.object_id, to)
        return
      }
      const angle = angleTo(from.yaw_deg, to.yaw_deg)
      const duration = Math.max(65, Math.hypot(to.x - from.x, to.z - from.z) * 480, Math.abs(angle) * 7)
      progress = Math.min(1, progress + 32 / duration)
      displayPose(from.object_id, { x: from.x + (to.x - from.x) * progress, z: from.z + (to.z - from.z) * progress,
        yaw_deg: (from.yaw_deg + angle * progress + 360) % 360 })
      if (progress === 1) {
        segment++
        progress = 0
        if (segment === path.value.length - 1) { pause(); notice.value = "Маршрут завершён" }
      }
    }, 32)
  }
  const calculate = async () => {
    clearPath()
    if (!confirmed.value) { notice.value = "Сначала подтвердите исходную расстановку"; return }
    const changes = items.value.filter(item => {
      const base = original.find(object => object.object_id === item.object_id)
      return base && (base.x !== item.x || base.z !== item.z || base.yaw_deg !== item.yaw_deg)
    })
    if (changes.length < 1 || changes.length > 4) { notice.value = "Измените положение от одного до четырёх исходных предметов"; return }
    if (changes.some(goal => {
      const base = original.find(item => item.object_id === goal.object_id)
      return !base || base.fixed || base.width_m !== goal.width_m
    })) { notice.value = "Для расчёта сохраните исходные размеры предмета"; return }
    const request = requestVersion
    notice.value = "Расчёт маршрута…"
    try {
      const points = await getPath(changes, original, width, depth)
      if (request !== requestVersion) return
      path.value = points
      sync()
      jump(0)
      notice.value = `Маршрут рассчитан · ${points.length} точек`
    } catch (error) {
      if (request === requestVersion) notice.value = error instanceof Error ? error.message : "Ошибка сети"
    }
  }
  scene.onClose(() => { pause(); requestVersion++ })

  const panel = UIColumn(
    label(poseText, 18).named("pose"),
    label(() => notice.value, 13, muted).named("notice"),
    UIScrollable(UIRow(() => items.value.map(item => button(item.name, `select-${item.object_id}`, () => {
      selected.value = item.object_id
      sync()
    }))).style({ gap: 6 }),).style({ height: 47, scrollDirection: "horizontal" }),
    row(button("←", "move-left", () => nudge(-0.25, 0)), button("↑", "move-up", () => nudge(0, -0.25)),
      button("↓", "move-down", () => nudge(0, 0.25)), button("→", "move-right", () => nudge(0.25, 0)),
      button("Поворот", "rotate", () => {
        const item = items.value.find(object => object.object_id === selected.value)
        if (item) edit({ yaw_deg: item.yaw_deg + 15 })
      })),
    row(button("Уже", "narrower", () => adjust(-0.1)), button("Шире", "wider", () => adjust(0.1)),
      button("+ Кресло", "add-chair", add)),
    row(button("Отменить", "undo", () => history(past, future, "Изменение отменено")),
      button("Повторить", "redo", () => history(future, past, "Изменение восстановлено")),
      button("Сохранить", "save", () => {
        if (!confirmed.value) { notice.value = "Сначала подтвердите исходную расстановку"; return }
        try {
          if (room.demo) saveVariant(items.value)
          else storeSpace(spaceId, { ...room, objects: original }, items.value)
          notice.value = "Вариант сохранён на устройстве"
        } catch (error) { notice.value = error instanceof Error ? error.message : "Не удалось сохранить вариант" }
      }, true)),
    row(button("Принять исходную расстановку", "confirm-layout", () => {
      original = copy(items.value)
      confirmed.value = true
      past.length = 0
      future.length = 0
      notice.value = "Исходная расстановка подтверждена"
    })).style({ display: () => confirmed.value ? "none" : "flex" }),
    row(button("Рассчитать путь", "plan", () => { void calculate() }))
      .style({ display: () => path.value.length ? "none" : "flex" }),
    row(button("Пуск", "play-path", play), button("Пауза", "pause-path", pause),
      button("Назад", "prev-point", () => jump(segment - 1)), button("Дальше", "next-point", () => jump(segment + 1)),
      button("Готово", "close-path", () => { clearPath(); notice.value = "Редактирование" }))
      .style({ display: () => path.value.length ? "flex" : "none" }),
  ).style({ padding: 13, gap: 7, width: "100%", maxWidth: 540, borderRadius: 16, alignSelf: "center",
    backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: line })
  scene.widgets(UIWidget(UIColumn(label(room.title, 23, green),
    row(button("Назад", "back", () => Router.pop()), button("2D / 3D", "view", () => { top = !top; aim() }),
      button("Ракурс", "orbit", () => { top = false; orbit = (orbit + 1) % 3; aim() }),
      button("Масштаб", "zoom", () => { zoom = zoom === 1 ? 0.78 : 1; aim() })),
    row(button("До / После", "compare", () => {
      if (!confirmed.value) { notice.value = "Сначала подтвердите исходную расстановку"; return }
      const previous = comparing.value
      clearPath()
      comparing.value = !previous
      sync()
      notice.value = comparing.value ? "Исходная расстановка" : "Новый вариант"
    }))).style({ gap: 4 }))
    .style({ top: "safe-top", left: 14, right: 14, paddingTop: 10 }),
  UIWidget(panel).style({ left: 12, right: 12, bottom: "safe-bottom" }))
  aim()
  sync()
  await Router.push(scene)
}
