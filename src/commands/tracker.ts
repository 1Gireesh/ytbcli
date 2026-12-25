import type { CommandModule } from "yargs"
import { existsSync, statSync } from "node:fs"
import {
  clearTrackerData,
  findMediaStatById,
  findMediaStatByUrl,
  getTrackerClearCounts,
  getTrackerSummary,
  listMediaStats,
  listTrackerDaily,
  listTrackerEvents,
  resolveMediaStat,
  type MediaStat,
  type TrackerEvent,
} from "../db/tracker"
import {
  getTrackerLogPath,
  getTrackerScriptPath,
  isTrackerEnabled,
} from "../tracker/lua"
import {
  emitList,
  emitSuccess,
  isDryRun,
  notFound,
  registerCommands,
  requireConfirmation,
  validationError,
} from "../cli/runtime"

function parsePage(argv: Record<string, unknown>, defaultLimit = 50): { limit: number; offset: number } {
  const limit = argv.limit === undefined ? defaultLimit : Number(argv.limit)
  const offset = argv.offset === undefined ? 0 : Number(argv.offset)
  if (!Number.isInteger(limit) || limit < 0) throw validationError("--limit must be a non-negative integer")
  if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
  return { limit, offset }
}

function parsePositiveInt(value: unknown, label: string): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isInteger(n) || n < 1) throw validationError(`${label} must be a positive integer`)
  return n
}

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

function isVideoId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{11}$/.test(value)
}

function printMediaLine(item: MediaStat): string {
  return `${item.id}. ${formatDuration(item.watchedSeconds)} | ${item.playCount} plays | ${item.repeatCount} repeats | ${item.title || item.url}`
}

function printEventLine(item: TrackerEvent): string {
  const suffix = item.detail ? ` (${item.detail})` : ""
  const watched = item.deltaSeconds > 0 ? ` +${item.deltaSeconds}s` : ""
  return `${item.at} ${item.event}${suffix}${watched} ${item.title || item.url}`
}

const TRACKER_EVENT_TYPES = ["play", "repeat", "pause", "resume", "seek", "complete", "stop", "error", "quit", "end"]

export const statsCmd: CommandModule = {
  command: "stats",
  describe: "Show aggregate watch time, play, and repeat statistics",
  handler: (argv) => {
    const summary = getTrackerSummary()
    emitSuccess(
      argv,
      summary,
      `Watched ${formatDuration(summary.totalWatchedSeconds)} across ${summary.uniqueMedia} item(s); ${summary.totalPlays} play(s), ${summary.totalRepeats} repeat(s). Today: ${formatDuration(summary.today.watchedSeconds)}.`,
    )
  },
}

export const listCmd: CommandModule = {
  command: "list",
  describe: "List tracked media statistics",
  builder: (yargs) =>
    yargs
      .option("sort", {
        description: "Sort by: watched, plays, repeats, recent, title",
        type: "string",
        choices: ["watched", "plays", "repeats", "recent", "title"],
        default: "watched",
      })
      .option("query", {
        description: "Filter by title, channel, or URL",
        type: "string",
        alias: ["search", "q"],
      })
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
    const { limit, offset } = parsePage(argv as Record<string, unknown>, 50)
    const sort = argv.sort as "watched" | "plays" | "repeats" | "recent" | "title"
    const query = argv.query as string | undefined
    const { items, total } = listMediaStats({ sort, query, limit, offset })
    emitList(argv, items, {
      total,
      offset,
      limit,
      extra: { sort, ...(query ? { query } : {}) },
      human: (list) => {
        if (list.length === 0) {
          console.log("No tracked media yet")
          return
        }
        for (const item of list) console.log(printMediaLine(item))
      },
    })
  },
}

export const showCmd: CommandModule = {
  command: "show [target]",
  describe: "Show details and recent events for a tracked item",
  builder: (yargs) =>
    yargs
      .positional("target", {
        description: "Media ID, URL, video ID, or text search",
        type: "string",
      })
      .option("id", {
        description: "Tracked media stable ID",
        type: "number",
      })
      .option("url", {
        description: "Explicit media URL",
        type: "string",
      })
      .option("video-id", {
        description: "Explicit 11-character YouTube video ID",
        type: "string",
      })
      .option("events", {
        description: "Number of recent events to include",
        type: "number",
        default: 10,
      }),
  handler: (argv) => {
    const eventsLimit = Number(argv.events ?? 10)
    if (!Number.isInteger(eventsLimit) || eventsLimit < 0) {
      throw validationError("--events must be a non-negative integer")
    }

    let media: MediaStat | null = null
    const url = argv.url as string | undefined
    const videoId = (argv.videoId || argv["video-id"]) as string | undefined
    const idOption = argv.id === undefined || argv.id === null ? undefined : Number(argv.id)
    if (idOption !== undefined) {
      if (!Number.isInteger(idOption) || idOption < 1) throw validationError("--id must be a positive integer")
      media = findMediaStatById(idOption)
      if (!media) throw notFound(`Tracked media id ${idOption} not found`, "List tracked media with `ytcli tracker list`.")
    } else if (url) {
      media = findMediaStatByUrl(url) || resolveMediaStat(url)
    } else if (videoId) {
      if (!isVideoId(videoId)) {
        throw validationError("--video-id must be an 11-character YouTube video ID")
      }
      const videoUrl = `https://youtu.be/${videoId}`
      media = findMediaStatByUrl(videoUrl) || resolveMediaStat(videoUrl)
    } else if (argv.target !== undefined) {
      media = resolveMediaStat(String(argv.target))
    } else {
      throw validationError("Specify a media ID, URL, video ID, or search target")
    }

    if (!media) {
      throw notFound("Tracked media not found", "List tracked media with `ytcli tracker list`.")
    }

    const events = listTrackerEvents({ url: media.url, limit: eventsLimit })
    emitSuccess(
      argv,
      { media, events: events.items, eventsTotal: events.total },
      `${printMediaLine(media)}`,
    )
  },
}

export const eventsCmd: CommandModule = {
  command: "events",
  describe: "Show tracker event logs",
  builder: (yargs) =>
    yargs
      .option("limit", {
        description: "Maximum events to return",
        type: "number",
        default: 50,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      })
      .option("type", {
        description: `Filter by event type (${TRACKER_EVENT_TYPES.join(", ")})`,
        type: "string",
      })
      .option("url", {
        description: "Filter by URL",
        type: "string",
      })
      .option("id", {
        description: "Filter by tracked media stable ID",
        type: "number",
      }),
  handler: (argv) => {
    const { limit, offset } = parsePage(argv as Record<string, unknown>, 50)
    const type = argv.type as string | undefined
    if (type !== undefined && !TRACKER_EVENT_TYPES.includes(type)) {
      throw validationError(`Invalid event type: ${type}`, `Valid types: ${TRACKER_EVENT_TYPES.join(", ")}`)
    }
    const url = argv.url as string | undefined
    const mediaId = argv.id === undefined || argv.id === null ? undefined : Number(argv.id)
    if (mediaId !== undefined) {
      if (!Number.isInteger(mediaId) || mediaId < 1) throw validationError("--id must be a positive integer")
      if (!findMediaStatById(mediaId)) {
        throw notFound(`Tracked media id ${mediaId} not found`, "List tracked media with `ytcli tracker list`.")
      }
    }
    const { items, total } = listTrackerEvents({ limit, offset, type, url, mediaId })
    emitList(argv, items, {
      total,
      offset,
      limit,
      extra: {
        ...(type ? { type } : {}),
        ...(url ? { url } : {}),
        ...(mediaId !== undefined ? { mediaId } : {}),
      },
      human: (list) => {
        if (list.length === 0) {
          console.log("No tracker events yet")
          return
        }
        for (const item of list) console.log(printEventLine(item))
      },
    })
  },
}

export const topCmd: CommandModule = {
  command: "top [count]",
  describe: "Show top tracked media",
  builder: (yargs) =>
    yargs
      .positional("count", {
        description: "Number of items",
        type: "number",
        default: 10,
      })
      .option("by", {
        description: "Rank by: watched, plays, repeats",
        type: "string",
        choices: ["watched", "plays", "repeats"],
        default: "watched",
      }),
  handler: (argv) => {
    const count = parsePositiveInt(argv.count ?? 10, "Count")
    const by = argv.by as "watched" | "plays" | "repeats"
    const { items, total } = listMediaStats({ sort: by, limit: count, offset: 0 })
    emitList(argv, items, {
      total,
      limit: count,
      offset: 0,
      extra: { by },
      human: (list) => {
        if (list.length === 0) {
          console.log("No tracked media yet")
          return
        }
        for (const item of list) console.log(printMediaLine(item))
      },
    })
  },
}

export const dailyCmd: CommandModule = {
  command: "daily [days]",
  describe: "Show daily watch time, play, and repeat totals",
  builder: (yargs) =>
    yargs.positional("days", {
      description: "Number of recent days to include",
      type: "number",
      default: 14,
    }),
  handler: (argv) => {
    const days = parsePositiveInt(argv.days ?? 14, "Days")
    const { items, total } = listTrackerDaily(days)
    emitList(argv, items, {
      total,
      limit: days,
      offset: 0,
      human: (list) => {
        if (list.length === 0) {
          console.log("No daily tracker data yet")
          return
        }
        for (const item of list) {
          console.log(`${item.day}: ${formatDuration(item.watchedSeconds)} | ${item.plays} plays | ${item.repeats} repeats`)
        }
      },
    })
  },
}

export const clearCmd: CommandModule = {
  command: "clear",
  describe: "Clear all tracked statistics and event logs",
  handler: async (argv) => {
    const counts = getTrackerClearCounts()
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "tracker.clear", wouldClear: counts })
      return
    }
    await requireConfirmation(argv, `Clear ${counts.media} tracked media record(s) and ${counts.events} event log(s)?`)
    const cleared = clearTrackerData()
    emitSuccess(argv, { cleared }, `Cleared tracker data (${cleared.media} media, ${cleared.events} events)`)
  },
}

export const statusCmd: CommandModule = {
  command: "status",
  describe: "Show tracker configuration and pending log state",
  handler: (argv) => {
    const logPath = getTrackerLogPath()
    const scriptPath = getTrackerScriptPath()
    let pendingLogBytes = 0
    try { pendingLogBytes = statSync(logPath).size } catch {}
    const summary = getTrackerSummary()
    emitSuccess(argv, {
      enabled: isTrackerEnabled(),
      scriptPath,
      scriptReady: existsSync(scriptPath),
      logPath,
      pendingLogBytes,
      trackedMedia: summary.uniqueMedia,
      events: summary.eventsCount,
    })
  },
}

const command: CommandModule = {
  command: "tracker <action>",
  describe: "Inspect lightweight watch-time and playback tracking",
  builder: (yargs) =>
    registerCommands(yargs, [
      statsCmd,
      listCmd,
      showCmd,
      eventsCmd,
      topCmd,
      dailyCmd,
      clearCmd,
      statusCmd,
    ]).demandCommand(1, "Specify a tracker action"),
  handler: () => {},
}

export default command
