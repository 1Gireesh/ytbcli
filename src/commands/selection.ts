import { validationError } from "../cli/runtime"

export function parseSelection(selection: string, max: number): number[] {
  if (selection === "all") {
    return Array.from({ length: max }, (_, i) => i)
  }

  const result = new Set<number>()
  const parts = selection.split(",").map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) {
    throw validationError(`Invalid selection: ${selection}`, "Use e.g. 1, 1-3, or all.")
  }
  for (const part of parts) {
    if (part.includes("-")) {
      const [startRaw, endRaw] = part.split("-")
      const start = Number.parseInt(startRaw || "", 10)
      const end = Number.parseInt(endRaw || "", 10)
      if (Number.isNaN(start) || Number.isNaN(end) || start < 1 || end < 1) {
        throw validationError(`Invalid range: ${part}`, "Use positive 1-based ranges like 1-3.")
      }
      const lo = Math.min(start, end)
      const hi = Math.max(start, end)
      for (let i = lo; i <= hi; i++) {
        if (i <= max) result.add(i - 1)
      }
      continue
    }

    const index = Number.parseInt(part, 10)
    if (Number.isNaN(index) || index < 1 || String(index) !== part) {
      throw validationError(`Invalid index: ${part}`, "Use positive 1-based indices.")
    }
    if (index <= max) result.add(index - 1)
  }

  if (result.size === 0) {
    throw validationError(`Selection is out of range: ${selection}`, `Valid range is 1-${max}.`)
  }

  return Array.from(result).sort((a, b) => a - b)
}

export function pickSelectedItems<T>(items: T[], selection?: string): T[] {
  if (items.length === 0) return []
  const indexes = parseSelection(selection || "all", items.length)
  return indexes.map((i) => items[i] as T)
}

export function pickRandomItems<T>(items: T[], count?: number): T[] {
  if (!count || count <= 0 || items.length === 0) return items
  if (count >= items.length) return [...items]

  const pool = [...items]
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const a = pool[i] as T
    const b = pool[j] as T
    pool[i] = b
    pool[j] = a
  }
  return pool.slice(0, count)
}

export function seededShuffle<T>(items: T[], seed?: number): T[] {
  const pool = [...items]
  if (pool.length <= 1) return pool
  if (seed === undefined || Number.isNaN(seed)) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const a = pool[i] as T
      const b = pool[j] as T
      pool[i] = b
      pool[j] = a
    }
    return pool
  }
  let state = Math.abs(Math.trunc(seed)) || 1
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const a = pool[i] as T
    const b = pool[j] as T
    pool[i] = b
    pool[j] = a
  }
  return pool
}
