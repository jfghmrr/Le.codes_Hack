/** Tiny assertion collector for the headless unit entry: counts checks and keeps the first failure. */

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b)
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => same(value, b[i]))
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as object), kb = Object.keys(b as object)
    return ka.length === kb.length && ka.every(key => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  }
  return false
}

const show = (value: unknown) => {
  try { return JSON.stringify(value)?.slice(0, 160) ?? String(value) } catch { return String(value) }
}

export class Suite {
  count = 0
  failure: string | null = null

  check(name: string, condition: boolean, detail = ""): boolean {
    this.count++
    if (!condition && this.failure === null) this.failure = detail ? `${name}: ${detail}` : name
    return condition
  }

  equal(name: string, actual: unknown, expected: unknown): boolean {
    return this.check(name, same(actual, expected), `expected ${show(expected)}, got ${show(actual)}`)
  }

  near(name: string, actual: number, expected: number, tolerance = 1e-9): boolean {
    return this.check(name, Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`)
  }

  throws(name: string, run: () => unknown, accept: (error: unknown) => boolean = () => true): boolean {
    try {
      run()
    } catch (error) {
      return this.check(name, accept(error), `unexpected error ${error instanceof Error ? error.message : String(error)}`)
    }
    return this.check(name, false, "did not throw")
  }

  async rejects(name: string, run: () => Promise<unknown>, accept: (error: unknown) => boolean = () => true): Promise<boolean> {
    try {
      await run()
    } catch (error) {
      return this.check(name, accept(error), `unexpected error ${show(error instanceof Error ? { ...error, name: error.name, message: error.message } : error)}`)
    }
    return this.check(name, false, "did not reject")
  }

  /** Runs a group; an exception inside it is recorded as a failure instead of stopping the suite. */
  group(name: string, run: () => void): void {
    try { run() } catch (error) { this.check(`${name} threw`, false, error instanceof Error ? error.message : String(error)) }
  }

  async groupAsync(name: string, run: () => Promise<void>): Promise<void> {
    try { await run() } catch (error) { this.check(`${name} threw`, false, error instanceof Error ? error.message : String(error)) }
  }

  get result(): string {
    return this.failure === null ? "OK" : `FAIL: ${this.failure}`
  }
}
