import type { CommandModule } from "yargs"
import { existsSync } from "fs"
import { join } from "path"
import { sqlite, DB_PATH } from "../db/index"
import { MpvClient } from "../mpv"
import { getTrackerLogPath, getTrackerScriptPath, isTrackerEnabled } from "../tracker/lua"
import {
  CLI_VERSION,
  EXIT_CODES,
  EXIT_CODE_DESCRIPTIONS,
  GLOBAL_OPTIONS,
  SCHEMA_VERSION,
  emitSuccess,
} from "../cli/runtime"

const COMMANDS = [
  { name: "search", description: "Search YouTube videos", args: ["query"], options: ["count"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "play", description: "Play a URL, video ID, search result index, or search cache index", args: ["target?"], options: ["url", "id", "video-id", "index", "video", "keep-queue"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "status", description: "Show playback status and queue sync state", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "current", description: "Show currently playing video", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "next", description: "Play next queue item", args: [], options: ["video"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "prev", description: "Play previous queue item", args: [], options: ["video"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "pause", description: "Toggle pause", args: [], options: [], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "stop", description: "Stop playback", args: [], options: [], readOnly: false, destructive: false, idempotent: true, requiresMpv: true },
  { name: "playlist names", description: "List playlist names", args: [], options: ["plain", "limit", "offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist create", description: "Create a playlist", args: ["name"], options: [], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist delete", description: "Delete a playlist", args: ["name"], options: [], readOnly: false, destructive: true, idempotent: false, requiresMpv: false },
  { name: "playlist rename", description: "Rename a playlist", args: ["old", "new"], options: [], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist copy", description: "Copy a playlist", args: ["source", "dest"], options: [], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist info", description: "Show playlist details and stats", args: ["name"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist merge", description: "Merge source playlist into destination", args: ["source", "dest"], options: [], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist duplicate", description: "Find duplicate videos", args: ["name"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist deduplicate", description: "Remove duplicate videos", args: ["name"], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "playlist add", description: "Add video to playlist", args: ["name", "url", "title?"], options: [], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist remove", description: "Remove playlist item by 1-based index or ID", args: ["name", "index?", "id?"], options: ["id"], readOnly: false, destructive: true, idempotent: false, requiresMpv: false },
  { name: "playlist move", description: "Move playlist item by index or ID", args: ["name", "from?", "to?"], options: ["id", "to"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist swap", description: "Swap two playlist items by index or ID", args: ["name", "index1?", "index2?"], options: ["id1", "id2"], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist list", description: "List playlist items", args: ["name"], options: ["plain", "limit", "offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist browse", description: "Browse playlist with numbers", args: ["name"], options: ["limit", "offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist search", description: "Search within playlist", args: ["name", "query"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist filter", description: "Filter playlist", args: ["name", "query"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist sort", description: "Sort playlist", args: ["name", "by"], options: ["reverse"], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist clear", description: "Clear playlist items", args: ["name"], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "playlist export", description: "Export playlist JSON", args: ["name", "file?"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "playlist import", description: "Import playlist JSON", args: ["name", "file"], options: ["replace"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "playlist play", description: "Play a playlist", args: ["name", "index?"], options: ["id", "video", "shuffle"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "playlist pick", description: "Play from last browsed playlist", args: ["index?"], options: ["id", "video"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "queue add", description: "Add URL, ID, or search result selection to queue", args: ["target?", "title?"], options: ["url", "video-id", "id", "channel", "duration"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "queue play", description: "Play queue at 1-based index", args: ["index?"], options: ["video"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "queue sync", description: "Sync queue to mpv playlist", args: [], options: [], readOnly: false, destructive: false, idempotent: true, requiresMpv: true },
  { name: "queue list", description: "List queue items", args: [], options: ["limit", "offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue current", description: "Show current queue item", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue next", description: "Show next queue item", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue prev", description: "Show previous queue item", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue peek", description: "Show next queue item without changing state", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue remove", description: "Remove queue item by index or ID", args: ["index?", "id?"], options: ["id"], readOnly: false, destructive: true, idempotent: false, requiresMpv: false },
  { name: "queue move", description: "Move queue item by indices or ID", args: ["from?", "to?"], options: ["id", "to"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "queue clear", description: "Clear queue", args: [], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "queue position", description: "Show playback position", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue set-position", description: "Set playback position in seconds", args: ["seconds"], options: [], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue repeat", description: "Get or set repeat mode", args: ["mode?"], options: [], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "queue shuffle", description: "Get or set shuffle mode", args: ["state?"], options: [], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history list", description: "List history with filtering and sorting", args: [], options: ["limit", "offset", "min-rating", "sort", "plain"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history browse", description: "Browse recent history with numbers", args: ["count?"], options: ["offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history search", description: "Search history", args: ["query"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history filter", description: "Filter history by field", args: ["query"], options: ["field"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history info", description: "Show history statistics", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history stats", description: "Show detailed history statistics", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history recent", description: "Show recently played items", args: ["count?"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history remove", description: "Remove history entry by index or ID", args: ["index?", "id?"], options: ["id"], readOnly: false, destructive: true, idempotent: false, requiresMpv: false },
  { name: "history remove-url", description: "Remove all history entries for URL", args: ["url"], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "history clear", description: "Clear all or old history", args: [], options: ["older-than"], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "history sort", description: "Sort history", args: ["by"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history channels", description: "List unique channels", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history top", description: "Show most played items", args: ["count?"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history unique", description: "Show unique history items", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history deduplicate", description: "Remove duplicate history entries", args: [], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "history play", description: "Play history entry by index or ID", args: ["index?", "id?"], options: ["id", "limit", "offset", "video", "cache"], readOnly: false, destructive: false, idempotent: false, requiresMpv: true },
  { name: "history export", description: "Export history JSON", args: ["file?"], options: ["limit"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history import", description: "Import history JSON", args: ["file"], options: ["merge"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "history backup", description: "Create history backup", args: ["file?"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "history restore", description: "Restore history from backup", args: ["file"], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "rate", description: "Rate the current or explicit target song (or list ratings when omitted)", args: ["value?", "target?"], options: ["url", "video-id"], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "rate list", description: "List ratings", args: [], options: ["min", "sort", "limit", "offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "rate get", description: "Get rating for target or current song", args: ["target?"], options: ["url", "video-id"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "rate remove", description: "Remove a rating", args: ["target?"], options: ["url", "video-id"], readOnly: false, destructive: true, idempotent: false, requiresMpv: false },
  { name: "config get", description: "Get config value", args: ["key"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "config set", description: "Set config value", args: ["key", "value"], options: [], readOnly: false, destructive: false, idempotent: true, requiresMpv: false },
  { name: "config list", description: "List config values", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "config reset", description: "Reset all or one config key", args: ["key?"], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "config path", description: "Show database path", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "config fzf-aliases", description: "Print shell aliases for fzf helpers", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "tracker stats", description: "Show aggregate watch time, play, and repeat totals", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "tracker list", description: "List tracked media statistics", args: [], options: ["sort", "query", "limit", "offset"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "tracker show", description: "Show tracked media details and recent events", args: ["target?"], options: ["id", "url", "video-id", "events"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "tracker events", description: "Show tracker playback event logs", args: [], options: ["limit", "offset", "type", "url", "id"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },  { name: "tracker top", description: "Show top tracked media", args: ["count?"], options: ["by"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "tracker daily", description: "Show daily watch/play/repeat totals", args: ["days?"], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "tracker clear", description: "Clear tracked statistics and event logs", args: [], options: [], readOnly: false, destructive: true, idempotent: true, requiresMpv: false },
  { name: "tracker status", description: "Show tracker configuration and pending log state", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "export", description: "Export database sections to JSON", args: ["file?"], options: ["include"], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "import", description: "Import database sections from JSON", args: ["file"], options: ["include", "merge"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "download current", description: "Download currently playing item as mp3", args: [], options: ["output"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "download history", description: "Download history items as mp3", args: ["items?"], options: ["limit", "offset", "output"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "download playlist", description: "Download playlist items as mp3", args: ["name", "items?"], options: ["output"], readOnly: false, destructive: false, idempotent: false, requiresMpv: false },
  { name: "schema", description: "Output machine-readable command schema", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "capabilities", description: "Report version, features, paths, and dependency availability", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
  { name: "doctor", description: "Diagnose database, dependency, and socket health", args: [], options: [], readOnly: true, destructive: false, idempotent: true, requiresMpv: false },
] as const

export function getSchema() {
  return {
    schemaVersion: SCHEMA_VERSION,
    binary: "ytcli",
    version: CLI_VERSION,
    outputEnvelope: {
      success: { ok: true, data: "command-specific", meta: { schemaVersion: SCHEMA_VERSION, version: CLI_VERSION } },
      error: { ok: false, error: { code: "string", message: "string", hint: "optional string" }, meta: { schemaVersion: SCHEMA_VERSION, version: CLI_VERSION } },
    },
    globalOptions: GLOBAL_OPTIONS,
    exitCodes: EXIT_CODE_DESCRIPTIONS,
    commands: COMMANDS,
  }
}

export const schemaCmd: CommandModule = {
  command: "schema",
  describe: "Output machine-readable command schema",
  handler: (argv) => {
    emitSuccess(argv, getSchema())
  },
}

function binaryPath(name: string): string | null {
  return Bun.which(name)
}

export const capabilitiesCmd: CommandModule = {
  command: "capabilities",
  describe: "Report version, features, paths, and dependencies",
  handler: (argv) => {
    const mpv = binaryPath("mpv")
    const ytdlp = binaryPath("yt-dlp")
    emitSuccess(argv, {
      version: CLI_VERSION,
      schemaVersion: SCHEMA_VERSION,
      outputFormats: ["table", "json", "jsonl"],
      features: {
        jsonEnvelope: true,
        jsonl: true,
        dryRun: true,
        stableIds: true,
        revisionChecks: true,
        sessionCaches: true,
        tracker: true,
        mcp: false,
      },
      paths: {
        database: DB_PATH,
        mpvSocket: process.env.MPV_SOCKET || "/tmp/mpvsocket",
        trackerScript: getTrackerScriptPath(),
        trackerLog: getTrackerLogPath(),
      },
      dependencies: {
        mpv: { available: Boolean(mpv), path: mpv },
        ytDlp: { available: Boolean(ytdlp), path: ytdlp },
      },
      environment: {
        YTCLI_DB_PATH: process.env.YTCLI_DB_PATH || null,
        YTCLI_SESSION: process.env.YTCLI_SESSION || null,
        YTCLI_MPV_AUTOSTART: process.env.YTCLI_MPV_AUTOSTART || null,
        MPV_SOCKET: process.env.MPV_SOCKET || null,
      },
    })
  },
}

async function socketReachable(path: string): Promise<boolean> {
  if (!existsSync(path)) return false
  const client = new MpvClient({ socketPath: path })
  try {
    await client.connect()
    client.disconnect()
    return true
  } catch {
    return false
  }
}

export const doctorCmd: CommandModule = {
  command: "doctor",
  describe: "Diagnose database, dependency, and socket health",
  handler: async (argv) => {
    const socket = process.env.MPV_SOCKET || "/tmp/mpvsocket"
    const mpv = binaryPath("mpv")
    const ytdlp = binaryPath("yt-dlp")
    const tables = new Set(
      (sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name),
    )
    const requiredTables = ["playlists", "playlist_items", "queue", "playback_state", "history", "config", "ratings", "media_stats", "tracker_events", "tracker_daily"]
    const missingTables = requiredTables.filter((t) => !tables.has(t))
    const socketUp = await socketReachable(socket)
    const trackerEnabled = isTrackerEnabled()

    const checks = [
      {
        name: "database",
        ok: missingTables.length === 0,
        message: missingTables.length === 0 ? `database ready at ${DB_PATH} (WAL)` : `missing tables: ${missingTables.join(", ")}`,
        ...(missingTables.length > 0 ? { hint: "Re-run any ytcli command to initialize the schema." } : {}),
      },
      {
        name: "mpv_binary",
        ok: Boolean(mpv),
        message: mpv ? `found at ${mpv}` : "mpv not found on PATH",
        ...(mpv ? {} : { hint: "Install mpv or add it to PATH." }),
      },
      {
        name: "yt_dlp_binary",
        ok: Boolean(ytdlp),
        message: ytdlp ? `found at ${ytdlp}` : "yt-dlp not found on PATH",
        ...(ytdlp ? {} : { hint: "Install yt-dlp or add it to PATH." }),
      },
      {
        name: "tracker",
        ok: tables.has("media_stats") && tables.has("tracker_events") && tables.has("tracker_daily"),
        message: trackerEnabled
          ? `enabled (lua log at ${getTrackerLogPath()})`
          : "disabled via config tracker.enabled=false",
        details: { enabled: trackerEnabled, script: getTrackerScriptPath(), log: getTrackerLogPath() },
      },
      {
        name: "mpv_socket",
        ok: true,
        message: socketUp ? `connected to ${socket}` : `not running (${socket}); mpv will auto-start on playback unless --no-autostart`,
        details: { running: socketUp, socket },
      },
    ]
    const healthy = checks.every((c) => c.ok)
    emitSuccess(argv, {
      healthy,
      checks,
      database: join(DB_PATH),
      version: CLI_VERSION,
    })
  },
}

export const metaCommands: CommandModule[] = [schemaCmd, capabilitiesCmd, doctorCmd]
