import type { CommandModule } from "yargs"
import { registerCommands } from "../../cli/runtime"

import { getCmd, setCmd, listCmd, resetCmd, pathCmd, fzfAliasesCmd } from "./config"

const command: CommandModule = {
  command: "config <action>",
  describe: "Manage configuration",
  builder: (yargs) =>
    registerCommands(yargs, [
      getCmd,
      setCmd,
      listCmd,
      resetCmd,
      pathCmd,
      fzfAliasesCmd,
    ]).demandCommand(1, "Specify a config action"),
  handler: () => {},
}

export default command
