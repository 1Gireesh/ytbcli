import { sql } from "drizzle-orm"
import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core"

export const playlists = sqliteTable("playlists", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
})

export const playlistItems = sqliteTable("playlist_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playlistId: integer("playlist_id").notNull().references(() => playlists.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  title: text("title"),
  position: integer("position").notNull().default(0),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
})

export const queue = sqliteTable("queue", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  url: text("url").notNull(),
  title: text("title"),
  channel: text("channel"),
  duration: integer("duration"),
  position: integer("position").notNull().default(0),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
})

export const playbackState = sqliteTable("playback_state", {
  id: integer("id").primaryKey().default(1),
  queueId: integer("queue_id").references(() => queue.id, { onDelete: "set null" }),
  position: real("position").default(0),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
})

export const history = sqliteTable("history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  url: text("url").notNull(),
  title: text("title"),
  channel: text("channel"),
  duration: integer("duration"),
  startedAt: text("started_at"),
  finishedAt: text("finished_at"),
  watchedDuration: integer("watched_duration"),
  playedAt: text("played_at").default(sql`(datetime('now'))`),
})

export const config = sqliteTable("config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
})

export const ratings = sqliteTable("ratings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  url: text("url").notNull().unique(),
  title: text("title"),
  channel: text("channel"),
  duration: integer("duration"),
  rating: integer("rating").notNull(),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
})

export const mediaStats = sqliteTable("media_stats", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  url: text("url").notNull().unique(),
  title: text("title"),
  channel: text("channel"),
  duration: integer("duration"),
  playCount: integer("play_count").notNull().default(0),
  repeatCount: integer("repeat_count").notNull().default(0),
  watchedSeconds: integer("watched_seconds").notNull().default(0),
  completedCount: integer("completed_count").notNull().default(0),
  skipCount: integer("skip_count").notNull().default(0),
  lastPosition: real("last_position").notNull().default(0),
  firstPlayedAt: text("first_played_at"),
  lastPlayedAt: text("last_played_at"),
  createdAt: text("created_at").default(sql`(datetime('now'))`),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
})

export const trackerEvents = sqliteTable("tracker_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  url: text("url").notNull(),
  event: text("event").notNull(),
  detail: text("detail"),
  title: text("title"),
  position: real("position"),
  duration: integer("duration"),
  deltaSeconds: integer("delta_seconds").notNull().default(0),
  at: text("at").notNull().default(sql`(datetime('now'))`),
})

export const trackerDaily = sqliteTable("tracker_daily", {
  day: text("day").primaryKey(),
  watchedSeconds: integer("watched_seconds").notNull().default(0),
  plays: integer("plays").notNull().default(0),
  repeats: integer("repeats").notNull().default(0),
  updatedAt: text("updated_at").default(sql`(datetime('now'))`),
})
