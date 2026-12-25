import { drizzle } from "drizzle-orm/bun-sqlite"
import { Database } from "bun:sqlite"
import { join, dirname } from "path"
import { mkdirSync, existsSync } from "fs"
import * as schema from "./schema"
import { initializeDatabase } from "./init"

const DATA_DIR = join(process.env.HOME || "~", ".local/share/ytcli")
export const DB_PATH = process.env.YTCLI_DB_PATH || join(DATA_DIR, "ytcli.db")

const dbDir = dirname(DB_PATH)
if (!existsSync(dbDir)) {
  mkdirSync(dbDir, { recursive: true })
}

export const sqlite = new Database(DB_PATH)
initializeDatabase(sqlite)

export const db = drizzle(sqlite, { schema })
