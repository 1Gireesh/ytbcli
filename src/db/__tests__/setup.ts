import { beforeAll } from "bun:test"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

const testDir = mkdtempSync(join(tmpdir(), "ytcli-test-"))
process.env.YTCLI_DB_PATH = join(testDir, "ytcli.db")

beforeAll(async () => {
  await import("../index")
})
