import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../../..")
const ENTRY = join(ROOT, "src/index.ts")

interface TestEnv {
  dir: string
  db: string
  socket: string
}

const mpvProcesses: Array<ReturnType<typeof Bun.spawn>> = []

afterEach(() => {
  while (mpvProcesses.length > 0) {
    const proc = mpvProcesses.pop()
    try { proc?.kill() } catch {}
  }
})

function createEnv(): TestEnv {
  const dir = mkdtempSync(join(tmpdir(), "ytcli-tracker-test-"))
  return { dir, db: join(dir, "ytcli.db"), socket: join(dir, "mpv.sock") }
}

function writeToneWav(path: string, durationSeconds: number, sampleRate = 8000, frequency = 440): void {
  const samples = Math.floor(sampleRate * durationSeconds)
  const dataSize = samples * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write("RIFF", 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write("WAVE", 8)
  buffer.write("fmt ", 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write("data", 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples; i++) {
    const value = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.1 * 32767
    buffer.writeInt16LE(Math.round(value), 44 + i * 2)
  }
  writeFileSync(path, buffer)
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

async function startMpv(env: TestEnv): Promise<void> {
  const proc = Bun.spawn(
    ["mpv", "--no-config", "--ao=null", "--vo=null", "--no-video", "--idle", "--really-quiet", `--input-ipc-server=${env.socket}`],
    {
      cwd: env.dir,
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env, HOME: env.dir, TMPDIR: env.dir },
    },
  )
  mpvProcesses.push(proc)
  for (let i = 0; i < 60; i++) {
    if (existsSync(env.socket)) {
      await delay(120)
      return
    }
    await delay(50)
  }
  throw new Error("mpv socket did not appear")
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

function success(result: { stdout: string }): any {
  const parsed = JSON.parse(result.stdout)
  expect(parsed.ok).toBe(true)
  return parsed.data
}

function failure(result: { stderr: string }): any {
  const parsed = JSON.parse(result.stderr)
  expect(parsed.ok).toBe(false)
  return parsed.error
}

describe("lightweight playback tracker", () => {
  test("tracks watch time, pause/resume events, and media metadata", async () => {
    const env = createEnv()
    const audioPath = join(env.dir, "tone.wav")
    writeToneWav(audioPath, 6)
    await startMpv(env)

    const added = success(
      await run(env, ["--json", "queue", "add", "--url", audioPath, "--title", "Tone Test", "--channel", "Test Channel"]),
    )
    expect(added.item.id).toBe(1)

    success(await run(env, ["--json", "queue", "play", "1"]))
    await delay(1200)
    success(await run(env, ["--json", "pause"]))
    await delay(700)
    success(await run(env, ["--json", "pause"]))
    await delay(700)
    success(await run(env, ["--json", "stop"]))
    await delay(200)

    const stats = success(await run(env, ["--json", "tracker", "stats"]))
    expect(stats.uniqueMedia).toBe(1)
    expect(stats.totalPlays).toBe(1)
    expect(stats.totalRepeats).toBe(0)
    expect(stats.totalWatchedSeconds).toBeGreaterThanOrEqual(1)
    expect(stats.totalWatchedSeconds).toBeLessThan(6)
    expect(stats.eventsCount).toBeGreaterThanOrEqual(4)
    expect(stats.today.watchedSeconds).toBe(stats.totalWatchedSeconds)
    expect(stats.today.plays).toBe(1)

    const list = success(await run(env, ["--json", "tracker", "list", "--fields", "id,title,channel,playCount,repeatCount,watchedSeconds"]))
    expect(list.total).toBe(1)
    expect(list.items[0]).toMatchObject({
      id: 1,
      title: "Tone Test",
      channel: "Test Channel",
      playCount: 1,
      repeatCount: 0,
    })
    expect(list.items[0].watchedSeconds).toBe(stats.totalWatchedSeconds)
    expect(Object.keys(list.items[0]).sort()).toEqual(["channel", "id", "playCount", "repeatCount", "title", "watchedSeconds"])

    const show = success(await run(env, ["--json", "tracker", "show", "1", "--events", "3"]))
    expect(show.media.url).toBe(audioPath)
    expect(show.events).toHaveLength(3)
    expect(show.eventsTotal).toBe(stats.eventsCount)

    const showByUrl = success(await run(env, ["--json", "tracker", "show", "--url", audioPath]))
    expect(showByUrl.media.id).toBe(1)

    const pauseEvents = success(await run(env, ["--json", "tracker", "events", "--type", "pause"]))
    expect(pauseEvents.total).toBe(1)
    expect(pauseEvents.items[0].event).toBe("pause")
    expect(pauseEvents.items[0].deltaSeconds).toBeGreaterThanOrEqual(1)

    const resumeEvents = success(await run(env, ["--json", "tracker", "events", "--type", "resume"]))
    expect(resumeEvents.total).toBe(1)

    const top = success(await run(env, ["--json", "tracker", "top", "5", "--by", "watched"]))
    expect(top.total).toBe(1)
    expect(top.items[0].url).toBe(audioPath)

    const daily = success(await run(env, ["--json", "tracker", "daily", "7"]))
    expect(daily.total).toBe(1)
    expect(daily.items[0].day).toBe(stats.today.day)
    expect(daily.items[0].watchedSeconds).toBe(stats.totalWatchedSeconds)

    const status = success(await run(env, ["--json", "tracker", "status"]))
    expect(status.enabled).toBe(true)
    expect(status.scriptReady).toBe(true)
    expect(status.trackedMedia).toBe(1)
    expect(status.logPath).toContain(env.dir)
  }, 30000)

  test("counts repeat-one loops as plays and repeats with watch time", async () => {
    const env = createEnv()
    const audioPath = join(env.dir, "loop.wav")
    writeToneWav(audioPath, 1.0, 8000, 660)
    await startMpv(env)

    success(await run(env, ["--json", "queue", "add", "--url", audioPath, "--title", "Loop Test"]))
    const repeat = success(await run(env, ["--json", "queue", "repeat", "one"]))
    expect(repeat.mode).toBe("one")
    success(await run(env, ["--json", "queue", "play", "1"]))
    await delay(3500)
    success(await run(env, ["--json", "stop"]))
    await delay(200)

    const stats = success(await run(env, ["--json", "tracker", "stats"]))
    expect(stats.totalPlays).toBeGreaterThanOrEqual(3)
    expect(stats.totalRepeats).toBeGreaterThanOrEqual(2)
    expect(stats.totalRepeats).toBe(stats.totalPlays - 1)
    expect(stats.totalWatchedSeconds).toBeGreaterThanOrEqual(2)

    const list = success(await run(env, ["--json", "tracker", "list", "--sort", "repeats"]))
    expect(list.items[0].repeatCount).toBe(stats.totalRepeats)
    expect(list.items[0].playCount).toBe(stats.totalPlays)

    const repeats = success(await run(env, ["--json", "tracker", "events", "--type", "repeat"]))
    expect(repeats.total).toBeGreaterThanOrEqual(2)
    expect(repeats.items[0].deltaSeconds).toBeGreaterThanOrEqual(1)
  }, 30000)

  test("dry-run skips tracker ingestion and leaves pending events untouched", async () => {
    const env = createEnv()
    const audioPath = join(env.dir, "dry.wav")
    writeToneWav(audioPath, 3, 8000, 520)
    await startMpv(env)

    success(await run(env, ["--json", "queue", "add", "--url", audioPath, "--title", "Dry Run Test"]))
    success(await run(env, ["--json", "queue", "play", "1"]))
    await delay(900)
    success(await run(env, ["--json", "stop"]))
    await delay(250)

    const pendingBefore = success(await run(env, ["--json", "--dry-run", "tracker", "status"]))
    expect(pendingBefore.pendingLogBytes).toBeGreaterThan(0)

    const dryStats = success(await run(env, ["--json", "--dry-run", "tracker", "stats"]))
    expect(dryStats.totalWatchedSeconds).toBe(0)

    const pendingAfterDry = success(await run(env, ["--json", "--dry-run", "tracker", "status"]))
    expect(pendingAfterDry.pendingLogBytes).toBe(pendingBefore.pendingLogBytes)

    const stats = success(await run(env, ["--json", "tracker", "stats"]))
    expect(stats.totalPlays).toBe(1)
    expect(stats.totalWatchedSeconds).toBeGreaterThanOrEqual(1)

    const pendingAfterIngest = success(await run(env, ["--json", "--dry-run", "tracker", "status"]))
    expect(pendingAfterIngest.pendingLogBytes).toBe(0)
  }, 30000)

  test("tracker commands follow destructive and validation contracts", async () => {
    const env = createEnv()
    const capabilities = success(await run(env, ["--json", "capabilities"]))
    expect(capabilities.features.tracker).toBe(true)
    expect(capabilities.paths.trackerScript).toContain(env.dir)
    expect(capabilities.paths.trackerLog).toContain(env.dir)

    const schema = success(await run(env, ["--json", "schema"]))
    expect(schema.commands.some((c: { name: string }) => c.name === "tracker stats")).toBe(true)
    expect(schema.commands.some((c: { name: string }) => c.name === "tracker events")).toBe(true)
    expect(schema.commands.find((c: { name: string }) => c.name === "tracker clear").destructive).toBe(true)

    const missing = await run(env, ["--json", "tracker", "show", "999"])
    expect(missing.code).toBe(3)
    expect(failure(missing).code).toBe("NOT_FOUND")

    const badDaily = await run(env, ["--json", "tracker", "daily", "0"])
    expect(badDaily.code).toBe(4)
    expect(failure(badDaily).code).toBe("VALIDATION_ERROR")

    const invalidVideo = await run(env, ["--json", "tracker", "show", "--video-id", "short"])
    expect(invalidVideo.code).toBe(4)

    const preview = success(await run(env, ["--json", "tracker", "clear", "--dry-run"]))
    expect(preview.dryRun).toBe(true)
    expect(preview.wouldClear.media).toBe(0)

    const blocked = await run(env, ["--json", "tracker", "clear"])
    expect(blocked.code).toBe(4)
    expect(failure(blocked).code).toBe("VALIDATION_ERROR")

    const cleared = success(await run(env, ["--json", "tracker", "clear", "--yes"]))
    expect(cleared.cleared.media).toBe(0)

    success(await run(env, ["--json", "config", "set", "tracker.enabled", "false"]))
    const disabled = success(await run(env, ["--json", "tracker", "status"]))
    expect(disabled.enabled).toBe(false)
  }, 30000)
})
