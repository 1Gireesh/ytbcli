import type { CommandModule } from "yargs"
import {
  getPlaylistItems,
  getPlaylist,
  createPlaylist,
  addPlaylistItem,
  clearPlaylist,
} from "../../db/playlists"
import { readFileSync, writeFileSync } from "fs"
import {
  checkRevision,
  emitSuccess,
  isDryRun,
  notFound,
  parseJsonFile,
  requireConfirmation,
  stateRevision,
  validationError,
} from "../../cli/runtime"

export const exportCmd: CommandModule = {
  command: "export <name> [file]",
  describe: "Export playlist items to JSON",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("file", {
        description: "Output file path",
        type: "string",
      }),
  handler: (argv) => {
    const name = argv.name as string
    const file = argv.file as string | undefined
    if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    const items = getPlaylistItems(name)
    if (file) {
      if (isDryRun(argv)) {
        emitSuccess(argv, { dryRun: true, action: "playlist.export", playlist: name, file, count: items.length })
        return
      }
      writeFileSync(file, JSON.stringify(items, null, 2))
      emitSuccess(argv, { playlist: name, file, exported: items.length }, `Exported ${items.length} items to ${file}`)
      return
    }
    emitSuccess(argv, items)
  },
}

export const importCmd: CommandModule = {
  command: "import <name> <file>",
  describe: "Import playlist items from JSON file",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("file", {
        description: "Input file path",
        type: "string",
      })
      .option("replace", {
        description: "Replace existing playlist items",
        type: "boolean",
        default: false,
      }),
  handler: async (argv) => {
    const name = argv.name as string
    const file = argv.file as string
    const replace = Boolean(argv.replace)
    const parsed = parseJsonFile(file)
    if (!Array.isArray(parsed)) {
      throw validationError("Playlist import file must contain a JSON array", "Example: [{\"url\":\"...\",\"title\":\"...\"}]")
    }
    const data = parsed as Array<{ url?: unknown; title?: unknown }>
    if (data.length === 0) {
      throw validationError("Playlist import file contains no items")
    }
    for (let i = 0; i < data.length; i++) {
      const item = data[i]
      if (!item || typeof item.url !== "string" || !item.url.trim()) {
        throw validationError(`Invalid playlist item at index ${i}: missing url`)
      }
    }

    const existing = getPlaylist(name)
    const existingItems = existing ? getPlaylistItems(name) : []
    checkRevision(argv, existing ? stateRevision(existingItems) : stateRevision([]))

    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "playlist.import",
        playlist: name,
        file,
        wouldImport: data.length,
        replace,
        wouldClear: replace && existing ? existingItems.length : 0,
        created: !existing,
      })
      return
    }

    if (replace && existing && existingItems.length > 0) {
      await requireConfirmation(argv, `Replace ${existingItems.length} existing item(s) in playlist "${name}"?`)
    }

    if (!existing) {
      createPlaylist(name)
    }
    if (replace) {
      clearPlaylist(name)
    }
    let imported = 0
    for (const item of data) {
      addPlaylistItem(name, item.url as string, typeof item.title === "string" ? item.title : undefined)
      imported++
    }
    emitSuccess(argv, {
      playlist: name,
      file,
      imported,
      replaced: replace,
      revision: stateRevision(getPlaylistItems(name)),
    }, `Imported ${imported} items to "${name}"`)
  },
}
