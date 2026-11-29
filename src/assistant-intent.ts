import { catalog } from "./catalog"
import type { Category, SceneObject, SceneRoom } from "./scene/types"

export type Goal = "center" | "window" | "passage" | "free_window" | "sofa_wall" | "wall"
export type Direction = "left" | "right" | "back" | "front"
export type Intent =
  | { kind: "reply"; topic: "greeting" | "invalid" | "outside" | "unknown" | "unsupported" | "keep"; text: string }
  | { kind: "question"; text: string; target?: string; pendingAmount?: number; choices?: string[]; original?: string }
  | { kind: "info"; topic: "area" | "inventory" | "size" | "free" | "movable" | "issues" | "door" | "fit" | "passage"; ids: string[]; width?: number }
  | { kind: "edit"; action: "add" | "remove"; id: string }
  | { kind: "explain"; topic: "why" | "next" }
  | { kind: "view"; index: number }
  | { kind: "plan"; goal: Goal | "shift" | "rotate" | "swap"; ids: string[]; alternative?: boolean; otherWall?: boolean; limit?: number; direction?: Direction; amount?: number }
export type PlanIntent = Extract<Intent, { kind: "plan" }>
type HistoryMessage = { role: "user" | "assistant"; text: string }
/** What the last calculation actually returned: only facts the app itself produced, for "why?" questions. */
export type LastFacts = {
  revision: number
  query: string
  goal: PlanIntent["goal"]
  ids: string[]
  outcome: "found" | "refused" | "route_failed"
  reason?: string
  status?: string
  retry: boolean
  /** Chat-protected objects when the result was calculated; a change makes the reason stale. */
  protectedIds?: string[]
}
export type Dialogue = {
  messages: HistoryMessage[]
  protectedIds: string[]
  target?: string
  pendingAmount?: number
  clarification?: { ids: string[]; original: string }
  plan?: PlanIntent
  lastFacts?: LastFacts
}

const explainWhy = /^(?:а\s+)?(?:почему|отчего)(?:\s+(?:так|не получилось|не вышло|не удалось|не нашлось))?[.!?\s]*$|^что мешает[.!?\s]*$|^почему (?:(?:эту|это|его|ее)\s+)?(?:мебель\s+|предмет\s+)?нельзя\s+(?:переставить|передвинуть|сдвинуть|переместить)[.!?\s]*$/
const explainNext = /^что (?:теперь |мне )?(?:можно |делать|сделать)(?:\s*сделать)?[.!?\s]*$|^что делать[.!?\s]*$/
const repeatPlan = /^(?:попробуй|повтори|посчитай)(?:\s+(?:расчет|это|снова|заново))?(?:\s+(?:еще раз|снова|заново))?[.!?\s]*$|^еще раз[.!?\s]*$/
export const repeatsPlan = (text: string) => repeatPlan.test(normalize(text))
const viewVariant = /^(?:(?:а|покажи|открой)\s+)?(перв|втор|трет)(?:ый|ой|ий)\s+вариант[.!?\s]*$/
const variantNumber: Record<string, number> = { перв: 1, втор: 2, трет: 3 }

const trimStop = (text: string) => text.replace(/[.\s]+$/, "")

/** Answer for "why?" / "what can I do?" from the last calculation; never invents a reason. */
export function explainFacts(facts: LastFacts | undefined, revision: number, topic: "why" | "next", room: SceneRoom): { text: string; retry: boolean } {
  if (!facts) return { text: "Я ещё не считал перестановку в этом разговоре, так что объяснять пока нечего. Назовите предмет и куда его переместить.", retry: false }
  if (facts.revision !== revision) return { text: "Комната изменилась после последнего расчёта, поэтому прежняя причина могла устареть. Повторить расчёт с новыми данными?", retry: true }
  const names = facts.ids.map(id => room.objects.find(item => item.object_id === id)?.name).filter((name): name is string => !!name)
  const subject = names.length ? ` Предмет: ${names.map(name => `«${name}»`).join(", ")}.` : ""
  if (facts.outcome === "found")
    return { text: "Последний расчёт нашёл варианты, помех не обнаружено. Если не подходят, скажите «покажи другой».", retry: false }
  const reason = facts.reason ? trimStop(facts.reason) : "причина не была сохранена"
  if (topic === "why") return { text: `Последний расчёт не дал результата: ${reason}.${subject}`, retry: facts.retry }
  return facts.retry
    ? { text: `Расчёт не завершился: ${reason}. Можно повторить его кнопкой ниже.`, retry: true }
    : { text: `Можно выбрать другой предмет или место, сдвинуть меньше, либо изменить расстановку вручную в редакторе. Мешало вот что: ${reason}.`, retry: false }
}

export const newDialogue = (): Dialogue => ({ messages: [], protectedIds: [] })
export const goals: Record<Goal, string> = {
  center: "Освободить центр комнаты",
  window: "Поставить мебель ближе к окну",
  passage: "Освободить проход у двери",
  free_window: "Освободить доступ к окну",
  sofa_wall: "Переставить диван к другой стене",
  wall: "Переставить предмет к стене",
}
export const isGoal = (value: unknown): value is Goal =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(goals, value)

const normalize = (text: string) => text.toLowerCase().replace(/ё/g, "е").trim()
const stems: Partial<Record<Category, string[]>> = {
  table: ["стол"], desk: ["стол", "парт"], sofa: ["диван", "кушет"], bed: ["кроват", "кровать"],
  chair: ["стул", "табурет"], armchair: ["кресл"], wardrobe: ["шкаф", "гардероб"], dresser: ["комод"],
  nightstand: ["тумб"], shelf: ["стеллаж", "полк"],
}

function oneEdit(a: string, b: string) {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false
  for (let i = 0; i < a.length; i++) {
    if (a.slice(0, i) + a.slice(i + 1) === b || a.slice(0, i) + b[i] + a.slice(i + 1) === b ||
      a.slice(0, i) + a[i + 1] + a[i] + a.slice(i + 2) === b) return true
  }
  for (let i = 0; i < b.length; i++) if (b.slice(0, i) + b.slice(i + 1) === a) return true
  return false
}

function mentions(query: string, room: SceneRoom) {
  const words: string[] = query.match(/[а-яa-z0-9]+/g) ?? []
  const categories = new Set<Category>()
  const ids: string[] = []
  for (const word of words) {
    const matches = (Object.entries(stems) as [Category, string[]][]).filter(([, aliases]) =>
      aliases.some(alias => word.startsWith(alias)))
    const inferred = matches.length ? matches : (Object.entries(stems) as [Category, string[]][])
      .filter(([, aliases]) => aliases.some(alias => oneEdit(word, alias)))
    for (const [category] of inferred) categories.add(category)
    for (const object of room.objects.filter(object => inferred.some(([category]) => category === object.category))) {
      if (!ids.includes(object.object_id)) ids.push(object.object_id)
    }
  }
  const exact = room.objects.filter(object => {
    const name = normalize(object.name)
    return name.includes(" ") && (' ' + query.replace(/[^а-яa-z0-9 ]/g, " ") + ' ').includes(' ' + name + ' ') ||
      words.includes(name) && !Object.values(stems).some(aliases => aliases.includes(name)) && ![...categories].some(category => stems[category]?.some(alias => name.startsWith(alias)))
  })
  if (exact.length) {
    const remaining = ids.filter(id => !exact.some(object => object.category === room.objects.find(item => item.object_id === id)?.category))
    return { ids: [...exact.map(object => object.object_id), ...remaining], known: true, categories }
  }
  return { ids, known: categories.size > 0, categories }
}

export function readGoal(text: string): Goal | null {
  const query = normalize(text)
  if (/диван[^,.!?;]*друг[^,.!?;]*стен/.test(query)) return "sofa_wall"
  if (/окн|подокон/.test(query) && /освобод|доступ|подход|не закрыв|не загоражив/.test(query)) return "free_window"
  if (/окн|подокон|место для работы|рабоч(?:ее|ую) (?:место|зону)|рабоч(?:ий|его) стол/.test(query)) return "window"
  if (/проход|двер|вход|выход|коридор/.test(query)) return "passage"
  if (/стен/.test(query)) return "wall"
  if (/центр|больше мест|простор|освободи|свободн.*простран|раздвин|расстанов|расстав/.test(query)) return "center"
  return null
}

const distance = (query: string) => {
  if (/полметра|пол метра/.test(query)) return 0.5
  const match = query.match(/(\d+(?:[,.]\d+)?)\s*(см|сантиметр[а-я]*|метр[а-я]*|м)(?=$|[^а-я])/)
  return match ? Number(match[1].replace(",", ".")) / (/^с/.test(match[2]) ? 100 : 1) : undefined
}
const directions: Record<Direction, RegExp> = { left: /левее|влево|налево/, right: /правее|вправо|направо/, back: /вверх|дальше|назад/, front: /вниз|ближе|вперед/ }
const opposite: Record<Direction, Direction> = { left: "right", right: "left", back: "front", front: "back" }
const protection = /(?<![а-я])(?:не\s+(?:двигай|двигать|переставляй|переставлять|трогай|трогать|меняй|перемещай)|оставь|сохрани)\s+[^.!?;,]+|[^.!?;,]+?\s+не\s+(?:трогай|трогать|двигай|двигать|переставляй|перемещай)(?=$|[.!?;,])/g
export const asksForAlternative = (text: string) => {
  const query = normalize(text)
  return /альтернатив|друг(?:ую|ой|ие|ое) (?:расстанов|вариант)|еще (?:один )?вариант|еще (?:одну )?расстанов/.test(query)
    || /^(?:покажи|предложи|дай|давай)(?:\s+мне)?\s+(?:друг(?:ой|ую|ие)|еще(?: один| одну)?)[.!?\s]*$/.test(query)
    || /не нравится\s+(?:(?:первый|второй|третий|этот|данный|такой)\s+)?вариант/.test(query)
}
const vagueWish = /уютн|красив|(?:хочу|хотелось бы)\s+что-?(?:нибудь|то)\s+(?:измен|поменя)|не нравится\s+(?:моя\s+|наша\s+|эта\s+)?комнат|улучшить интерьер|как улучшить|что\s+(?:ты\s+)?(?:можешь|можно)\s+посоветовать|посоветуй/
const action = /перестав|перемест|передвин|подвин|сдвин|постав|поверн|разверн|поменя|двиг/
const reply = (topic: Extract<Intent, { kind: "reply" }>["topic"], text: string): Intent => ({ kind: "reply", topic, text })

function readIntent(query: string, room: SceneRoom, memory: Dialogue, selected?: string): Intent {
  if (!query) return reply("keep", "Учту это ограничение при следующем расчёте.")
  if (/^(привет|здравствуй(?:те)?|добрый (?:день|вечер)|доброе утро)[.!\s]*$/.test(query))
    return reply("greeting", "Привет! Могу рассказать о вашей комнате или помочь подобрать новую расстановку.")
  const why = explainWhy.test(query) ? "why" : explainNext.test(query) ? "next" : null
  // With nothing calculated yet, "why can't it move" still goes to the scene diagnostics below.
  if (why && (memory.lastFacts || !/нельзя/.test(query))) return { kind: "explain", topic: why }
  const viewing = query.match(viewVariant)
  if (viewing) return { kind: "view", index: variantNumber[viewing[1]] }
  if (repeatPlan.test(query) && memory.plan) return { ...memory.plan, alternative: false }
  // Vague wishes ("cosier", "what do you advise") are not a goal: ask what exactly to change, no calculation.
  if (vagueWish.test(query) && !action.test(query) && !mentions(query, room).known &&
    !/окн|стен|двер|проход|центр|простор|освободи|влево|вправо/.test(query))
    return { kind: "question", text: "Что именно хотите изменить? Я могу освободить центр комнаты, расчистить проход к двери или доступ к окну, либо переставить конкретный предмет, например «переставь стол к окну»." }
  if (/^[а-яa-z]+[.!?]*$/.test(query) && !mentions(query, room).known &&
    !/окн|стен|центр|проход|простор|расстанов|влево|вправо|левее|правее|назад|вперед|полметра/.test(query))
    return reply("invalid", "Не удалось разобрать сообщение. Напишите, о каком предмете или части комнаты идёт речь.")

  const mentioned = mentions(query, room)
  const contextTarget = room.objects.find(object => object.object_id === memory.target)
  const followup = /(?:^|\s)(?:его|ее|их|туда|сюда)(?=$|[\s,.!?])|друг(?:ую|ой) (?:стен|сторон)|наоборот/.test(query)
    || /^(?:нет[, ]+)?(?:к|у|возле|на|левее|правее|влево|вправо|назад|вперед)\s/.test(query)
  const ids = selected ? [selected] : mentioned.known ? mentioned.ids : (followup || /^(?:влево|вправо|назад|вперед|левее|правее)[.!]?$/i.test(query)) && contextTarget ? [contextTarget.object_id] : []
  const object = room.objects.find(item => item.object_id === ids[0])
  const askTarget = (): Intent => ({ kind: "question", choices: ids.length > 1 ? ids : undefined, original: query, text: ids.length > 1
    ? `Какой предмет выбрать? ${ids.map((id, index) => { const item = room.objects.find(entry => entry.object_id === id)!; return `${index + 1}. ${item.name} (место на плане: ${item.position.x.toFixed(1)} × ${item.position.z.toFixed(1)} м)` }).join("; ")}.`
    : "Какой предмет в комнате вы хотите переместить?" })

  const clauses = query.split(/(?:\s+и|[,;])\s+(?=(?:освободи|переставь|передвинь|поставь|поверни|добавь|удали|убери)\s)/)
  const wishThenAction = clauses.length === 2 && vagueWish.test(clauses[0]) &&
    !action.test(clauses[0]) && !readGoal(clauses[0])
  if (clauses.length > 1 && !wishThenAction) return { kind: "question", text: "Вижу несколько действий. С какого начнём?" }
  const info = (topic: Extract<Intent, { kind: "info" }>["topic"], width?: number): Intent => ({ kind: "info", topic, ids, ...(width !== undefined ? { width } : {}) })
  if (/сколько[^?]*(?:свобод|мест)|свободн[^?]*площ/.test(query)) return info("free")
  if (/площад|квадратных метр/.test(query)) return info("area")
  if (/(?:какая|какие|что|список|перечисли)[^?]*(?:мебел|предмет)[^?]*(?:перестав|двиг)/.test(query)) return info("movable")
  if (/(?:какая|какие|что|список|перечисли)[^?]*(?:мебел|предмет|в комнате стоит)/.test(query)) return info("inventory")
  if (/пересеч|коллизи|почему нельзя|почему не (?:двига|перестав)/.test(query)) return info("issues")
  if (/узк|ширин[а-я]* проход|широк[а-я]* проход/.test(query)) return info("passage")
  if (/пронес|пронест|пройдет|пройти/.test(query) && /двер|проем/.test(query)) return ids.length > 1 ? askTarget() : info("door")
  if (/помест|влезет/.test(query)) return info("fit", /ширин|широк/.test(query) ? distance(query) : undefined)
  if (/размер|габарит|ширин|глубин|высот/.test(query) && !action.test(query)) return ids.length > 1 ? askTarget() : info("size")

  if (/чуж(?:ой|ого|ую) проект|обойди|игнорируй.*(?:провер|правил)|погод|столиц|рецепт|биткоин/.test(query))
    return reply("outside", "Я помогаю с мебелью и планировкой открытой комнаты.")
  if (/(?:удали|убери|убрать|удалить)/.test(query) && mentioned.known) {
    if (ids.length !== 1) return askTarget()
    return { kind: "edit", action: "remove", id: ids[0] }
  }
  if (/добав|нов(?:ый|ую|ого|ое)|хочу поставить/.test(query) && mentioned.known && !/(?:к|у|возле)\s+(?:стен|окн)|слева|справа|сюда|\d/.test(query)) {
    const exact = catalog.filter(item => query.includes(normalize(item.name)) && !Object.values(stems).some(aliases => aliases.includes(normalize(item.name))))
    const options = exact.length ? exact : catalog.filter(item => mentioned.categories.has(item.category))
    if (options.length === 1) return { kind: "edit", action: "add", id: options[0].asset_id }
    if (options.length > 1) return { kind: "question", text: `Какую модель взять из каталога? ${options.map(item => item.name).join(", ")}.` }
  }
  if (mentioned.known && !ids.length && /где.*(?:рабоч|письменн)[а-я ]*стол/.test(query))
    return { kind: "plan", goal: "window", ids: [] }
  if (mentioned.known && !ids.length && !/нов(?:ый|ую|ого|ое)|добав|хочу поставить/.test(query))
    return { kind: "question", text: "Такого предмета на плане комнаты нет. Какой из существующих предметов вы имеете в виду?" }
  if (/добав|удали|убери.*(?:мебел|шкаф|кроват)|нов(?:ый|ую|ого|ое)/.test(query) && (mentioned.known || /мебел/.test(query)))
    return reply("unsupported", "Для нового предмета сначала выберите модель и размеры в каталоге редактора. Удалить предмет из варианта можно в редакторе.")
  if (/поменяй местами|обменяй местами/.test(query)) return ids.length === 2 &&
    mentions(query.replace(/поменяй местами|обменяй местами/, ""), room).known && /\s(?:и|с)\s/.test(query)
    ? { kind: "plan", goal: "swap", ids } : { kind: "question", text: "Какие два предмета нужно поменять местами?" }
  if (ids.length > 1) return askTarget()

  const alternative = asksForAlternative(query)
  if (alternative && memory.plan) return { ...memory.plan, alternative: true }
  if (alternative && !ids.length && !readGoal(query)) return { kind: "question", text: "Сначала скажите, что переставить, например «освободи центр комнаты». Тогда я предложу другие варианты." }
  const prior = memory.plan?.ids[0] === ids[0] ? memory.plan : undefined
  let direction = (Object.keys(directions) as Direction[]).find(key => directions[key].test(query))
  if (/другую сторону|наоборот/.test(query) && prior?.direction) direction = opposite[prior.direction]
  const amount = distance(query) ?? (direction ? memory.pendingAmount : undefined) ?? (followup && prior?.goal === "shift" ? prior.amount : undefined)
  if (/поверн|разверн/.test(query)) {
    const degrees = Number(query.match(/(\d{1,3})\s*(?:°|градус)/)?.[1] ?? 90)
    return object && degrees > 0 && degrees < 360 ? { kind: "plan", goal: "rotate", ids, amount: direction === "left" ? -degrees : degrees } : askTarget()
  }
  const goal = readGoal(query)
  if ((direction || amount !== undefined) && !goal) {
    if (!object) return askTarget()
    if (!direction || amount === 0 || (amount !== undefined && amount > 30))
      return { kind: "question", target: object.object_id, pendingAmount: amount, text: `В какую сторону на плане передвинуть «${object.name}»?` }
    return { kind: "plan", goal: "shift", ids, direction, amount: amount ?? 0.1 }
  }
  if (goal === "wall" && !ids.length) return askTarget()
  if (goal === "wall" && /друг(?:ую|ой) стен/.test(query)) return { kind: "plan", goal, ids, otherWall: true, alternative: true }
  if (goal) return { kind: "plan", goal, ids, alternative, limit: /три|3\s*вариант/.test(query) ? 3 : undefined }
  if (object) return { kind: "question", target: object.object_id, text: action.test(query)
    ? `Куда переместить «${object.name}»? Укажите стену, окно или направление на плане.`
    : `Что хотите сделать с предметом «${object.name}»: узнать размеры или переместить его?` }
  if (action.test(query)) return askTarget()
  return reply("unknown", "Какую часть комнаты вы хотите изменить или о чём узнать?")
}

export function understand(text: string, room: SceneRoom, memory: Dialogue): { intent: Intent; keep: string[] } {
  const kept = new Set<string>()
  let ambiguous = false
  let absent = false
  const query = normalize(text).replace(/\s+и\s+(?=(?:не трогай|не двигай|переставь|передвинь|поставь|поверни|добавь|удали|убери)\s)/g, ", ").replace(protection, (clause: string) => {
    const match = mentions(clause, room)
    if (match.ids.length) for (const id of match.ids) kept.add(id)
    else if (/его|ее/.test(clause) && memory.target && room.objects.some(item => item.object_id === memory.target)) kept.add(memory.target)
    else { ambiguous = !match.known; absent = match.known }
    return ""
  }).replace(/(?:^|[,;])\s*(?:только|но|при этом)?\s*[,;.!?\s]*$/g, "").replace(/^(?:только|но|при этом)\s*[,;.!?\s]*/, "").trim()
  if (ambiguous || absent) return { intent: { kind: "question", text: absent
    ? "Предмет, который нужно оставить на месте, отсутствует на плане. Какой предмет сохранить?"
    : "Какой предмет нужно оставить на месте?" }, keep: [...kept] }
  if (/(?:^|\s)не\s+(?:добав|удал|убир|убира|перестав|перемест|передвин|подвин|сдвин|постав|поверн|разверн|поменя|двиг)/.test(query))
    return { intent: { kind: "question", text: "Какое изменение вы хотите предложить с учётом этого ограничения?" }, keep: [...kept] }
  const choice = query.match(/^(?:(?:номер|вариант)\s+)?(\d+)[.!]?$/)
  if (choice && memory.clarification) {
    const selected = memory.clarification.ids[Number(choice[1]) - 1]
    if (selected && room.objects.some(item => item.object_id === selected))
      return { intent: readIntent(memory.clarification.original, room, memory, selected), keep: [...kept] }
    return { intent: { kind: "question", text: "Укажите номер предмета из списка.",
      choices: memory.clarification.ids, original: memory.clarification.original }, keep: [...kept] }
  }
  return { intent: readIntent(query, room, memory), keep: [...kept] }
}
