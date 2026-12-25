import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import "./setup"
import { clearTrackerData, getTrackerClearCounts, getTrackerSummary, ingestTrackerEvents, listMediaStats, listTrackerDaily, listTrackerEvents, resolveMediaStat } from "../tracker"
import { getExportData, importData } from "../export"

describe("Tracker Controller", () => {
  beforeEach(() => {
    clearTrackerData()
  })

  afterEach(() => {
    clearTrackerData()
  })

  it("aggregates plays, repeats, watch time, completion, and events", () => {
    const url = "https://youtu.be/aaaaaaaaaaa"
    const base = 1_780_000_000
    const result = ingestTrackerEvents([
      { t: "play", ts: base, url, title: "Song A", dur: 100 },
      { t: "pause", ts: base + 10, url, delta: 2.4, pos: 2.4, session: 2.4 },
      { t: "resume", ts: base + 12, url, pos: 2.4 },
      { t: "seek", ts: base + 13, url, pos: 50 },
      { t: "repeat", ts: base + 20, url, delta: 1.4, pos: 0, session: 3.8 },
      { t: "end", ts: base + 30, url, delta: 3.2, pos: 100, reason: "eof", session: 7.0 },
    ])

    expect(result.processed).toBe(6)
    expect(result.events).toBe(6)

    const summary = getTrackerSummary()
    expect(summary.uniqueMedia).toBe(1)
    expect(summary.totalPlays).toBe(2)
    expect(summary.totalRepeats).toBe(1)
    expect(summary.totalWatchedSeconds).toBe(6)
    expect(summary.completedCount).toBe(1)
    expect(summary.skippedCount).toBe(0)
    expect(summary.eventsCount).toBe(6)

    const media = resolveMediaStat("aaaaaaaaaaa")
    expect(media?.url).toBe(url)
    expect(media?.title).toBe("Song A")
    expect(media?.duration).toBe(100)
    expect(media?.lastPosition).toBe(100)
    expect(media?.playCount).toBe(2)
    expect(media?.repeatCount).toBe(1)
    expect(media?.watchedSeconds).toBe(6)

    const events = listTrackerEvents({ url })
    expect(events.items.map((e) => e.event)).toEqual(["complete", "repeat", "seek", "resume", "pause", "play"])

    const daily = listTrackerDaily(7)
    expect(daily.total).toBe(1)
    expect(daily.items[0]?.watchedSeconds).toBe(6)
    expect(daily.items[0]?.plays).toBe(2)
    expect(daily.items[0]?.repeats).toBe(1)
  })

  it("handles heartbeat aggregation and short-stop skips", () => {
    const url = "https://youtu.be/bbbbbbbbbbb"
    const base = 1_780_100_000
    ingestTrackerEvents([
      { t: "play", ts: base, url, dur: 200 },
      { t: "heartbeat", ts: base + 15, url, delta: 15, pos: 15, session: 15 },
      { t: "end", ts: base + 20, url, delta: 5, pos: 20, reason: "stop", session: 20 },
    ])

    const summary = getTrackerSummary()
    expect(summary.totalWatchedSeconds).toBe(20)
    expect(summary.skippedCount).toBe(1)
    expect(summary.eventsCount).toBe(2)

    const events = listTrackerEvents()
    expect(events.items.some((e) => e.event === "heartbeat")).toBe(false)
    expect(events.items.some((e) => e.event === "stop")).toBe(true)
  })

  it("sorts and paginates media statistics", () => {
    const base = 1_780_200_000
    ingestTrackerEvents([
      { t: "play", ts: base, url: "https://example.com/a", title: "A" },
      { t: "heartbeat", ts: base + 1, url: "https://example.com/a", delta: 5 },
      { t: "play", ts: base + 2, url: "https://example.com/b", title: "B" },
      { t: "play", ts: base + 3, url: "https://example.com/b", title: "B" },
      { t: "heartbeat", ts: base + 4, url: "https://example.com/b", delta: 2 },
    ])

    const byPlays = listMediaStats({ sort: "plays" })
    expect(byPlays.total).toBe(2)
    expect(byPlays.items[0]?.url).toBe("https://example.com/b")

    const byWatched = listMediaStats({ sort: "watched" })
    expect(byWatched.items[0]?.url).toBe("https://example.com/a")

    const searched = listMediaStats({ query: "b" })
    expect(searched.total).toBe(1)

    const paged = listMediaStats({ limit: 1, offset: 1 })
    expect(paged.items).toHaveLength(1)
    expect(paged.total).toBe(2)
  })

  it("exports and imports tracker snapshots", () => {
    const base = 1_780_300_000
    ingestTrackerEvents([
      { t: "play", ts: base, url: "https://example.com/1", title: "One" },
      { t: "heartbeat", ts: base + 5, url: "https://example.com/1", delta: 8 },
      { t: "end", ts: base + 10, url: "https://example.com/1", delta: 1, reason: "eof" },
    ])

    const snapshot = getExportData(["tracker"])
    expect(snapshot.tracker?.media).toHaveLength(1)
    expect(snapshot.tracker?.events).toHaveLength(2)
    expect(snapshot.tracker?.daily).toHaveLength(1)

    clearTrackerData()
    expect(getTrackerClearCounts().media).toBe(0)

    const imported = importData(snapshot, { include: ["tracker"] })
    expect(imported.imported).toBeGreaterThanOrEqual(4)

    const media = resolveMediaStat("https://example.com/1")
    expect(media?.title).toBe("One")
    expect(media?.watchedSeconds).toBe(9)
    expect(media?.completedCount).toBe(1)
    expect(listTrackerEvents().total).toBe(2)
  })
})
