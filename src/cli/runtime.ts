import type { Argv, CommandModule } from "yargs"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline/promises"
import { stdin as input, stdout as output } from "node:process"
import { ingestTrackerLog } from "../tracker/ingest"

export const CLI_VERSION = "1.0.0"
export const SCHEMA_VERSION = 1

export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  VALIDATION: 4,
  DEPENDENCY: 5,
  NETWORK: 6,
  BUSY: 7,
  CONFLICT: 7,
} as const

export type OutputFormat = "table" | "json" | "jsonl"

export class CliError extends Error {
  code: string
  exitCode: number
  hint?: string
  details?: unknown

  constructor(
    code: string,
    message: string,
    exitCode: number = EXIT_CODES.ERROR,
    options: { hint?: string; details?: unknown } = {},
  ) {
    super(message)
    this.name = "CliError"
    this.code = code
    this.exitCode = exitCode
    this.hint = options.hint
    this.details = options.details
  }
}

export function usageError(message: string, hint?: string): CliError {
  return new CliError("USAGE", message, EXIT_CODES.USAGE, { hint })
}

export function notFound(message: string, hint?: string): CliError {
  return new CliError("NOT_FOUND", message, EXIT_CODES.NOT_FOUND, { hint })
}

export function validationError(message: string, hint?: string): CliError {
  return new CliError("VALIDATION_ERROR", message, EXIT_CODES.VALIDATION, { hint })
}

export function dependencyError(message: string, hint?: string): CliError {
  return new CliError("DEPENDENCY_ERROR", message, EXIT_CODES.DEPENDENCY, { hint })
}

export function networkError(message: string, hint?: string): CliError {
  return new CliError("NETWORK_ERROR", message, EXIT_CODES.NETWORK, { hint })
}

export function conflictError(message: string, hint?: string): CliError {
  return new CliError("CONFLICT", message, EXIT_CODES.CONFLICT, { hint })
}

export const GLOBAL_OPTIONS = {
  json: {
    description: "Output machine-readable JSON envelope",
    type: "boolean" as const,
    default: false,
  },
  format: {
    description: "Output format: table, json, or jsonl",
    type: "string" as const,
    choices: ["table", "json", "jsonl"] as const,
  },
  compact: {
    description: "Emit compact single-line JSON",
    type: "boolean" as const,
    default: false,
  },
  fields: {
    description: "Comma-separated fields to include in JSON items",
    type: "string" as const,
  },
  "dry-run": {
    description: "Preview changes without mutating state",
    type: "boolean" as const,
    default: false,
  },
  "no-input": {
    description: "Never prompt for input",
    type: "boolean" as const,
    default: false,
  },
  yes: {
    description: "Confirm destructive operations non-interactively",
    type: "boolean" as const,
    default: false,
  },
  force: {
    description: "Alias for --yes",
    type: "boolean" as const,
    default: false,
  },
  quiet: {
    description: "Suppress human progress messages",
    type: "boolean" as const,
    default: false,
  },
  timeout: {
    description: "Network/dependency timeout in seconds",
    type: "number" as const,
  },
  session: {
    description: "Session namespace for caches (or YTCLI_SESSION)",
    type: "string" as const,
  },
  seed: {
    description: "Seed for deterministic shuffle",
    type: "number" as const,
  },
  "no-autostart": {
    description: "Do not start mpv automatically",
    type: "boolean" as const,
    default: false,
  },
  "if-revision": {
    description: "Fail if current state revision differs",
    type: "string" as const,
  },
} as const

export const EXIT_CODE_DESCRIPTIONS = {
  "0": "success",
  "1": "internal error",
  "2": "usage / unknown command or option",
  "3": "not found",
  "4": "validation / confirmation failure",
  "5": "dependency failure (mpv, yt-dlp, database)",
  "6": "network error / timeout",
  "7": "busy or conflict",
} as const

type CliArgv = Record<string, unknown>

let runtimeSession: string | undefined
let runtimeTimeoutMs: number | undefined
let runtimeSeed: number | undefined
let runtimeMpvAutostartDisabled = false
let runtimeDryRun = false

export function configureGlobal(argv: CliArgv): void {
  runtimeSession = (argv.session as string | undefined) || process.env.YTCLI_SESSION || undefined
  if (runtimeSession) process.env.YTCLI_SESSION = runtimeSession
  runtimeTimeoutMs = typeof argv.timeout === "number" ? Math.max(0, argv.timeout * 1000) : undefined
  runtimeSeed = typeof argv.seed === "number" ? argv.seed : undefined
  runtimeMpvAutostartDisabled =
    Boolean(argv.noAutostart || argv["no-autostart"]) ||
    process.env.YTCLI_MPV_AUTOSTART === "0"
  runtimeDryRun = Boolean(argv.dryRun || argv["dry-run"])
}

export function getSession(): string | undefined {
  return runtimeSession || process.env.YTCLI_SESSION || undefined
}

export function getTimeoutMs(defaultMs?: number): number | undefined {
  return runtimeTimeoutMs ?? defaultMs
}

export function getSeed(): number | undefined {
  return runtimeSeed
}

export function isMpvAutostartDisabled(): boolean {
  return runtimeMpvAutostartDisabled || process.env.YTCLI_MPV_AUTOSTART === "0"
}

export function outputFormat(argv?: CliArgv): OutputFormat {
  const raw = argv || {}
  if (raw.json) return "json"
  const fmt = raw.format as string | undefined
  if (fmt === "json" || fmt === "jsonl" || fmt === "table") return fmt
  return wantsMachineOutputFromProcess()
}

function wantsMachineOutputFromProcess(): OutputFormat {
  const args = process.argv.slice(2)
  if (args.includes("--json")) return "json"
  const idx = args.findIndex((a) => a === "--format")
  if (idx >= 0) {
    const next = args[idx + 1]
    if (next === "json" || next === "jsonl" || next === "table") return next
  }
  const eq = args.find((a) => a.startsWith("--format="))
  if (eq) {
    const val = eq.slice("--format=".length)
    if (val === "json" || val === "jsonl" || val === "table") return val
  }
  return "table"
}

function isMachineFormat(format: OutputFormat): boolean {
  return format === "json" || format === "jsonl"
}

export function normalizeOutput(value: unknown): unknown {
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
      return `${value.replace(" ", "T")}Z`
    }
    return value
  }
  if (Array.isArray(value)) return value.map(normalizeOutput)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value)) {
      out[key] = normalizeOutput(val)
    }
    return out
  }
  return value
}

function parseFields(fields?: string): string[] {
  if (!fields) return []
  return fields
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean)
}

function pickPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".")
  let current: unknown = obj
  for (const part of parts) {
    if (!current || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function selectObjectFields(item: unknown, fields: string[]): unknown {
  if (fields.length === 0 || !item || typeof item !== "object" || Array.isArray(item)) return item
  const out: Record<string, unknown> = {}
  for (const field of fields) {
    const value = pickPath(item as Record<string, unknown>, field)
    if (value !== undefined) {
      out[field] = value
    }
  }
  return out
}

export function applyFieldSelection(data: unknown, fieldsInput?: string): unknown {
  const fields = parseFields(fieldsInput)
  if (fields.length === 0) return data
  if (Array.isArray(data)) {
    return data.map((item) => selectObjectFields(item, fields))
  }
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>
    if (Array.isArray(obj.items)) {
      return {
        ...obj,
        items: obj.items.map((item) => selectObjectFields(item, fields)),
      }
    }
    return selectObjectFields(obj, fields)
  }
  return data
}

function envelopeMeta(_argv: CliArgv, extraMeta?: Record<string, unknown>): Record<string, unknown> {
  const session = getSession()
  return {
    schemaVersion: SCHEMA_VERSION,
    version: CLI_VERSION,
    ...(session ? { session } : {}),
    ...(extraMeta || {}),
  }
}

function compactFromProcess(): boolean {
  const args = process.argv.slice(2)
  return args.includes("--compact") || args.includes("--compact=true")
}

function writeJsonLine(value: unknown): void {
  console.log(JSON.stringify(value))
}

export function emitSuccess(
  argv: CliArgv,
  data: unknown,
  human?: string | ((data: unknown) => void),
  extraMeta?: Record<string, unknown>,
): void {
  const format = outputFormat(argv)
  const fields = applyFieldSelection(normalizeOutput(data), argv.fields as string | undefined)
  const meta = envelopeMeta(argv, extraMeta)

  if (format === "json") {
    const envelope = { ok: true, data: fields, meta }
    console.log(argv.compact ? JSON.stringify(envelope) : JSON.stringify(envelope, null, 2))
    return
  }

  if (format === "jsonl") {
    if (Array.isArray(fields)) {
      for (const item of fields) writeJsonLine({ type: "item", data: item })
      writeJsonLine({ type: "summary", ok: true, total: fields.length, meta })
      return
    }
    if (fields && typeof fields === "object" && Array.isArray((fields as Record<string, unknown>).items)) {
      const obj = fields as Record<string, unknown>
      const items = obj.items as unknown[]
      for (const item of items) writeJsonLine({ type: "item", data: item })
      const summary: Record<string, unknown> = { type: "summary", ok: true, count: items.length, meta }
      for (const key of Object.keys(obj)) {
        if (key !== "items") summary[key] = obj[key]
      }
      writeJsonLine(summary)
      return
    }
    writeJsonLine({ ok: true, data: fields, meta })
    return
  }

  if (typeof human === "function") {
    if (!argv.quiet) human(fields)
    return
  }
  if (typeof human === "string") {
    if (!argv.quiet) console.log(human)
    return
  }
  if (!argv.quiet) console.log(JSON.stringify(fields, null, 2))
}

export function emitList<T>(
  argv: CliArgv,
  items: T[],
  options: {
    total?: number
    offset?: number
    limit?: number
    nextCursor?: string | null
    extra?: Record<string, unknown>
    human?: (items: T[]) => void
    extraMeta?: Record<string, unknown>
  } = {},
): void {
  const offset = options.offset ?? 0
  const limit = options.limit ?? items.length
  const total = options.total ?? items.length
  const nextOffset = offset + items.length
  const nextCursor =
    options.nextCursor !== undefined
      ? options.nextCursor
      : nextOffset < total
        ? String(nextOffset)
        : null
  const data = {
    items,
    total,
    offset,
    limit,
    nextCursor,
    ...(options.extra || {}),
  }
  const human = options.human || ((list: T[]) => console.log(JSON.stringify(list, null, 2)))
  emitSuccess(argv, data, (processed) => {
    const list = (processed as { items?: T[] })?.items
    if (Array.isArray(list)) human(list)
  }, options.extraMeta)
}

export function emitError(err: unknown, argv?: CliArgv): void {
  const parsedArgv = argv || {}
  const format = outputFormat(parsedArgv)
  const compact = Boolean(parsedArgv.compact) || compactFromProcess()
  const cliErr = toCliError(err)
  const errorPayload = {
    code: cliErr.code,
    message: cliErr.message,
    ...(cliErr.hint ? { hint: cliErr.hint } : {}),
    ...(cliErr.details !== undefined ? { details: cliErr.details } : {}),
  }

  if (isMachineFormat(format)) {
    const envelope = {
      ok: false,
      error: errorPayload,
      meta: envelopeMeta(parsedArgv),
    }
    console.error(JSON.stringify(envelope, null, format === "json" && !compact ? 2 : 0))
  } else {
    console.error(`Error [${cliErr.code}]: ${cliErr.message}`)
    if (cliErr.hint) console.error(`Hint: ${cliErr.hint}`)
  }
}

export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err
  if (err instanceof Error) {
    const message = err.message || "Unknown error"
    if (/UNIQUE constraint failed/i.test(message)) {
      return new CliError("CONFLICT", message, EXIT_CODES.CONFLICT, {
        hint: "The resource already exists. List existing items or choose another identifier.",
      })
    }
    if (/timed? out|timeout/i.test(message)) {
      return new CliError("TIMEOUT", message, EXIT_CODES.NETWORK, {
        hint: "Increase --timeout or check your network connection.",
      })
    }
    if (/ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(message)) {
      return new CliError("NETWORK_ERROR", message, EXIT_CODES.NETWORK, {
        hint: "Check network access and retry, or increase --timeout.",
      })
    }
    return new CliError("ERROR", message, EXIT_CODES.ERROR)
  }
  return new CliError("ERROR", String(err), EXIT_CODES.ERROR)
}

export function exitCodeFor(err: unknown): number {
  return toCliError(err).exitCode
}

export function assertFound<T>(value: T | null | undefined, message: string, hint?: string): T {
  if (value === null || value === undefined) {
    throw notFound(message, hint)
  }
  return value
}

export function stateRevision(value: unknown): string {
  const input = typeof value === "string" ? value : JSON.stringify(value)
  return createHash("sha1").update(input || "").digest("hex").slice(0, 12)
}

export function checkRevision(argv: CliArgv, current: string): void {
  const expected = argv.ifRevision as string | undefined
  const expectedSnake = argv["if-revision"] as string | undefined
  const wanted = expected || expectedSnake
  if (wanted && wanted !== current) {
    throw conflictError(
      `State revision mismatch: expected ${wanted}, current is ${current}`,
      "Re-read the current state and retry with the new revision.",
    )
  }
}

export async function requireConfirmation(argv: CliArgv, message: string): Promise<void> {
  if (argv.dryRun || argv["dry-run"]) return
  if (argv.yes || argv.force) return
  if (argv.noInput || argv["no-input"] || !input.isTTY) {
    throw validationError(
      `Confirmation required: ${message}`,
      "Re-run with --yes to confirm or --dry-run to preview.",
    )
  }

  const rl = createInterface({ input, output })
  try {
    const answer = await rl.question(`${message} [y/N] `)
    if (!/^y(es)?$/i.test(answer.trim())) {
      throw new CliError("ABORTED", "Operation cancelled", EXIT_CODES.VALIDATION)
    }
  } finally {
    rl.close()
  }
}

export function isDryRun(argv: CliArgv): boolean {
  return Boolean(argv.dryRun || argv["dry-run"])
}

export function isRuntimeDryRun(): boolean {
  return runtimeDryRun
}

function wrapHandler(handler: CommandModule["handler"]): CommandModule["handler"] {
  return async (argv) => {
    configureGlobal(argv as CliArgv)
    if (!isDryRun(argv as CliArgv)) {
      try {
        ingestTrackerLog()
      } catch {}
    }
    try {
      await handler(argv)
    } catch (err) {
      emitError(err, argv as CliArgv)
      process.exitCode = exitCodeFor(err)
      process.exit(process.exitCode)
    }
  }
}

export function wrapCommandModule(mod: CommandModule): CommandModule {
  return {
    ...mod,
    handler: wrapHandler(mod.handler),
  }
}

export function registerCommands<T>(y: Argv<T>, modules: CommandModule[]): Argv<T> {
  let current = y
  for (const mod of modules) {
    current = current.command(wrapCommandModule(mod)) as Argv<T>
  }
  return current
}

export function parseJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf-8"))
  } catch (err) {
    throw new CliError(
      "INVALID_FILE",
      `Cannot read JSON file: ${path}`,
      EXIT_CODES.VALIDATION,
      {
        hint: "Check that the file exists and contains valid JSON.",
        details: err instanceof Error ? err.message : String(err),
      },
    )
  }
}
