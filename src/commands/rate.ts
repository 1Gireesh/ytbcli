import type { CommandModule } from "yargs"
import { setRating, getRating, removeRating, listRatings, countRatings } from "../db/ratings"
import { withRunningClient } from "./playback"
import { current, list as listQueue } from "../db/queue"
import { loadSearchCache, isVideoID } from "./play"
import {
  emitList,
  emitSuccess,
  isDryRun,
  notFound,
  registerCommands,
  requireConfirmation,
  validationError,
} from "../cli/runtime"

function parseRatingValue(val: string | number): number {
  if (typeof val === "number") {
    if (!Number.isInteger(val) || val < 1 || val > 10) {
      throw validationError("Rating must be an integer between 1 and 10")
    }
    return val
  }
  const clean = val.replace(/\/10$/, "").trim()
  if (!/^\d+$/.test(clean)) {
    throw validationError(`Rating must be between 1 and 10. Received: ${val}`)
  }
  const parsed = Number.parseInt(clean, 10)
  if (parsed < 1 || parsed > 10) {
    throw validationError(`Rating must be between 1 and 10. Received: ${val}`)
  }
  return parsed
}

function parseOptions(argv: Record<string, unknown>): { url?: string; videoId?: string } {
  return {
    url: argv.url as string | undefined,
    videoId: (argv.videoId || argv["video-id"]) as string | undefined,
  }
}

async function resolveTargetSong(
  target?: string,
  options: { url?: string; videoId?: string } = {},
): Promise<{ url: string; title?: string; channel?: string; duration?: number } | null> {
  if (options.url) {
    const matched = listQueue().find((item) => item.url === options.url)
    return {
      url: options.url,
      title: matched?.title || undefined,
      channel: matched?.channel || undefined,
      duration: matched?.duration || undefined,
    }
  }
  if (options.videoId) {
    if (!isVideoID(options.videoId)) {
      throw validationError("--video-id must be an 11-character YouTube video ID")
    }
    const url = `https://youtu.be/${options.videoId}`
    const matched = listQueue().find((item) => item.url === url)
    return {
      url,
      title: matched?.title || undefined,
      channel: matched?.channel || undefined,
      duration: matched?.duration || undefined,
    }
  }
  if (target) {
    if (/^\d+$/.test(target) && !isVideoID(target)) {
      const idx = Number.parseInt(target, 10) - 1
      const cache = loadSearchCache()
      if (cache && cache.results[idx]) {
        const item = cache.results[idx]!
        return { url: item.url, title: item.title, channel: item.channel }
      }
      const queueItems = listQueue()
      if (queueItems[idx]) {
        const item = queueItems[idx]!
        return { url: item.url, title: item.title || undefined, channel: item.channel || undefined, duration: item.duration || undefined }
      }
      throw validationError(`No search result or queue item #${target}`, "Run `ytcli search` first or pass --url/--video-id.")
    }
    const url = isVideoID(target) ? `https://youtu.be/${target}` : target
    const matched = listQueue().find((item) => item.url === url)
    return {
      url,
      title: matched?.title || undefined,
      channel: matched?.channel || undefined,
      duration: matched?.duration || undefined,
    }
  }

  try {
    const mpvSong = await withRunningClient(async (client) => {
      const [path, mediaTitle] = await Promise.allSettled([
        client.getProperty<string>("path"),
        client.getProperty<string>("media-title"),
      ])
      const currentPath = path.status === "fulfilled" ? path.value : null
      const title = mediaTitle.status === "fulfilled" ? mediaTitle.value : undefined
      if (currentPath) {
        return { url: currentPath, title }
      }
      return null
    })
    if (mpvSong) {
      const queueItems = listQueue()
      const matched = queueItems.find(i => i.url === mpvSong.url || mpvSong.url.includes(i.url.replace("https://www.youtube.com/watch?v=", "")))
      return {
        url: matched?.url || mpvSong.url,
        title: matched?.title || mpvSong.title,
        channel: matched?.channel || undefined,
        duration: matched?.duration || undefined,
      }
    }
  } catch {}

  const cur = current()
  if (cur) {
    return { url: cur.url, title: cur.title || undefined, channel: cur.channel || undefined, duration: cur.duration || undefined }
  }

  return null
}

export const listRateCmd: CommandModule = {
  command: "list",
  describe: "List all rated songs",
  builder: (yargs) =>
    yargs
      .option("min", {
        description: "Minimum rating (1-10)",
        type: "number",
        default: 1,
      })
      .option("sort", {
        description: "Sort by: rating, date, title",
        type: "string",
        choices: ["rating", "date", "title"],
        default: "rating",
      })
      .option("limit", {
        description: "Number of ratings to list",
        type: "number",
        default: 50,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      }),
  handler: (argv) => {
    const min = Number(argv.min ?? 1)
    const limit = Number(argv.limit ?? 50)
    const offset = Number(argv.offset ?? 0)
    if (!Number.isInteger(min) || min < 1 || min > 10) {
      throw validationError("--min must be an integer between 1 and 10")
    }
    if (!Number.isInteger(limit) || limit < 0) throw validationError("--limit must be a non-negative integer")
    if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
    const sort = argv.sort as "rating" | "date" | "title"
    const items = listRatings({
      minRating: min,
      sortBy: sort,
      limit,
      offset,
    })
    emitList(argv, items, {
      total: countRatings(min),
      offset,
      limit,
      extra: { minRating: min, sort },
    })
  },
}

export const getRateCmd: CommandModule = {
  command: "get [target]",
  describe: "Get rating for current song or given URL/ID",
  builder: (yargs) =>
    yargs
      .positional("target", {
        description: "Target URL, video ID, or search/queue number",
        type: "string",
      })
      .option("url", {
        description: "Explicit URL target",
        type: "string",
      })
      .option("video-id", {
        description: "Explicit video ID target",
        type: "string",
      }),
  handler: async (argv) => {
    const song = await resolveTargetSong(argv.target as string | undefined, parseOptions(argv as Record<string, unknown>))
    if (!song) throw notFound("No song currently playing", "Pass a URL/ID or play a song first.")
    const rating = getRating(song.url)
    if (!rating) throw notFound(`No rating found for ${song.url}`, "Set one with `ytcli rate <1-10> <target>`.")
    emitSuccess(argv, rating)
  },
}

export const removeRateCmd: CommandModule = {
  command: "remove [target]",
  describe: "Remove rating for current song or given URL/ID",
  builder: (yargs) =>
    yargs
      .positional("target", {
        description: "Target URL, video ID, or search/queue number",
        type: "string",
      })
      .option("url", {
        description: "Explicit URL target",
        type: "string",
      })
      .option("video-id", {
        description: "Explicit video ID target",
        type: "string",
      }),
  handler: async (argv) => {
    const song = await resolveTargetSong(argv.target as string | undefined, parseOptions(argv as Record<string, unknown>))
    if (!song) throw notFound("No target song found", "Pass a URL/ID or play a song first.")
    const existing = getRating(song.url)
    if (!existing) throw notFound(`No rating found for ${song.url}`)
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "rate.remove", removed: existing })
      return
    }
    await requireConfirmation(argv, `Remove rating for ${existing.title || existing.url}?`)
    const removed = removeRating(song.url)
    if (!removed) throw notFound(`No rating found for ${song.url}`)
    emitSuccess(argv, { removed: existing }, `Removed rating for: ${existing.title || existing.url}`)
  },
}

const rateCommand: CommandModule = {
  command: "rate [value] [target]",
  describe: "Rate the currently playing song (1-10) or list ratings",
  builder: (yargs) =>
    registerCommands(yargs, [listRateCmd, getRateCmd, removeRateCmd])
      .positional("value", {
        description: "Rating score from 1 to 10 (e.g. 3 or 3/10)",
        type: "string",
      })
      .positional("target", {
        description: "Song URL, video ID, or search/queue number (optional, defaults to current song)",
        type: "string",
      })
      .option("url", {
        description: "Explicit URL target",
        type: "string",
      })
      .option("video-id", {
        description: "Explicit video ID target",
        type: "string",
      }),
  handler: async (argv) => {
    if (argv.value === undefined) {
      const items = listRatings({ limit: 50 })
      emitList(argv, items, {
        total: countRatings(1),
        limit: 50,
        offset: 0,
      })
      return
    }

    const score = parseRatingValue(argv.value as string)
    const song = await resolveTargetSong(argv.target as string | undefined, parseOptions(argv as Record<string, unknown>))
    if (!song) {
      throw notFound("No song currently playing", "Specify a target: ytcli rate 8 <url>")
    }
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "rate.set",
        score,
        url: song.url,
        title: song.title || null,
      })
      return
    }

    const saved = setRating(song.url, score, song.title, song.channel, song.duration)
    emitSuccess(
      argv,
      {
        score: saved.rating,
        rating: `${saved.rating}/10`,
        title: saved.title || song.title,
        channel: saved.channel || song.channel,
        url: saved.url,
        updatedAt: saved.updatedAt,
      },
      `Rated ${saved.title || saved.url}: ${saved.rating}/10`,
    )
  },
}

export default rateCommand
