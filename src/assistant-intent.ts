export type Goal = "center" | "window" | "passage"

export const goals: Record<Goal, string> = {
  center: "Освободить центр комнаты",
  window: "Поставить стол ближе к окну",
  passage: "Освободить проход у двери",
}

export const isGoal = (value: unknown): value is Goal => value === "center" || value === "window" || value === "passage"

export function readGoal(text: string): Goal | null {
  const query = text.toLowerCase().replace(/ё/g, "е")
  if (/окн|подокон|место для работы|рабоч(?:ее|ую) (?:место|зону)/.test(query)) return "window"
  if (/проход|двер|вход|выход|коридор/.test(query)) return "passage"
  if (/центр|больше мест|простор|освободи|свободн.*простран|раздвин/.test(query)) return "center"
  return null
}

export function protectedCategories(text: string): string[] {
  const clauses = text.toLowerCase().match(/(?:^|[\s,.!?;:])(?:не\s+(?:двигай|двигать|переставляй|трогай|трогать|меняй)|оставь|сохрани)\s+[^\n.!?;,]+/g)
  if (!clauses) return []
  const patterns: Record<string, RegExp> = {
    sofa: /диван/, bed: /кроват/, chair: /стул/, armchair: /кресл/, wardrobe: /шкаф/, dresser: /комод/,
    table: /стол/, desk: /стол/, shelf: /стеллаж|полк/,
  }
  return Object.entries(patterns).filter(([, pattern]) => clauses.some(clause => pattern.test(clause))).map(([key]) => key)
}
