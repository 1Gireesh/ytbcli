import { appendFileSync, existsSync, readFileSync, renameSync, unlinkSync } from "node:fs"
import { cleanupStaleTrackerMarkers, getTrackerLogPath } from "./lua"
import { ingestTrackerEvents, type RawTrackerEvent, type TrackerIngestResult } from "../db/tracker"

const EMPTY_RESULT: TrackerIngestResult = { processed: 0, events: 0, touchedMedia: 0 }

export function ingestTrackerLog(): TrackerIngestResult {
  const logPath = getTrackerLogPath()
  if (!existsSync(logPath)) return EMPTY_RESULT

  cleanupStaleTrackerMarkers()

  const processingPath = `${logPath}.processing-${process.pid}-${Date.now()}`
  try {
    renameSync(logPath, processingPath)
  } catch {
    return EMPTY_RESULT
  }

  let raw = ""
  try {
    raw = readFileSync(processingPath, "utf-8")
  } catch {
    try { unlinkSync(processingPath) } catch {}
    return EMPTY_RESULT
  }

  const events: RawTrackerEvent[] = []
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        events.push(parsed as RawTrackerEvent)
      }
    } catch {}
  }

  try {
    const result = ingestTrackerEvents(events)
    try { unlinkSync(processingPath) } catch {}
    return result
  } catch (err) {
    try {
      if (!existsSync(logPath)) renameSync(processingPath, logPath)
      else {
        appendFileSync(logPath, raw)
        unlinkSync(processingPath)
      }
    } catch {}
    throw err
  }
}
