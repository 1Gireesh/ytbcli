import type { CommandModule } from "yargs"
import { add, remove, removeById, move, moveById, findById, clear, list, current, next, prev, peek, getPosition, setPosition, setCurrent } from "../../db/queue"
import { getRepeatMode, isShuffleEnabled, setRepeatMode, setShuffleEnabled, type RepeatMode } from "../../db/playback"
import { addToHistory } from "../../db/history"
import { withClient, withRunningClient, syncQueueToMpv } from "../playback"
import { commands as mpv } from "../../mpv"
import { loadSearchCache, computeDurationSecs, isVideoID } from "../play"
import { pickSelectedItems } from "../selection"
import { getVideoInfo } from "../../ytdlp"
import {
  checkRevision,
  emitList,
  emitSuccess,
  isDryRun,
  notFound,
  requireConfirmation,
  stateRevision,
  usageError,
  validationError,
} from "../../cli/runtime"

function parsePositiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw validationError(`${label} must be a positive integer`)
  }
  return value
}

function parsePage(argv: Record<string, unknown>): { limit: number; offset: number } {
  const limit = argv.limit === undefined ? 50 : Number(argv.limit)
  const offset = argv.offset === undefined ? 0 : Number(argv.offset)
  if (!Number.isInteger(limit) || limit < 0) throw validationError("--limit must be a non-negative integer")
  if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
  return { limit, offset }
}

export const addCmd: CommandModule = {
  command: "add [target] [title]",
  describe: "Add a video or search result selection to the queue",
  builder: (yargs) =>
    yargs
      .positional("target", {
        description: "Video URL, 11-char video ID, or search result index/range (e.g. 1, 1-3, all)",
        type: "string",
      })
      .positional("title", {
        description: "Video title",
        type: "string",
      })
      .option("url", {
        description: "Explicit URL to add",
        type: "string",
      })
      .option("video-id", {
        description: "Explicit video ID to add",
        type: "string",
      })
      .option("id", {
        description: "Alias of --video-id",
        type: "string",
      })
      .option("channel", {
        description: "Channel name",
        type: "string",
      })
      .option("duration", {
        description: "Duration in seconds",
        type: "number",
      }),
  handler: async (argv) => {
    const explicitUrl = argv.url as string | undefined
    const explicitVideoId = (argv.videoId || argv["video-id"] || argv.id) as string | undefined
    const target = argv.target as string | undefined
    const titleArg = argv.title as string | undefined

    let selection: string | undefined
    let directUrl: string | undefined

    if (explicitUrl) {
      directUrl = explicitUrl
    } else if (explicitVideoId) {
      if (!isVideoID(explicitVideoId)) {
        throw validationError("--video-id/--id must be an 11-character YouTube video ID")
      }
      directUrl = `https://youtu.be/${explicitVideoId}`
    } else if (target) {
      const looksLikeVideoId = isVideoID(target)
      const isSearchSelection = !target.includes("://") && !looksLikeVideoId && (target === "all" || /^(\d+([-,]\d+)*)$/.test(target))
      if (isSearchSelection) {
        selection = target
      } else if (looksLikeVideoId) {
        directUrl = `https://youtu.be/${target}`
      } else if (target.includes("://") || target.includes("youtube.com/") || target.includes("youtu.be/")) {
        directUrl = target
      } else {
        throw validationError(`Unrecognized queue target: ${target}`, "Pass a URL, video ID, or search selection (1, 1-3, all).")
      }
    } else {
      throw validationError("Specify a target, --url, or --video-id", "Example: ytcli queue add dQw4w9WgXcQ")
    }

    checkRevision(argv, stateRevision(list()))

    if (selection) {
      const cache = loadSearchCache()
      if (!cache || cache.results.length === 0) {
        throw validationError("No search results available", "Run `ytcli search \"<query>\"` first or pass --url/--video-id.")
      }
      const selected = pickSelectedItems(cache.results, selection)
      if (selected.length === 0) {
        throw validationError(`No search results matched selection: ${selection}`)
      }
      const planned = selected.map((item) => ({
        url: item.url,
        title: item.title,
        channel: item.channel,
        duration: computeDurationSecs(item.duration),
      }))
      if (isDryRun(argv)) {
        emitSuccess(argv, {
          dryRun: true,
          action: "queue.add",
          wouldAdd: planned,
          count: planned.length,
          queueRevision: stateRevision(list()),
        })
        return
      }
      const addedItems = []
      for (const item of planned) {
        const added = add(item.url, item.title, item.channel, item.duration)
        addedItems.push(added)
        try {
          await withRunningClient((client) => mpv.append(client, item.url))
        } catch {}
      }
      emitSuccess(argv, {
        item: addedItems[0],
        items: addedItems,
        count: addedItems.length,
        queueRevision: stateRevision(list()),
      })
      return
    }

    const url = directUrl!
    let title = titleArg
    let channel = argv.channel as string | undefined
    let duration = argv.duration as number | undefined
    if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) {
      throw validationError("--duration must be a non-negative number of seconds")
    }

    if (!isDryRun(argv) && (!title || !channel)) {
      try {
        const info = await getVideoInfo(url)
        if (info) {
          title = title || info.title
          channel = channel || info.channel
          duration = duration ?? computeDurationSecs(info.duration)
        }
      } catch {}
    }

    const planned = { url, title, channel, duration }
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "queue.add",
        wouldAdd: [planned],
        count: 1,
        queueRevision: stateRevision(list()),
      })
      return
    }

    const item = add(url, title, channel, duration)
    try {
      await withRunningClient((client) => mpv.append(client, url))
    } catch {}
    emitSuccess(
      argv,
      {
        item,
        items: [item],
        count: 1,
        queueRevision: stateRevision(list()),
      },
      `Added to queue: ${item.title || item.url}`,
    )
  },
}

export const playQueueCmd: CommandModule = {
  command: "play [index]",
  describe: "Play queue from a 1-based item index or --id",
  builder: (yargs) =>
    yargs
      .positional("index", {
        description: "Start at item number (1-based, default: current or 1)",
        type: "number",
      })
      .option("id", {
        description: "Play queue item by stable ID",
        type: "number",
      })
      .option("video", {
        description: "Play with video (default: audio only)",
        type: "boolean",
        default: false,
        alias: "v",
      }),
  handler: async (argv) => {
    const items = list()
    if (items.length === 0) {
      throw notFound("Queue is empty", "Add items with `ytcli queue add <url>` first.")
    }

    let targetIndex = 0
    if (argv.id !== undefined) {
      const idx = items.findIndex((item) => item.id === argv.id)
      if (idx < 0) throw notFound(`Queue item id ${argv.id} not found`)
      targetIndex = idx
    } else if (argv.index !== undefined) {
      const index = parsePositiveInt(argv.index, "Queue index")
      if (index > items.length) {
        throw notFound(`Queue index ${index} not found`, `Valid range is 1-${items.length}.`)
      }
      targetIndex = index - 1
    } else {
      const cur = current()
      if (cur) {
        const found = items.findIndex((item) => item.id === cur.id)
        if (found >= 0) targetIndex = found
      }
    }

    checkRevision(argv, stateRevision(items))
    const targetItem = items[targetIndex]!
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "queue.play",
        playing: targetItem,
        index: targetIndex + 1,
        queueRevision: stateRevision(items),
      })
      return
    }

    setCurrent(targetItem.id)
    await withClient(async (client) => {
      await syncQueueToMpv(client, targetIndex, !!argv.video)
    })
    addToHistory(
      targetItem.url,
      targetItem.title || undefined,
      targetItem.channel || undefined,
      targetItem.duration || undefined,
    )
    emitSuccess(
      argv,
      {
        playing: targetItem,
        index: targetIndex + 1,
        queueRevision: stateRevision(list()),
      },
      `Playing: ${targetItem.title || targetItem.url}`,
    )
  },
}

export const syncCmd: CommandModule = {
  command: "sync",
  describe: "Sync queue with mpv playlist",
  handler: async (argv) => {
    const items = list()
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "sync",
        synced: items.length,
        queueRevision: stateRevision(items),
      })
      return
    }
    if (items.length === 0) {
      try {
        await withRunningClient((client) => mpv.playlistClear(client))
      } catch {}
      emitSuccess(argv, {
        synced: 0,
        message: "Queue is empty, mpv playlist cleared",
        queueRevision: stateRevision(items),
      })
      return
    }
    await withClient(async (client) => {
      await syncQueueToMpv(client)
    })
    emitSuccess(
      argv,
      { synced: items.length, queueRevision: stateRevision(list()) },
      `Synced ${items.length} items to mpv playlist`,
    )
  },
}

export const removeCmd: CommandModule = {
  command: "remove [index]",
  describe: "Remove an item from the queue by 1-based index or --id",
  builder: (yargs) =>
    yargs
      .positional("index", {
        description: "Queue item number to remove (1-based)",
        type: "number",
      })
      .option("id", {
        description: "Queue item stable ID to remove",
        type: "number",
      }),
  handler: async (argv) => {
    const items = list()
    let targetIndex = -1
    if (argv.id !== undefined) {
      targetIndex = items.findIndex((item) => item.id === argv.id)
      if (targetIndex < 0) throw notFound(`Queue item id ${argv.id} not found`)
    } else if (argv.index !== undefined) {
      const index = parsePositiveInt(argv.index, "Queue index")
      if (index > items.length) {
        throw notFound(`Queue index ${index} not found`, `Valid range is 1-${items.length}.`)
      }
      targetIndex = index - 1
    } else {
      throw usageError("Specify a queue index or --id")
    }

    const item = items[targetIndex]!
    checkRevision(argv, stateRevision(items))

    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "queue.remove",
        removed: item,
        index: targetIndex + 1,
        queueRevision: stateRevision(items),
      })
      return
    }

    await requireConfirmation(argv, `Remove queue item #${targetIndex + 1} (id ${item.id})?`)
    const result = argv.id !== undefined ? removeById(item.id) : remove(targetIndex)
    if (!result) throw notFound(`Queue item id ${item.id} not found`)
    try {
      await withRunningClient((client) => client.command("playlist-remove", targetIndex))
    } catch {}
    emitSuccess(argv, { removed: item, queueRevision: stateRevision(list()) }, "Removed queue item")
  },
}

export const moveCmd: CommandModule = {
  command: "move [from] [to]",
  describe: "Move an item within the queue (1-based indices) or by --id to --to",
  builder: (yargs) =>
    yargs
      .positional("from", {
        description: "Source item number (1-based)",
        type: "number",
      })
      .positional("to", {
        description: "Destination item number (1-based)",
        type: "number",
      })
      .option("id", {
        description: "Queue item stable ID to move",
        type: "number",
      })
      .option("to", {
        description: "Destination item number (1-based)",
        type: "number",
      }),
  handler: async (argv) => {
    const items = list()
    if (items.length === 0) {
      throw notFound("Queue is empty", "Add items with `ytcli queue add <url>` first.")
    }

    let fromIndex: number
    if (argv.id !== undefined) {
      fromIndex = items.findIndex((item) => item.id === argv.id)
      if (fromIndex < 0) throw notFound(`Queue item id ${argv.id} not found`)
    } else {
      const from = parsePositiveInt(argv.from, "Source index")
      if (from > items.length) {
        throw notFound(`Queue index ${from} not found`, `Valid range is 1-${items.length}.`)
      }
      fromIndex = from - 1
    }

    const to = parsePositiveInt(argv.to, "Destination index")
    if (to > items.length) {
      throw validationError(`Destination index ${to} is out of range`, `Valid range is 1-${items.length}.`)
    }
    const toIndex = to - 1
    const item = items[fromIndex]!
    checkRevision(argv, stateRevision(items))

    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "queue.move",
        moved: item,
        from: fromIndex + 1,
        to: toIndex + 1,
        queueRevision: stateRevision(items),
      })
      return
    }

    const before = list()
    const result = argv.id !== undefined ? moveById(item.id, toIndex) : move(fromIndex, toIndex)
    if (!result) throw notFound(`Queue item id ${item.id} not found`)
    try {
      await withRunningClient(async (client) => {
        const playlist = await mpv.getPlaylist(client)
        if (!playlist || playlist.length !== before.length) return
        const mpvUrls = playlist.map((entry) => entry.filename).sort()
        const beforeUrls = before.map((entry) => entry.url).sort()
        if (mpvUrls.length === beforeUrls.length && mpvUrls.every((url, i) => url === beforeUrls[i])) {
          await client.command("playlist-move", fromIndex, toIndex)
        }
      })
    } catch {}
    emitSuccess(
      argv,
      {
        moved: item,
        from: fromIndex + 1,
        to: toIndex + 1,
        queueRevision: stateRevision(list()),
      },
      "Moved queue item",
    )
  },
}

export const clearCmd: CommandModule = {
  command: "clear",
  describe: "Clear the queue",
  handler: async (argv) => {
    const items = list()
    checkRevision(argv, stateRevision(items))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "clear",
        wouldClear: items.length,
        queueRevision: stateRevision(items),
      })
      return
    }
    await requireConfirmation(argv, `Clear ${items.length} queue item(s)?`)
    const count = clear()
    try {
      await withRunningClient((client) => mpv.playlistClear(client))
    } catch {}
    emitSuccess(argv, { cleared: count, queueRevision: stateRevision(list()) }, `Cleared ${count} items`)
  },
}

export const listCmd: CommandModule = {
  command: "list",
  describe: "List queue contents",
  builder: (yargs) =>
    yargs
      .option("limit", {
        description: "Maximum items to return",
        type: "number",
        default: 50,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      }),
  handler: (argv) => {
    const { limit, offset } = parsePage(argv as Record<string, unknown>)
    const items = list()
    const page = items.slice(offset, offset + limit)
    emitList(argv, page, {
      total: items.length,
      offset,
      limit,
      extra: {
        queueRevision: stateRevision(items),
        currentId: current()?.id ?? null,
      },
    })
  },
}

export const currentCmd: CommandModule = {
  command: "current",
  describe: "Show current queue item",
  handler: async (argv) => {
    try {
      await withRunningClient(async (client) => {
        const path = await client.getProperty<string>("path").catch(() => null)
        if (!path) {
          setCurrent(null)
          return
        }
        const items = list()
        const matched = items.find(
          (item) => item.url === path || path.includes(item.url.replace("https://www.youtube.com/watch?v=", "")),
        )
        setCurrent(matched?.id ?? null)
      })
    } catch {}

    const item = current()
    if (!item) throw notFound("No current queue item", "Nothing is playing or marked current.")
    emitSuccess(argv, { item, queueRevision: stateRevision(list()) })
  },
}

export const nextCmd: CommandModule = {
  command: "next",
  describe: "Show next item in queue",
  handler: (argv) => {
    const item = next()
    if (!item) throw notFound("No next queue item", "The queue is empty or already at the end.")
    emitSuccess(argv, { item, queueRevision: stateRevision(list()) })
  },
}

export const prevCmd: CommandModule = {
  command: "prev",
  describe: "Show previous item in queue",
  handler: (argv) => {
    const item = prev()
    if (!item) throw notFound("No previous queue item", "The queue is empty or already at the start.")
    emitSuccess(argv, { item, queueRevision: stateRevision(list()) })
  },
}

export const peekCmd: CommandModule = {
  command: "peek",
  describe: "Show next item without changing state",
  handler: (argv) => {
    const item = peek()
    if (!item) throw notFound("No next queue item", "The queue is empty or already at the end.")
    emitSuccess(argv, { item, queueRevision: stateRevision(list()) })
  },
}

export const positionCmd: CommandModule = {
  command: "position",
  describe: "Show stored playback position",
  handler: (argv) => {
    emitSuccess(argv, { position: getPosition() })
  },
}

export const setPositionCmd: CommandModule = {
  command: "set-position <seconds>",
  describe: "Set stored playback position in seconds",
  builder: (yargs) =>
    yargs.positional("seconds", {
      description: "Position in seconds",
      type: "number",
    }),
  handler: (argv) => {
    const seconds = Number(argv.seconds)
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw validationError("Position must be a non-negative number of seconds")
    }
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "queue.set-position", position: seconds })
      return
    }
    setPosition(seconds)
    emitSuccess(argv, { position: seconds }, "Position updated")
  },
}

export const repeatCmd: CommandModule = {
  command: "repeat [mode]",
  describe: "Get or set repeat mode (off, one, all)",
  builder: (yargs) =>
    yargs.positional("mode", {
      description: "Repeat mode",
      type: "string",
      choices: ["off", "one", "all"],
    }),
  handler: async (argv) => {
    if (!argv.mode) {
      emitSuccess(argv, { mode: getRepeatMode() })
      return
    }

    const mode = argv.mode as RepeatMode
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "queue.repeat", mode })
      return
    }
    setRepeatMode(mode)
    try {
      await withRunningClient((client) => mpv.setRepeatMode(client, mode))
    } catch {}
    emitSuccess(argv, { mode }, `Repeat mode: ${mode}`)
  },
}

export const shuffleCmd: CommandModule = {
  command: "shuffle [state]",
  describe: "Get or set shuffle mode (on, off, toggle)",
  builder: (yargs) =>
    yargs.positional("state", {
      description: "Shuffle mode",
      type: "string",
      choices: ["on", "off", "toggle"],
    }),
  handler: (argv) => {
    if (!argv.state) {
      const enabled = isShuffleEnabled()
      emitSuccess(argv, { enabled, mode: enabled ? "on" : "off" })
      return
    }

    const state = argv.state as "on" | "off" | "toggle"
    const enabled = state === "toggle" ? !isShuffleEnabled() : state === "on"
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "queue.shuffle", enabled, mode: enabled ? "on" : "off" })
      return
    }
    setShuffleEnabled(enabled)
    emitSuccess(argv, { enabled, mode: enabled ? "on" : "off" }, `Shuffle: ${enabled ? "on" : "off"}`)
  },
}
