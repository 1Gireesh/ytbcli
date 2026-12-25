import type { CommandModule } from "yargs"
import { registerCommands } from "../../cli/runtime"

import {
  listCmd,
  browseCmd,
  searchCmd,
  filterCmd,
  infoCmd,
  recentCmd,
  removeCmd,
  removeUrlCmd,
  clearCmd,
  sortCmd,
  statsCmd,
  channelsCmd,
  topCmd,
  uniqueCmd,
  deduplicateCmd,
  playCmd,
} from "./items"

import { exportCmd, importCmd, backupCmd, restoreCmd } from "./io"

const command: CommandModule = {
  command: "history <action>",
  describe: "Manage play history",
  builder: (yargs) =>
    registerCommands(yargs, [
      listCmd,
      browseCmd,
      searchCmd,
      filterCmd,
      infoCmd,
      recentCmd,
      removeCmd,
      removeUrlCmd,
      clearCmd,
      sortCmd,
      statsCmd,
      channelsCmd,
      topCmd,
      uniqueCmd,
      deduplicateCmd,
      playCmd,
      exportCmd,
      importCmd,
      backupCmd,
      restoreCmd,
    ]).demandCommand(1, "Specify a history action"),
  handler: () => {},
}

export default command
