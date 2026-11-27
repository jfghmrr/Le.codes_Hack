import { ping } from "./lab.server"

type FixtureResponse = {
  message: string
}

const colors = {
  background: "#F4F5F1",
  surface: "#FFFFFF",
  text: "#17211D",
  muted: "#66716B",
  accent: "#24594A",
  accentSoft: "#DCEAE1",
  border: "#D8DED9",
  error: "#A63D38",
}

const status = signal("Готов к проверке")
const selectedFile = signal("Файл не выбран")
const networkStatus = signal("Сеть не проверена")
const rpcStatus = signal("RPC не проверен")

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Неизвестная ошибка"

const button = (label: string, name: string, action: () => void | Promise<void>) =>
  UIButton(UIText(label).style({ color: "#FFFFFF", fontSize: 16 }))
    .named(name)
    .style({
      backgroundColor: colors.accent,
      borderRadius: 12,
      paddingVertical: 13,
      paddingHorizontal: 16,
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
      $pressed: { backgroundColor: "#194437" },
    })
    .onClick(action)

const secondaryButton = (label: string, name: string, action: () => void | Promise<void>) =>
  UIButton(UIText(label).style({ color: colors.accent, fontSize: 15 }))
    .named(name)
    .style({
      backgroundColor: colors.accentSoft,
      borderRadius: 12,
      paddingVertical: 12,
      paddingHorizontal: 14,
      minHeight: 46,
      alignItems: "center",
      justifyContent: "center",
      $pressed: { backgroundColor: "#C9DDCF" },
    })
    .onClick(action)

const card = (title: string, ...children: UINodeChild[]) =>
  UIColumn(
    UIText(title).style({ color: colors.text, fontSize: 18, fontWeight: "600" }),
    ...children,
  ).style({
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  })

/** Создаёт записываемую headless-сцену без внешних моделей. */
const createPrimitiveScene = (): Scene => {
  const scene = new Scene({ environmentIntensity: 900 })
  scene.skybox = "#DDE5E0"

  const floor = Mesh.box({
    name: "lab-floor",
    size: [5, 0.08, 4],
    position: [0, -0.04, 0],
    receiveShadows: true,
  })
  const furniture = Mesh.box({
    name: "lab-furniture",
    size: [1.6, 0.8, 0.8],
    position: [0, 0.4, 0],
    castShadows: true,
  })
  const obstacle = Mesh.cylinder({
    name: "lab-obstacle",
    radius: 0.35,
    scale: [1, 1.2, 1],
    position: [1.4, 0.6, 0],
  })
  const sun = Light.sun({ intensity: 45000, shadowsQuality: 1 })

  scene.add(floor, furniture, obstacle, sun)
  scene.camera.position = [4.2, 3.2, 5]
  scene.camera.lookAt([0, 0.45, 0])

  const sceneStatus = signal("Объект: x 0.0 · поворот 0°")

  const updateStatus = () => {
    sceneStatus.value = `Объект: x ${furniture.x.toFixed(1)} · поворот ${Math.round(furniture.eulerAngles.y)}°`
  }

  const hud = UIWidget(
    UIColumn(
      UIText("Учебная 3D-сцена").style({ color: colors.text, fontSize: 18, fontWeight: "600" }),
      UIText(() => sceneStatus.value).named("scene-status").style({ color: colors.muted, fontSize: 14 }),
      UIRow(
        secondaryButton("Сдвинуть", "move-object", () => {
          furniture.x = Math.min(1, furniture.x + 0.5)
          updateStatus()
        }),
        secondaryButton("Повернуть", "rotate-object", () => {
          furniture.eulerAngles = [0, furniture.eulerAngles.y + 30, 0]
          updateStatus()
        }),
        secondaryButton("Назад", "close-scene", () => Router.pop()),
      ).style({ gap: 8, flexWrap: "wrap" }),
    ).style({
      backgroundColor: "#FFFFFFF2",
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 16,
      padding: 14,
      gap: 10,
    }),
  ).style({ left: 16, right: 16, bottom: "safe-bottom", paddingBottom: 12 })

  scene.widgets(hud)
  return scene
}

const pickImage = async () => {
  status.value = "Открываем системный выбор файла"
  try {
    const file = await openFilePicker({ accept: "image/*" })
    selectedFile.value = file ? `${file.name} · ${file.size} байт` : "Выбор отменён"
    status.value = file ? "Изображение выбрано" : "Файл не выбран"
  } catch (error) {
    selectedFile.value = `Ошибка: ${messageOf(error)}`
    status.value = "Ошибка выбора файла"
  }
}

const loadFixture = async () => {
  networkStatus.value = "HTTPS: загрузка"
  try {
    const response = await fetch("https://example.invalid/lecodes-sdk-lab/status", {
      timeout: 3000,
      cache: "no-store",
    })
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`)
    const payload = response.json<FixtureResponse>()
    networkStatus.value = `HTTPS: ${payload.message}`
  } catch (error) {
    networkStatus.value = `HTTPS ошибка: ${messageOf(error)}`
  }
}

const callRpc = async () => {
  rpcStatus.value = "RPC: загрузка"
  try {
    const result = await ping("sdk-lab")
    rpcStatus.value = result.message
  } catch (error) {
    rpcStatus.value = `RPC ошибка: ${messageOf(error)}`
  }
}

const openCamera = async () => {
  if (!CameraView.supported) {
    status.value = "Камера недоступна на этом host"
    return
  }

  const camera = CameraView()
  camera.widgets(
    UIWidget(secondaryButton("Закрыть камеру", "close-camera", () => Router.pop())).style({
      top: "safe-top",
      right: 16,
    }),
  )
  try {
    await Router.push(camera)
  } catch (error) {
    status.value = `Камера: ${messageOf(error)}`
  }
}

const home = UIScreen(
  UIScrollable(
    UIColumn(
      UIText("LeCodes SDK Lab").style({ color: colors.text, fontSize: 30, fontWeight: "700" }),
      UIText("Изолированная проверка API без логики конкурсного продукта.").style({
        color: colors.muted,
        fontSize: 15,
      }),
      UIText(() => status.value).named("lab-status").style({ color: colors.accent, fontSize: 14 }),
      card(
        "Фото",
        UIText(() => selectedFile.value).named("file-status").style({ color: colors.muted, fontSize: 14 }),
        button("Выбрать изображение", "pick-image", pickImage),
        secondaryButton(
          CameraView.supported ? "Открыть камеру" : "Проверить камеру",
          "open-camera",
          openCamera,
        ),
      ),
      card(
        "Транспорт",
        UIText(() => networkStatus.value).named("network-status").style({ color: colors.muted, fontSize: 14 }),
        UIText(() => rpcStatus.value).named("rpc-status").style({ color: colors.muted, fontSize: 14 }),
        button("Проверить HTTPS fixture", "load-network", loadFixture),
        secondaryButton("Проверить RPC", "call-rpc", callRpc),
      ),
      card(
        "3D",
        UIText("Примитивы, камера и управляемые трансформации Node.").style({
          color: colors.muted,
          fontSize: 14,
        }),
        button("Открыть 3D-сцену", "open-scene", () => Router.push(createPrimitiveScene())),
      ),
    ).style({ gap: 16, padding: 20, paddingTop: "safe-top", paddingBottom: "comfort-bottom" }),
  ).style({ flexGrow: 1 }),
)
  .named("sdk-lab-home")
  .style({ backgroundColor: colors.background })

Router.init(home)
