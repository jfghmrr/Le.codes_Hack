export type Goal = "center" | "window" | "passage" | "free_window" | "sofa_wall"

export const goals: Record<Goal, string> = {
  center: "Освободить центр комнаты",
  window: "Поставить стол ближе к окну",
  passage: "Освободить проход у двери",
  free_window: "Освободить доступ к окну",
  sofa_wall: "Переставить диван к другой стене",
}

export const isGoal = (value: unknown): value is Goal =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(goals, value)

export function readGoal(text: string): Goal | null {
  const query = text.toLowerCase().replace(/ё/g, "е")
  if (/(?:перестав|перемест|передвин|подвин|сдвин)[^,.!?;]*диван[^,.!?;]*стен|^\s*диван\s+к\s+[^,.!?;]*стен/.test(query)) return "sofa_wall"
  if (/окн|подокон/.test(query) && /освобод|доступ|подход|не закрыв|не загоражив/.test(query)) return "free_window"
  if (/окн|подокон|место для работы|рабоч(?:ее|ую) (?:место|зону)|рабоч(?:ий|его) стол/.test(query)) return "window"
  if (/проход|двер|вход|выход|коридор/.test(query)) return "passage"
  if (/центр|больше мест|простор|освободи|свободн.*простран|раздвин/.test(query)) return "center"
  return null
}

export const asksForAlternative = (text: string) => /альтернатив|друг(?:ую|ой|ие) (?:расстанов|вариант)|ещ[её] вариант/i.test(text)

export function protectedCategories(text: string): string[] {
  const clauses = text.toLowerCase().match(/(?:^|[\s,.!?;:])(?:не\s+(?:двигай|двигать|переставляй|трогай|трогать|меняй)|оставь|сохрани)\s+[^\n.!?;,]+/g)
  if (!clauses) return []
  const patterns: Record<string, RegExp> = {
    sofa: /диван/, bed: /кроват/, chair: /стул/, armchair: /кресл/, wardrobe: /шкаф/, dresser: /комод/,
    table: /стол/, desk: /стол/, shelf: /стеллаж|полк/,
  }
  return Object.entries(patterns).filter(([, pattern]) => clauses.some(clause => pattern.test(clause))).map(([key]) => key)
}
