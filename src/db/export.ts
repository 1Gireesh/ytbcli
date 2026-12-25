import { readFileSync, writeFileSync, existsSync } from "fs"
import { db, sqlite } from "./index"
import { playlists, playlistItems, queue, history, config, ratings, playbackState } from "./schema"
import { eq } from "drizzle-orm"
import { nowSql } from "./time"

export type ExportSection = "playlists" | "queue" | "history" | "config" | "ratings"

export const ALL_SECTIONS: ExportSection[] = ["playlists", "queue", "history", "config", "ratings"]

export interface ExportData {
  playlists?: {
    name: string
    items: { url: string; title: string | null; position: number }[]
  }[]
  queue?: { url: string; title: string | null; channel: string | null; duration: number | null; position: number }[]
  history?: { url: string; title: string | null; channel: string | null; duration: number | null; startedAt: string | null; finishedAt: string | null; watchedDuration: number | null; playedAt: string | null }[]
  config?: { key: string; value: string }[]
  ratings?: { url: string; title: string | null; channel: string | null; duration: number | null; rating: number; createdAt: string | null; updatedAt: string | null }[]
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
