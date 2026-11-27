/** Результат безопасного учебного RPC без внешних сервисов и секретов. */
export type LabPing = {
  message: string
  normalized: string
}

/**
 * Проверяет транспорт server functions и минимальную серверную валидацию.
 * Функция не хранит данные и не обращается к внешней инфраструктуре.
 */
export async function ping(label: string): Promise<LabPing> {
  const normalized = label.trim().slice(0, 32)
  if (!normalized) throw new ApiError(400, "Label is required")

  return {
    message: `RPC: ${normalized}`,
    normalized,
  }
}
