import type { CommandModule } from "yargs"
import { writeFileSync } from "fs"
import { getExportData, importData, ALL_SECTIONS, type ExportSection, type ExportData } from "../db/export"
import {
  emitSuccess,
  isDryRun,
  parseJsonFile,
  requireConfirmation,
  validationError,
} from "../cli/runtime"

function parseInclude(input: unknown): ExportSection[] {
  if (input === undefined) return [...ALL_SECTIONS]
  const raw = Array.isArray(input)
    ? input.map(String)
    : String(input).split(",").map((part) => part.trim()).filter(Boolean)
  const invalid = raw.filter((section) => !ALL_SECTIONS.includes(section as ExportSection))
  if (invalid.length > 0) {
    throw validationError(
      `Invalid include section(s): ${invalid.join(", ")}`,
      `Valid sections: ${ALL_SECTIONS.join(", ")}`,
    )
  }
  return Array.from(new Set(raw)) as ExportSection[]
}

function sectionCount(value: unknown): number {
  if (Array.isArray(value)) return value.length
  if (value && typeof value === "object") {
    const tracker = value as { media?: unknown[]; events?: unknown[]; daily?: unknown[] }
    if (Array.isArray(tracker.media) || Array.isArray(tracker.events) || Array.isArray(tracker.daily)) {
      return (tracker.media?.length || 0) + (tracker.events?.length || 0) + (tracker.daily?.length || 0)
    }
  }
  return 0
}

export const exportAllCmd: CommandModule = {
  command: "export [file]",
  describe: "Export all data to JSON file or stdout",
  builder: (yargs) =>
    yargs
      .positional("file", {
        description: "Output file path",
        type: "string",
      })
      .option("include", {
        description: `Data sections to include (comma-separated: ${ALL_SECTIONS.join(", ")})`,
        type: "string",
      }),
  handler: (argv) => {
    const include = parseInclude(argv.include)
    const file = argv.file as string | undefined
    const data = getExportData(include)
    if (!file) {
      emitSuccess(argv, data)
      return
    }
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "export",
        file,
        include,
        counts: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, sectionCount(value)])),
      })
      return
    }
    writeFileSync(file, JSON.stringify(data, null, 2))
    emitSuccess(
      argv,
      {
        file,
        include,
        counts: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, sectionCount(value)])),
      },
      `Exported to ${file}`,
    )
  },
}

export const importAllCmd: CommandModule = {
  command: "import <file>",
  describe: "Import data from JSON file",
  builder: (yargs) =>
    yargs
      .positional("file", {
        description: "Input file path",
        type: "string",
      })
      .option("include", {
        description: `Data sections to import (comma-separated: ${ALL_SECTIONS.join(", ")})`,
        type: "string",
      })
      .option("merge", {
        description: "Merge with existing data",
        type: "boolean",
        default: false,
      }),
  handler: async (argv) => {
    const file = argv.file as string
    const include = parseInclude(argv.include)
    const merge = Boolean(argv.merge)
    const raw = parseJsonFile(file)
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw validationError("Import file must contain a JSON object with data sections")
    }
    const data = raw as ExportData
    const preview = importData(data, { merge, include, dryRun: true })
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "import",
        file,
        include,
        merge,
        wouldImport: preview.imported,
      })
      return
    }
    if (!merge) {
      await requireConfirmation(argv, "Import without --merge replaces existing data in selected sections?")
    }
    const result = importData(data, { merge, include })
    emitSuccess(
      argv,
      { file, include, merge, imported: result.imported },
      `Imported ${result.imported} items`,
    )
  },
}
