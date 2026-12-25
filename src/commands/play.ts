import type { CommandModule } from "yargs"
import { readFileSync } from "fs"
import { withClient, syncQueueToMpv } from "./playback"
import { MpvClient, commands as mpv } from "../mpv"
import { add, clear, list, setCurrent } from "../db/queue"
import { getRepeatMode } from "../db/playback"
import { addToHistory } from "../db/history"
import { getVideoInfo, type SearchResult } from "../ytdlp"
import { getSearchCachePath, readJsonCache } from "./cache"
import {
  checkRevision,
  emitSuccess,
  isDryRun,
  notFound,
  stateRevision,
  validationError,
} from "../cli/runtime"

const SEARCH_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

export interface SearchCache {
  query?: string
  timestamp?: number
  session?: string
  results: SearchResult[]
}

export function loadSearchCache(): SearchCache | null {
  const cachePath = getSearchCachePath()
  const raw = readJsonCache<SearchCache | SearchResult[]>(cachePath)
  if (!raw) return null
  try {
    if (Array.isArray(raw)) {
      return { results: raw }
    }
    if (raw.timestamp && Date.now() - raw.timestamp > SEARCH_CACHE_MAX_AGE_MS) {
      return null
    }
    return {
      query: raw.query,
      timestamp: raw.timestamp,
      session: raw.session,
      results: raw.results || [],
    }
  } catch {
    return null
  }
}

async function playSingle(url: string, video: boolean, keepQueue: boolean): Promise<void> {
  if (keepQueue) {
    const existing = list().find(i => i.url === url)
    if (existing) {
      setCurrent(existing.id)
      await withClient(async (client: MpvClient) => {
        await syncQueueToMpv(client, existing.url, video)
      })
      return
    }

    setCurrent(null)
    await withClient(async (client: MpvClient) => {
      await mpv.play(client, url)
      await mpv.setVideoEnabled(client, video)
      await mpv.setRepeatMode(client, getRepeatMode())
      await mpv.unpause(client)
    })
    return
  }

  const items = list()
  let currentItem = items.find(i => i.url === url)
  if (!currentItem) {
    currentItem = add(url)
  }
  setCurrent(currentItem.id)

  await withClient(async (client: MpvClient) => {
    await syncQueueToMpv(client, url, video)
  })
}

export function computeDurationSecs(duration: string): number | undefined {
  if (!duration) return undefined
  const parts = duration.split(":").map(Number)
  if (parts.some(Number.isNaN)) return undefined
  if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined) return parts[0] * 60 + parts[1]
  if (parts.length === 3 && parts[0] !== undefined && parts[1] !== undefined && parts[2] !== undefined) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2]
  }
  return undefined
}

export function isVideoID(s: string): boolean {
  return /^[a-zA-Z0-9_-]{11}$/.test(s)
}

function videoIdToUrl(value: string): string {
  if (!isVideoID(value)) {
    throw validationError("--video-id/--id must be an 11-character YouTube video ID")
  }
  return `https://youtu.be/${value}`
}

const command: CommandModule = {
  command: "play [target]",
  describe: "Play a URL, video ID, or search result number",
  builder: (yargs) =>
    yargs
      .positional("target", {
        description: "URL, 11-char video ID, or search result number",
        type: "string",
      })
      .option("url", {
        description: "Explicit URL to play",
        type: "string",
      })
      .option("video-id", {
        description: "Explicit 11-char YouTube video ID",
        type: "string",
      })
      .option("id", {
        description: "Explicit video ID (alias of --video-id)",
        type: "string",
      })
      .option("index", {
        description: "Search result number to play (1-based)",
        type: "number",
      })
      .option("title", {
        description: "Title for explicit URL/ID plays",
        type: "string",
      })
      .option("channel", {
        description: "Channel for explicit URL/ID plays",
        type: "string",
      })
      .option("video", {
        description: "Play with video (default: audio only)",
        type: "boolean",
        default: false,
        alias: "v",
      })
      .option("keep-queue", {
        description: "Play single item without clearing or appending to the queue",
        type: "boolean",
        default: false,
      }),
  handler: async (argv) => {
    const video = !!argv.video
    const keepQueue = !!argv.keepQueue
    const explicitUrl = argv.url as string | undefined
    const explicitVideoId = (argv.videoId || argv["video-id"] || argv.id) as string | undefined
    const explicitIndex = argv.index as number | undefined
    const target = argv.target as string | undefined

    let selectionNumber: number | undefined
    let directUrl: string | undefined

    if (explicitUrl) {
      directUrl = explicitUrl
    } else if (explicitVideoId) {
      directUrl = videoIdToUrl(explicitVideoId)
    } else if (explicitIndex !== undefined) {
      if (!Number.isInteger(explicitIndex) || explicitIndex < 1) {
        throw validationError("--index must be a positive integer")
      }
      selectionNumber = explicitIndex
    } else if (target !== undefined) {
      const isNumber = /^\d+$/.test(target) && (target.length !== 11 || !isVideoID(target))
      if (isNumber) {
        selectionNumber = Number.parseInt(target, 10)
        if (!Number.isInteger(selectionNumber) || selectionNumber < 1) {
          throw validationError(`Invalid search result number: ${target}`)
        }
      } else {
        directUrl = isVideoID(target) ? `https://youtu.be/${target}` : target
      }
    } else {
      throw validationError("Specify a target, --url, --video-id, or --index", "Example: ytcli play dQw4w9WgXcQ")
    }

    let selected: SearchResult
    let others: SearchResult[] = []
    let cacheQuery: string | undefined
    let isSelection = false

    if (selectionNumber !== undefined) {
      isSelection = true
      const cache = loadSearchCache()
      const cached = cache?.results || []
      if (!cache || cached.length === 0) {
        throw validationError("No search results available", "Run `ytcli search \"<query>\"` first or pass --url/--video-id.")
      }
      const index = selectionNumber - 1
      if (index < 0 || index >= cached.length) {
        throw validationError(`Invalid search result number: ${selectionNumber}`, `Choose 1-${cached.length}.`)
      }
      const hit = cached[index]
      if (!hit) {
        throw validationError(`Invalid search result number: ${selectionNumber}`, `Choose 1-${cached.length}.`)
      }
      cacheQuery = cache.query
      selected = hit
      if (!keepQueue) {
        others = cached.filter((_, i) => i !== index)
      }
    } else {
      const url = directUrl!
      selected = {
        id: isVideoID(target || "") ? target! : "",
        title: (argv.title as string) || "",
        channel: (argv.channel as string) || "",
        duration: "",
        url,
      }
      if (!isDryRun(argv) && (!selected.title || !selected.channel)) {
        const info = await getVideoInfo(selected.url)
        if (info) {
          selected.title = selected.title || info.title
          selected.channel = selected.channel || info.channel
          selected.duration = info.duration
        }
      }
    }

    checkRevision(argv, stateRevision(list()))

    if (isDryRun(argv)) {
      const wouldClearQueue = isSelection && !keepQueue
      const wouldQueue = wouldClearQueue ? [selected, ...others] : [selected]
      emitSuccess(argv, {
        dryRun: true,
        action: "play",
        playing: selected,
        target: selected.url,
        keepQueue,
        wouldClearQueue,
        wouldQueueSize: wouldClearQueue ? wouldQueue.length : list().length,
        queuedCount: others.length,
        queueRevision: stateRevision(list()),
      })
      return
    }

    if (!isSelection || keepQueue) {
      await playSingle(selected.url, video, keepQueue)
      addToHistory(selected.url, selected.title, selected.channel, computeDurationSecs(selected.duration))
      const queueSize = list().length
      emitSuccess(
        argv,
        {
          playing: selected,
          keepQueue,
          queueSize,
          queueRevision: stateRevision(list()),
        },
        `Playing: ${selected.title || selected.url}${cacheQuery ? ` (from search "${cacheQuery}")` : ""}`,
      )
      return
    }

    clear()
    add(selected.url, selected.title, selected.channel, computeDurationSecs(selected.duration))
    for (const item of others) {
      add(item.url, item.title, item.channel, computeDurationSecs(item.duration))
    }

    const currentItem = list().find(i => i.url === selected.url)
    if (currentItem) {
      setCurrent(currentItem.id)
    }

    await withClient(async (client) => {
      await syncQueueToMpv(client, selected.url, video)
    })

    addToHistory(selected.url, selected.title, selected.channel, computeDurationSecs(selected.duration))
    const queueSize = list().length
    emitSuccess(
      argv,
      {
        playing: selected,
        queuedCount: others.length,
        queueSize,
        queueRevision: stateRevision(list()),
      },
      `Playing: ${selected.title || selected.url}${cacheQuery ? ` (from search "${cacheQuery}")` : ""}`,
    )
  },
}

export default command
