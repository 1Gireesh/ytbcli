import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getSession } from "../cli/runtime"

const USER_ID = typeof process.getuid === "function" ? process.getuid() : "user"

function sessionSlug(): string {
  const session = getSession()
  if (!session) return "default"
  const safe = session.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48)
  return safe || "default"
}

export function getSearchCachePath(): string {
  return join(tmpdir(), `ytcli-${USER_ID}-${sessionSlug()}-search.json`)
}

export function getHistoryCachePath(): string {
  return join(tmpdir(), `ytcli-${USER_ID}-${sessionSlug()}-history.json`)
}

export function getPlaylistCachePath(): string {
  return join(tmpdir(), `ytcli-${USER_ID}-${sessionSlug()}-playlist.json`)
}

export function writeJsonCache(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data, null, 2))
}

export function readJsonCache<T>(path: string): T | null {
  try {
    const content = readFileSync(path, "utf-8")
    return JSON.parse(content) as T
  } catch {
    return null
  }
}

export function playlistCacheId(name: string): string {
  return createHash("sha1").update(name).digest("hex")
}
