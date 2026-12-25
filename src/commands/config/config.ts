import type { CommandModule } from "yargs"
import { getConfig, setConfig, listConfig, resetConfig, getConfigPath } from "../../db/config"
import {
  checkRevision,
  emitList,
  emitSuccess,
  isDryRun,
  notFound,
  requireConfirmation,
  stateRevision,
  validationError,
} from "../../cli/runtime"

export const getCmd: CommandModule = {
  command: "get <key>",
  describe: "Get a config value",
  builder: (yargs) =>
    yargs.positional("key", {
      description: "Config key to get",
      type: "string",
    }),
  handler: (argv) => {
    const key = argv.key as string
    const value = getConfig(key)
    if (value === undefined) {
      throw notFound(`Config key "${key}" not found`, "List keys with `ytcli config list`.")
    }
    emitSuccess(argv, { key, value })
  },
}

export const setCmd: CommandModule = {
  command: "set <key> <value>",
  describe: "Set a config value",
  builder: (yargs) =>
    yargs
      .positional("key", {
        description: "Config key to set",
        type: "string",
      })
      .positional("value", {
        description: "Value to set",
        type: "string",
      }),
  handler: (argv) => {
    const key = argv.key as string
    const value = argv.value as string
    if (!key.trim()) throw validationError("Config key cannot be empty")
    checkRevision(argv, stateRevision(listConfig()))
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "config.set", key, value })
      return
    }
    setConfig(key, value)
    emitSuccess(argv, { key, value }, "Set")
  },
}

export const listCmd: CommandModule = {
  command: "list",
  describe: "List all config values",
  handler: (argv) => {
    const items = listConfig()
    emitList(argv, items, {
      total: items.length,
      extra: { revision: stateRevision(items) },
    })
  },
}

export const resetCmd: CommandModule = {
  command: "reset [key]",
  describe: "Reset config to defaults (all or specific key)",
  builder: (yargs) =>
    yargs.positional("key", {
      description: "Config key to reset",
      type: "string",
    }),
  handler: async (argv) => {
    const key = argv.key as string | undefined
    const items = listConfig()
    if (key !== undefined) {
      const existing = items.find((item) => item.key === key)
      if (!existing) throw notFound(`Config key "${key}" not found`, "List keys with `ytcli config list`.")
      checkRevision(argv, stateRevision(items))
      if (isDryRun(argv)) {
        emitSuccess(argv, { dryRun: true, action: "config.reset", key, wouldReset: true })
        return
      }
      await requireConfirmation(argv, `Reset config key "${key}"?`)
      const changed = resetConfig(key)
      emitSuccess(argv, { reset: key, changed, removed: changed ? 1 : 0 }, "Reset")
      return
    }

    checkRevision(argv, stateRevision(items))
    if (isDryRun(argv)) {
      emitSuccess(argv, { dryRun: true, action: "config.reset", key: null, wouldClear: items.length })
      return
    }
    await requireConfirmation(argv, `Reset all ${items.length} config key(s)?`)
    const changed = resetConfig()
    emitSuccess(argv, { reset: "all", changed, removed: changed ? items.length : 0 }, changed ? "Reset" : "Nothing to reset")
  },
}

export const pathCmd: CommandModule = {
  command: "path",
  describe: "Show database/config path",
  handler: (argv) => {
    emitSuccess(argv, { path: getConfigPath(), database: getConfigPath() })
  },
}

function getFzfAliases(): string {
  return [
    "# Requires: fzf",
    `alias ytpl='p=$(ytcli playlist names --plain | fzf --prompt="playlist> "); [ -n "$p" ] && ytcli playlist play "$p"'`,
    `alias ythp='i=$(ytcli history list --limit 200 --plain | fzf --delimiter=$'\\t' --with-nth=2,3 | cut -f1); [ -n "$i" ] && ytcli history play "$i" --limit 200'`,
    `ytpp() { local p="\${1:?playlist name required}"; local i; i=$(ytcli playlist list "$p" --plain | fzf --delimiter=$'\\t' --with-nth=2 | cut -f1); [ -n "$i" ] && ytcli playlist play "$p" "$i"; }`,
    `alias yts='q=$(printf "" | fzf --print-query --prompt="search> " | head -n1); [ -n "$q" ] && ytcli search "$q"'`,
  ].join("\n")
}

export const fzfAliasesCmd: CommandModule = {
  command: "fzf-aliases",
  describe: "Print shell aliases/functions for fzf-powered helpers",
  handler: (argv) => {
    const aliases = getFzfAliases()
    emitSuccess(argv, { aliases }, aliases)
  },
}
