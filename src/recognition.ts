import { apiOrigin } from "./planner"

export type Category = "sofa" | "bed" | "chair" | "table"
export type Observation = { category: Category; photo_index: number; confidence: number;
  bbox: { x_min: number; y_min: number; x_max: number; y_max: number } }

export async function recognize(
  photos: File[], current: () => boolean, progress: (message: string) => void,
): Promise<Observation[]> {
  const origin = apiOrigin()
  if (!origin) throw new Error("Укажите адрес сервера в настройках пространства")
  const body = new FormData()
  for (const photo of photos) body.append("photos", photo)
  progress("Отправляем снимки…")
  const response = await fetch(`${origin}/api/v1/scans`, { method: "POST", body, timeout: 18000 })
  if (response.status === 415) throw new Error("Используйте снимки JPEG, PNG или WebP")
  if (response.status === 429) throw new Error("Сервис занят. Повторите позже")
  if (response.status !== 202) throw new Error("Сервис распознавания недоступен")
  const { job_id } = response.json<{ job_id: string }>()
  if (!/^[a-f0-9-]{36}$/.test(job_id)) throw new Error("Некорректный ответ сервера")
  progress("Распознаём мебель…")
  const until = Date.now() + 65000
  while (current() && Date.now() < until) {
    const poll = await fetch(`${origin}/api/v1/scans/${job_id}`, { timeout: 5000 })
    if (poll.status !== 200) throw new Error("Не удалось проверить состояние обработки")
    const payload = poll.json<{ status: string; reason?: string; result?: { schema_version: number; observations: Observation[] } }>()
    if (payload.status === "failed") throw new Error(payload.reason === "image_rejected" ?
      "Одно из изображений не удалось прочитать" : "Сервис распознавания недоступен")
    if (payload.status === "ready") {
      const observations = payload.result?.observations
      if (payload.result?.schema_version !== 1 || !Array.isArray(observations) || observations.length > 80)
        throw new Error("Некорректный ответ сервера")
      const frames: Observation[][] = photos.map(() => [])
      for (const observation of observations) {
        if (observation && ["sofa", "chair", "bed", "table"].includes(observation.category) &&
            Number.isInteger(observation.photo_index) && frames[observation.photo_index] &&
            Number.isFinite(observation.confidence) && observation.confidence >= 0 && observation.confidence <= 1
            && observation.bbox && [observation.bbox.x_min, observation.bbox.y_min, observation.bbox.x_max, observation.bbox.y_max]
              .every(value => Number.isFinite(value) && value >= 0 && value <= 1)
            && observation.bbox.x_min < observation.bbox.x_max && observation.bbox.y_min < observation.bbox.y_max)
          frames[observation.photo_index].push(observation)
      }
      const score = (entries: Observation[]) => entries.reduce((sum, item) => sum + item.confidence, 0)
      frames.sort((a, b) => score(b) - score(a))
      return frames[0].slice(0, 12)
    }
    if (payload.status !== "processing") throw new Error("Неизвестное состояние обработки")
    await new Promise<void>(resolve => setTimeout(resolve, 1000))
  }
  throw new Error("Время ожидания истекло")
}
