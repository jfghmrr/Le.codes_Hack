import { copy, demo, fits, original as catalog, saveVariant, type Furniture, type Pose, type Room } from "./room"
import { BottomSheet, FilterChip, IconButton, PrimaryButton, SecondaryButton, TextField, card, color, icon, label, motion, muted, space } from "./ui"
import { angleTo, getPath, type PathFrame } from "./planner"
import { routeGuide } from "./scene-guide"
import { furniturePreview } from "./furniture-preview"
import { storeSpace } from "./spaces"

const categoryColors = { sofa: "#C7BEB0", chair: "#AC7655", table: "#8C6E57", wardrobe: "#5E5D62", bed: "#9BA5B4" }
const templates: Furniture[] = [...catalog, { ...catalog[0], object_id: "bed", name: "Кровать", category: "bed", width_m: 1.45, depth_m: 1.95, height_m: 0.68 }]
const groupNames = { sofa: "Мягкая мебель", chair: "Мягкая мебель", table: "Столы", wardrobe: "Хранение", bed: "Спальня" }
const row = (...children: UINodeChild[]) => UIRow(children).style({ gap: 6, flexWrap: "wrap" })

/** v2 entry point used by review, spaces and gallery screens. `space_id` null = unsaved demo or read-only view. */
export type EditorInput = {
  space_id: string | null
  title: string
  source: import("./scene/types").SceneDocument
  variant: import("./server/types").VariantSummary | null
  read_only: boolean
}
export async function openSceneEditor(input: EditorInput): Promise<void> { throw new Error("not implemented") }

export async function openEditor(initial = demo.objects, room: Room = demo, existingId?: string) {
  if (!Scene.supported) { toast("Для редактора откройте MoveLogic в LeCodes Viewer"); return }
  const { width, depth, height } = room
  let original = copy(room.objects)
  const confirmed = signal(room.demo || !!existingId)
  const spaceId = existingId ?? `room_${Date.now()}_${Math.floor(Math.random() * 1000000)}`
  const wide = signal(device.width >= 760)
  const scene = new Scene({ skybox: color.sceneBackground, environmentIntensity: 17000, antialias: 2 })
  const floor = Material.lit({ color: "#D0BA9D", roughness: 0.85 })
  const wall = Material.lit({ color: "#E6E5E2", roughness: 0.85 })
  const glass = Material.lit({ color: "#A8BAC7", roughness: 0.4 })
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
  scene.add(Light.sun({ direction: [-0.45, -1, -0.55], intensity: 36000, shadowsQuality: 2, shadowDistance: 24 }), side, back,
    box([width, 0.08, depth], [width / 2, -0.04, depth / 2], floor, "floor"),
    box([width, 0.14, 0.09], [width / 2, 0.07, depth], wall),
    ...(room.demo ? [box([0.09, 0.14, 1.0], [width, 0.07, 0.5], wall),
      box([0.09, 0.14, 2.25], [width, 0.07, 3.075], wall)] :
      [box([0.09, 0.14, depth], [width, 0.07, depth / 2], wall)]))

  const items = signal(copy(initial))
  const selected = signal(initial[0]?.object_id ?? "")
  const picked = () => items.value.find(object => object.object_id === selected.value)
  const collision = signal(false)
  const tool = signal<"move" | "size">("move")
  const axis = signal<"width_m" | "depth_m" | "height_m">("width_m")
  const browsing = signal(false)
  const replacing = signal(false)
  const filter = signal<Furniture["category"] | "all">("all")
  const search = signal("")
  const notice = signal(room.demo ? "Выберите предмет, чтобы изменить его положение" : "Уточните примерные размеры и положение мебели")
  const poseText = () => {
    const item = items.value.find(object => object.object_id === selected.value)
    return item ? `${item.name} · ${item.fixed ? "закреплён" : `${item.x.toFixed(2)} × ${item.z.toFixed(2)} м · ${item.yaw_deg}°`}` : "Выберите предмет"
  }
  const nodes = new Map<string, { root: Node; model: Node; outline: Node; highlight: Material }>()
  const past: Furniture[][] = [], future: Furniture[][] = []
  const path = signal<PathFrame[]>([])
  const comparing = signal(false)
  const activeStep = signal(0)
  let guide: Node | undefined
  let segment = 0, progress = 0, requestVersion = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let nextId = Math.max(0, ...initial.map(item => Number(item.object_id.slice(6)) || 0))
  let top = false, orbit = 0, zoom = 1
  const aim = () => {
    side.visible = !top
    back.visible = !top
    const angle = [0.57, 0.15, 0.88][orbit]
    const viewportFit = device.width / Math.max(1, device.height) < 0.63 ? 1.57 : 1
    const scale = Math.max(width, depth) / 5.4 * viewportFit
    const targetX = width / 2 + (wide.value ? width * 0.21 : 0)
    const targetZ = depth / 2 - (wide.value && !top ? depth * 0.08 : 0)
    scene.camera.position = top ? [targetX, 10 * zoom * scale, targetZ + 0.001] :
      [width / 2 + 7 * zoom * scale * Math.sin(angle), 5.8 * zoom * scale, depth / 2 + 7 * zoom * scale * Math.cos(angle)]
    scene.camera.lookAt([targetX, top ? 0 : wide.value ? 0.25 : -0.85, targetZ])
  }

  /** Обновляет трансформации и сохраняет ID существующих узлов. */
  const sync = () => {
    const presented = comparing.value ? original : items.value
    const active = new Set(presented.map(item => item.object_id))
    for (const [id, node] of nodes) if (!active.has(id)) { node.root.destroy(); nodes.delete(id) }
    for (const item of presented) {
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
        const outline = new Node()
        const highlight = Material.unlit({ color: color.accent })
        for (const edge of [-0.52, 0.52]) outline.add(
          box([1.07, 0.025, 0.027], [0, 0.022, edge], highlight),
          box([0.027, 0.025, 1.07], [edge, 0.022, 0], highlight),
        )
        root.add(model, outline)
        model.aspect(Shape, { box: [0.5, 0.5, 0.5], origin: [0, 0.5, 0] })
        model.addEventListener("click", () => { if (!browsing.value && !path.value.length) select(item.object_id) })
        model.addEventListener("touchstart", event => {
          if (browsing.value || path.value.length) return
          select(item.object_id)
          const current = items.value.find(entry => entry.object_id === item.object_id)
          if (!current || current.fixed || path.value.length || comparing.value) return
          const start = floorPoint(event.clientX, event.clientY)
          if (!start) return
          let pending: Furniture | null = null
          event.track({
            onMove(point) {
              const world = floorPoint(point.clientX, point.clientY)
              if (!world || !items.value.includes(current)) return
              const candidate = { ...current, x: current.x + world.x - start.x, z: current.z + world.z - start.z }
              if (!fits(candidate, items.value, width, depth)) { showCollision(); return }
              collision.value = false
              highlight.color = color.accent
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
        node = { root, model, outline, highlight }
        nodes.set(item.object_id, node)
      }
      const base = original.find(object => object.object_id === item.object_id)
      node.root.visible = !path.value.length || !!base
      if (!path.value.length) {
        node.root.position = [item.x, 0, item.z]
        node.root.eulerAngles = [0, item.yaw_deg, 0]
      }
      const dimensions = path.value.length && base ? base : item
      node.model.scale = [dimensions.width_m, dimensions.height_m, dimensions.depth_m]
      node.outline.scale = [dimensions.width_m, 1, dimensions.depth_m]
      node.outline.visible = selected.value === item.object_id && !path.value.length
      node.highlight.color = collision.value ? color.error : color.accent
    }
  }

  const select = (id: string) => {
    selected.value = id
    collision.value = false
    sync()
  }
  const showCollision = () => {
    collision.value = true
    notice.value = "Мешает стена или другой предмет"
    const node = nodes.get(selected.value)
    if (node) node.highlight.color = color.error
  }

  const floorPoint = (x: number, y: number) => {
    const ray = scene.camera.getRay(x, y)
    if (Math.abs(ray.dir.y) < 0.001) return null
    const t = -ray.origin.y / ray.dir.y
    return t >= 0 ? { x: ray.origin.x + ray.dir.x * t, z: ray.origin.z + ray.dir.z * t } : null
  }

  const commit = (next: Furniture[]) => {
    collision.value = false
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
    if (!fits(candidate, items.value, width, depth)) { showCollision(); return }
    commit(items.value.map(object => object === item ? candidate : object))
  }
  const nudge = (x: number, z: number) => {
    const item = items.value.find(object => object.object_id === selected.value)
    if (item) edit({ x: item.x + x, z: item.z + z })
  }
  const adjust = (delta: number) => {
    const item = picked(), key = axis.value
    if (item) edit({ [key]: Math.min(3, Math.max(0.25, item[key] + delta)) })
  }
  const add = (template: Furniture) => {
    const previous = replacing.value ? picked() : undefined
    if (!previous && items.value.length >= 12) { notice.value = "В этой комнате можно разместить до 12 предметов"; return }
    const item = { ...template, object_id: `extra_${nextId + 1}`, fixed: false }
    if (previous) {
      const remaining = items.value.filter(other => other !== previous)
      const replacement = { ...item, x: previous.x, z: previous.z, yaw_deg: previous.yaw_deg }
      if (!fits(replacement, remaining, width, depth)) { notice.value = "Новый предмет не помещается на этом месте"; return }
      nextId++
      selected.value = item.object_id
      browsing.value = false
      commit([...remaining, replacement])
      return
    }
    for (let z = 0.65; z < depth; z += 0.25) for (let x = 0.65; x < width; x += 0.25) {
      const candidate = { ...item, x, z }
      if (!fits(candidate, items.value, width, depth)) continue
      nextId++
      selected.value = item.object_id
      browsing.value = false
      commit([...items.value, candidate])
      return
    }
    notice.value = `Нет свободного места для предмета «${template.name}»`
  }
  const history = (from: Furniture[][], to: Furniture[][], message: string) => {
    const value = from.pop()
    if (!value) { notice.value = "Нет изменений"; return }
    collision.value = false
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
    guide?.destroy()
    guide = undefined
    requestVersion++
    comparing.value = false
    path.value = []
    segment = 0
    activeStep.value = 0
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
    activeStep.value = segment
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
        activeStep.value = segment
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
        activeStep.value = segment
        progress = 0
        if (segment === path.value.length - 1) { pause(); notice.value = "Маршрут завершён" }
      }
    }, 32)
  }
  const calculate = async () => {
    clearPath()
    if (!confirmed.value) { notice.value = "Сначала подтвердите исходную расстановку"; return }
    if (original.some(base => {
      const item = items.value.find(goal => goal.object_id === base.object_id)
      return !item || item.width_m !== base.width_m || item.depth_m !== base.depth_m || item.height_m !== base.height_m
    })) { notice.value = "Для маршрута восстановите исходные предметы и их размеры"; return }
    const changes = items.value.filter(item => {
      const base = original.find(object => object.object_id === item.object_id)
      return base && (base.x !== item.x || base.z !== item.z || base.yaw_deg !== item.yaw_deg)
    })
    if (changes.length < 1 || changes.length > 4) { notice.value = "Измените положение от одного до четырёх исходных предметов"; return }
    if (changes.some(goal => goal.fixed)) { notice.value = "Снимите закрепление с перемещаемых предметов"; return }
    const request = requestVersion
    notice.value = "Расчёт маршрута…"
    try {
      const points = await getPath(changes, original, width, depth)
      if (request !== requestVersion) return
      path.value = points
      guide = routeGuide(points, original)
      scene.add(guide)
      sync()
      jump(0)
      notice.value = `Маршрут рассчитан · ${points.length} точек`
    } catch (error) {
      if (request === requestVersion) notice.value = error instanceof Error ? error.message : "Ошибка сети"
    }
  }
  const resize = (viewWidth: number) => { wide.value = viewWidth >= 760; aim() }
  scene.addEventListener("click", event => { if (!event.target && !browsing.value && !path.value.length) select("") })
  scene.onClose(() => { pause(); requestVersion++; device.removeEventListener("resize", resize) })

  const save = () => {
    if (!confirmed.value) { notice.value = "Сначала подтвердите исходную расстановку"; return }
    try {
      if (room.demo) saveVariant(items.value)
      else storeSpace(spaceId, { ...room, objects: original }, items.value)
      notice.value = "Вариант сохранён на устройстве"
    } catch (error) { notice.value = error instanceof Error ? error.message : "Не удалось сохранить вариант" }
  }
  const compare = () => {
    if (!confirmed.value) { notice.value = "Сначала подтвердите исходную расстановку"; return }
    const previous = comparing.value
    clearPath()
    comparing.value = !previous
    sync()
    notice.value = comparing.value ? "Исходная расстановка" : "Новый вариант"
  }
  const scroller = (children: UINodeChild[]) => UIScrollable(UIRow(children).style({ gap: 6 }))
    .style({ height: 45, scrollDirection: "horizontal" })
  const nextAction = () => {
    const point = path.value[activeStep.value], next = path.value[activeStep.value + 1]
    if (!point) return ""
    if (!next) return "Целевое положение достигнуто"
    if (next.object_id !== point.object_id) return "Дальше — следующий предмет"
    const cm = Math.round(Math.hypot(next.x - point.x, next.z - point.z) * 100)
    const rotation = Math.round(angleTo(point.yaw_deg, next.yaw_deg))
    if (!cm) return rotation ? `Поверните на ${Math.abs(rotation)}°` : ""
    return `Сдвиньте на ${cm} см${rotation ? ` и поверните на ${Math.abs(rotation)}°` : ""}`
  }
  const openCatalog = (replace: boolean) => {
    replacing.value = replace
    browsing.value = true
    catalogSheet.animateFrom({ opacity: 0, duration: motion.panel })
  }
  const editorTools = () => !comparing.value && !!picked() && !picked()?.fixed
  const originalFixed = () => original.some(item => item.object_id === selected.value && item.fixed)
  const panel = BottomSheet(
    label(poseText, 17).named("pose").style({ display: () => path.value.length ? "none" : "flex" }),
    label(() => notice.value, 13, () => collision.value ? color.errorText : muted).named("notice"),
    UIColumn(
      UIScrollable(UIRow(() => items.value.map(item => FilterChip(item.name, `select-${item.object_id}`,
        () => selected.value === item.object_id, () => select(item.object_id)))).style({ gap: 6 }))
        .style({ height: 44, scrollDirection: "horizontal" }),
      row(FilterChip("Позиция", "edit-position", () => tool.value === "move", () => { tool.value = "move" }),
        FilterChip("Свойства", "edit-size", () => tool.value === "size", () => { tool.value = "size" }),
        IconButton("Каталог мебели", "plus", "open-catalog", () => openCatalog(false))),
      row(IconButton("Сдвинуть влево", "left", "move-left", () => nudge(-0.25, 0)),
        IconButton("Сдвинуть вверх", "up", "move-up", () => nudge(0, -0.25)),
        IconButton("Сдвинуть вниз", "down", "move-down", () => nudge(0, 0.25)),
        IconButton("Сдвинуть вправо", "right", "move-right", () => nudge(0.25, 0)),
        IconButton("Повернуть на 15 градусов", "rotate", "rotate", () => {
          const item = picked()
          if (item) edit({ yaw_deg: item.yaw_deg + 15 })
        })).style({ display: () => tool.value === "move" && editorTools() ? "flex" : "none" }),
      UIColumn(
        row(...([ ["Ширина", "width_m"], ["Глубина", "depth_m"], ["Высота", "height_m"] ] as const).map(([name, key]) =>
          FilterChip(name, `size-${key}`, () => axis.value === key, () => { axis.value = key }))),
        row(IconButton("Уменьшить на 10 сантиметров", "minus", "narrower", () => adjust(-0.1)),
          label(() => `${picked()?.[axis.value].toFixed(2) ?? ""} м`, 14).style({ alignSelf: "center", minWidth: 52 }),
          IconButton("Увеличить на 10 сантиметров", "plus", "wider", () => adjust(0.1)),
          IconButton("Заменить предмет", "replace", "replace-object", () => openCatalog(true)),
          IconButton("Удалить предмет", "trash", "remove-object", () => {
            if (items.value.length === 1) { notice.value = "В комнате должен остаться хотя бы один предмет"; return }
            const remaining = items.value.filter(item => item.object_id !== selected.value)
            selected.value = ""
            commit(remaining)
          })),
      ).style({ gap: 6, display: () => tool.value === "size" && editorTools() ? "flex" : "none" }),
      FilterChip("Закрепить", "toggle-lock", () => !!picked()?.fixed, () => {
        const item = picked()
        if (item) commit(items.value.map(other => other === item ? { ...item, fixed: !item.fixed } : other))
      }).style({ alignSelf: "flex-start", display: () => tool.value === "size" && !!picked() && !originalFixed() && !comparing.value ? "flex" : "none" }),
    ).style({ gap: 6, display: () => path.value.length ? "none" : "flex" }),
    PrimaryButton("Принять исходную расстановку", "confirm-layout", () => {
      original = copy(items.value)
      confirmed.value = true
      past.length = 0
      future.length = 0
      notice.value = "Исходная расстановка подтверждена"
    }).style({ display: () => confirmed.value ? "none" : "flex" }),
    PrimaryButton("Как переставить", "plan", () => { void calculate() }, "route")
      .style({ display: () => confirmed.value && !path.value.length ? "flex" : "none" }),
    UIColumn(label("План перестановки", 18), label(() => {
      const point = path.value[activeStep.value]
      if (!point) return ""
      const order = [...new Set(path.value.map(frame => frame.object_id))]
      const name = original.find(item => item.object_id === point.object_id)?.name ?? point.object_id
      return `${order.indexOf(point.object_id) + 1} из ${order.length} · ${name}`
    }, 15, color.accentPressed), label(nextAction, 13, muted),
    row(IconButton("Предыдущая точка", "left", "prev-point", () => jump(segment - 1)),
      IconButton("Воспроизвести", "play", "play-path", play), IconButton("Пауза", "pause", "pause-path", pause),
      IconButton("Следующая точка", "right", "next-point", () => jump(segment + 1)),
      IconButton("Сначала", "rotate", "replay-path", () => { jump(0); play() })),
    SecondaryButton("К редактору", "close-path", () => { clearPath(); notice.value = "Редактирование" }))
      .style({ gap: 6, display: () => path.value.length ? "flex" : "none" }),
  ).style({ padding: space.sm, gap: 7, width: "100%", maxWidth: 530, alignSelf: "center",
    display: () => browsing.value ? "none" : "flex" })

  const available = () => templates.filter(item => (filter.value === "all" || item.category === filter.value) &&
    item.name.toLowerCase().includes(search.value.trim().toLowerCase()))
  const catalogSheet = BottomSheet(
    UIRow(label(() => replacing.value ? "Заменить предмет" : "Каталог мебели", 22).style({ flex: 1 }),
      IconButton("Закрыть каталог", "x", "close-catalog", () => { browsing.value = false }))
      .style({ alignItems: "center" }),
    TextField("catalog-search", "Поиск мебели").onChange(value => { search.value = value }),
    scroller([FilterChip("Всё", "category-all", () => filter.value === "all", () => { filter.value = "all" }),
      ...templates.map(item => FilterChip(item.name, `category-${item.category}`, () => filter.value === item.category,
        () => { filter.value = item.category }))]),
    label(() => available().length ? "" : "По вашему запросу ничего не найдено", 14, muted)
      .style({ display: () => available().length ? "none" : "flex" }),
    UIScrollable(UIRow(() => available().map(item => UIButton(UIColumn(
      furniturePreview(item.category), label(item.name, 16), label(groupNames[item.category], 12, muted),
      label(`${item.width_m} × ${item.depth_m} м`, 13, muted),
    ).style({ gap: 5, alignItems: "flex-start", pointerEvents: "none" })).named(`add-${item.category}`)
      .onClick(() => add(item)).style({ width: 112, alignItems: "flex-start", padding: 10,
        backgroundColor: color.background, borderRadius: 12, $pressed: { backgroundColor: color.accentSoft } })))
      .style({ gap: 8, flexWrap: "wrap" })).style({ maxHeight: 235 }),
    label(() => notice.value, 13, muted),
  ).style({ width: "100%", maxWidth: 530, alignSelf: "center", display: () => browsing.value ? "flex" : "none" })

  const toolbar = card(
    UIRow(IconButton("Назад", "left", "back", () => Router.pop()), label(room.title, 21).style({ flex: 1, flexShrink: 1 }),
      PrimaryButton("Сохранить", "save", save)).style({ gap: 10, alignItems: "center" }),
    row(SecondaryButton("2D / 3D", "view", () => { top = !top; aim() }),
      IconButton("Следующий ракурс", "orbit", "orbit", () => { top = false; orbit = (orbit + 1) % 3; aim() }),
      IconButton("Масштаб", "zoom", "zoom", () => { zoom = zoom === 1 ? 0.78 : 1; aim() }),
      IconButton("До / После", "replace", "compare", compare),
      IconButton("Отменить", "undo", "undo", () => history(past, future, "Изменение отменено")),
      IconButton("Восстановить", "redo", "redo", () => history(future, past, "Изменение восстановлено"))),
  ).style({ padding: 8, gap: 6 })

  scene.widgets(UIWidget(toolbar).style({ top: "safe-top", left: 12, right: 12, paddingTop: 8 }),
    UIWidget(UIScrollable(UIColumn(panel, catalogSheet)).style({ width: "100%", maxHeight: () => Math.round(device.height * (wide.value ? 0.75 : 0.51)) }))
      .style({ right: 12, left: () => wide.value ? undefined : 12, top: () => wide.value ? 126 : undefined,
        width: () => wide.value ? 310 : undefined, bottom: () => wide.value ? undefined : "safe-bottom", paddingBottom: 8 }))
  aim()
  sync()
  device.addEventListener("resize", resize)
  await Router.push(scene)
}
