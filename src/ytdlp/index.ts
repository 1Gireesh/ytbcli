import { spawn } from "child_process"
import { mkdirSync } from "fs"
import { getTimeoutMs } from "../cli/runtime"

export interface SearchResult {
  id: string
  title: string
  channel: string
  duration: string
  durationSeconds?: number
  url: string
}

export function parseDurationToSeconds(duration: string): number | undefined {
  const parts = duration.split(":").map(Number)
  if (parts.some((p) => Number.isNaN(p))) return undefined
  if (parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined) return parts[0] * 60 + parts[1]
  if (parts.length === 3 && parts[0] !== undefined && parts[1] !== undefined && parts[2] !== undefined) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2]
  }
  return undefined
}

interface InnerTubeResponse {
  contents?: {
    twoColumnSearchResultsRenderer?: {
      primaryContents?: {
        sectionListRenderer?: {
          contents?: Array<{
            itemSectionRenderer?: {
              contents?: Array<{
                videoRenderer?: {
                  videoId: string
                  title: { runs: Array<{ text: string }> }
                  ownerText: { runs: Array<{ text: string }> }
                  lengthText?: { simpleText: string }
                }
              }>
            }
          }>
        }
      }
    }
  }
}

const CLIENT = {
  hl: "en",
  gl: "US",
  clientName: "WEB",
  clientVersion: "2.20260626.01.00",
}

async function innertubeSearch(query: string, count = 5): Promise<SearchResult[]> {
  const body = {
    context: { client: CLIENT },
    query,
  }

  const timeoutMs = getTimeoutMs(30000)
  const res = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-YouTube-Client-Name": "1",
      "X-YouTube-Client-Version": CLIENT.clientVersion,
    },
    body: JSON.stringify(body),
    signal: timeoutMs && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
  })

  if (!res.ok) throw new Error(`YouTube API error: ${res.status}`)

  const data = (await res.json()) as InnerTubeResponse
  const items = data.contents?.twoColumnSearchResultsRenderer?.primaryContents
    ?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || []

  const results: SearchResult[] = []
  for (const item of items) {
    const v = item.videoRenderer
    if (!v) continue
    const duration = v.lengthText?.simpleText || "0:00"
    results.push({
      id: v.videoId,
      title: v.title.runs[0]?.text || "Unknown",
      channel: v.ownerText.runs[0]?.text || "Unknown",
      duration,
      durationSeconds: parseDurationToSeconds(duration),
      url: `https://www.youtube.com/watch?v=${v.videoId}`,
    })
    if (results.length >= count) break
  }

  return results
}

function runYtdlp(args: string[], timeout = getTimeoutMs(60000) ?? 60000): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn("yt-dlp", args, {
      stdio: ["ignore", "pipe", "pipe"],
    })

    let stdout = ""
    let stderr = ""

    proc.stdout.on("data", (data) => {
      stdout += data.toString()
    })

    proc.stderr.on("data", (data) => {
      stderr += data.toString()
    })

    const timer = timeout > 0
      ? setTimeout(() => {
        proc.kill()
        reject(new Error("yt-dlp timed out"))
      }, timeout)
      : null

    proc.on("close", (code) => {
      if (timer) clearTimeout(timer)
      if (code === 0) {
        resolve(stdout)
      } else {
        reject(new Error(stderr || `yt-dlp exited with code ${code}`))
      }
    })

    proc.on("error", (err) => {
      if (timer) clearTimeout(timer)
      reject(err)
    })
  })
}

async function ytdlpSearch(query: string, count = 5): Promise<SearchResult[]> {
  const output = await runYtdlp([
    `ytsearch${count}:${query}`,
    "--dump-json",
    "--no-download",
    "--no-warnings",
    "--extractor-args", "youtube:player_client=android",
  ])

  const lines = output.trim().split("\n").filter(Boolean)
  const results: SearchResult[] = []

  for (const line of lines) {
    try {
      const data = JSON.parse(line)
      const mins = Math.floor((data.duration || 0) / 60)
      const secs = (data.duration || 0) % 60
      results.push({
        id: data.id,
        title: data.title,
        channel: data.channel || data.uploader || "Unknown",
        duration: `${mins}:${secs.toString().padStart(2, "0")}`,
        durationSeconds: data.duration || undefined,
        url: data.webpage_url || `https://www.youtube.com/watch?v=${data.id}`,
      })
    } catch {
      continue
    }
  }

  return results
}

export async function search(query: string, count = 5): Promise<SearchResult[]> {
  try {
    return await innertubeSearch(query, count)
  } catch {
    return ytdlpSearch(query, count)
  }
}

export async function getVideoInfo(url: string): Promise<{ id: string; title: string; channel: string; duration: string } | null> {
  const match = url.match(/(?:v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/)
  const videoId = match?.[1]
  if (!videoId) return null

  try {
    const results = await innertubeSearch(videoId, 5)
    const hit = results.find(result => result.id === videoId)
    if (hit) return hit
  } catch {}

  try {
    const output = await runYtdlp([
      `https://www.youtube.com/watch?v=${videoId}`,
      "--dump-json",
      "--no-download",
      "--no-warnings",
      "--extractor-args", "youtube:player_client=android",
    ], 15000)
    const data = JSON.parse(output.trim().split("\n")[0] || "{}")
    if (!data.id) return null
    const mins = Math.floor((data.duration || 0) / 60)
    const secs = (data.duration || 0) % 60
    return {
      id: data.id,
      title: data.title || "Unknown",
      channel: data.channel || data.uploader || "Unknown",
      duration: `${mins}:${secs.toString().padStart(2, "0")}`,
    }
  } catch {
    return null
  }
}

export interface DownloadAudioOptions {
  outputDir: string
  timeoutMs?: number
}

export async function downloadAudio(urls: string[], options: DownloadAudioOptions): Promise<void> {
  const uniqueUrls = Array.from(new Set(urls.filter(Boolean)))
  if (uniqueUrls.length === 0) {
    throw new Error("No URLs to download")
  }

  mkdirSync(options.outputDir, { recursive: true })

  const args = [
    "--extract-audio",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "0",
    "--no-playlist",
    "--output",
    `${options.outputDir}/%(title)s [%(id)s].%(ext)s`,
    ...uniqueUrls,
  ]

  await new Promise<void>((resolve, reject) => {
    const proc = spawn("yt-dlp", args, {
      stdio: "inherit",
    })
    let settled = false
    const timeoutMs = options.timeoutMs
    const timer = timeoutMs && timeoutMs > 0
      ? setTimeout(() => {
          if (settled) return
          settled = true
          proc.kill("SIGTERM")
          reject(new Error("yt-dlp timed out"))
        }, timeoutMs)
      : null

    proc.on("close", (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`yt-dlp exited with code ${code}`))
      }
    })

    proc.on("error", (err) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(err)
    })
  })
}
