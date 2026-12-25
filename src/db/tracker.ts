import { and, asc, desc, eq, like, or } from "drizzle-orm"
import { db, sqlite } from "./index"
import { history, mediaStats, queue, ratings, trackerDaily, trackerEvents } from "./schema"

export type MediaStat = typeof mediaStats.$inferSelect
export type TrackerEvent = typeof trackerEvents.$inferSelect
export type TrackerDaily = typeof trackerDaily.$inferSelect

export interface RawTrackerEvent {
  t?: string
  ts?: number
  url?: string
  title?: string
  dur?: number
  delta?: number
  pos?: number
  reason?: string
  session?: number
}

export interface TrackerIngestResult {
  processed: number
  events: number
  touchedMedia: number
}

interface MediaState extends MediaStat {
  isNew: boolean
}

const MAX_TRACKER_EVENTS = 10000
const PRUNE_THRESHOLD = 12000

function sqlTimestamp(ts?: number): string {
  let ms = Date.now()
  if (typeof ts === "number" && Number.isFinite(ts)) {
    ms = ts > 1e12 ? ts : ts * 1000
  }
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ")
}

function toSeconds(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.max(0, Math.round(n))
}

function lookupInitialMetadata(url: string, event: RawTrackerEvent): { title: string | null; channel: string | null; duration: number | null } {
  let title: string | null = null
  let channel: string | null = null
  let duration: number | null = null

  const queued = db.select().from(queue).where(eq(queue.url, url)).limit(1).get()
  if (queued) {
    title = queued.title || title
    channel = queued.channel || channel
    duration = queued.duration ?? duration
  }

  const rated = db.select().from(ratings).where(eq(ratings.url, url)).limit(1).get()
  if (rated) {
    title = title || rated.title
    channel = channel || rated.channel
    duration = duration ?? rated.duration
  }

  const historic = db
    .select()
    .from(history)
    .where(eq(history.url, url))
    .orderBy(desc(history.playedAt), desc(history.id))
    .limit(1)
    .get()
  if (historic) {
    title = title || historic.title
    channel = channel || historic.channel
    duration = duration ?? historic.duration
  }

  if (!title && typeof event.title === "string" && event.title && event.title !== url) {
    title = event.title
  }

  const eventDuration = toSeconds(event.dur)
  if (eventDuration > 0) duration = duration ?? eventDuration

  return { title, channel, duration }
}

function newMediaState(url: string, at: string, event: RawTrackerEvent): MediaState {
  const meta = lookupInitialMetadata(url, event)
  return {
    id: 0,
    url,
    title: meta.title,
    channel: meta.channel,
    duration: meta.duration,
    playCount: 0,
    repeatCount: 0,
    watchedSeconds: 0,
    completedCount: 0,
    skipCount: 0,
    lastPosition: 0,
    firstPlayedAt: null,
    lastPlayedAt: null,
    createdAt: at,
    updatedAt: at,
    isNew: true,
  }
}

interface DailyState {
  day: string
  watchedSeconds: number
  plays: number
  repeats: number
  updatedAt: string
  isNew: boolean
}

interface EventInsert {
  url: string
  event: string
  detail: string | null
  title: string | null
  position: number | null
  duration: number | null
  deltaSeconds: number
  at: string
}

export function ingestTrackerEvents(rawEvents: RawTrackerEvent[]): TrackerIngestResult {
  const valid = rawEvents.filter((event) => event && typeof event.t === "string" && typeof event.url === "string" && event.url)
  if (valid.length === 0) return { processed: 0, events: 0, touchedMedia: 0 }

  let insertedEvents = 0
  const result = sqlite.transaction(() => {
    const mediaStates = new Map<string, MediaState>()
    const dailyStates = new Map<string, DailyState>()
    const eventRows: EventInsert[] = []

    const getMedia = (url: string, at: string, event: RawTrackerEvent): MediaState => {
      let state = mediaStates.get(url)
      if (state) return state
      const existing = db.select().from(mediaStats).where(eq(mediaStats.url, url)).limit(1).get()
      state = existing ? { ...existing, isNew: false } : newMediaState(url, at, event)
      mediaStates.set(url, state)
      return state
    }

    const getDaily = (day: string, at: string): DailyState => {
      let state = dailyStates.get(day)
      if (state) return state
      const existing = db.select().from(trackerDaily).where(eq(trackerDaily.day, day)).limit(1).get()
      const next: DailyState = existing
        ? {
            day: existing.day,
            watchedSeconds: existing.watchedSeconds,
            plays: existing.plays,
            repeats: existing.repeats,
            updatedAt: existing.updatedAt || at,
            isNew: false,
          }
        : { day, watchedSeconds: 0, plays: 0, repeats: 0, updatedAt: at, isNew: true }
      dailyStates.set(day, next)
      return next
    }

    for (const raw of valid) {
      const kind = String(raw.t)
      const url = String(raw.url).trim()
      if (!url) continue
      const at = sqlTimestamp(raw.ts)
      const day = at.slice(0, 10)
      const state = getMedia(url, at, raw)
      const daily = getDaily(day, at)
      const delta = toSeconds(raw.delta)

      if (typeof raw.pos === "number" && Number.isFinite(raw.pos)) {
        state.lastPosition = raw.pos
      }
      if (typeof raw.title === "string" && raw.title && raw.title !== url && !state.title) {
        state.title = raw.title
      }
      if (typeof raw.dur === "number" && Number.isFinite(raw.dur) && raw.dur > 0 && !state.duration) {
        state.duration = Math.round(raw.dur)
      }

      let eventName = kind
      let detail: string | null = null
      let eventDelta = 0
      let playDelta = 0
      let repeatDelta = 0

      switch (kind) {
        case "play": {
          playDelta = 1
          if (state.playCount >= 1) {
            state.repeatCount += 1
            repeatDelta = 1
          }
          state.playCount += 1
          state.firstPlayedAt = state.firstPlayedAt || at
          state.lastPlayedAt = at
          break
        }
        case "repeat": {
          playDelta = 1
          repeatDelta = 1
          state.playCount += 1
          state.repeatCount += 1
          if (delta > 0) {
            state.watchedSeconds += delta
            eventDelta = delta
          }
          state.firstPlayedAt = state.firstPlayedAt || at
          state.lastPlayedAt = at
          break
        }
        case "heartbeat": {
          if (delta > 0) {
            state.watchedSeconds += delta
            eventDelta = delta
            state.lastPlayedAt = at
          }
          eventName = "heartbeat"
          break
        }
        case "pause": {
          if (delta > 0) {
            state.watchedSeconds += delta
            eventDelta = delta
          }
          state.lastPlayedAt = at
          break
        }
        case "resume": {
          state.lastPlayedAt = at
          break
        }
        case "end": {
          if (delta > 0) {
            state.watchedSeconds += delta
            eventDelta = delta
          }
          state.lastPlayedAt = at
          const reason = typeof raw.reason === "string" && raw.reason ? raw.reason : "unknown"
          detail = reason
          if (reason === "eof") {
            state.completedCount += 1
            eventName = "complete"
          } else if (reason === "quit") {
            eventName = "quit"
          } else if (reason === "stop" || reason === "error") {
            const sessionWatched = toSeconds(raw.session)
            if (reason === "error" || (state.duration && state.duration > 0 && sessionWatched < state.duration * 0.5)) {
              state.skipCount += 1
            }
            eventName = reason === "error" ? "error" : "stop"
          } else {
            eventName = "end"
          }
          break
        }
        default:
          break
      }

      state.updatedAt = at
      daily.updatedAt = at
      daily.watchedSeconds += eventDelta
      daily.plays += playDelta
      daily.repeats += repeatDelta

      if (eventName !== "heartbeat") {
        eventRows.push({
          url,
          event: eventName,
          detail,
          title: state.title,
          position: typeof raw.pos === "number" && Number.isFinite(raw.pos) ? raw.pos : state.lastPosition,
          duration: state.duration,
          deltaSeconds: eventDelta,
          at,
        })
      }
    }

    for (const state of mediaStates.values()) {
      const values = {
        url: state.url,
        title: state.title,
        channel: state.channel,
        duration: state.duration,
        playCount: state.playCount,
        repeatCount: state.repeatCount,
        watchedSeconds: state.watchedSeconds,
        completedCount: state.completedCount,
        skipCount: state.skipCount,
        lastPosition: state.lastPosition,
        firstPlayedAt: state.firstPlayedAt,
        lastPlayedAt: state.lastPlayedAt,
        updatedAt: state.updatedAt,
      }
      if (state.isNew) {
        db.insert(mediaStats).values({ ...values, createdAt: state.createdAt }).run()
      } else {
        db.update(mediaStats).set(values).where(eq(mediaStats.id, state.id)).run()
      }
    }

    for (const daily of dailyStates.values()) {
      if (daily.isNew) {
        db.insert(trackerDaily).values({
          day: daily.day,
          watchedSeconds: daily.watchedSeconds,
          plays: daily.plays,
          repeats: daily.repeats,
          updatedAt: daily.updatedAt,
        }).run()
      } else {
        db.update(trackerDaily).set({
          watchedSeconds: daily.watchedSeconds,
          plays: daily.plays,
          repeats: daily.repeats,
          updatedAt: daily.updatedAt,
        }).where(eq(trackerDaily.day, daily.day)).run()
      }
    }

    for (let i = 0; i < eventRows.length; i += 500) {
      const chunk = eventRows.slice(i, i + 500)
      db.insert(trackerEvents).values(chunk).run()
    }
    insertedEvents = eventRows.length

    if (insertedEvents > 0) {
      const row = sqlite.query("SELECT COUNT(*) AS count FROM tracker_events").get() as { count: number }
      if (row.count > PRUNE_THRESHOLD) {
        sqlite
          .query(
            "DELETE FROM tracker_events WHERE id <= (SELECT id FROM tracker_events ORDER BY id DESC LIMIT 1 OFFSET ?)",
          )
          .run(MAX_TRACKER_EVENTS)
      }
    }

    return { processed: valid.length, events: insertedEvents, touchedMedia: mediaStates.size }
  })()

  return result
}

export interface MediaListOptions {
  sort?: "watched" | "plays" | "repeats" | "recent" | "title"
  query?: string
  limit?: number
  offset?: number
}

export function listMediaStats(options: MediaListOptions = {}): { items: MediaStat[]; total: number } {
  const limit = options.limit ?? 50
  const offset = options.offset ?? 0
  const sort = options.sort ?? "watched"
  const search = options.query?.trim()
  const where = search
    ? or(like(mediaStats.url, `%${search}%`), like(mediaStats.title, `%${search}%`), like(mediaStats.channel, `%${search}%`))
    : undefined

  const orderBy =
    sort === "plays"
      ? [desc(mediaStats.playCount), desc(mediaStats.watchedSeconds), asc(mediaStats.id)]
      : sort === "repeats"
        ? [desc(mediaStats.repeatCount), desc(mediaStats.watchedSeconds), asc(mediaStats.id)]
        : sort === "recent"
          ? [desc(mediaStats.lastPlayedAt), desc(mediaStats.id)]
          : sort === "title"
            ? [asc(mediaStats.title), asc(mediaStats.url)]
            : [desc(mediaStats.watchedSeconds), desc(mediaStats.playCount), asc(mediaStats.id)]

  const baseQuery = db.select().from(mediaStats)
  const items = (where ? baseQuery.where(where) : baseQuery).orderBy(...orderBy).limit(limit).offset(offset).all()
  const countQuery = db.select({ id: mediaStats.id }).from(mediaStats)
  const total = (where ? countQuery.where(where) : countQuery).all().length
  return { items, total }
}

export function findMediaStatById(id: number): MediaStat | null {
  return db.select().from(mediaStats).where(eq(mediaStats.id, id)).limit(1).get() || null
}

export function findMediaStatByUrl(url: string): MediaStat | null {
  return db.select().from(mediaStats).where(eq(mediaStats.url, url)).limit(1).get() || null
}

export function resolveMediaStat(target: string): MediaStat | null {
  const trimmed = target.trim()
  if (!trimmed) return null
  if (/^\d+$/.test(trimmed)) {
    const byId = findMediaStatById(Number.parseInt(trimmed, 10))
    if (byId) return byId
  }
  const direct = findMediaStatByUrl(trimmed)
  if (direct) return direct
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    const byVideoId = findMediaStatByUrl(`https://youtu.be/${trimmed}`)
    if (byVideoId) return byVideoId
  }
  return db
    .select()
    .from(mediaStats)
    .where(or(like(mediaStats.url, `%${trimmed}%`), like(mediaStats.title, `%${trimmed}%`)))
    .orderBy(desc(mediaStats.watchedSeconds))
    .limit(1)
    .get() || null
}

export interface TrackerEventListOptions {
  limit?: number
  offset?: number
  type?: string
  url?: string
  mediaId?: number
}

export function listTrackerEvents(options: TrackerEventListOptions = {}): { items: TrackerEvent[]; total: number } {
  const limit = options.limit ?? 50
  const offset = options.offset ?? 0
  const filters = []
  let urlFilter = options.url
  if (options.mediaId !== undefined) {
    const media = findMediaStatById(options.mediaId)
    if (!media) return { items: [], total: 0 }
    urlFilter = media.url
  }
  if (urlFilter) filters.push(eq(trackerEvents.url, urlFilter))
  if (options.type) filters.push(eq(trackerEvents.event, options.type))
  const where = filters.length > 0 ? and(...filters) : undefined

  const baseQuery = db.select().from(trackerEvents)
  const items = (where ? baseQuery.where(where) : baseQuery)
    .orderBy(desc(trackerEvents.at), desc(trackerEvents.id))
    .limit(limit)
    .offset(offset)
    .all()
  const countQuery = db.select({ id: trackerEvents.id }).from(trackerEvents)
  const total = (where ? countQuery.where(where) : countQuery).all().length
  return { items, total }
}

export function getTrackerSummary(): {
  totalWatchedSeconds: number
  totalPlays: number
  totalRepeats: number
  uniqueMedia: number
  completedCount: number
  skippedCount: number
  eventsCount: number
  today: { day: string; watchedSeconds: number; plays: number; repeats: number }
} {
  const totals = sqlite
    .query(
      `SELECT
        COALESCE(SUM(watched_seconds), 0) AS totalWatchedSeconds,
        COALESCE(SUM(play_count), 0) AS totalPlays,
        COALESCE(SUM(repeat_count), 0) AS totalRepeats,
        COALESCE(SUM(completed_count), 0) AS completedCount,
        COALESCE(SUM(skip_count), 0) AS skippedCount,
        COUNT(*) AS uniqueMedia
      FROM media_stats`,
    )
    .get() as {
    totalWatchedSeconds: number
    totalPlays: number
    totalRepeats: number
    completedCount: number
    skippedCount: number
    uniqueMedia: number
  }
  const eventCountRow = sqlite.query("SELECT COUNT(*) AS count FROM tracker_events").get() as { count: number }
  const todayDay = new Date().toISOString().slice(0, 10)
  const todayRow = db.select().from(trackerDaily).where(eq(trackerDaily.day, todayDay)).limit(1).get()

  return {
    totalWatchedSeconds: Number(totals.totalWatchedSeconds || 0),
    totalPlays: Number(totals.totalPlays || 0),
    totalRepeats: Number(totals.totalRepeats || 0),
    uniqueMedia: Number(totals.uniqueMedia || 0),
    completedCount: Number(totals.completedCount || 0),
    skippedCount: Number(totals.skippedCount || 0),
    eventsCount: Number(eventCountRow.count || 0),
    today: {
      day: todayDay,
      watchedSeconds: todayRow?.watchedSeconds || 0,
      plays: todayRow?.plays || 0,
      repeats: todayRow?.repeats || 0,
    },
  }
}

export function listTrackerDaily(limit: number = 14): { items: TrackerDaily[]; total: number } {
  const totalRow = sqlite.query("SELECT COUNT(*) AS count FROM tracker_daily").get() as { count: number }
  const items = db.select().from(trackerDaily).orderBy(desc(trackerDaily.day)).limit(limit).all()
  return { items, total: Number(totalRow.count || 0) }
}

export function getTrackerClearCounts(): { media: number; events: number; days: number } {
  const media = (sqlite.query("SELECT COUNT(*) AS count FROM media_stats").get() as { count: number }).count
  const events = (sqlite.query("SELECT COUNT(*) AS count FROM tracker_events").get() as { count: number }).count
  const days = (sqlite.query("SELECT COUNT(*) AS count FROM tracker_daily").get() as { count: number }).count
  return { media: Number(media), events: Number(events), days: Number(days) }
}

export function clearTrackerData(): { media: number; events: number; days: number } {
  const counts = getTrackerClearCounts()
  sqlite.transaction(() => {
    db.delete(trackerEvents).run()
    db.delete(trackerDaily).run()
    db.delete(mediaStats).run()
  })()
  return counts
}
