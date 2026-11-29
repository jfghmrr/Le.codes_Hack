/**
 * Headless unit entry: `lecodes test --dir tests-unit --entry tests-unit/main.ts`.
 * "unit-result" shows OK or the first failed check; "api-result" shows the fixture-driven API checks after a tap.
 * Not part of the app (main.ts never imports it).
 */
import { runAssistantCases } from "./assistant-cases"
import { Suite } from "./suite"
import { runSceneCases } from "./scene-cases"
import { runProposalV3Cases } from "./proposal-v3-cases"
import { runWorkerOutputCases } from "./worker-output-cases"
import { runErrorCases, runTokenCases } from "./api-cases"
import { runApiFlow } from "./api-flow"

const unitResult = signal("…")
const unitCount = signal("")
const apiResult = signal("Проверка API не запускалась")
const photo = signal<File | null>(null)

async function runUnit() {
  const suite = new Suite()
  runAssistantCases(suite)
  runSceneCases(suite)
  runProposalV3Cases(suite)
  runWorkerOutputCases(suite)
  suite.group("errors", () => runErrorCases(suite))
  await suite.groupAsync("tokens", () => runTokenCases(suite))
  unitResult.value = suite.result
  unitCount.value = `Проверок: ${suite.count}`
}

async function runApi() {
  apiResult.value = "Проверка API…"
  const suite = new Suite()
  await suite.groupAsync("api", () => runApiFlow(suite, photo.value))
  apiResult.value = suite.failure === null ? `API OK · проверок: ${suite.count}` : `API FAIL: ${suite.failure}`
}

async function pickPhoto() {
  try { photo.value = await openFilePicker({ accept: "image/*" }) } catch { photo.value = null }
}

const text = (value: string | (() => string), size: number, color = "#171717") =>
  UIText(value).style({ fontSize: size, color })

const action = (title: string, name: string, run: () => void) =>
  UIButton(text(title, 15).style({ fontWeight: "600" })).named(name).onClick(run).style({
    minHeight: 44, px: 16, borderRadius: 12, borderWidth: 1, borderColor: "#E2E4E9", backgroundColor: "#FFFFFF",
    justifyContent: "center", alignItems: "center",
  })

Router.init(UIScreen(UIScrollable(UIColumn(
  text("Модульные проверки", 22).style({ fontWeight: "700" }),
  text(() => unitResult.value, 16).named("unit-result"),
  text(() => unitCount.value, 13, "#606571").named("unit-count"),
  action("Выбрать снимок", "pick-photo", () => { void pickPhoto() }),
  text(() => photo.value ? "Снимок готов" : "Снимка нет", 13, "#606571").named("photo-state"),
  action("Проверить API", "run-api", () => { void runApi() }),
  text(() => apiResult.value, 16).named("api-result"),
).style({ padding: 16, gap: 12 }))).named("unit-tests").style({ backgroundColor: "#F7F8FA", pt: "safe-top", pb: "safe-bottom" }))

void runUnit()
