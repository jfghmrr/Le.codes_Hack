import { isGoal, type Goal } from "../assistant-intent"
import { currentAccount, fail, textOf, throttle } from "./access.server"

function enabled(): boolean {
  try { return env.MOVELOGIC_AI_ENABLED === "1" } catch { return false }
}

export async function assistantAvailable(): Promise<boolean> {
  return enabled() && !!await currentAccount()
}

/** The model classifies a user-supplied phrase. It receives no scan, layout, names or geometry. */
export async function classifyLayoutRequest(input: string): Promise<Goal | null> {
  if (!await assistantAvailable()) fail(403, "Языковая модель недоступна")
  const text = textOf(input, { min: 1, max: 240 }, "Введите запрос до 240 символов")
  await throttle("assistant")
  const result = await ai.send<{ goal: "center" | "window" | "passage" | "unknown" }>({
    system: "Classify one furniture-layout request. center = create open space in the center; window = move a table or desk near a window; passage = clear the path by a door. Use unknown for any other request. Do not provide coordinates or advice.",
    text,
    maxTokens: 80,
  })
  return isGoal(result.data.goal) ? result.data.goal : null
}
