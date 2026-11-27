/**
 * Minimal checker for the JSON Schema (draft 2020-12) subset that contracts/*.schema.json use:
 * type, const, enum, required, additionalProperties: false, min/max(Items|Length), (exclusive)minimum/maximum,
 * pattern, uniqueItems. Numbers must also be finite (domain rule). Messages are short Russian text with a path.
 * Pure TS, no SDK globals: the server functions import it through validate.ts.
 */

export type JsonObject = Record<string, unknown>
export type Range = { min?: number; max?: number; exclusiveMin?: number; exclusiveMax?: number }

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const FRAME_ID_PATTERN = /^f[0-9]{1,2}$/
/** JSON Schema "uuid" format (RFC 4122 textual form, any version). */
export const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
/** JSON Schema "date-time" format (RFC 3339 field ranges; the day is not checked against the month). */
export const DATE_TIME_PATTERN =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?([Zz]|[+-]([01]\d|2[0-3]):[0-5]\d)$/

const MAX_ERRORS = 50

export const has = (value: JsonObject, key: string) => Object.prototype.hasOwnProperty.call(value, key)
export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Child path: `rooms[0].objects[2].name`. */
export const at = (path: string, key: string | number) =>
  typeof key === "number" ? `${path}[${key}]` : path ? `${path}.${key}` : key

const describeRange = (r: Range) => {
  const low = r.exclusiveMin !== undefined ? `(${r.exclusiveMin}` : r.min !== undefined ? `[${r.min}` : "(−∞"
  const high = r.exclusiveMax !== undefined ? `${r.exclusiveMax})` : r.max !== undefined ? `${r.max}]` : "+∞)"
  return `${low}; ${high}`
}

export class Checker {
  readonly errors: string[] = []

  get ok(): boolean { return this.errors.length === 0 }

  fail(path: string, message: string): false {
    if (this.errors.length < MAX_ERRORS) this.errors.push(path ? `${path}: ${message}` : message)
    return false
  }

  /** Plain object with every required key and no key outside required + optional. */
  object(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): value is JsonObject {
    if (!isObject(value)) return this.fail(path, "ожидается объект")
    let ok = true
    for (const key of required) if (!has(value, key)) ok = this.fail(at(path, key), "обязательное поле отсутствует")
    for (const key of Object.keys(value)) {
      if (!required.includes(key) && !optional.includes(key)) ok = this.fail(at(path, key), "лишнее поле")
    }
    return ok
  }

  array(value: unknown, path: string, minItems: number, maxItems: number): value is unknown[] {
    if (!Array.isArray(value)) return this.fail(path, "ожидается массив")
    if (value.length < minItems || value.length > maxItems) {
      return this.fail(path, `число элементов должно быть от ${minItems} до ${maxItems}`)
    }
    return true
  }

  number(value: unknown, path: string, range: Range = {}): value is number {
    if (typeof value !== "number" || !Number.isFinite(value)) return this.fail(path, "ожидается конечное число")
    const { min, max, exclusiveMin, exclusiveMax } = range
    if ((min !== undefined && value < min) || (max !== undefined && value > max) ||
        (exclusiveMin !== undefined && value <= exclusiveMin) || (exclusiveMax !== undefined && value >= exclusiveMax)) {
      return this.fail(path, `число вне диапазона ${describeRange(range)}`)
    }
    return true
  }

  integer(value: unknown, path: string, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
    if (typeof value !== "number" || !Number.isInteger(value)) return this.fail(path, "ожидается целое число")
    if (value < min || value > max) return this.fail(path, `число вне диапазона [${min}; ${max}]`)
    return true
  }

  /** Length counts code points, as JSON Schema does. */
  string(value: unknown, path: string, options: { minLength?: number; maxLength?: number; pattern?: RegExp } = {}): value is string {
    if (typeof value !== "string") return this.fail(path, "ожидается строка")
    const length = Array.from(value).length
    if (options.minLength !== undefined && length < options.minLength) return this.fail(path, `строка короче ${options.minLength} симв.`)
    if (options.maxLength !== undefined && length > options.maxLength) return this.fail(path, `строка длиннее ${options.maxLength} симв.`)
    if (options.pattern && !options.pattern.test(value)) return this.fail(path, "неверный формат")
    return true
  }

  id(value: unknown, path: string): value is string { return this.string(value, path, { pattern: ID_PATTERN }) }

  oneOf<T extends string>(value: unknown, path: string, values: readonly T[]): value is T {
    if (typeof value !== "string" || !(values as readonly string[]).includes(value)) {
      return this.fail(path, `недопустимое значение, ожидается одно из: ${values.join(", ")}`)
    }
    return true
  }

  constant(value: unknown, path: string, expected: string | number): boolean {
    return value === expected ? true : this.fail(path, `ожидается ${JSON.stringify(expected)}`)
  }

  boolean(value: unknown, path: string): value is boolean {
    return typeof value === "boolean" ? true : this.fail(path, "ожидается true или false")
  }

  /** uniqueItems for string arrays. */
  unique(values: readonly string[], path: string): boolean {
    const seen = new Set<string>()
    for (const value of values) {
      if (seen.has(value)) return this.fail(path, `значение «${value}» повторяется`)
      seen.add(value)
    }
    return true
  }
}
