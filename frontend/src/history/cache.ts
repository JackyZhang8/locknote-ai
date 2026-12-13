import type { Comparison } from './diff.js'

export class HistoryCache<Value> {
  private readonly entries = new Map<string, { value: Value; weight: number }>()
  private used = 0

  constructor(
    private readonly maxEntries: number,
    private readonly budget: number,
    private readonly weigh: (value: Value) => number,
  ) {}

  get(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: Value) {
    const weight = this.weigh(value)
    this.remove(key)
    if (weight > this.budget) return
    this.entries.set(key, { value, weight })
    this.used += weight
    while (this.entries.size > this.maxEntries || this.used > this.budget) {
      this.remove(this.entries.keys().next().value!)
    }
  }

  private remove(key: string) {
    const entry = this.entries.get(key)
    if (entry) this.used -= entry.weight
    this.entries.delete(key)
  }
}

export function comparisonWeight(result: Comparison) {
  let bytes = result.changes.length * 8
  for (const row of result.rows) {
    const chars = (row.left?.length ?? 0) + (row.right?.length ?? 0)
    const parts = (row.leftParts?.length ?? 0) + (row.rightParts?.length ?? 0)
    bytes += 128 + chars * (parts ? 4 : 2) + parts * 64
  }
  return bytes
}
