# ytbcli

`ytcli` is a Bun + TypeScript CLI for searching, queueing, rating, and playing YouTube audio/video through mpv IPC, with SQLite storage for playlists, history, queue, config, and ratings.

## Build and run

```bash
bun install
bun run src/index.ts --help
bun build --compile --outfile ytcli src/index.ts
./ytcli --version
```

mpv listens on `/tmp/mpvsocket` by default (`MPV_SOCKET` overrides it). ytcli starts an idle mpv instance when playback needs it unless `--no-autostart` or `YTCLI_MPV_AUTOSTART=0` is set.

## Agent integration

See [`docs/agents.md`](docs/agents.md) for the canonical agent contract: JSON envelopes, `--format jsonl`, exit codes, dry-run/confirmation rules, revision checks, session caches, and the full command catalog.

Useful discovery commands:

```bash
ytcli --json schema
ytcli --json capabilities
ytcli --json doctor
```

## Common commands

```bash
ytcli search "lofi hip hop"
ytcli play 1
ytcli status
ytcli queue add --url https://youtu.be/dQw4w9WgXcQ --title "Example"
ytcli queue list --json
ytcli playlist create favorites
ytcli playlist add favorites https://youtu.be/dQw4w9WgXcQ "Example"
ytcli playlist list favorites --json
ytcli history stats --json
ytcli rate 8 --url https://youtu.be/dQw4w9WgXcQ
ytcli config set playback.repeat all
ytcli export backup.json
```

## Tests

```bash
bun test src/db/__tests__/
bun test src/cli/__tests__/agent-contract.test.ts
```

The agent-contract tests spawn the CLI with isolated `HOME`, `TMPDIR`, `YTCLI_DB_PATH`, and `MPV_SOCKET` values and do not touch your real database or mpv instance.

## Web UI (optional)

```bash
bun run web
```
