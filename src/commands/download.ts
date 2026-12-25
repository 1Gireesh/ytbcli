import type { CommandModule } from "yargs"
import { homedir } from "os"
import { current as currentQueue } from "../db/queue"
import { getHistoryItems } from "../db/history"
import { getPlaylist, getPlaylistItems } from "../db/playlists"
import { downloadAudio } from "../ytdlp"
import { parseSelection } from "./selection"
import {
  emitSuccess,
  getTimeoutMs,
  isDryRun,
  notFound,
  registerCommands,
} from "../cli/runtime"

function defaultMusicDir(): string {
  return `${homedir()}/Music`
}

function pickUrls(items: Array<{ url: string }>, selection?: string): string[] {
  if (items.length === 0) return []
  const indexes = parseSelection(selection || "all", items.length)
  return indexes.map((i) => items[i]!.url).filter(Boolean)
}

const currentCmd: CommandModule = {
  command: "current",
  describe: "Download the currently playing item as mp3",
  builder: (yargs) =>
    yargs.option("output", {
      description: "Output directory",
      type: "string",
      default: defaultMusicDir(),
      alias: "o",
    }),
  handler: async (argv) => {
    const item = currentQueue()
    if (!item) {
      throw notFound("Nothing is currently playing", "Play a video first or use `ytcli download history`.")
    }
    const output = argv.output as string
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "download.current",
        urls: [item.url],
        count: 1,
        output,
        source: "current",
      })
      return
    }
    await downloadAudio([item.url], { outputDir: output, timeoutMs: getTimeoutMs(10 * 60 * 1000) })
    emitSuccess(argv, {
      downloaded: 1,
      output,
      source: "current",
      url: item.url,
    })
  },
}

const historyCmd: CommandModule = {
  command: "history [items]",
  describe: "Download history items as mp3 (default: all in current window)",
  builder: (yargs) =>
    yargs
      .positional("items", {
        description: "Selection: all | 1,3,5-8",
        type: "string",
      })
      .option("limit", {
        description: "History window size",
        type: "number",
        default: 50,
      })
      .option("offset", {
        description: "History offset",
        type: "number",
        default: 0,
      })
      .option("output", {
        description: "Output directory",
        type: "string",
        default: defaultMusicDir(),
        alias: "o",
      }),
  handler: async (argv) => {
    const items = getHistoryItems(argv.limit as number, argv.offset as number)
    if (items.length === 0) {
      throw notFound("No history items available", "Play something first to build history.")
    }
    const urls = pickUrls(items, argv.items as string | undefined)
    const output = argv.output as string
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "download.history",
        urls,
        count: urls.length,
        output,
        source: "history",
      })
      return
    }
    await downloadAudio(urls, { outputDir: output, timeoutMs: getTimeoutMs(10 * 60 * 1000) })
    emitSuccess(argv, {
      downloaded: urls.length,
      output,
      source: "history",
    })
  },
}

const playlistCmd: CommandModule = {
  command: "playlist <name> [items]",
  describe: "Download playlist items as mp3 (default: whole playlist)",
  builder: (yargs) =>
    yargs
      .positional("name", {
        description: "Playlist name",
        type: "string",
      })
      .positional("items", {
        description: "Selection: all | 1,3,5-8",
        type: "string",
      })
      .option("output", {
        description: "Output directory",
        type: "string",
        default: defaultMusicDir(),
        alias: "o",
      }),
  handler: async (argv) => {
    const name = argv.name as string
    if (!getPlaylist(name)) throw notFound(`Playlist "${name}" not found`, "List playlists with `ytcli playlist names`.")
    const items = getPlaylistItems(name)
    if (items.length === 0) throw notFound(`Playlist "${name}" is empty`)
    const urls = pickUrls(items, argv.items as string | undefined)
    const output = argv.output as string
    if (isDryRun(argv)) {
      emitSuccess(argv, {
        dryRun: true,
        action: "download.playlist",
        urls,
        count: urls.length,
        output,
        source: "playlist",
        playlist: name,
      })
      return
    }
    await downloadAudio(urls, { outputDir: output, timeoutMs: getTimeoutMs(10 * 60 * 1000) })
    emitSuccess(argv, {
      downloaded: urls.length,
      output,
      source: "playlist",
      playlist: name,
    })
  },
}

const command: CommandModule = {
  command: "download <action>",
  describe: "Download songs as mp3 via yt-dlp",
  builder: (yargs) =>
    registerCommands(yargs, [currentCmd, historyCmd, playlistCmd])
      .demandCommand(1, "Specify a download action"),
  handler: () => {},
}

export default command
