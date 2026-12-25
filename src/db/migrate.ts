import { sqlite } from "./index"
import { initializeDatabase } from "./init"

export function migrate() {
  initializeDatabase(sqlite)
}
