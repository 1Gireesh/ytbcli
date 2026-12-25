import type { CommandModule } from "yargs"
import { exportHistory, importHistory, type HistoryItem } from "../../db/history"
import { readFileSync, writeFileSync } from "fs"
import {
  emitSuccess,
  isDryRun,
  parseJsonFile,
  requireConfirmation,
  validationError,
} from "../../cli/runtime"

function normalizeImportItems(raw: unknown): Omit<HistoryItem, "id">[] {
  if (!Array.isArray(raw)) {
    throw validationError("History import file must contain a JSON array")
  }
  const items: Omit<HistoryItem, "id">[] = []
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as Record<string, unknown>
    if (!entry || typeof entry.url !== "string" || !entry.url.trim()) {
      throw validationError(`Invalid history item at index ${i}: missing url`)
    }
    items.push({
      url: entry.url,
      title: typeof entry.title === "string" ? entry.title : null,
      channel: typeof entry.channel === "string" ? entry.channel : null,
      duration: typeof entry.duration === "number" ? entry.duration : null,
      startedAt: typeof entry.startedAt === "string" ? entry.startedAt : null,
      finishedAt: typeof entry.finishedAt === "string" ? entry.finishedAt : null,
      watchedDuration: typeof entry.watchedDuration === "number" ? entry.watchedDuration : null,
      playedAt: typeof entry.playedAt === "string" ? entry.playedAt : null,
    })
  }
  return items
}

export const exportCmd: CommandModule = {
  command: "export [file]",
  describe: "Export history to JSON file or stdout",
  builder: (yargs) =>
    yargs
      .positional("file", {
        description: "Output file path",
        type: "string",
      })
      .option("limit", {
        description: "Limit number of entries to export",
        type: "number",
      }),
  handler: (argv) => {
    const limit = argv.limit as number | undefined
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw validationError("--limit must be a positive integer")
    }
    const items = exportHistory(limit)
    const file = argv.file as string | undefined
    if (file) {
      if (isDryRun(argv)) {
        emitSuccess(argv, { dryRun: true, action: "history.export", file, count: items.length })
        return
      }
      writeFileSync(file, JSON.stringify(items, null, 2))
      emitSuccess(argv, { file, exported: items.length }, `Exported ${items.length} entries to ${file}`)
      return
    }
    emitSuccess(argv, items)
  },
}

export const importCmd: CommandModule = {
  command: "import <file>",
  describe: "Import history from JSON file",
  builder: (yargs) =>
    yargs
      .positional("file", {
        description: "Input file path",
        type: "string",
      })
      .option("merge", {
        description: "Merge with existing history",
        type: "boolean",
        default: false,
      }),
  handler: async (argv) => {
    const file = argv.file as string
    const merge = Boolean(argv.merge)
    const items = normalizeImportItems(parseJsonFile(file))
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "history.import", file, wouldImport: items.length, merge })
      return
    }
    if (!merge) {
      await requireConfirmation(argv, "Import without --merge replaces all existing history?")
    }
    const count = importHistory(items, merge)
    emitSuccess(argv, { file, imported: count, merge }, `Imported ${count} entries`)
  },
}

export const backupCmd: CommandModule = {
  command: "backup [file]",
  describe: "Create a backup of history",
  builder: (yargs) =>
    yargs.positional("file", {
      description: "Backup file path",
      type: "string",
    }),
  handler: (argv) => {
    const items = exportHistory()
    const file = (argv.file as string | undefined) || `history-backup-${Date.now()}.json`
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "history.backup", file, count: items.length })
      return
    }
    writeFileSync(file, JSON.stringify(items, null, 2))
    emitSuccess(argv, { file, entries: items.length }, `Backed up to ${file}`)
  },
}

export const restoreCmd: CommandModule = {
  command: "restore <file>",
  describe: "Restore history from backup",
  builder: (yargs) =>
    yargs.positional("file", {
      description: "Backup file path",
      type: "string",
    }),
  handler: async (argv) => {
    const file = argv.file as string
    const items = normalizeImportItems(parseJsonFile(file))
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "history.restore", file, wouldRestore: items.length })
      return
    }
    await requireConfirmation(argv, "Restore replaces all existing history?")
    const count = importHistory(items, false)
    emitSuccess(argv, { file, restored: count }, `Restored ${count} entries`)
  },
}
