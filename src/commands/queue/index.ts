import type { CommandModule } from "yargs"
import { registerCommands } from "../../cli/runtime"

import {
  addCmd,
  playQueueCmd,
  syncCmd,
  removeCmd,
  moveCmd,
  clearCmd,
  listCmd,
  currentCmd,
  nextCmd,
  prevCmd,
  peekCmd,
  positionCmd,
  setPositionCmd,
  repeatCmd,
  shuffleCmd,
} from "./items"

const command: CommandModule = {
  command: "queue <action>",
  describe: "Manage play queue",
  builder: (yargs) =>
    registerCommands(yargs, [
      addCmd,
      playQueueCmd,
      syncCmd,
      listCmd,
      currentCmd,
      nextCmd,
      prevCmd,
      peekCmd,
      removeCmd,
      moveCmd,
      clearCmd,
      positionCmd,
      setPositionCmd,
      repeatCmd,
      shuffleCmd,
    ]).demandCommand(1, "Specify a queue action"),
  handler: () => {},
}

export default command
