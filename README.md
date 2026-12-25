# @perfolio.io/cli

Your coding agents draft your work record. One command connects Claude Code,
Cursor, Codex and five other AI tools to [Perfolio](https://perfolio.io). You
review every draft in your Inbox before it counts.

```bash
npx @perfolio.io/cli auth
npx @perfolio.io/cli mcp install
npx @perfolio.io/cli log "Shipped multi-region failover, cut RTO 30m → 90s"
```

Install globally to get the short `pfl` command:

```bash
npm install -g @perfolio.io/cli
pfl log "Led the calibration doc that got two engineers promoted"
```

## Commands

### `pfl auth`

Stores your Perfolio API token. Create one at **Settings → Connections → MCP server** in the web app
(it looks like `pfl_live_…`). The token is saved to your OS keychain (macOS
Keychain / Linux `secret-tool`) when available, and otherwise to a `0600` file
under `~/.config/perfolio`. It is never printed back or written to a shared
location. Installing MCP necessarily copies the bearer token into the selected
client's user-private configuration, as described below.

```bash
pfl auth                       # prompt (input hidden) and verify
echo "$PERFOLIO_TOKEN" | pfl auth   # non-interactive: read the token from stdin
pfl auth --status              # show whether you're signed in
pfl auth --logout              # remove the stored token
```

### `pfl mcp install`

Writes the Perfolio MCP server into your AI tools' config, reusing the token
from `pfl auth`. With no flags it shows a picker (arrow keys, space to toggle,
enter to confirm) with the tools it finds on your machine already ticked. It
needs a terminal for that: in a script, pass `--client` or `--all`, because the
CLI never guesses where to put a token.

```bash
pfl mcp install                          # pick from a list
pfl mcp install --all                    # every tool below that is found on this machine
pfl mcp install --client cursor,codex    # specific tools, installed or not
```

| `--client` | Tool | Written to |
| --- | --- | --- |
| `cursor` | Cursor | `~/.cursor/mcp.json` |
| `claude` | Claude Desktop | `claude_desktop_config.json` (see below) |
| `claude-code` | Claude Code | by running `claude mcp add` (see below) |
| `codex` | Codex | `~/.codex/config.toml` (`$CODEX_HOME` if set) |
| `antigravity` | Google Antigravity | `~/.gemini/config/mcp_config.json` |
| `vscode` | VS Code / Copilot | `~/.copilot/mcp-config.json` (`$COPILOT_HOME` if set) |
| `windsurf` | Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| `gemini` | Gemini CLI | `~/.gemini/settings.json` |

`copilot`, `claude-desktop` and `gemini-cli` are accepted as aliases. `--all`
(also `--client all`) only touches tools it can find, so it never creates config
for software you do not have; it fails if it finds none. When you name tools
with `--client`, the run prints a per-client summary and exits non-zero unless
**every** named tool was configured (one that is missing, or on an unsupported
platform, counts as not configured).

**How files are written.** Each config is merged, never replaced: your other
servers and settings are kept (Codex's TOML is edited only where Perfolio's own
table is, everything else byte-for-byte; if Perfolio is defined in a way that
cannot be edited safely, the file is left untouched and you are told why).
Because these tools require the bearer in their config, the CLI makes the
direct parent directory user-only (`0700`) and writes both the config and its
`.bak` as `0600` on POSIX systems. Existing files and stale backups are secured
before use; a stale backup is removed when no current config exists.
Replacement uses a synced temporary file in the same directory followed by an
atomic rename, and the original is not changed if its backup fails or cannot be
read back byte-for-byte. The file-fallback credentials and CLI settings are
written the same way. A file that is not valid JSON is refused; `--force`
replaces it (keeping a `.bak`) only for files that hold nothing but MCP servers.
Claude Desktop's and Gemini CLI's files also hold your other settings (and may
contain comments), so `--force` never replaces those: fix the file and re-run.

**Claude Desktop** can only start local programs from its config file, so
Perfolio is reached through the open-source
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge, pinned to one
exact version and started with `npx`, so Node.js must be installed. `mcp-remote`
receives your token, which is why the version is pinned and only changed on
purpose. The token is passed in the environment of that process, not on its
command line.

**Claude Code** keeps its own configuration, so the CLI asks it to do the work:
it runs `claude mcp add --scope user …`. If Perfolio is already registered, the
old entry is removed and the command runs again, so a new token replaces it.
That command takes the token as an argument, so the token is visible in the
process list for the moment it runs. If you would rather avoid that, add it
yourself from Settings → MCP in the web app.

**VS Code / Copilot:** the file above is read by Copilot's own harness; in
Copilot Chat choose the Copilot harness for it to appear. Microsoft is
retiring the older profile `mcp.json` format (the "Local harness") in
February 2027.

### `pfl log`

Captures a win in seconds. It lands as a self-attested item in your Perfolio
review inbox, where you file it against your ladder later.

```bash
pfl log "Cut checkout p99 from 9s to 180ms by re-partitioning the ledger"
pfl log -m "…"
pfl log --force "…"            # skip significance coaching
pfl log --at 2026-09-01 "…"    # backdate
echo "…" | pfl log             # pipe input
```

`pfl auth --token pfl_live_…` still works, but it leaves the secret in your
shell history and in the process list, so it prints a warning; prefer the
prompt, stdin, or the `PERFOLIO_TOKEN` environment variable. On macOS the token
is passed to the Keychain over stdin (`security -i`), never as a command-line
argument.

### API URL

The API base URL must be `https://`; plain `http://` is accepted only for
`localhost`, `127.0.0.0/8` and `[::1]`. Your token is not tied to the origin it
was issued for, so `pfl auth --api-url …` and `pfl mcp install` ask for
confirmation before saving or copying it to any origin other than
`https://perfolio.io` (pass `--yes` to skip the question in scripts), and `pfl
log` prints a notice when it is using one. A `PERFOLIO_API_URL` or stored URL
that no longer passes these rules is ignored with a warning.

## Global options

| Option            | Description                                             |
| ----------------- | ------------------------------------------------------- |
| `--api-url <url>` | Override the API base URL (default `https://perfolio.io`) |
| `--yes`           | Confirm a non-default API URL (`auth`, `mcp install`)     |
| `--json`          | Machine-readable output (for `log`)                      |
| `-h, --help`      | Show help                                                |
| `-v, --version`   | Show version                                             |

Environment variables `PERFOLIO_TOKEN` and `PERFOLIO_API_URL` override the
stored token and base URL respectively — handy for CI.

## Requirements

Node.js ≥ 20.

## Development

```bash
npm ci
npm test        # type-check, compile, run every test, then build dist/
```

Issues and pull requests are welcome. Report security problems privately: see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
