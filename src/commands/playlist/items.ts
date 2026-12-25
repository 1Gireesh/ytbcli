import type { CommandModule } from "yargs"
import {
  addPlaylistItem,
  removePlaylistItem,
  removePlaylistItemById,
  movePlaylistItem,
  movePlaylistItemById,
  swapPlaylistItems,
  swapPlaylistItemsById,
  getPlaylist,
  getPlaylistItems,
  clearPlaylist,
  searchPlaylist,
  sortPlaylist,
} from "../../db/playlists"
import { getPlaylistCachePath, playlistCacheId, writeJsonCache } from "../cache"
import {
  checkRevision,
  emitList,
  emitSuccess,
  getSession,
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

function parsePage(argv: Record<string, unknown>): { limit: number; offset: number } {
  const limit = argv.limit === undefined ? 100 : Number(argv.limit)
  const offset = argv.offset === undefined ? 0 : Number(argv.offset)
  if (!Number.isInteger(limit) || limit < 0) throw validationError("--limit must be a non-negative integer")
  if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
  return { limit, offset }
}

function requirePlaylist(name: string) {
  const playlist = getPlaylist(name)
  if (!playlist) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
  return playlist
}

export const addCmd: CommandModule = {
  command: "add <name> <url> [title]",
  describe: "Add a video to a playlist",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("url", {
        description: "Video URL",
        type: "string",
      })
      .positional("title", {
        description: "Video title",
        type: "string",
      }),
  handler: (argv) => {
    const name = argv.name as string
    const url = argv.url as string
    const title = argv.title as string | undefined
    if (!url.trim()) throw validationError("Video URL cannot be empty")
    requirePlaylist(name)
    checkRevision(argv, stateRevision(getPlaylistItems(name)))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "playlist.add",
        playlist: name,
        wouldAdd: { url, title: title || null },
      })
      return
    }
    const item = addPlaylistItem(name, url, title)
    emitSuccess(argv, item, `Added to "${name}": ${item.title || item.url}`)
  },
}

export const removeCmd: CommandModule = {
  command: "remove <name> [index]",
  describe: "Remove a video from a playlist by 1-based index or --id",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("index", {
        description: "Video number to remove (1-based)",
        type: "number",
      })
      .option("id", {
        description: "Playlist item stable ID to remove",
        type: "number",
      }),
  handler: async (argv) => {
    const name = argv.name as string
    requirePlaylist(name)
    const items = getPlaylistItems(name)

    let index: number
    if (argv.id !== undefined) {
      index = items.findIndex((item) => item.id === argv.id)
      if (index < 0) throw notFound(`Playlist item id ${argv.id} not found in "${name}"`)
    } else if (argv.index !== undefined) {
      const wanted = parsePositiveInt(argv.index, "Playlist index")
      if (wanted > items.length) {
        throw notFound(`Playlist index ${wanted} not found`, `Valid range is 1-${items.length}.`)
      }
      index = wanted - 1
    } else {
      throw usageError("Specify a playlist index or --id")
    }

    const item = items[index]!
    checkRevision(argv, stateRevision(items))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "playlist.remove",
        playlist: name,
        removed: item,
        index: index + 1,
      })
      return
    }
    await requireConfirmation(argv, `Remove item #${index + 1} (id ${item.id}) from playlist "${name}"?`)
    const result = argv.id !== undefined
      ? removePlaylistItemById(name, item.id)
      : removePlaylistItem(name, index)
    if (!result) throw notFound(`Playlist item id ${item.id} not found`)
    emitSuccess(argv, { playlist: name, removed: item, revision: stateRevision(getPlaylistItems(name)) }, "Removed playlist item")
  },
}

export const moveCmd: CommandModule = {
  command: "move <name> [from] [to]",
  describe: "Move a video within a playlist by 1-based indices or --id and --to",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("from", {
        description: "Source item number (1-based)",
        type: "number",
      })
      .positional("to", {
        description: "Destination item number (1-based)",
        type: "number",
      })
      .option("id", {
        description: "Playlist item stable ID to move",
        type: "number",
      })
      .option("to", {
        description: "Destination item number (1-based)",
        type: "number",
      }),
  handler: (argv) => {
    const name = argv.name as string
    requirePlaylist(name)
    const items = getPlaylistItems(name)
    if (items.length === 0) throw notFound(`Playlist "${name}" is empty`)

    let fromIndex: number
    if (argv.id !== undefined) {
      fromIndex = items.findIndex((item) => item.id === argv.id)
      if (fromIndex < 0) throw notFound(`Playlist item id ${argv.id} not found in "${name}"`)
    } else if (argv.from !== undefined) {
      const from = parsePositiveInt(argv.from, "Source index")
      if (from > items.length) {
        throw notFound(`Playlist index ${from} not found`, `Valid range is 1-${items.length}.`)
      }
      fromIndex = from - 1
    } else {
      throw usageError("Specify a source index or --id")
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
        action: "playlist.move",
        playlist: name,
        moved: item,
        from: fromIndex + 1,
        to: toIndex + 1,
      })
      return
    }

    const result = argv.id !== undefined
      ? movePlaylistItemById(name, item.id, toIndex)
      : movePlaylistItem(name, fromIndex, toIndex)
    if (!result) throw notFound(`Playlist item id ${item.id} not found`)
    emitSuccess(argv, {
      playlist: name,
      moved: item,
      from: fromIndex + 1,
      to: toIndex + 1,
      revision: stateRevision(getPlaylistItems(name)),
    }, "Moved playlist item")
  },
}

export const swapCmd: CommandModule = {
  command: "swap <name> [index1] [index2]",
  describe: "Swap two videos in a playlist by 1-based indices or --id1/--id2",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("index1", {
        description: "First item number (1-based)",
        type: "number",
      })
      .positional("index2", {
        description: "Second item number (1-based)",
        type: "number",
      })
      .option("id1", {
        description: "First playlist item stable ID",
        type: "number",
      })
      .option("id2", {
        description: "Second playlist item stable ID",
        type: "number",
      }),
  handler: (argv) => {
    const name = argv.name as string
    requirePlaylist(name)
    const items = getPlaylistItems(name)

    let index1: number
    let index2: number
    if (argv.id1 !== undefined || argv.id2 !== undefined) {
      if (argv.id1 === undefined || argv.id2 === undefined) {
        throw usageError("Provide both --id1 and --id2")
      }
      index1 = items.findIndex((item) => item.id === argv.id1)
      index2 = items.findIndex((item) => item.id === argv.id2)
      if (index1 < 0) throw notFound(`Playlist item id ${argv.id1} not found in "${name}"`)
      if (index2 < 0) throw notFound(`Playlist item id ${argv.id2} not found in "${name}"`)
    } else {
      const first = parsePositiveInt(argv.index1, "First index")
      const second = parsePositiveInt(argv.index2, "Second index")
      if (first > items.length || second > items.length) {
        throw notFound("Playlist index not found", `Valid range is 1-${items.length}.`)
      }
      index1 = first - 1
      index2 = second - 1
    }

    const item1 = items[index1]!
    const item2 = items[index2]!
    checkRevision(argv, stateRevision(items))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "playlist.swap",
        playlist: name,
        items: [item1, item2],
        indices: [index1 + 1, index2 + 1],
      })
      return
    }
    const result = argv.id1 !== undefined
      ? swapPlaylistItemsById(name, item1.id, item2.id)
      : swapPlaylistItems(name, index1, index2)
    if (!result) throw notFound("Playlist items not found")
    emitSuccess(argv, {
      playlist: name,
      items: [item1, item2],
      indices: [index1 + 1, index2 + 1],
      revision: stateRevision(getPlaylistItems(name)),
    }, "Swapped playlist items")
  },
}

export const listItemsCmd: CommandModule = {
  command: "list <name>",
  describe: "List videos in a playlist",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .option("plain", {
        description: "Output as: index<TAB>title-or-url",
        type: "boolean",
        default: false,
      })
      .option("limit", {
        description: "Maximum items to return",
        type: "number",
        default: 100,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      }),
  handler: (argv) => {
    const name = argv.name as string
    requirePlaylist(name)
    const { limit, offset } = parsePage(argv as Record<string, unknown>)
    const items = getPlaylistItems(name)
    const page = items.slice(offset, offset + limit)
    const plain = Boolean(argv.plain) && outputFormat(argv as Record<string, unknown>) === "table"
    emitList(argv, page, {
      total: items.length,
      offset,
      limit,
      extra: { playlist: name, revision: stateRevision(items) },
      human: plain
        ? (list) => list.forEach((item, i) => console.log(`${offset + i + 1}\t${item.title || item.url}`))
        : undefined,
    })
  },
}

export const browseCmd: CommandModule = {
  command: "browse <name>",
  describe: "Browse playlist with numbers (for quick play by number)",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .option("limit", {
        description: "Maximum items to display",
        type: "number",
        default: 100,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      }),
  handler: (argv) => {
    const name = argv.name as string
    requirePlaylist(name)
    const { limit, offset } = parsePage(argv as Record<string, unknown>)
    const items = getPlaylistItems(name)
    if (!isDryRun(argv) && items.length > 0) {
      writeJsonCache(getPlaylistCachePath(), {
        cacheId: playlistCacheId(name),
        name,
        session: getSession() || "default",
        timestamp: Date.now(),
        items,
      })
    }
    const page = items.slice(offset, offset + limit)
    emitList(argv, page, {
      total: items.length,
      offset,
      limit,
      extra: { playlist: name, revision: stateRevision(items), cacheId: playlistCacheId(name) },
      human: (list) => {
        if (list.length === 0) {
          console.log("Playlist is empty")
          return
        }
        for (let i = 0; i < list.length; i++) {
          const item = list[i]!
          console.log(`${offset + i + 1}. ${item.title || item.url}`)
          console.log(`   ${item.url}`)
          console.log()
        }
        console.log("Play any result: ytcli playlist pick <number>")
      },
    })
  },
}

export const searchCmd: CommandModule = {
  command: "search <name> <query>",
  describe: "Search within a playlist",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("query", {
        description: "Search query",
        type: "string",
      }),
  handler: (argv) => {
    const name = argv.name as string
    const query = argv.query as string
    requirePlaylist(name)
    const items = searchPlaylist(name, query)
    emitList(argv, items, {
      total: items.length,
      extra: { playlist: name, query },
    })
  },
}

export const filterCmd: CommandModule = {
  command: "filter <name> <query>",
  describe: "Filter playlist by query (alias of search)",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("query", {
        description: "Filter query",
        type: "string",
      }),
  handler: (argv) => {
    const name = argv.name as string
    const query = argv.query as string
    requirePlaylist(name)
    const items = searchPlaylist(name, query)
    emitList(argv, items, {
      total: items.length,
      extra: { playlist: name, query, field: "all" },
    })
  },
}

export const sortCmd: CommandModule = {
  command: "sort <name> <by>",
  describe: "Sort playlist by criteria",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("by", {
        description: "Sort by: title, url, position",
        type: "string",
        choices: ["title", "url", "position"],
      })
      .option("reverse", {
        description: "Sort in reverse order",
        type: "boolean",
        default: false,
      }),
  handler: (argv) => {
    const name = argv.name as string
    const by = argv.by as "title" | "url" | "position"
    const reverse = Boolean(argv.reverse)
    requirePlaylist(name)
    const items = getPlaylistItems(name)
    checkRevision(argv, stateRevision(items))
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.sort", playlist: name, by, reverse, items: items.length })
      return
    }
    const result = sortPlaylist(name, by, reverse)
    if (!result) throw notFound(`Playlist "${name}" not found`)
    emitSuccess(argv, {
      playlist: name,
      by,
      reverse,
      sorted: items.length,
      revision: stateRevision(getPlaylistItems(name)),
    }, "Sorted playlist")
  },
}

export const clearCmd: CommandModule = {
  command: "clear <name>",
  describe: "Clear a playlist",
  builder: (yargs) =>
    yargs.positional("name", {
      description: "Playlist name",
      type: "string",
    }),
  handler: async (argv) => {
    const name = argv.name as string
    requirePlaylist(name)
    const items = getPlaylistItems(name)
    checkRevision(argv, stateRevision(items))
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.clear", playlist: name, wouldClear: items.length })
      return
    }
    await requireConfirmation(argv, `Clear ${items.length} item(s) from playlist "${name}"?`)
    clearPlaylist(name)
    emitSuccess(argv, { playlist: name, cleared: items.length, revision: stateRevision(getPlaylistItems(name)) }, "Cleared playlist")
  },
}
