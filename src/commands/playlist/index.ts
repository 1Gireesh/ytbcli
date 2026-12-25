import type { CommandModule } from "yargs"
import { registerCommands } from "../../cli/runtime"

import { createCmd, deleteCmd, renameCmd, copyCmd, listCmd, infoCmd, mergeCmd, duplicateCmd, deduplicateCmd } from "./manage"
import { addCmd, removeCmd, moveCmd, swapCmd, listItemsCmd, browseCmd, searchCmd, filterCmd, sortCmd, clearCmd } from "./items"
import { exportCmd, importCmd } from "./io"
import { playCmd, pickCmd } from "./play"

const command: CommandModule = {
  command: "playlist <action>",
  describe: "Manage playlists",
  builder: (yargs) =>
    registerCommands(yargs, [
      listCmd,
      createCmd,
      deleteCmd,
      renameCmd,
      copyCmd,
      infoCmd,
      mergeCmd,
      duplicateCmd,
      deduplicateCmd,
      addCmd,
      removeCmd,
      moveCmd,
      swapCmd,
      listItemsCmd,
      browseCmd,
      searchCmd,
      filterCmd,
      sortCmd,
      clearCmd,
      exportCmd,
      importCmd,
      playCmd,
      pickCmd,
    ]).demandCommand(1, "Specify a playlist action"),
  handler: () => {},
}

export default command
