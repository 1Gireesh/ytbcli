# ytcli Agent Contract

This document is the canonical integration reference for AI agents and automation using `ytcli`.

## Invocation

Run the compiled binary (`ytcli`) or, from a checkout, `bun run src/index.ts`. Every command supports the global options below, before or after the subcommand.

```bash
ytcli --json capabilities
ytcli --json doctor
ytcli --json schema
ytcli --json playlist list fav --limit 20 --fields id,title,url
```

### Global options

| Option | Purpose |
| --- | --- |
| `--json` | Emit a JSON success/error envelope. Same as `--format json`. |
| `--format <table\|json\|jsonl>` | Select output format. `table` is human-facing, `json` is the envelope, `jsonl` emits one JSON object per line. |
| `--compact` | Emit single-line JSON envelopes. |
| `--fields <a,b.c>` | Restrict JSON item/object output to selected fields. Supports dotted paths. |
| `--dry-run` | Validate and preview without changing database, files, or mpv state. |
| `--no-input` | Never prompt interactively. Destructive commands then fail unless `--yes`/`--force` or `--dry-run` is also given. |
| `--yes`, `--force` | Confirm destructive operations non-interactively. `--force` is an alias of `--yes`. |
| `--quiet` | Suppress human text output. |
| `--timeout <seconds>` | Timeout for network requests, yt-dlp, and mpv IPC operations. |
| `--session <name>` | Namespace for session cache files. Also read from `YTCLI_SESSION`. |
| `--seed <number>` | Deterministic shuffle seed for playlist shuffle. |
| `--no-autostart` | Never launch mpv automatically. Also `YTCLI_MPV_AUTOSTART=0`. |
| `--if-revision <revision>` | Fail with exit 7 if the current state revision differs from the supplied value. |

### Output envelopes

Success (`--json` / `--format json`):

```json
{
  "ok": true,
  "data": { "...": "command-specific" },
  "meta": { "schemaVersion": 1, "version": "1.0.0" }
}
```

Error (written to stderr):

```json
{
  "ok": false,
  "error": {
    "code": "NOT_FOUND",
    "message": "Playlist \"fav\" not found",
    "hint": "List playlists with `ytcli playlist names`."
  },
  "meta": { "schemaVersion": 1, "version": "1.0.0" }
}
```

List commands return `data` with `items`, `total`, `offset`, `limit`, and `nextCursor` (a string offset for the next page, or `null`). JSONL lists emit `{ "type": "item", "data": ... }` per item followed by a `{ "type": "summary", "ok": true, ... }` line.

Timestamps are normalized to UTC ISO-8601 strings ending in `Z`.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Internal error |
| `2` | Usage error: unknown command/option or invalid arguments |
| `3` | Not found |
| `4` | Validation error or confirmation required/aborted |
| `5` | Dependency failure (mpv, yt-dlp, database) |
| `6` | Network error or timeout |
| `7` | Busy or conflict (for example revision mismatch) |

`--help` and `--version` exit 0. Unknown commands/options are rejected by strict yargs parsing rather than silently ignored.

## Canonical commands

Use these canonical names. Stable numeric IDs are returned as `id`; commands that mutate or select single items accept `--id` where listed.

### Discovery and health

```bash
ytcli schema --json
ytcli capabilities --json
ytcli doctor --json
```

- `schema` describes the global options, exit codes, envelope, and command catalog.
- `capabilities` reports version, format support, feature flags, paths, and mpv/yt-dlp availability.
- `doctor` checks database health, binaries, and mpv socket reachability.

### Playback

```bash
ytcli play <url|video-id|search-index>
ytcli play --url <url> --video
ytcli play --video-id <11-char-id>
ytcli play --index <n>          # uses last search results for the session
ytcli status
ytcli current
ytcli next | prev | pause | stop
```

- `--video` / `-v` opts into video; audio-only is the default.
- `play` supports `--keep-queue` to avoid clearing/appending the queue.
- `status` and `current` never start mpv. Read-only commands fail with exit 3 when nothing is playing.
- Playback starts an idle mpv on `MPV_SOCKET` (default `/tmp/mpvsocket`) unless `--no-autostart` or `YTCLI_MPV_AUTOSTART=0` is set. Startup uses a lock file and detects stale sockets without killing unrelated processes.
- `--dry-run` previews playback index/target changes without touching the queue or mpv.

### Search

```bash
ytcli search <query...> [--count <1-50>]
```

Search writes results to the session-scoped cache. Prefer explicit `--url`, `--video-id`, `--id`, or `--index` inputs when automating so commands do not depend on hidden cache state. `-n` aliases `--count`.

### Playlists

```bash
ytcli playlist names [--plain] [--limit n] [--offset n]
ytcli playlist create <name>
ytcli playlist delete <name> [--yes]
ytcli playlist rename <old> <new>
ytcli playlist copy <source> <dest>
ytcli playlist merge <source> <dest>
ytcli playlist info <name>
ytcli playlist duplicate <name>
ytcli playlist deduplicate <name> [--yes]
ytcli playlist add <name> <url> [title]
ytcli playlist remove <name> [index] [--id <item-id>] [--yes]
ytcli playlist move <name> [from] [to] [--id <item-id> --to <to>]
ytcli playlist swap <name> [index1] [index2] [--id1 <id1> --id2 <id2>]
ytcli playlist list <name> [--plain] [--limit n] [--offset n]
ytcli playlist search <name> <query>
ytcli playlist filter <name> <query>
ytcli playlist sort <name> <title|url|position> [--reverse]
ytcli playlist clear <name> [--yes]
ytcli playlist export <name> [file]
ytcli playlist import <name> <file> [--replace] [--yes]
ytcli playlist play <name> [index] [--id <item-id>] [--shuffle] [--video]
ytcli playlist pick [index] [--playlist <name>] [--id <item-id>] [--video]
```

- `playlist names` lists playlist records; `playlist list <name>` lists items inside a playlist.
- `playlist browse <name>` writes a session-scoped browse cache used by `playlist pick`, but `--playlist <name>` or `--id <item-id>` avoids cache dependency. `--name` remains as a compatibility alias for `--playlist`.
- Playlist mutations return `revision`; pass it back with `--if-revision` to guard concurrent edits.

### Queue

```bash
ytcli queue add --url <url> [--title t] [--channel c] [--duration seconds]
ytcli queue add --video-id <11-char-id> [--title t]
ytcli queue add <selection>                 # e.g. 1, 1-3, all from search results
ytcli queue list [--limit n] [--offset n]
ytcli queue current | next | prev | peek
ytcli queue play [index] [--id <item-id>] [--video]
ytcli queue sync
ytcli queue remove [index] [--id <item-id>] [--yes]
ytcli queue move [from] [to] [--id <item-id> --to <to>]
ytcli queue clear [--yes]
ytcli queue position
ytcli queue set-position <seconds>
ytcli queue repeat [off|one|all]
ytcli queue shuffle [on|off|toggle]
```

Queue responses include `queueRevision`. Mutating commands accept `--if-revision` and reject stale writes with exit 7.

### History

```bash
ytcli history list [--limit n] [--offset n] [--min-rating n] [--sort date|rating|title|url|channel] [--plain]
ytcli history browse [count] [--offset n]
ytcli history search <query>
ytcli history filter <query> [--field title|url|channel|all]
ytcli history info | stats
ytcli history recent [count]
ytcli history sort <date|rating|title|url|channel>
ytcli history channels
ytcli history top [count]
ytcli history unique
ytcli history play [index] [--id <history-id>] [--video] [--cache]
ytcli history remove [index] [--id <history-id>] [--yes]
ytcli history remove-url <url> [--yes]
ytcli history clear [--older-than days] [--yes]
ytcli history deduplicate [--yes]
ytcli history export [file] [--limit n]
ytcli history import <file> [--merge] [--yes]
ytcli history backup [file]
ytcli history restore <file> [--yes]
```

### Ratings

```bash
ytcli rate <1-10> [target] [--url <url>] [--video-id <11-char-id>]
ytcli rate list [--min n] [--sort rating|date|title] [--limit n] [--offset n]
ytcli rate get [target] [--url <url>] [--video-id <11-char-id>]
ytcli rate remove [target] [--url <url>] [--video-id <11-char-id>] [--yes]
```

Ratings accept scores from 1 to 10, including `8` or `8/10`.

### Tracker

```bash
ytcli tracker stats
ytcli tracker list [--sort watched|plays|repeats|recent|title] [--query text] [--limit n] [--offset n]
ytcli tracker show [target] [--id <media-id>] [--url <url>] [--video-id <11-char-id>] [--events n]
ytcli tracker events [--limit n] [--offset n] [--type play|repeat|pause|resume|seek|complete|stop|error|quit|end] [--url <url>] [--id <media-id>]
ytcli tracker top [count] [--by watched|plays|repeats]
ytcli tracker daily [days]
ytcli tracker status
ytcli tracker clear [--yes]
```

The tracker records watch time, play/repeat counts, completion/skip counts, and lightweight playback events (play, repeat, pause, resume, seek, complete, stop, error, quit, end) without a daemon. A small mpv Lua script is embedded by ytcli and passed via `--script` on mpv startup or attached to an already-running mpv via IPC. Events are appended to a compact JSONL log scoped to the database path (see `capabilities.paths.trackerLog`) and ingested into SQLite opportunistically before normal (non-`--dry-run`) CLI commands. Heartbeat deltas are aggregated into watch time; event log rows are bounded to the most recent 10,000 entries.

- `tracker stats` returns aggregate watched seconds, plays, repeats, unique media, completions, skips, event count, and today's totals.
- `tracker list` returns tracked media with stable numeric `id` values and aggregate counters; `tracker show` resolves by stable ID, URL, 11-character video ID, or text.
- `tracker events` returns recent event rows, newest first, with optional type/URL/media-ID filters.
- `tracker clear` is destructive and requires `--yes`/`--force`, interactive confirmation, or `--dry-run`.
- Set config `tracker.enabled=false` to disable new tracker attachments/logging. `--dry-run` never ingests logs or writes tracker state.

### Config and data

```bash
ytcli config get <key>
ytcli config set <key> <value>
ytcli config list
ytcli config reset [key] [--yes]
ytcli config path
ytcli config fzf-aliases
ytcli export [file] [--include playlists,queue,history,config,ratings,tracker]
ytcli import <file> [--include ...] [--merge] [--yes]
```

### Downloads

```bash
ytcli download current [--output dir]
ytcli download history [selection] [--limit n] [--offset n] [--output dir]
ytcli download playlist <name> [selection] [--output dir]
```

`--output` / `-o` defaults to `$HOME/Music`. `--dry-run` reports the URLs and output directory without invoking yt-dlp.

## Safety and concurrency rules

1. Mutating commands are deterministic and report the new state or revision in response data.
2. Destructive commands (`delete`, `clear`, `remove`, `reset`, `deduplicate`, non-merge `import`/`restore`, `rate remove`) require `--yes`/`--force`, an interactive confirmation, or `--dry-run`. In non-TTY contexts they fail with exit 4 unless confirmed.
3. `--dry-run` performs no database writes, file writes, downloads, mpv launch, or mpv state changes.
4. Pass `--if-revision <revision>` on mutations after reading a list/info response to prevent lost updates; mismatches return exit 7 (`CONFLICT`).
5. Session-scoped cache files live under the system temporary directory (`<tmp>/ytcli-<uid>-<session>-*.json`) and are isolated by `--session`/`YTCLI_SESSION`. Prefer explicit inputs over cache reuse in automation.
6. Never parse human stdout when `--json` or `--format json|jsonl` is available. Error output is always JSON on stderr in machine formats.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `YTCLI_DB_PATH` | Override SQLite database path. Default: `$HOME/.local/share/ytcli/ytcli.db`. |
| `YTCLI_SESSION` | Default cache session namespace. |
| `MPV_SOCKET` | mpv IPC socket path. Default: `/tmp/mpvsocket`. |
| `YTCLI_MPV_AUTOSTART=0` | Disable automatic mpv startup, equivalent to `--no-autostart`. |

10. The tracker Lua script is attached only to mpv processes used for playback and cleans up on shutdown. Its JSONL log and script live next to the database path so isolated `YTCLI_DB_PATH` environments do not share state. `--dry-run` skips tracker ingestion and script attachment.

## Out of scope

The optional stdio MCP server is intentionally not part of this build; `capabilities` reports `features.mcp: false`.
