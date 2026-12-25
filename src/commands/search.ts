import type { CommandModule } from "yargs"
import { search } from "../ytdlp"
import { getSearchCachePath, writeJsonCache } from "./cache"
import {
  emitList,
  getSession,
  isDryRun,
  validationError,
} from "../cli/runtime"

export function getSearchCachePathForSession(): string {
  return getSearchCachePath()
}

const command: CommandModule = {
  command: "search <query..>",
  describe: "Search YouTube videos",
  builder: (yargs) =>
    yargs
      .positional("query", {
        description: "Search query",
        type: "string",
        array: true,
      })
      .option("count", {
        description: "Number of results (1-50)",
        type: "number",
        default: 5,
        alias: "n",
      }),
  handler: async (argv) => {
    const query = (argv.query as string[] | string | undefined)
    const queryText = Array.isArray(query) ? query.join(" ") : String(query || "")
    if (!queryText.trim()) {
      throw validationError("A search query is required", "Run `ytcli search \"<query>\"`.")
    }
    const count = Number(argv.count)
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      throw validationError("--count must be an integer between 1 and 50")
    }

    const results = await search(queryText, count)
    if (!isDryRun(argv)) {
      writeJsonCache(getSearchCachePath(), {
        query: queryText,
        timestamp: Date.now(),
        session: getSession() || "default",
        results,
      })
    }

    const human = (items: typeof results) => {
      if (items.length === 0) {
        console.log("No results found")
        return
      }
      for (let i = 0; i < items.length; i++) {
        const r = items[i]!
        console.log(`${i + 1}. ${r.title}`)
        console.log(`   ${r.channel} | ${r.duration}`)
        console.log(`   ${r.url}`)
        console.log()
      }
      console.log("Play any result: ytcli play <number>")
    }

    emitList(argv, results, {
      total: results.length,
      offset: 0,
      limit: count,
      extra: { query: queryText, session: getSession() || "default" },
      human,
    })
  },
}

export default command
