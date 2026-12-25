import type { CommandModule } from "yargs"
import {
  getHistoryItems,
  getHistoryItemById,
  searchHistory,
  filterHistory,
  sortHistory,
  getHistoryStats,
  getRecentItems,
  getTopItems,
  getUniqueItems,
  deduplicateHistory,
  countDuplicateHistory,
  removeFromHistoryById,
  removeByUrl,
  countHistoryByUrl,
  countHistoryToClear,
  clearHistory,
  addToHistory,
  type HistoryItem,
} from "../../db/history"
import { withClient, syncQueueToMpv } from "../playback"
import { add as addToQueue, clear as clearQueue, list as listQueue, setCurrent } from "../../db/queue"
import { getHistoryCachePath, readJsonCache, writeJsonCache } from "../cache"
import {
  checkRevision,
  emitList,
  emitSuccess,
  isDryRun,
  notFound,
  outputFormat,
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

function parsePage(argv: Record<string, unknown>, defaultLimit = 50): { limit: number; offset: number } {
  const limit = argv.limit === undefined ? defaultLimit : Number(argv.limit)
  const offset = argv.offset === undefined ? 0 : Number(argv.offset)
  if (!Number.isInteger(limit) || limit < 0) throw validationError("--limit must be a non-negative integer")
  if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
  return { limit, offset }
}

export const listCmd: CommandModule = {
  command: "list",
  describe: "List play history",
  builder: (yargs) =>
    yargs
      .option("limit", {
        description: "Limit number of results",
        type: "number",
        default: 50,
      })
      .option("offset", {
        description: "Offset for pagination",
        type: "number",
        default: 0,
      })
      .option("min-rating", {
        description: "Filter by minimum rating (1-10)",
        type: "number",
      })
      .option("sort", {
        description: "Sort by: date, rating, title, url, channel",
        type: "string",
        choices: ["date", "rating", "title", "url", "channel"],
      })
      .option("plain", {
        description: "Output as: index<TAB>title<TAB>channel",
        type: "boolean",
        default: false,
      }),
  handler: (argv) => {
    const { limit, offset } = parsePage(argv as Record<string, unknown>, 50)
    const minRating = argv["min-rating"] as number | undefined
    if (minRating !== undefined && (!Number.isFinite(minRating) || minRating < 1 || minRating > 10)) {
      throw validationError("--min-rating must be between 1 and 10")
    }
    const sort = argv.sort as "date" | "title" | "url" | "channel" | "rating" | undefined

    let matched = sort
      ? sortHistory(sort)
      : getHistoryItems(1_000_000, 0, minRating)
    if (minRating !== undefined) {
      matched = matched.filter((item) => item.rating !== null && item.rating !== undefined && item.rating >= minRating)
    }
    const total = matched.length
    const page = matched.slice(offset, offset + limit)
    const plain = Boolean(argv.plain) && outputFormat(argv as Record<string, unknown>) === "table"
    emitList(argv, page, {
      total,
      offset,
      limit,
      extra: {
        ...(minRating !== undefined ? { minRating } : {}),
        ...(sort ? { sort } : {}),
      },
      human: plain
        ? (items) => {
            for (let i = 0; i < items.length; i++) {
              const item = items[i]!
              const ratingStr = item.rating ? `\t[${item.rating}/10]` : ""
              console.log(`${offset + i + 1}\t${item.title || item.url}\t${item.channel || ""}${ratingStr}`)
            }
          }
        : undefined,
    })
  },
}

export const browseCmd: CommandModule = {
  command: "browse [count]",
  describe: "Browse recent history with numbers (for quick play by number)",
  builder: (yargs) =>
    yargs
      .positional("count", {
        description: "Number of history items to browse",
        type: "number",
        default: 20,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      }),
  handler: (argv) => {
    const count = parsePositiveInt(argv.count, "Count")
    const offset = Number(argv.offset ?? 0)
    if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
    const items = getHistoryItems(count, offset)
    if (!isDryRun(argv) && items.length > 0) {
      writeJsonCache(getHistoryCachePath(), items)
    }
    emitList(argv, items, {
      total: getHistoryItems(1_000_000, 0).length,
      offset,
      limit: count,
      extra: { cached: items.length > 0 && !isDryRun(argv) },
      human: (list) => {
        if (list.length === 0) {
          console.log("History is empty")
          return
        }
        for (let i = 0; i < list.length; i++) {
          const item = list[i]!
          console.log(`${offset + i + 1}. ${item.title || item.url}`)
          console.log(`   ${item.channel || "Unknown"}`)
          console.log(`   ${item.url}`)
          console.log()
        }
        console.log("Play any result: ytcli history play <number>")
      },
    })
  },
}

export const searchCmd: CommandModule = {
  command: "search <query>",
  describe: "Search within play history",
  builder: (yargs) =>
    yargs.positional("query", {
      description: "Search query",
      type: "string",
    }),
  handler: (argv) => {
    const query = argv.query as string
    const items = searchHistory(query)
    emitList(argv, items, {
      total: items.length,
      extra: { query },
    })
  },
}

export const filterCmd: CommandModule = {
  command: "filter <query>",
  describe: "Filter history by query and field",
  builder: (yargs) =>
    yargs
      .positional("query", {
        description: "Filter query",
        type: "string",
      })
      .option("field", {
        description: "Field to filter on",
        type: "string",
        choices: ["title", "url", "channel", "all"],
        default: "all",
      }),
  handler: (argv) => {
    const query = argv.query as string
    const field = argv.field as "title" | "url" | "channel" | "all"
    const items = filterHistory(query, field)
    emitList(argv, items, {
      total: items.length,
      extra: { query, field },
    })
  },
}

export const infoCmd: CommandModule = {
  command: "info",
  describe: "Show history statistics (alias of stats)",
  handler: (argv) => {
    emitSuccess(argv, getHistoryStats())
  },
}

export const recentCmd: CommandModule = {
  command: "recent [count]",
  describe: "Show recently played videos",
  builder: (yargs) =>
    yargs.positional("count", {
      description: "Number of recent items",
      type: "number",
      default: 10,
    }),
  handler: (argv) => {
    const count = parsePositiveInt(argv.count, "Count")
    const items = getRecentItems(count)
    emitList(argv, items, { total: items.length, limit: count })
  },
}

export const removeCmd: CommandModule = {
  command: "remove [index]",
  describe: "Remove a history entry by 1-based index or --id",
  builder: (yargs) =>
    yargs
      .positional("index", {
        description: "History item number to remove (1-based)",
        type: "number",
      })
      .option("id", {
        description: "History entry stable ID to remove",
        type: "number",
      }),
  handler: async (argv) => {
    let target: HistoryItem | null = null
    let index = -1
    if (argv.id !== undefined) {
      if (typeof argv.id !== "number") throw validationError("--id must be a numeric history entry ID")
      target = getHistoryItemById(argv.id)
      if (!target) throw notFound(`History entry id ${argv.id} not found`)
    } else if (argv.index !== undefined) {
      const wanted = parsePositiveInt(argv.index, "History index")
      const items = getHistoryItems(1_000_000, 0)
      if (wanted > items.length) {
        throw notFound(`History index ${wanted} not found`, `Valid range is 1-${items.length}.`)
      }
      index = wanted - 1
      target = items[index]!
    } else {
      throw usageError("Specify a history index or --id")
    }

    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "history.remove",
        removed: target,
        ...(index >= 0 ? { index: index + 1 } : {}),
      })
      return
    }
    await requireConfirmation(argv, `Remove history entry id ${target.id} (${target.title || target.url})?`)
    const removed = removeFromHistoryById(target.id)
    if (!removed) throw notFound(`History entry id ${target.id} not found`)
    emitSuccess(argv, { removed: target }, "Removed history entry")
  },
}

export const removeUrlCmd: CommandModule = {
  command: "remove-url <url>",
  describe: "Remove all entries with a specific URL",
  builder: (yargs) =>
    yargs.positional("url", {
      description: "URL to remove from history",
      type: "string",
    }),
  handler: async (argv) => {
    const url = argv.url as string
    const count = countHistoryByUrl(url)
    if (count === 0) throw notFound(`No history entries for URL: ${url}`)
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "history.remove-url", url, wouldRemove: count })
      return
    }
    await requireConfirmation(argv, `Remove ${count} history entries for ${url}?`)
    const removed = removeByUrl(url)
    emitSuccess(argv, { url, removed }, `Removed ${removed} entries`)
  },
}

export const clearCmd: CommandModule = {
  command: "clear",
  describe: "Clear all or old history",
  builder: (yargs) =>
    yargs.option("older-than", {
      description: "Clear entries older than N days",
      type: "number",
    }),
  handler: async (argv) => {
    const olderThan = argv["older-than"] as number | undefined
    if (olderThan !== undefined && (!Number.isFinite(olderThan) || olderThan < 0)) {
      throw validationError("--older-than must be a non-negative number of days")
    }
    const count = countHistoryToClear(olderThan)
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "history.clear",
        wouldClear: count,
        ...(olderThan !== undefined ? { olderThan } : {}),
      })
      return
    }
    await requireConfirmation(
      argv,
      olderThan !== undefined ? `Clear ${count} history entries older than ${olderThan} day(s)?` : `Clear all ${count} history entries?`,
    )
    const cleared = clearHistory(olderThan)
    emitSuccess(argv, {
      cleared,
      ...(olderThan !== undefined ? { olderThan } : {}),
    }, `Cleared ${cleared} entries`)
  },
}

export const sortCmd: CommandModule = {
  command: "sort <by>",
  describe: "Sort history by criteria",
  builder: (yargs) =>
    yargs.positional("by", {
      description: "Sort by: date, rating, title, url, channel",
      type: "string",
      choices: ["date", "rating", "title", "url", "channel"],
    }),
  handler: (argv) => {
    const by = argv.by as "date" | "rating" | "title" | "url" | "channel"
    const items = sortHistory(by)
    emitList(argv, items, {
      total: items.length,
      extra: { sort: by },
    })
  },
}

export const statsCmd: CommandModule = {
  command: "stats",
  describe: "Show detailed history statistics",
  handler: (argv) => {
    emitSuccess(argv, getHistoryStats())
  },
}

export const channelsCmd: CommandModule = {
  command: "channels",
  describe: "List unique channels in history",
  handler: (argv) => {
    const stats = getHistoryStats()
    emitSuccess(argv, { channels: stats.channels, count: stats.channels.length })
  },
}

export const topCmd: CommandModule = {
  command: "top [count]",
  describe: "Show most played videos",
  builder: (yargs) =>
    yargs.positional("count", {
      description: "Number of top items",
      type: "number",
      default: 10,
    }),
  handler: (argv) => {
    const count = parsePositiveInt(argv.count, "Count")
    const items = getTopItems(count)
    emitList(argv, items, { total: items.length, limit: count })
  },
}

export const uniqueCmd: CommandModule = {
  command: "unique",
  describe: "Show unique videos from history",
  handler: (argv) => {
    const items = getUniqueItems()
    emitList(argv, items, { total: items.length })
  },
}

export const deduplicateCmd: CommandModule = {
  command: "deduplicate",
  describe: "Remove duplicate entries from history",
  handler: async (argv) => {
    const count = countDuplicateHistory()
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "history.deduplicate", wouldRemove: count })
      return
    }
    if (count > 0) {
      await requireConfirmation(argv, `Remove ${count} duplicate history entries?`)
    }
    const removed = count > 0 ? deduplicateHistory() : 0
    emitSuccess(argv, { removed }, `Removed ${removed} duplicates`)
  },
}

export const playCmd: CommandModule = {
  command: "play [index]",
  describe: "Play a history entry by 1-based index or --id",
  builder: (yargs) =>
    yargs
      .positional("index", {
        description: "History item number (1-based)",
        type: "number",
      })
      .option("id", {
        description: "History entry stable ID",
        type: "number",
      })
      .option("limit", {
        description: "History window size used for index lookup",
        type: "number",
        default: 50,
      })
      .option("offset", {
        description: "History offset used for index lookup",
        type: "number",
        default: 0,
      })
      .option("video", {
        description: "Play with video (default: audio only)",
        type: "boolean",
        default: false,
        alias: "v",
      })
      .option("cache", {
        description: "Use last history browse cache for index lookup",
        type: "boolean",
        default: false,
      }),
  handler: async (argv) => {
    const { limit, offset } = parsePage(argv as Record<string, unknown>, 50)
    let items: HistoryItem[]
    let target: HistoryItem | null = null
    let index = -1

    if (argv.id !== undefined) {
      if (typeof argv.id !== "number") throw validationError("--id must be a numeric history entry ID")
      target = getHistoryItemById(argv.id)
      if (!target) throw notFound(`History entry id ${argv.id} not found`)
      items = getHistoryItems(limit, offset)
      index = items.findIndex((item) => item.id === target!.id)
    } else {
      const cache = argv.cache ? readJsonCache<HistoryItem[]>(getHistoryCachePath()) : null
      items = cache && Array.isArray(cache) && cache.length > 0 ? cache : getHistoryItems(limit, offset)
      if (items.length === 0) {
        throw notFound("History is empty", "Nothing has been played yet.")
      }
      if (argv.index === undefined) throw usageError("Specify a history index or --id")
      const wanted = parsePositiveInt(argv.index, "History index")
      if (wanted > items.length) {
        throw validationError(`Invalid history index: ${wanted}`, `Choose 1-${items.length}.`)
      }
      index = wanted - 1
      target = items[index]!
    }

    const queueSize = 1 + items.filter((item) => item.id !== target!.id).length
    checkRevision(argv, stateRevision(listQueue()))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "history.play",
        playing: target,
        queueSize,
        queueRevision: stateRevision(listQueue()),
      })
      return
    }

    clearQueue()
    const first = addToQueue(
      target.url,
      target.title || undefined,
      target.channel || undefined,
      target.duration || undefined,
    )
    for (const item of items) {
      if (item.id === target.id) continue
      addToQueue(item.url, item.title || undefined, item.channel || undefined, item.duration || undefined)
    }
    setCurrent(first.id)

    await withClient(async (client) => {
      await syncQueueToMpv(client, 0, Boolean(argv.video))
    })

    addToHistory(target.url, target.title || undefined, target.channel || undefined, target.duration || undefined)
    emitSuccess(argv, {
      played: target,
      queueSize,
      queueRevision: stateRevision(listQueue()),
    }, `Playing from history: ${target.title || target.url}`)
  },
}
