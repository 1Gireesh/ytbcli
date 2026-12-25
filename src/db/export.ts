import { readFileSync, writeFileSync, existsSync } from "fs"
import { db, sqlite } from "./index"
import { playlists, playlistItems, queue, history, config, ratings, playbackState, mediaStats, trackerEvents, trackerDaily } from "./schema"
import { eq } from "drizzle-orm"
import { nowSql } from "./time"

export type ExportSection = "playlists" | "queue" | "history" | "config" | "ratings" | "tracker"

export const ALL_SECTIONS: ExportSection[] = ["playlists", "queue", "history", "config", "ratings", "tracker"]

export interface ExportData {
  playlists?: {
    name: string
    items: { url: string; title: string | null; position: number }[]
  }[]
  queue?: { url: string; title: string | null; channel: string | null; duration: number | null; position: number }[]
  history?: { url: string; title: string | null; channel: string | null; duration: number | null; startedAt: string | null; finishedAt: string | null; watchedDuration: number | null; playedAt: string | null }[]
  config?: { key: string; value: string }[]
  ratings?: { url: string; title: string | null; channel: string | null; duration: number | null; rating: number; createdAt: string | null; updatedAt: string | null }[]
  tracker?: {
    media: {
      url: string
      title: string | null
      channel: string | null
      duration: number | null
      playCount: number
      repeatCount: number
      watchedSeconds: number
      completedCount: number
      skipCount: number
      lastPosition: number
      firstPlayedAt: string | null
      lastPlayedAt: string | null
      createdAt: string | null
      updatedAt: string | null
    }[]
    events: {
      url: string
      event: string
      detail: string | null
      title: string | null
      position: number | null
      duration: number | null
      deltaSeconds: number
      at: string
    }[]
    daily: {
      day: string
      watchedSeconds: number
      plays: number
      repeats: number
      updatedAt: string | null
    }[]
  }
}

export function getExportData(include: ExportSection[] = ALL_SECTIONS): ExportData {
  const sections = new Set(include)
  const data: ExportData = {}

  if (sections.has("playlists")) {
    const allPlaylists = db.select().from(playlists).all()
    const allPlaylistItems = db.select().from(playlistItems).all()
    data.playlists = allPlaylists.map(p => ({
      name: p.name,
      items: allPlaylistItems
        .filter(item => item.playlistId === p.id)
        .map(item => ({ url: item.url, title: item.title, position: item.position })),
    }))
  }

  if (sections.has("queue")) {
    const allQueue = db.select().from(queue).all()
    data.queue = allQueue.map(q => ({ url: q.url, title: q.title, channel: q.channel, duration: q.duration, position: q.position }))
  }

  if (sections.has("history")) {
    const allHistory = db.select().from(history).all()
    data.history = allHistory.map(h => ({ url: h.url, title: h.title, channel: h.channel, duration: h.duration, startedAt: h.startedAt, finishedAt: h.finishedAt, watchedDuration: h.watchedDuration, playedAt: h.playedAt }))
  }

  if (sections.has("config")) {
    const allConfig = db.select().from(config).all()
    data.config = allConfig.map(c => ({ key: c.key, value: c.value }))
  }

  if (sections.has("ratings")) {
    const allRatings = db.select().from(ratings).all()
    data.ratings = allRatings.map(r => ({
      url: r.url,
      title: r.title,
      channel: r.channel,
      duration: r.duration,
      rating: r.rating,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }))
  }

  if (sections.has("tracker")) {
    const allMedia = db.select().from(mediaStats).all()
    const allEvents = db.select().from(trackerEvents).all()
    const allDaily = db.select().from(trackerDaily).all()
    data.tracker = {
      media: allMedia.map(m => ({
        url: m.url,
        title: m.title,
        channel: m.channel,
        duration: m.duration,
        playCount: m.playCount,
        repeatCount: m.repeatCount,
        watchedSeconds: m.watchedSeconds,
        completedCount: m.completedCount,
        skipCount: m.skipCount,
        lastPosition: m.lastPosition,
        firstPlayedAt: m.firstPlayedAt,
        lastPlayedAt: m.lastPlayedAt,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      })),
      events: allEvents.map(e => ({
        url: e.url,
        event: e.event,
        detail: e.detail,
        title: e.title,
        position: e.position,
        duration: e.duration,
        deltaSeconds: e.deltaSeconds,
        at: e.at,
      })),
      daily: allDaily.map(d => ({
        day: d.day,
        watchedSeconds: d.watchedSeconds,
        plays: d.plays,
        repeats: d.repeats,
        updatedAt: d.updatedAt,
      })),
    }
  }

  return data
}

export function exportAll(file?: string, include: ExportSection[] = ALL_SECTIONS): ExportData {
  const data = getExportData(include)
  if (file) {
    writeFileSync(file, JSON.stringify(data, null, 2))
  }
  return data
}

export function importData(data: ExportData, options: { merge?: boolean; include?: ExportSection[]; dryRun?: boolean } = {}): { imported: number; dryRun?: boolean } {
  const { merge = false, include = ALL_SECTIONS, dryRun = false } = options
  const sections = new Set(include)
  let imported = 0
  const dryRunRollback = Symbol("dryRunRollback")

  const transaction = sqlite.transaction(() => {
    if (sections.has("playlists")) {
      if (!merge) {
        db.delete(playlistItems).run()
        db.delete(playlists).run()
      }

      for (const p of data.playlists || []) {
        const existing = db.select().from(playlists).where(eq(playlists.name, p.name)).get()
        let playlistId = existing?.id

        if (!existing) {
          db.insert(playlists).values({ name: p.name }).run()
          const newPlaylist = db.select().from(playlists).where(eq(playlists.name, p.name)).get()!
          playlistId = newPlaylist.id
        }

        if (playlistId) {
          const existingItems = merge && existing
            ? db.select().from(playlistItems).where(eq(playlistItems.playlistId, playlistId)).all()
            : []
          const seenUrls = new Set(existingItems.map(item => item.url))
          let maxPosition = existingItems.length > 0
            ? Math.max(...existingItems.map(item => item.position)) + 1
            : 0

          for (const item of p.items || []) {
            if (merge && existing && seenUrls.has(item.url)) continue
            db.insert(playlistItems).values({
              playlistId,
              url: item.url,
              title: item.title,
              position: merge && existing ? maxPosition++ : item.position,
            }).run()
            seenUrls.add(item.url)
            imported++
          }
        }
      }
    }

    if (sections.has("queue")) {
      if (!merge) {
        db.delete(playbackState).run()
        db.delete(queue).run()
      }

      const existingItems = merge ? db.select().from(queue).all() : []
      const existingUrls = new Set(existingItems.map(item => item.url))
      let nextPosition = existingItems.length > 0
        ? Math.max(...existingItems.map(item => item.position)) + 1
        : 0

      for (const q of data.queue || []) {
        if (merge && existingUrls.has(q.url)) continue
        db.insert(queue).values({
          url: q.url,
          title: q.title,
          channel: q.channel,
          duration: q.duration,
          position: merge ? nextPosition++ : q.position,
        }).run()
        existingUrls.add(q.url)
        imported++
      }
    }

    if (sections.has("history")) {
      if (!merge) {
        db.delete(history).run()
      }

      for (const h of data.history || []) {
        db.insert(history).values({
          url: h.url,
          title: h.title,
          channel: h.channel,
          duration: h.duration,
          startedAt: h.startedAt,
          finishedAt: h.finishedAt,
          watchedDuration: h.watchedDuration,
          playedAt: h.playedAt,
        }).run()
        imported++
      }
    }

    if (sections.has("config")) {
      if (!merge) {
        db.delete(config).run()
      }

      for (const c of data.config || []) {
        const existing = db.select().from(config).where(eq(config.key, c.key)).get()
        if (existing) {
          db.update(config).set({ value: c.value, updatedAt: nowSql() }).where(eq(config.key, c.key)).run()
        } else {
          db.insert(config).values({ key: c.key, value: c.value }).run()
        }
        imported++
      }
    }

    if (sections.has("ratings")) {
      if (!merge) {
        db.delete(ratings).run()
      }

      for (const r of data.ratings || []) {
        const existing = db.select().from(ratings).where(eq(ratings.url, r.url)).get()
        if (existing) {
          db.update(ratings).set({
            rating: r.rating,
            title: r.title ?? existing.title,
            channel: r.channel ?? existing.channel,
            duration: r.duration ?? existing.duration,
            updatedAt: nowSql(),
          }).where(eq(ratings.id, existing.id)).run()
        } else {
          db.insert(ratings).values({
            url: r.url,
            title: r.title,
            channel: r.channel,
            duration: r.duration,
            rating: r.rating,
          }).run()
        }
        imported++
      }
    }

    if (sections.has("tracker")) {
      if (!merge) {
        db.delete(trackerEvents).run()
        db.delete(trackerDaily).run()
        db.delete(mediaStats).run()
      }

      const tracker = data.tracker
      if (tracker) {
        for (const m of tracker.media || []) {
          const existing = merge ? db.select().from(mediaStats).where(eq(mediaStats.url, m.url)).get() : undefined
          if (existing) {
            db.update(mediaStats).set({
              title: m.title ?? existing.title,
              channel: m.channel ?? existing.channel,
              duration: m.duration ?? existing.duration,
              playCount: existing.playCount + (Number(m.playCount) || 0),
              repeatCount: existing.repeatCount + (Number(m.repeatCount) || 0),
              watchedSeconds: existing.watchedSeconds + (Number(m.watchedSeconds) || 0),
              completedCount: existing.completedCount + (Number(m.completedCount) || 0),
              skipCount: existing.skipCount + (Number(m.skipCount) || 0),
              lastPosition: typeof m.lastPosition === "number" ? m.lastPosition : existing.lastPosition,
              firstPlayedAt: existing.firstPlayedAt || m.firstPlayedAt || null,
              lastPlayedAt: m.lastPlayedAt && (!existing.lastPlayedAt || m.lastPlayedAt > existing.lastPlayedAt) ? m.lastPlayedAt : existing.lastPlayedAt,
              updatedAt: nowSql(),
            }).where(eq(mediaStats.id, existing.id)).run()
          } else {
            db.insert(mediaStats).values({
              url: m.url,
              title: m.title ?? null,
              channel: m.channel ?? null,
              duration: m.duration ?? null,
              playCount: Number(m.playCount) || 0,
              repeatCount: Number(m.repeatCount) || 0,
              watchedSeconds: Number(m.watchedSeconds) || 0,
              completedCount: Number(m.completedCount) || 0,
              skipCount: Number(m.skipCount) || 0,
              lastPosition: typeof m.lastPosition === "number" ? m.lastPosition : 0,
              firstPlayedAt: m.firstPlayedAt ?? null,
              lastPlayedAt: m.lastPlayedAt ?? null,
              createdAt: m.createdAt ?? nowSql(),
              updatedAt: m.updatedAt ?? nowSql(),
            }).run()
          }
          imported++
        }

        const existingEventKeys = new Set<string>()
        if (merge) {
          const existingEvents = db.select().from(trackerEvents).all()
          for (const e of existingEvents) {
            existingEventKeys.add(`${e.url}\u0000${e.at}\u0000${e.event}\u0000${e.deltaSeconds}\u0000${e.position ?? ""}\u0000${e.detail ?? ""}`)
          }
        }
        for (const e of tracker.events || []) {
          const key = `${e.url}\u0000${e.at}\u0000${e.event}\u0000${Number(e.deltaSeconds) || 0}\u0000${e.position ?? ""}\u0000${e.detail ?? ""}`
          if (merge && existingEventKeys.has(key)) continue
          db.insert(trackerEvents).values({
            url: e.url,
            event: e.event,
            detail: e.detail ?? null,
            title: e.title ?? null,
            position: typeof e.position === "number" ? e.position : null,
            duration: typeof e.duration === "number" ? e.duration : null,
            deltaSeconds: Number(e.deltaSeconds) || 0,
            at: e.at,
          }).run()
          existingEventKeys.add(key)
          imported++
        }

        for (const d of tracker.daily || []) {
          const existing = merge ? db.select().from(trackerDaily).where(eq(trackerDaily.day, d.day)).get() : undefined
          if (existing) {
            db.update(trackerDaily).set({
              watchedSeconds: existing.watchedSeconds + (Number(d.watchedSeconds) || 0),
              plays: existing.plays + (Number(d.plays) || 0),
              repeats: existing.repeats + (Number(d.repeats) || 0),
              updatedAt: nowSql(),
            }).where(eq(trackerDaily.day, d.day)).run()
          } else {
            db.insert(trackerDaily).values({
              day: d.day,
              watchedSeconds: Number(d.watchedSeconds) || 0,
              plays: Number(d.plays) || 0,
              repeats: Number(d.repeats) || 0,
              updatedAt: d.updatedAt ?? nowSql(),
            }).run()
          }
          imported++
        }
      }
    }

    if (dryRun) {
      throw dryRunRollback
    }
  })

  try {
    transaction()
  } catch (err) {
    if (err !== dryRunRollback) throw err
  }
  return dryRun ? { imported, dryRun: true } : { imported }
}

export function importAll(file: string, options: { merge?: boolean; include?: ExportSection[]; dryRun?: boolean } = {}): { imported: number; dryRun?: boolean } {
  if (!existsSync(file)) {
    throw new Error(`File not found: ${file}`)
  }

  const content = readFileSync(file, "utf-8")
  let data: ExportData
  try {
    data = JSON.parse(content)
  } catch {
    throw new Error(`Invalid JSON in file: ${file}`)
  }

  return importData(data, options)
}
