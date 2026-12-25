#! /usr/bin/env bun
import yargs from "yargs"
import { hideBin } from "yargs/helpers"

import searchCommand from "./commands/search"
import playCommand from "./commands/play"
import playlistCommand from "./commands/playlist"
import queueCommand from "./commands/queue"
import historyCommand from "./commands/history"
import configCommand from "./commands/config"
import { exportAllCmd, importAllCmd } from "./commands/data"
import downloadCommand from "./commands/download"
import rateCommand from "./commands/rate"
import { statusCmd, currentCmd, nextCmd, prevCmd, pauseCmd, stopCmd } from "./commands/playback"
import trackerCommand from "./commands/tracker"
import { metaCommands } from "./commands/meta"
import {
  CLI_VERSION,
  EXIT_CODES,
  GLOBAL_OPTIONS,
  configureGlobal,
  emitError,
  exitCodeFor,
  registerCommands,
  usageError,
} from "./cli/runtime"

const cli = yargs(hideBin(process.argv))
  .scriptName("ytcli")
  .parserConfiguration({ "boolean-negation": false })
  .version(CLI_VERSION)
  .options(GLOBAL_OPTIONS as never)
  .middleware((argv) => {
    configureGlobal(argv as Record<string, unknown>)
  })
  .strict()
  .strictCommands()
  .strictOptions()

registerCommands(cli, [
  searchCommand,
  playCommand,
  playlistCommand,
  queueCommand,
  historyCommand,
  rateCommand,
  configCommand,
  trackerCommand,
  exportAllCmd,
  importAllCmd,
  downloadCommand,
  statusCmd,
  currentCmd,
  nextCmd,
  prevCmd,
  pauseCmd,
  stopCmd,
  ...metaCommands,
])

cli
  .demandCommand(1, "You must specify a command")
  .help()
  .fail((msg, err) => {
    if (err) {
      emitError(err, {})
      process.exit(exitCodeFor(err))
    }
    const error = usageError(msg || "Invalid usage", "Run `ytcli --help` or `ytcli schema --json`.")
    emitError(error, {})
    process.exit(EXIT_CODES.USAGE)
  })
  .parse()
