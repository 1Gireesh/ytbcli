import type { CommandModule } from "yargs"
import { createPlaylist, deletePlaylist, renamePlaylist, copyPlaylist, getPlaylist, listPlaylists, mergePlaylists, findDuplicates, deduplicatePlaylist, getPlaylistStats, getPlaylistItems } from "../../db/playlists"
import {
  conflictError,
  emitList,
  emitSuccess,
  isDryRun,
  notFound,
  outputFormat,
  requireConfirmation,
  stateRevision,
  validationError,
} from "../../cli/runtime"

export const createCmd: CommandModule = {
  command: "create <name>",
  describe: "Create a new playlist",
  builder: (yargs) =>
    yargs.positional("name", {
      description: "Playlist name",
      type: "string",
    }),
  handler: (argv) => {
    const name = argv.name as string
    if (!name.trim()) throw validationError("Playlist name cannot be empty")
    if (getPlaylist(name)) throw conflictError(`Playlist "${name}" already exists`, "Choose another name or use an existing playlist.")
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.create", playlist: { name } })
      return
    }
    const playlist = createPlaylist(name)
    emitSuccess(argv, playlist, `Created playlist "${name}"`)
  },
}

export const deleteCmd: CommandModule = {
  command: "delete <name>",
  describe: "Delete a playlist",
  builder: (yargs) =>
    yargs.positional("name", {
      description: "Playlist name",
      type: "string",
    }),
  handler: async (argv) => {
    const name = argv.name as string
    const playlist = getPlaylist(name)
    if (!playlist) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.delete", playlist: { id: playlist.id, name } })
      return
    }
    await requireConfirmation(argv, `Delete playlist "${name}"${playlist ? ` (id ${playlist.id})` : ""}?`)
    const result = deletePlaylist(name)
    if (!result) throw notFound(`Playlist "${name}" not found`)
    emitSuccess(argv, { deleted: { id: playlist.id, name } }, `Deleted playlist "${name}"`)
  },
}

export const renameCmd: CommandModule = {
  command: "rename <old> <new>",
  describe: "Rename a playlist",
  builder: (yargs) =>
    yargs
      .positional("old", {
        description: "Current playlist name",
        type: "string",
      })
      .positional("new", {
        description: "New playlist name",
        type: "string",
      }),
  handler: (argv) => {
    const oldName = argv.old as string
    const newName = argv.new as string
    if (!newName.trim()) throw validationError("New playlist name cannot be empty")
    const playlist = getPlaylist(oldName)
    if (!playlist) throw notFound(`Playlist "${oldName}" not found`, "List playlists with `ytcli playlist names`.")
    if (oldName !== newName && getPlaylist(newName)) {
      throw conflictError(`Playlist "${newName}" already exists`, "Choose a different destination name.")
    }
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.rename", from: oldName, to: newName, playlistId: playlist.id })
      return
    }
    const result = renamePlaylist(oldName, newName)
    if (!result) throw notFound(`Playlist "${oldName}" not found`)
    emitSuccess(argv, { id: playlist.id, from: oldName, to: newName }, `Renamed "${oldName}" to "${newName}"`)
  },
}

export const copyCmd: CommandModule = {
  command: "copy <source> <dest>",
  describe: "Copy a playlist to a new name",
  builder: (yargs) =>
    yargs
      .positional("source", {
        description: "Source playlist name",
        type: "string",
      })
      .positional("dest", {
        description: "Destination playlist name",
        type: "string",
      }),
  handler: (argv) => {
    const source = argv.source as string
    const dest = argv.dest as string
    if (!dest.trim()) throw validationError("Destination playlist name cannot be empty")
    const sourcePlaylist = getPlaylist(source)
    if (!sourcePlaylist) throw notFound(`Playlist "${source}" not found`, "List playlists with `ytcli playlist names`.")
    if (getPlaylist(dest)) throw conflictError(`Playlist "${dest}" already exists`, "Choose a different destination name.")
    const count = getPlaylistItems(source).length
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.copy", source, dest, items: count })
      return
    }
    const result = copyPlaylist(source, dest)
    if (!result) throw notFound(`Playlist "${source}" not found`)
    const created = getPlaylist(dest)
    emitSuccess(argv, { source, dest, id: created?.id, items: count }, `Copied "${source}" to "${dest}" (${count} items)`)
  },
}

export const listCmd: CommandModule = {
  command: "names",
  describe: "List all playlist names",
  builder: (yargs) =>
    yargs
      .option("plain", {
        description: "Output one playlist name per line",
        type: "boolean",
        default: false,
      })
      .option("limit", {
        description: "Maximum playlists to return",
        type: "number",
        default: 100,
      })
      .option("offset", {
        description: "Pagination offset",
        type: "number",
        default: 0,
      }),
  handler: (argv) => {
    const limit = Number(argv.limit)
    const offset = Number(argv.offset)
    if (!Number.isInteger(limit) || limit < 0) throw validationError("--limit must be a non-negative integer")
    if (!Number.isInteger(offset) || offset < 0) throw validationError("--offset must be a non-negative integer")
    const playlists = listPlaylists()
    const page = playlists.slice(offset, offset + limit)
    const plain = Boolean(argv.plain) && outputFormat(argv as Record<string, unknown>) === "table"
    emitList(argv, page, {
      total: playlists.length,
      offset,
      limit,
      human: plain ? (items) => items.forEach((playlist) => console.log(playlist.name)) : undefined,
    })
  },
}

export const infoCmd: CommandModule = {
  command: "info <name>",
  describe: "Show playlist details",
  builder: (yargs) =>
    yargs.positional("name", {
      description: "Playlist name",
      type: "string",
    }),
  handler: (argv) => {
    const name = argv.name as string
    const playlist = getPlaylist(name)
    if (!playlist) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    const stats = getPlaylistStats(name)
    emitSuccess(argv, { ...playlist, ...stats, revision: stateRevision(getPlaylistItems(name)) })
  },
}

export const mergeCmd: CommandModule = {
  command: "merge <source> <dest>",
  describe: "Merge source playlist into destination",
  builder: (yargs) =>
    yargs
      .positional("source", {
        description: "Source playlist to merge from",
        type: "string",
      })
      .positional("dest", {
        description: "Destination playlist to merge into",
        type: "string",
      }),
  handler: (argv) => {
    const source = argv.source as string
    const dest = argv.dest as string
    if (!getPlaylist(source)) throw notFound(`Playlist "${source}" not found`)
    if (!getPlaylist(dest)) throw notFound(`Playlist "${dest}" not found`)
    const merged = getPlaylistItems(source).length
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.merge", source, dest, wouldMerge: merged })
      return
    }
    const result = mergePlaylists(source, dest)
    if (!result) throw notFound(`Playlist "${source}" or "${dest}" not found`)
    emitSuccess(argv, { source, dest, merged }, `Merged ${merged} items into "${dest}"`)
  },
}

export const duplicateCmd: CommandModule = {
  command: "duplicate <name>",
  describe: "Find duplicate videos in a playlist",
  builder: (yargs) =>
    yargs.positional("name", {
      description: "Playlist name",
      type: "string",
    }),
  handler: (argv) => {
    const name = argv.name as string
    if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    const duplicates = findDuplicates(name)
    emitList(argv, duplicates, {
      total: duplicates.length,
      extra: { playlist: name },
    })
  },
}

export const deduplicateCmd: CommandModule = {
  command: "deduplicate <name>",
  describe: "Remove duplicate videos from a playlist",
  builder: (yargs) =>
    yargs.positional("name", {
      description: "Playlist name",
      type: "string",
    }),
  handler: async (argv) => {
    const name = argv.name as string
    if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    const duplicates = findDuplicates(name)
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "playlist.deduplicate", playlist: name, wouldRemove: duplicates.length })
      return
    }
    await requireConfirmation(argv, `Remove ${duplicates.length} duplicate item(s) from playlist "${name}"?`)
    const removed = deduplicatePlaylist(name)
    emitSuccess(argv, { playlist: name, removed }, `Removed ${removed} duplicates from "${name}"`)
  },
}
