import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join, resolve } from "path"

const ROOT = resolve(import.meta.dir, "../../..")
const ENTRY = join(ROOT, "src/index.ts")

interface TestEnv {
  dir: string
  db: string
  socket: string
}

function createEnv(): TestEnv {
  const dir = mkdtempSync(join(tmpdir(), "ytcli-agent-"))
  return { dir, db: join(dir, "ytcli.db"), socket: join(dir, "mpv.sock") }
}

async function run(
  env: TestEnv,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, ENTRY, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: env.dir,
      TMPDIR: env.dir,
      YTCLI_DB_PATH: env.db,
      MPV_SOCKET: env.socket,
      YTCLI_MPV_AUTOSTART: "0",
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

function success(result: { stdout: string }) {
  const parsed = JSON.parse(result.stdout)
  expect(parsed.ok).toBe(true)
  expect(parsed.meta.schemaVersion).toBe(1)
  expect(parsed.meta.version).toBe("1.0.0")
  return parsed.data
}

function failure(result: { stderr: string }) {
  const parsed = JSON.parse(result.stderr)
  expect(parsed.ok).toBe(false)
  expect(parsed.meta.schemaVersion).toBe(1)
  return parsed.error
}

describe("agent contract", () => {
  test("schema, capabilities, and doctor are machine-readable", async () => {
    const env = createEnv()
    const schema = success(await run(env, ["--json", "schema"]))
    expect(schema.schemaVersion).toBe(1)
    expect(schema.commands.some((c: { name: string }) => c.name === "playlist list")).toBe(true)
    expect(schema.commands.some((c: { name: string }) => c.name === "doctor")).toBe(true)

    const capabilities = success(await run(env, ["--json", "capabilities"]))
    expect(capabilities.features.jsonEnvelope).toBe(true)
    expect(capabilities.features.dryRun).toBe(true)
    expect(capabilities.features.stableIds).toBe(true)
    expect(capabilities.paths.database).toBe(env.db)

    const doctor = success(await run(env, ["--json", "doctor"]))
    expect(doctor.healthy).toBe(true)
    expect(doctor.database).toBe(env.db)
    expect(doctor.checks.some((c: { name: string; ok: boolean }) => c.name === "database" && c.ok)).toBe(true)
  }, 30000)

  test("strict parsing returns usage exit code and structured error", async () => {
    const env = createEnv()

    const unknownCommand = await run(env, ["frobnicate", "--json"])
    expect(unknownCommand.code).toBe(2)
    expect(failure(unknownCommand).code).toBe("USAGE")

    const unknownOption = await run(env, ["--json", "queue", "list", "--bogus"])
    expect(unknownOption.code).toBe(2)
    expect(failure(unknownOption).code).toBe("USAGE")

    const missingArg = await run(env, ["--json", "playlist", "create"])
    expect(missingArg.code).toBe(2)
    expect(failure(missingArg).code).toBe("USAGE")
  }, 30000)

  test("global options work before and after subcommands", async () => {
    const env = createEnv()
    const created = success(await run(env, ["playlist", "create", "fav", "--json"]))
    expect(created.name).toBe("fav")
    expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)

    const listed = success(await run(env, ["--format", "json", "playlist", "names"]))
    expect(listed.items.map((p: { name: string }) => p.name)).toEqual(["fav"])
  }, 30000)

  test("playlist list supports fields, compact output, jsonl, and pagination", async () => {
    const env = createEnv()
    success(await run(env, ["--json", "playlist", "create", "fav"]))
    for (const [url, title] of [
      ["https://youtu.be/aaa", "A"],
      ["https://youtu.be/bbb", "B"],
      ["https://youtu.be/ccc", "C"],
    ] as const) {
      success(await run(env, ["--json", "playlist", "add", "fav", url, title]))
    }

    const page = success(
      await run(env, ["--json", "playlist", "list", "fav", "--limit", "2", "--offset", "0", "--fields", "id,title"]),
    )
    expect(page.total).toBe(3)
    expect(page.limit).toBe(2)
    expect(page.offset).toBe(0)
    expect(page.nextCursor).toBe("2")
    expect(page.items).toHaveLength(2)
    expect(Object.keys(page.items[0]).sort()).toEqual(["id", "title"])
    expect(page.items[0].createdAt).toBeUndefined()

    const full = success(await run(env, ["--json", "playlist", "list", "fav"]))
    expect(full.items[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)

    const compact = await run(env, ["--json", "--compact", "playlist", "list", "fav", "--limit", "1"])
    expect(compact.code).toBe(0)
    expect(compact.stdout.trim().includes("\n")).toBe(false)
    expect(JSON.parse(compact.stdout).ok).toBe(true)

    const jsonl = await run(env, ["--format", "jsonl", "playlist", "list", "fav", "--limit", "2"])
    expect(jsonl.code).toBe(0)
    const lines = jsonl.stdout.trim().split("\n").map((line) => JSON.parse(line))
    expect(lines.filter((line) => line.type === "item")).toHaveLength(2)
    const summary = lines.find((line) => line.type === "summary")
    expect(summary.ok).toBe(true)
    expect(summary.total).toBe(3)
  }, 30000)

  test("destructive commands require confirmation unless --yes, --force, or --dry-run", async () => {
    const env = createEnv()
    success(await run(env, ["--json", "playlist", "create", "fav"]))

    const preview = success(await run(env, ["--json", "playlist", "delete", "fav", "--dry-run"]))
    expect(preview.dryRun).toBe(true)

    const blocked = await run(env, ["--json", "playlist", "delete", "fav"])
    expect(blocked.code).toBe(4)
    expect(failure(blocked).code).toBe("VALIDATION_ERROR")
    expect(success(await run(env, ["--json", "playlist", "info", "fav"])).name).toBe("fav")

    const noInput = await run(env, ["--json", "playlist", "delete", "fav", "--no-input"])
    expect(noInput.code).toBe(4)

    const forced = success(await run(env, ["--json", "playlist", "delete", "fav", "--force"]))
    expect(forced.deleted.name).toBe("fav")

    const missing = await run(env, ["--json", "playlist", "info", "fav"])
    expect(missing.code).toBe(3)
    expect(failure(missing).code).toBe("NOT_FOUND")
  }, 30000)

  test("queue supports stable IDs, revision checks, and dry-run previews", async () => {
    const env = createEnv()
    success(await run(env, ["--json", "queue", "add", "--url", "https://youtu.be/aaa", "--title", "A", "--channel", "C"]))
    success(await run(env, ["--json", "queue", "add", "--url", "https://youtu.be/bbb", "--title", "B", "--channel", "C"]))

    const addedPreview = success(
      await run(env, ["--json", "queue", "add", "--url", "https://youtu.be/ccc", "--title", "C", "--channel", "C", "--dry-run"]),
    )
    expect(addedPreview.dryRun).toBe(true)

    const before = success(await run(env, ["--json", "queue", "list"]))
    expect(before.total).toBe(2)
    expect(before.items.map((i: { id: number }) => i.id)).toEqual([1, 2])

    const page = success(await run(env, ["--json", "queue", "list", "--limit", "1", "--offset", "1"]))
    expect(page.items.map((i: { id: number }) => i.id)).toEqual([2])
    expect(page.nextCursor).toBeNull()

    const moved = success(await run(env, ["--json", "queue", "move", "--id", "1", "--to", "2"]))
    expect(moved.from).toBe(1)
    expect(moved.to).toBe(2)
    expect(success(await run(env, ["--json", "queue", "list"])).items.map((i: { id: number }) => i.id)).toEqual([2, 1])

    const removeBlocked = await run(env, ["--json", "queue", "remove", "--id", "2"])
    expect(removeBlocked.code).toBe(4)
    expect(success(await run(env, ["--json", "queue", "list"])).total).toBe(2)

    success(await run(env, ["--json", "queue", "remove", "--id", "2", "--yes"]))
    expect(success(await run(env, ["--json", "queue", "list"])).items.map((i: { id: number }) => i.id)).toEqual([1])

    const conflict = await run(env, ["--json", "queue", "clear", "--if-revision", "stale", "--yes"])
    expect(conflict.code).toBe(7)
    expect(failure(conflict).code).toBe("CONFLICT")

    const clearBlocked = await run(env, ["--json", "queue", "clear"])
    expect(clearBlocked.code).toBe(4)
    expect(success(await run(env, ["--json", "queue", "list"])).total).toBe(1)

    const cleared = success(await run(env, ["--json", "queue", "clear", "--yes"]))
    expect(cleared.cleared).toBe(1)
    expect(success(await run(env, ["--json", "queue", "list"])).total).toBe(0)

    const invalidId = await run(env, ["--json", "queue", "add", "--video-id", "short"])
    expect(invalidId.code).toBe(4)
    expect(failure(invalidId).code).toBe("VALIDATION_ERROR")
  }, 30000)

  test("validation errors are explicit and non-zero", async () => {
    const env = createEnv()
    const badDays = await run(env, ["--json", "history", "clear", "--older-than", "-1"])
    expect(badDays.code).toBe(4)
    expect(failure(badDays).code).toBe("VALIDATION_ERROR")

    const unsupportedScore = await run(env, ["--json", "rate", "11", "--url", "https://youtu.be/aaa"])
    expect(unsupportedScore.code).toBe(4)
    expect(failure(unsupportedScore).code).toBe("VALIDATION_ERROR")

    const badFile = join(env.dir, "bad.json")
    writeFileSync(badFile, "{not-json")
    const badImport = await run(env, ["--json", "history", "import", badFile])
    expect(badImport.code).toBe(4)
    expect(failure(badImport).code).toBe("INVALID_FILE")
  }, 30000)

  test("ratings and history flows work with dry-run and structured output", async () => {
    const env = createEnv()
    const ratePreview = success(await run(env, ["--json", "rate", "8", "--url", "https://youtu.be/aaa", "--dry-run"]))
    expect(ratePreview.dryRun).toBe(true)
    expect(success(await run(env, ["--json", "rate", "list"])).total).toBe(0)

    const rated = success(await run(env, ["--json", "rate", "8", "--url", "https://youtu.be/aaa"]))
    expect(rated.score).toBe(8)
    expect(rated.rating).toBe("8/10")
    expect(success(await run(env, ["--json", "rate", "get", "--url", "https://youtu.be/aaa"])).rating).toBe(8)
    expect(success(await run(env, ["--json", "rate", "list"])).total).toBe(1)

    const rateRemoveBlocked = await run(env, ["--json", "rate", "remove", "--url", "https://youtu.be/aaa"])
    expect(rateRemoveBlocked.code).toBe(4)
    success(await run(env, ["--json", "rate", "remove", "--url", "https://youtu.be/aaa", "--yes"]))
    const rateMissing = await run(env, ["--json", "rate", "get", "--url", "https://youtu.be/aaa"])
    expect(rateMissing.code).toBe(3)

    const historyFile = join(env.dir, "history.json")
    writeFileSync(
      historyFile,
      JSON.stringify([{ url: "https://youtu.be/aaa", title: "A", channel: "C", duration: 100 }]),
    )
    const importPreview = success(await run(env, ["--json", "history", "import", historyFile, "--dry-run"]))
    expect(importPreview.wouldImport).toBe(1)
    expect(success(await run(env, ["--json", "history", "list"])).total).toBe(0)

    const importBlocked = await run(env, ["--json", "history", "import", historyFile])
    expect(importBlocked.code).toBe(4)
    const imported = success(await run(env, ["--json", "history", "import", historyFile, "--yes"]))
    expect(imported.imported).toBe(1)
    expect(success(await run(env, ["--json", "history", "list"])).total).toBe(1)

    const historyPlay = success(await run(env, ["--json", "history", "play", "1", "--dry-run"]))
    expect(historyPlay.dryRun).toBe(true)
    expect(success(await run(env, ["--json", "queue", "list"])).total).toBe(0)

    const downloadPreview = success(await run(env, ["--json", "download", "history", "--dry-run"]))
    expect(downloadPreview.urls).toEqual(["https://youtu.be/aaa"])

    const downloadCurrent = await run(env, ["--json", "download", "current"])
    expect(downloadCurrent.code).toBe(3)
  }, 30000)

  test("session caches are isolated and explicit playlist selection works without cache", async () => {
    const env = createEnv()
    success(await run(env, ["--json", "playlist", "create", "fav"]))
    success(await run(env, ["--json", "playlist", "add", "fav", "https://youtu.be/aaa", "A"]))

    const noCache = await run(env, ["--json", "playlist", "pick", "1", "--session", "s1", "--dry-run"])
    expect(noCache.code).toBe(4)
    expect(JSON.parse(noCache.stderr).meta.session).toBe("s1")

    success(await run(env, ["--json", "playlist", "browse", "fav", "--session", "s1"]))
    const fromCache = success(await run(env, ["--json", "playlist", "pick", "1", "--session", "s1", "--dry-run"]))
    expect(fromCache.playing.url).toBe("https://youtu.be/aaa")
    expect(fromCache.playing.id).toBe(1)

    const otherSession = await run(env, ["--json", "playlist", "pick", "1", "--session", "s2", "--dry-run"])
    expect(otherSession.code).toBe(4)

    const explicit = success(
      await run(env, ["--json", "playlist", "pick", "1", "--playlist", "fav", "--dry-run"]),
    )
    expect(explicit.playlist).toBe("fav")
  }, 30000)

  test("export/import round-trip requires confirmation before replacing data", async () => {
    const env = createEnv()
    success(await run(env, ["--json", "playlist", "create", "fav"]))
    success(await run(env, ["--json", "playlist", "add", "fav", "https://youtu.be/aaa", "A"]))

    const exportFile = join(env.dir, "backup.json")
    const exported = success(await run(env, ["--json", "export", exportFile]))
    expect(exported.file).toBe(exportFile)

    success(await run(env, ["--json", "playlist", "delete", "fav", "--yes"]))
    const importPreview = success(
      await run(env, ["--json", "import", exportFile, "--include", "playlists", "--dry-run"]),
    )
    expect(importPreview.wouldImport).toBeGreaterThanOrEqual(1)

    const blocked = await run(env, ["--json", "import", exportFile, "--include", "playlists"])
    expect(blocked.code).toBe(4)
    expect((await run(env, ["--json", "playlist", "info", "fav"])).code).toBe(3)

    success(await run(env, ["--json", "import", exportFile, "--include", "playlists", "--yes"]))
    expect(success(await run(env, ["--json", "playlist", "list", "fav"])).total).toBe(1)
  }, 30000)

  test("read-only playback commands do not spawn mpv, and disabled autostart fails clearly", async () => {
    const env = createEnv()
    const status = success(await run(env, ["--json", "status"]))
    expect(status.mpvConnected).toBe(false)
    expect(existsSync(env.socket)).toBe(false)

    const current = await run(env, ["--json", "current"])
    expect(current.code).toBe(3)
    expect(failure(current).code).toBe("NOT_FOUND")
    expect(existsSync(env.socket)).toBe(false)

    const preview = success(await run(env, ["--json", "play", "--url", "https://youtu.be/aaa", "--dry-run"]))
    expect(preview.dryRun).toBe(true)
    expect(existsSync(env.socket)).toBe(false)

    const stop = await run(env, ["--json", "stop", "--no-autostart"], { YTCLI_MPV_AUTOSTART: "1" })
    expect(stop.code).toBe(5)
    expect(failure(stop).code).toBe("DEPENDENCY_ERROR")
    expect(existsSync(env.socket)).toBe(false)
  }, 30000)

  test("config get/set/list and dry-run work", async () => {
    const env = createEnv()
    const preview = success(await run(env, ["--json", "config", "set", "playback.repeat", "all", "--dry-run"]))
    expect(preview.dryRun).toBe(true)
    const missingBefore = await run(env, ["--json", "config", "get", "playback.repeat"])
    expect(missingBefore.code).toBe(3)

    success(await run(env, ["--json", "config", "set", "playback.repeat", "all"]))
    expect(success(await run(env, ["--json", "config", "get", "playback.repeat"])).value).toBe("all")
    expect(success(await run(env, ["--json", "config", "list"])).total).toBe(1)
  }, 30000)
})
