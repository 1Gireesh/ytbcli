import type { CommandModule } from "yargs"
import { existsSync, unlinkSync, openSync, closeSync, statSync } from "fs"
import { spawn } from "child_process"
import { MpvClient, commands as mpv } from "../mpv"
import { current, list, setCurrent } from "../db/queue"
import { addToHistory } from "../db/history"
import { getRepeatMode, isShuffleEnabled } from "../db/playback"
import { attachTrackerScript, ensureTrackerScript } from "../tracker/lua"
import {
  CliError,
  EXIT_CODES,
  checkRevision,
  dependencyError,
  emitSuccess,
  isDryRun,
  isRuntimeDryRun,
  isMpvAutostartDisabled,
  notFound,
  stateRevision,
  validationError,
} from "../cli/runtime"

const SOCKET_PATH = process.env.MPV_SOCKET || "/tmp/mpvsocket"

async function connectIfAvailable(): Promise<boolean> {
  if (!existsSync(SOCKET_PATH)) return false
  try {
    const client = new MpvClient()
    await client.connect()
    client.disconnect()
    return true
  } catch {
    return false
  }
}

function cleanupStaleLock(lockPath: string): void {
  try {
    const stats = statSync(lockPath)
    if (Date.now() - stats.mtimeMs > 10000) {
      unlinkSync(lockPath)
    }
  } catch {}
}

async function acquireLock(lockPath: string, timeoutMs = 4000): Promise<() => void> {
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      const fd = openSync(lockPath, "wx")
      closeSync(fd)
      return () => {
        try { unlinkSync(lockPath) } catch {}
      }
    } catch (err) {
      cleanupStaleLock(lockPath)
      if (Date.now() >= deadline) {
        throw new CliError(
          "BUSY",
          "Another ytcli process is starting mpv",
          EXIT_CODES.BUSY,
          { hint: "Wait a moment and retry, or check for a stale .lock file next to the mpv socket." },
        )
      }
      await new Promise((r) => setTimeout(r, 100))
    }
  }
}

async function ensureMpv(): Promise<void> {
  if (await connectIfAvailable()) return

  if (isMpvAutostartDisabled()) {
    throw dependencyError(
      "mpv is not running and automatic startup is disabled",
      "Start mpv manually or omit --no-autostart / YTCLI_MPV_AUTOSTART=0.",
    )
  }

  if (existsSync(SOCKET_PATH)) {
    throw dependencyError(
      `mpv socket exists but is not accepting connections: ${SOCKET_PATH}`,
      "Start a fresh mpv instance or remove the stale socket file manually.",
    )
  }

  const lockPath = `${SOCKET_PATH}.lock`
  const release = await acquireLock(lockPath)
  try {
    if (await connectIfAvailable()) return

    const trackerScript = ensureTrackerScript()
    const mpvArgs = ["--idle", "--vid=no", `--input-ipc-server=${SOCKET_PATH}`]
    if (trackerScript) mpvArgs.push(`--script=${trackerScript}`)
    const child = spawn(
      "mpv",
      mpvArgs,
      { detached: true, stdio: "ignore" },
    )
    child.on("error", () => {})
    child.unref()

    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100))
      if (await connectIfAvailable()) return
    }

    try { child.kill("SIGTERM") } catch {}
    throw dependencyError(
      "Failed to start mpv",
      "Ensure mpv is installed and available on PATH, or start it manually.",
    )
  } finally {
    release()
  }
}

export async function withClient<T>(fn: (client: MpvClient) => Promise<T>): Promise<T> {
  await ensureMpv()
  const client = new MpvClient()
  try {
    await client.connect()
    if (!isRuntimeDryRun()) await attachTrackerScript(client)
    return await fn(client)
  } finally {
    client.disconnect()
  }
}

export async function withRunningClient<T>(fn: (client: MpvClient) => Promise<T>): Promise<T> {
  const client = new MpvClient()
  try {
    await client.connect()
    if (!isRuntimeDryRun()) await attachTrackerScript(client)
    return await fn(client)
  } finally {
    client.disconnect()
  }
}

export function playbackStateSummary(items = list(), mpvConnected = false, queueSynced = false) {
  return {
    mpvConnected,
    queueSynced,
    queueRevision: stateRevision(items),
  }
}

export async function syncQueueToMpv(client: MpvClient, targetUrlOrIndex?: string | number, video?: boolean): Promise<void> {
  const items = list()
  if (items.length === 0) return

  let targetIndex = 0
  if (typeof targetUrlOrIndex === "number") {
    targetIndex = Math.max(0, Math.min(targetUrlOrIndex, items.length - 1))
  } else if (typeof targetUrlOrIndex === "string") {
    const idx = items.findIndex(i => i.url === targetUrlOrIndex)
    if (idx >= 0) targetIndex = idx
  } else {
    const cur = current()
    if (cur) {
      const idx = items.findIndex(i => i.id === cur.id)
      if (idx >= 0) targetIndex = idx
    }
  }

  const playlist = await mpv.getPlaylist(client) as Array<{ filename: string; current?: boolean }> | undefined
  const matches = playlist && playlist.length === items.length && items.every((item, i) => playlist[i]?.filename === item.url)
  let rebuilt = false

  if (!matches) {
    const first = items[0]
    if (!first) return
    await mpv.play(client, first.url)
    for (let i = 1; i < items.length; i++) {
      const item = items[i]
      if (item) await mpv.append(client, item.url)
    }
    rebuilt = true
  }

  if (rebuilt) {
    if (targetIndex >= 0 && targetIndex < items.length) {
      await mpv.playlistPlayIndex(client, targetIndex)
    }
  } else {
    const currentIndex = playlist?.findIndex(item => item.current) ?? -1
    if (currentIndex !== targetIndex) {
      await mpv.playlistPlayIndex(client, targetIndex)
    }
  }

  const target = items[targetIndex]
  if (!target) return
  setCurrent(target.id)

  if (video !== undefined) {
    await mpv.setVideoEnabled(client, video)
  }
  await mpv.setRepeatMode(client, getRepeatMode())
  await mpv.unpause(client)
}

function pickRandomIndex(size: number, exclude: number): number {
  if (size <= 1) return 0
  const random = Math.floor(Math.random() * (size - 1))
  return random >= exclude ? random + 1 : random
}

function getCurrentIndex(items: Array<{ id: number }>): number {
  const currentItem = current()
  if (!currentItem) return -1
  return items.findIndex(item => item.id === currentItem.id)
}

function resolveNextIndex(currentIndex: number, size: number): number | null {
  if (size === 0) return null

  const repeatMode = getRepeatMode()
  const shuffleEnabled = isShuffleEnabled()

  if (repeatMode === "one") {
    return currentIndex >= 0 ? currentIndex : 0
  }
  if (shuffleEnabled) {
    return pickRandomIndex(size, currentIndex < 0 ? 0 : currentIndex)
  }
  if (currentIndex < 0) {
    return 0
  }
  if (currentIndex < size - 1) {
    return currentIndex + 1
  }
  if (repeatMode === "all") {
    return 0
  }
  return null
}

function resolvePrevIndex(currentIndex: number, size: number): number | null {
  if (size === 0) return null

  const repeatMode = getRepeatMode()
  const shuffleEnabled = isShuffleEnabled()

  if (repeatMode === "one") {
    return currentIndex >= 0 ? currentIndex : 0
  }
  if (shuffleEnabled) {
    return pickRandomIndex(size, currentIndex < 0 ? 0 : currentIndex)
  }
  if (currentIndex <= 0) {
    if (repeatMode === "all") {
      return size - 1
    }
    return null
  }
  return currentIndex - 1
}

export const statusCmd: CommandModule = {
  command: "status",
  describe: "Show playback status",
  handler: async (argv) => {
    const items = list()
    try {
      const result = await withRunningClient(async (client) => {
        const [title, paused, volume, position, duration, path, playlist] = await Promise.allSettled([
          client.getProperty<string>("media-title"),
          client.getProperty<boolean>("pause"),
          client.getProperty<number>("volume"),
          client.getProperty<number>("time-pos"),
          client.getProperty<number>("duration"),
          client.getProperty<string>("path"),
          client.getProperty<Array<{ filename: string }>>("playlist"),
        ])

        const currentPath = path.status === "fulfilled" ? path.value : null
        let currentItem = null

        if (currentPath) {
          const matched = items.find(
            (i) => i.url === currentPath || (currentPath.includes(i.url.replace("https://www.youtube.com/watch?v=", ""))),
          )
          if (matched) {
            if (!isDryRun(argv)) setCurrent(matched.id)
            currentItem = matched
          } else {
            if (!isDryRun(argv)) setCurrent(null)
          }
        } else {
          if (!isDryRun(argv)) setCurrent(null)
        }

        const mpvPlaylist = playlist.status === "fulfilled" ? playlist.value : undefined
        const queueSynced = Boolean(
          mpvPlaylist &&
          mpvPlaylist.length === items.length &&
          items.every((item, i) => mpvPlaylist[i]?.filename === item.url),
        )

        return {
          queue: currentItem,
          title: title.status === "fulfilled" ? title.value : null,
          paused: paused.status === "fulfilled" ? paused.value : null,
          volume: volume.status === "fulfilled" ? volume.value : null,
          position: position.status === "fulfilled" ? position.value : null,
          duration: duration.status === "fulfilled" ? duration.value : null,
          ...playbackStateSummary(items, true, queueSynced),
        }
      })
      emitSuccess(argv, result)
    } catch {
      emitSuccess(argv, {
        queue: current(),
        title: null,
        paused: null,
        volume: null,
        position: null,
        duration: null,
        ...playbackStateSummary(items, false, false),
      })
    }
  },
}

export const currentCmd: CommandModule = {
  command: "current",
  describe: "Show currently playing video",
  handler: async (argv) => {
    let result: Record<string, unknown> | undefined
    try {
      result = await withRunningClient(async (client) => {
        const [path, title] = await Promise.allSettled([
          client.getProperty<string>("path"),
          client.getProperty<string>("media-title"),
        ])
        const currentPath = path.status === "fulfilled" ? path.value : null
        const mediaTitle = title.status === "fulfilled" ? title.value : null
        const items = list()

        if (!currentPath) {
          if (!isDryRun(argv)) setCurrent(null)
          return { queue: null, title: null, url: null, message: "Nothing playing", ...playbackStateSummary(items, true, false) }
        }

        const matched = items.find(
          (i) => i.url === currentPath || (currentPath.includes(i.url.replace("https://www.youtube.com/watch?v=", ""))),
        )
        if (matched) {
          if (!isDryRun(argv)) setCurrent(matched.id)
          return { queue: matched, title: mediaTitle, url: currentPath, ...playbackStateSummary(items, true, true) }
        }
        if (!isDryRun(argv)) setCurrent(null)
        return { queue: null, title: mediaTitle, url: currentPath, ...playbackStateSummary(items, true, false) }
      })
    } catch {
      const cur = current()
      if (!cur) {
        throw notFound("Nothing is currently playing", "Run `ytcli status` or `ytcli play <url>`.")
      }
      result = { queue: cur, ...playbackStateSummary(list(), false, false) }
    }
    if (!result?.queue && !result?.url) {
      throw notFound("Nothing is currently playing", "Run `ytcli status` or `ytcli play <url>`.")
    }
    emitSuccess(argv, result, undefined, { queueRevision: stateRevision(list()) })
  },
}

export const nextCmd: CommandModule = {
  command: "next",
  describe: "Play next video",
  builder: (yargs) =>
    yargs.option("video", {
      description: "Play with video (default: audio only)",
      type: "boolean",
      default: false,
      alias: "v",
    }),
  handler: async (argv) => {
    const items = list()
    if (items.length === 0) throw notFound("No next item", "Add items with `ytcli queue add <url>` first.")
    checkRevision(argv, stateRevision(items))

    if (isDryRun(argv)) {
      const curIdx = getCurrentIndex(items)
      const targetIdx = resolveNextIndex(curIdx, items.length)
      const target = targetIdx === null ? null : items[targetIdx]
      if (!target) throw notFound("No next item")
      emitSuccess(argv, { dryRun: true, action: "next", target, queueRevision: stateRevision(items) })
      return
    }

    const result = await withClient(async (client) => {
      const playlist = await mpv.getPlaylist(client) as Array<{ filename: string; current?: boolean }> | undefined
      const matches = playlist && playlist.length === items.length && items.every((item, i) => playlist[i]?.filename === item.url)

      if (matches) {
        await mpv.playlistNext(client)
      } else {
        const currentPath = await client.getProperty<string>("path").catch(() => null as unknown as string)
        let curIdx = -1
        if (currentPath) {
          curIdx = items.findIndex((i) => i.url === currentPath || currentPath.includes(i.url.replace("https://www.youtube.com/watch?v=", "")))
        }
        const targetIdx = resolveNextIndex(curIdx, items.length)
        if (targetIdx === null) throw notFound("No next item")
        await syncQueueToMpv(client, targetIdx, !!argv.video)
      }

      await mpv.setVideoEnabled(client, !!argv.video)
      await mpv.setRepeatMode(client, getRepeatMode())
      await mpv.unpause(client)

      const newPath = await client.getProperty<string>("path").catch(() => null as unknown as string)
      const newTitle = await client.getProperty<string>("media-title").catch(() => null as unknown as string)
      const matched = items.find((i) => newPath && (i.url === newPath || newPath.includes(i.url.replace("https://www.youtube.com/watch?v=", ""))))

      if (matched) {
        setCurrent(matched.id)
        addToHistory(matched.url, matched.title || undefined, matched.channel || undefined, matched.duration || undefined)
        return matched
      }
      if (newPath) {
        setCurrent(null)
        return { title: newTitle, url: newPath }
      }
      throw notFound("No next item")
    })
    emitSuccess(argv, result, undefined, { queueRevision: stateRevision(list()) })
  },
}

export const prevCmd: CommandModule = {
  command: "prev",
  describe: "Play previous video",
  builder: (yargs) =>
    yargs.option("video", {
      description: "Play with video (default: audio only)",
      type: "boolean",
      default: false,
      alias: "v",
    }),
  handler: async (argv) => {
    const items = list()
    if (items.length === 0) throw notFound("No previous item", "Add items with `ytcli queue add <url>` first.")
    checkRevision(argv, stateRevision(items))

    if (isDryRun(argv)) {
      const curIdx = getCurrentIndex(items)
      const targetIdx = resolvePrevIndex(curIdx, items.length)
      const target = targetIdx === null ? null : items[targetIdx]
      if (!target) throw notFound("No previous item")
      emitSuccess(argv, { dryRun: true, action: "prev", target, queueRevision: stateRevision(items) })
      return
    }

    const result = await withClient(async (client) => {
      const playlist = await mpv.getPlaylist(client) as Array<{ filename: string; current?: boolean }> | undefined
      const matches = playlist && playlist.length === items.length && items.every((item, i) => playlist[i]?.filename === item.url)

      if (matches) {
        await mpv.playlistPrev(client)
      } else {
        const currentPath = await client.getProperty<string>("path").catch(() => null as unknown as string)
        let curIdx = -1
        if (currentPath) {
          curIdx = items.findIndex((i) => i.url === currentPath || currentPath.includes(i.url.replace("https://www.youtube.com/watch?v=", "")))
        }
        const targetIdx = resolvePrevIndex(curIdx, items.length)
        if (targetIdx === null) throw notFound("No previous item")
        await syncQueueToMpv(client, targetIdx, !!argv.video)
      }

      await mpv.setVideoEnabled(client, !!argv.video)
      await mpv.setRepeatMode(client, getRepeatMode())
      await mpv.unpause(client)

      const newPath = await client.getProperty<string>("path").catch(() => null as unknown as string)
      const newTitle = await client.getProperty<string>("media-title").catch(() => null as unknown as string)
      const matched = items.find((i) => newPath && (i.url === newPath || newPath.includes(i.url.replace("https://www.youtube.com/watch?v=", ""))))

      if (matched) {
        setCurrent(matched.id)
        addToHistory(matched.url, matched.title || undefined, matched.channel || undefined, matched.duration || undefined)
        return matched
      }
      if (newPath) {
        setCurrent(null)
        return { title: newTitle, url: newPath }
      }
      throw notFound("No previous item")
    })
    emitSuccess(argv, result, undefined, { queueRevision: stateRevision(list()) })
  },
}

export const pauseCmd: CommandModule = {
  command: "pause",
  describe: "Pause/unpause playback",
  handler: async (argv) => {
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "pause" })
      return
    }
    const paused = await withClient(async (client) => {
      await mpv.togglePause(client)
      return client.getProperty<boolean>("pause").catch(() => null as unknown as boolean)
    })
    emitSuccess(argv, { action: "pause", paused }, "Toggled pause")
  },
}

export const stopCmd: CommandModule = {
  command: "stop",
  describe: "Stop playback",
  handler: async (argv) => {
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "stop" })
      return
    }
    await withClient((client) => mpv.stop(client))
    emitSuccess(argv, { action: "stop" }, "Stopped")
  },
}
