import type { CommandModule } from "yargs"
import { withClient, syncQueueToMpv } from "../playback"
import type { PlaylistItem } from "../../db/playlists"
import { getPlaylistItems, getPlaylist, findPlaylistItemById } from "../../db/playlists"
import { add as addToQueue, clear as clearQueue, list as listQueue, setCurrent } from "../../db/queue"
import { addToHistory } from "../../db/history"
import { getRepeatMode, isShuffleEnabled } from "../../db/playback"
import {
  getPlaylistCachePath,
  readJsonCache,
  playlistCacheId,
} from "../cache"
import { seededShuffle } from "../selection"
import {
  checkRevision,
  emitSuccess,
  getSeed,
  isDryRun,
  notFound,
  stateRevision,
  usageError,
  validationError,
} from "../../cli/runtime"

interface PlaylistCachePayload {
  cacheId: string
  name: string
  items: PlaylistItem[]
}

function parsePositiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw validationError(`${label} must be a positive integer`)
  }
  return value
}

async function playItems(
  name: string,
  itemsToPlay: PlaylistItem[],
  startIndex: number,
  video: boolean,
): Promise<{ playlist: string; playing: ReturnType<typeof addToQueue>; queueSize: number; queueRevision: string }> {
  clearQueue()

  const queueItems = itemsToPlay.map((item) => addToQueue(item.url, item.title || undefined))
  const firstQueueItem = queueItems[startIndex] || queueItems[0]
  if (!firstQueueItem) {
    throw notFound("Playlist is empty", "Add items with `ytcli playlist add <name> <url>` first.")
  }

  setCurrent(firstQueueItem.id)

  await withClient(async (client) => {
    await syncQueueToMpv(client, startIndex, video)
  })

  const targetItem = itemsToPlay[startIndex] || itemsToPlay[0]
  if (targetItem) {
    addToHistory(targetItem.url, targetItem.title || undefined)
  }

  return {
    playlist: name,
    playing: firstQueueItem,
    queueSize: itemsToPlay.length,
    queueRevision: stateRevision(listQueue()),
  }
}

export const playCmd: CommandModule = {
  command: "play <name> [index]",
  describe: "Play a playlist starting at a 1-based item index or --id",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("index", {
        description: "Start at item number (1-based)",
        type: "number",
      })
      .option("id", {
        description: "Start at playlist item stable ID",
        type: "number",
      })
      .option("video", {
        description: "Play with video (default: audio only)",
        type: "boolean",
        default: false,
        alias: "v",
      })
      .option("shuffle", {
        description: "Shuffle before playing",
        type: "boolean",
        default: false,
      }),
  handler: async (argv) => {
    const name = argv.name as string
    if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    const items = getPlaylistItems(name)
    if (items.length === 0) {
      throw notFound(`Playlist "${name}" is empty`, "Add items with `ytcli playlist add <name> <url>` first.")
    }

    let itemsToPlay = [...items]
    const shouldShuffle = Boolean(argv.shuffle) || isShuffleEnabled()
    if (shouldShuffle) {
      itemsToPlay = seededShuffle(itemsToPlay, getSeed())
    }

    let startIndex = 0
    if (argv.id !== undefined) {
      const index = itemsToPlay.findIndex((item) => item.id === argv.id)
      if (index < 0) throw notFound(`Playlist item id ${argv.id} not found in "${name}"`)
      startIndex = index
    } else if (argv.index !== undefined) {
      const index = parsePositiveInt(argv.index, "Playlist index")
      if (index > itemsToPlay.length) {
        throw validationError(`Invalid playlist index: ${index}`, `Choose 1-${itemsToPlay.length}.`)
      }
      startIndex = index - 1
    }

    checkRevision(argv, stateRevision(listQueue()))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "playlist.play",
        playlist: name,
        playing: itemsToPlay[startIndex],
        startIndex: startIndex + 1,
        queueSize: itemsToPlay.length,
        shuffled: shouldShuffle,
        video: Boolean(argv.video),
        queueRevision: stateRevision(listQueue()),
      })
      return
    }

    const result = await playItems(name, itemsToPlay, startIndex, Boolean(argv.video))
    emitSuccess(argv, { ...result, shuffled: shouldShuffle }, `Playing playlist "${name}": ${result.playing.title || result.playing.url}`)
  },
}

export const pickCmd: CommandModule = {
  command: "pick [index]",
  describe: "Play from the last browsed playlist or an explicit playlist/--id",
  builder: (yargs) =>
    yargs
      .positional("index", {
        description: "Item number from `ytcli playlist browse <name>` or --playlist",
        type: "number",
      })
      .option("playlist", {
        description: "Explicit playlist name",
        type: "string",
        alias: "name",
      })
      .option("id", {
        description: "Playlist item stable ID",
        type: "number",
      })
      .option("video", {
        description: "Play with video (default: audio only)",
        type: "boolean",
        default: false,
        alias: "v",
      }),
  handler: async (argv) => {
    const explicitPlaylist = (argv.playlist || argv.name) as string | undefined
    let name: string
    let items: PlaylistItem[]

    if (explicitPlaylist) {
      name = explicitPlaylist
      if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
      items = getPlaylistItems(name)
    } else if (argv.id !== undefined) {
      if (typeof argv.id !== "number") throw validationError("--id must be a numeric playlist item ID")
      const found = findPlaylistItemById(argv.id)
      if (!found) throw notFound(`Playlist item id ${argv.id} not found`)
      name = found.playlist.name
      items = getPlaylistItems(name)
    } else {
      const cache = readJsonCache<PlaylistCachePayload>(getPlaylistCachePath())
      if (!cache || !cache.items || cache.items.length === 0) {
        throw validationError(
          "No playlist browse cache available",
          "Run `ytcli playlist browse <name>`, or pass --playlist <name> or --id <itemId>.",
        )
      }
      if (cache.cacheId !== playlistCacheId(cache.name)) {
        throw validationError("Playlist cache is invalid", "Run `ytcli playlist browse <name>` again.")
      }
      name = cache.name
      if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`)
      items = getPlaylistItems(name)
    }

    if (items.length === 0) {
      throw notFound(`Playlist "${name}" is empty`, "Add items with `ytcli playlist add <name> <url>` first.")
    }

    let index: number
    if (argv.id !== undefined) {
      index = items.findIndex((item) => item.id === argv.id)
      if (index < 0) throw notFound(`Playlist item id ${argv.id} not found in "${name}"`)
    } else if (argv.index !== undefined) {
      const wanted = parsePositiveInt(argv.index, "Playlist index")
      if (wanted > items.length) {
        throw validationError(`Invalid playlist index: ${wanted}`, `Choose 1-${items.length}.`)
      }
      index = wanted - 1
    } else {
      throw usageError("Specify an item number or --id", "Example: ytcli playlist pick 1 --playlist favorites")
    }

    checkRevision(argv, stateRevision(listQueue()))
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "playlist.pick",
        playlist: name,
        playing: items[index],
        startIndex: index + 1,
        queueSize: items.length,
        video: Boolean(argv.video),
        queueRevision: stateRevision(listQueue()),
      })
      return
    }

    const result = await playItems(name, items, index, Boolean(argv.video))
    emitSuccess(argv, result, `Playing playlist "${name}": ${result.playing.title || result.playing.url}`)
  },
}
