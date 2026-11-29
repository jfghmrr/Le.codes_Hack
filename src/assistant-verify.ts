/**
 * Pure check of a model's natural-language wording against the verified deterministic reply. No SDK globals.
 * The wording is accepted only when it adds no numbers, no quoted object names and no claim of a found route
 * that the verified facts do not contain. Anything doubtful returns null and the caller keeps the original text.
 */
export type WordingContext = {
  /** The verified deterministic reply the model was asked to rephrase. */
  draft: string
  /** Whether the last calculation found a route; false for refused / failed / none. */
  routeFound: boolean
  /** Names of the objects of the current scene. */
  names: string[]
  /** Extra verified text the numbers may come from (reason, history). */
  facts?: string
  /** Names of the objects the person asked to keep in place. */
  protectedNames?: string[]
  /** How many variants are shown; "variant N" beyond it is rejected. */
  variantCount?: number
  /** The scene revision the request started with and the current one. */
  startedRevision?: number
  currentRevision?: number
}

export const MAX_WORDING = 900

const numbersOf = (text: string) => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map(value => value.replace(",", "."))
const quotedOf = (text: string) => (text.match(/«([^»]{1,60})»/g) ?? []).map(value => value.slice(1, -1).trim().toLowerCase())
const feasible = /маршрут\s+(?:найден|проверен|существует)|перестановк\w*\s+(?:возможна|выполнима|безопасна)|(?:гарантир|точно\s+пройд)/i
const markup = /https?:\/\/|```|<[a-z/][^>]*>|\bobject_id\b|\{\s*"/i

export function acceptWording(raw: unknown, context: WordingContext): string | null {
  if (typeof raw !== "string") return null
  const text = raw.trim()
  if (text.length < 2 || text.length > MAX_WORDING) return null
  if (context.startedRevision !== undefined && context.startedRevision !== context.currentRevision) return null
  if (markup.test(text)) return null
  const allowedText = `${context.draft} ${context.facts ?? ""}`
  const allowedNumbers = new Set(numbersOf(allowedText))
  if (numbersOf(text).some(value => !allowedNumbers.has(value))) return null
  const allowedNames = new Set([...context.names.map(name => name.toLowerCase()), ...quotedOf(context.draft)])
  if (quotedOf(text).some(name => !allowedNames.has(name))) return null
  if (!context.routeFound && feasible.test(text) && !feasible.test(context.draft)) return null
  // Furniture words (even unquoted) must come from the scene or the verified draft.
  const known = `${context.names.join(" ")} ${allowedText}`.toLowerCase().replace(/ё/g, "е")
  const lower = text.toLowerCase().replace(/ё/g, "е")
  if (furnitureStems.some(stem => lower.includes(stem) && !known.includes(stem))) return null
  // A protected object must not be suggested for moving.
  for (const name of context.protectedNames ?? []) {
    const stem = name.toLowerCase().replace(/ё/g, "е").slice(0, 5)
    if (stem.length < 4) continue
    const unsafe = lower.split(/[.!?\n]/).some(sentence => sentence.includes(stem) && moveVerb.test(sentence) && !/не\s+(?:трога|двига|перемеща|переставля)|остан|на месте|без измен/.test(sentence))
    if (unsafe) return null
  }
  // Variant numbers must refer to shown variants.
  if (context.variantCount !== undefined) {
    for (const match of lower.matchAll(/вариант\w*\s+(?:номер\s+)?(\d+)/g)) if (Number(match[1]) > context.variantCount) return null
  }
  return text
}

const furnitureStems = ["стол", "диван", "кроват", "шкаф", "комод", "кресл", "стул", "тумб", "стеллаж", "табурет", "холодильник", "телевизор"]
const moveVerb = /перестав|перемест|передвин|подвин|сдвин|переноси|поставь|отодвин/

/** Parses the raw `{ text }` answer of the model (possibly a JSON string) without trusting it. */
export function wordingField(data: unknown): unknown {
  if (typeof data === "string") {
    try { return wordingField(JSON.parse(data)) } catch { return null }
  }
  return data && typeof data === "object" ? (data as { text?: unknown }).text : null
}
