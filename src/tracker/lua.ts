import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { DB_PATH } from "../db/index"
import { getConfig } from "../db/config"
import type { MpvClient } from "../mpv/client"

const TRACKER_SCRIPT_VERSION = 2
const attemptedPids = new Set<number>()

const TRACKER_LUA_TEMPLATE = `local log_path = __TRACKER_LOG_PATH__
local pid = tostring(mp.get_property_number("pid") or 0)
local marker_path = log_path .. "." .. pid .. ".loaded"

local existing = io.open(marker_path, "r")
if existing then
  existing:close()
  return
end

local marker = io.open(marker_path, "w")
if marker then
  marker:write(pid .. "\\n")
  marker:close()
end

local function esc(s)
  if type(s) ~= "string" then return "" end
  s = s:gsub("\\\\", "\\\\\\\\")
  s = s:gsub('"', '\\\\"')
  s = s:gsub("\\n", "\\\\n")
  s = s:gsub("\\r", "\\\\r")
  s = s:gsub("\\t", "\\\\t")
  return s
end

local function write_event(payload)
  local f = io.open(log_path, "a")
  if not f then return end
  f:write("{" .. payload .. "}\\n")
  f:close()
end

local function num(v, fallback)
  if type(v) == "number" and v == v then return v end
  return fallback or 0
end

local current_url = nil
local current_title = nil
local current_dur = 0
local active = false
local paused = false
local pending_start = false
local resume_pending = false
local last_tick = nil
local last_pos = 0
local session_watched = 0

local function flush_delta()
  if not active or paused or last_tick == nil then
    return 0
  end
  local now = mp.get_time()
  local delta = now - last_tick
  last_tick = now
  if delta < 0 then delta = 0 end
  session_watched = session_watched + delta
  return delta
end

local function current_pos()
  local p = mp.get_property_number("time-pos")
  if type(p) == "number" and p == p then
    last_pos = p
    return p
  end
  return last_pos
end

local function log_event(kind, delta, pos, extra)
  if not current_url then return end
  local now = math.floor(os.time())
  local fields = {
    '"t":"' .. esc(kind) .. '"',
    '"ts":' .. tostring(now),
    '"url":"' .. esc(current_url) .. '"',
    '"delta":' .. string.format("%.3f", num(delta, 0)),
    '"pos":' .. string.format("%.3f", num(pos, 0)),
    '"dur":' .. string.format("%.3f", num(current_dur, 0)),
    '"session":' .. string.format("%.3f", num(session_watched, 0)),
  }
  if current_title and current_title ~= "" then
    fields[#fields + 1] = '"title":"' .. esc(current_title) .. '"'
  end
  if extra and extra ~= "" then
    fields[#fields + 1] = extra
  end
  write_event(table.concat(fields, ","))
end

local function begin_file()
  current_url = mp.get_property("path")
  if current_url == nil or current_url == "" then
    current_url = mp.get_property("filename")
  end
  if current_url == nil or current_url == "" then
    current_url = nil
    active = false
    return
  end
  current_title = mp.get_property("media-title") or ""
  current_dur = num(mp.get_property_number("duration"), 0)
  last_pos = 0
  session_watched = 0
  pending_start = true
  resume_pending = false
  paused = mp.get_property_native("pause") == true
  active = true
  last_tick = paused and nil or mp.get_time()
end

mp.register_event("file-loaded", function()
  begin_file()
  if current_url then
    log_event("play", 0, 0)
  end
end)

mp.observe_property("pause", "bool", function(_, value)
  if type(value) ~= "boolean" then return end
  if current_url == nil then
    paused = value
    return
  end
  if value == paused then return end
  if value then
    local delta = flush_delta()
    paused = true
    last_tick = nil
    log_event("pause", delta, current_pos())
  else
    paused = false
    last_tick = mp.get_time()
    resume_pending = true
    log_event("resume", 0, current_pos())
  end
end)

mp.register_event("playback-restart", function()
  if not current_url then return end
  if pending_start then
    pending_start = false
    if not paused and last_tick == nil then last_tick = mp.get_time() end
    return
  end
  if resume_pending then
    resume_pending = false
    return
  end
  if paused then return end
  local pos = current_pos()
  if pos < 1.0 then
    local delta = flush_delta()
    log_event("repeat", delta, pos)
  end
end)

mp.register_event("seek", function()
  if not current_url then return end
  log_event("seek", 0, current_pos())
end)

mp.register_event("end-file", function(event)
  if not current_url then return end
  local delta = flush_delta()
  local reason = event and event.reason or "unknown"
  local pos = last_pos
  if reason == "eof" and current_dur > 0 then pos = current_dur end
  log_event("end", delta, pos, '"reason":"' .. esc(tostring(reason)) .. '"')
  active = false
  paused = false
  current_url = nil
  current_title = nil
  current_dur = 0
  last_pos = 0
  last_tick = nil
  pending_start = false
  resume_pending = false
end)

mp.register_event("shutdown", function()
  if current_url then
    local delta = flush_delta()
    log_event("end", delta, last_pos, '"reason":"quit"')
    current_url = nil
  end
  os.remove(marker_path)
end)

local function tick()
  if current_url and active and not paused and last_tick ~= nil then
    local delta = flush_delta()
    if delta > 0 then
      log_event("heartbeat", delta, current_pos())
    end
  end
end
mp.add_periodic_timer(15, tick)

if not active then
  local p = mp.get_property("path")
  if p and p ~= "" then
    current_url = p
    current_title = mp.get_property("media-title") or ""
    current_dur = num(mp.get_property_number("duration"), 0)
    last_pos = num(mp.get_property_number("time-pos"), 0)
    paused = mp.get_property_native("pause") == true
    active = true
    pending_start = false
    resume_pending = false
    last_tick = paused and nil or mp.get_time()
    session_watched = 0
  end
end
`

export function isTrackerEnabled(): boolean {
  return getConfig("tracker.enabled") !== "false"
}

function trackerBasePath(): string {
  const resolvedDb = resolve(DB_PATH)
  const hash = createHash("sha1").update(resolvedDb).digest("hex").slice(0, 12)
  return join(dirname(resolvedDb), `ytcli-tracker-${hash}`)
}

export function getTrackerScriptPath(): string {
  return `${trackerBasePath()}-v${TRACKER_SCRIPT_VERSION}.lua`
}

export function getTrackerLogPath(): string {
  return `${trackerBasePath()}.jsonl`
}

export function getTrackerMarkerPath(pid: number | string): string {
  return `${getTrackerLogPath()}.${pid}.loaded`
}

export function cleanupStaleTrackerMarkers(): void {
  const logPath = getTrackerLogPath()
  const dir = dirname(logPath)
  const prefix = `${basename(logPath)}.`
  const suffix = ".loaded"
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) continue
    const pidText = entry.slice(prefix.length, -suffix.length)
    if (!/^\d+$/.test(pidText)) continue
    const pid = Number(pidText)
    if (!Number.isSafeInteger(pid) || pid <= 0) continue
    let alive = false
    try {
      process.kill(pid, 0)
      alive = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      alive = code === "EPERM"
    }
    if (!alive) {
      try { unlinkSync(join(dir, entry)) } catch {}
    }
  }
}

export function ensureTrackerScript(): string | null {
  if (!isTrackerEnabled()) return null
  const scriptPath = getTrackerScriptPath()
  if (existsSync(scriptPath)) return scriptPath
  try {
    mkdirSync(dirname(scriptPath), { recursive: true })
    const source = TRACKER_LUA_TEMPLATE.replace("__TRACKER_LOG_PATH__", JSON.stringify(getTrackerLogPath()))
    writeFileSync(scriptPath, source)
    return scriptPath
  } catch {
    return null
  }
}

export async function attachTrackerScript(client: MpvClient): Promise<void> {
  try {
    if (!isTrackerEnabled()) return
    const pid = await client.getProperty<number>("pid")
    if (typeof pid !== "number" || !Number.isFinite(pid) || attemptedPids.has(pid)) return
    if (existsSync(getTrackerMarkerPath(pid))) return
    const scriptPath = ensureTrackerScript()
    if (!scriptPath) return
    attemptedPids.add(pid)
    await client.command("load-script", scriptPath)
  } catch {}
}
