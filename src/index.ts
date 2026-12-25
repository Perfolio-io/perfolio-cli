#!/usr/bin/env node
import { parseArgs } from "./lib/args";
import { runAuth } from "./commands/auth";
import { runLog } from "./commands/log";
import { runMcpInstall } from "./commands/mcpInstall";
import { getVersion } from "./lib/version";
import { error, info, style } from "./lib/output";

const HELP = `
${style.bold("pfl")}: Perfolio command-line tool

${style.bold("USAGE")}
  pfl <command> [options]

${style.bold("COMMANDS")}
  auth                 Store your Perfolio token (from Settings → MCP)
  mcp install          Connect your AI tools to Perfolio (Cursor, Claude, Codex, …)
  log "<text>"         Capture a win in seconds. It lands in your review inbox

${style.bold("AUTH")}
  pfl auth                       Prompt for a token and store it securely
  echo "$PERFOLIO_TOKEN" | pfl auth
                                 Store a token non-interactively (stdin)
  pfl auth --status              Show whether you're signed in
  pfl auth --logout              Remove the stored token

${style.bold("MCP INSTALL")}
  pfl mcp install                Pick your tools from a list (needs a terminal)
  pfl mcp install --all          Install into every tool found on this machine
  pfl mcp install --client cursor,codex
                                 Install into specific tools (comma-separated)
  Tools: cursor, claude (Claude Desktop), claude-code, codex, antigravity,
         vscode (VS Code / Copilot), windsurf, gemini

${style.bold("LOG")}
  pfl log "Shipped the multi-region failover, cut RTO 30m → 90s"
  pfl log -m "…"                 Provide text via a flag
  pfl log --force "…"            Skip significance coaching
  pfl log --at 2026-09-01 "…"    Backdate the entry
  echo "…" | pfl log             Log piped text

${style.bold("GLOBAL OPTIONS")}
  --api-url <url>        Override the API base URL (default https://perfolio.io);
                         must be https, or http for localhost only
  --yes                 Confirm a non-default API URL without asking (auth, mcp install)
  --json                Machine-readable output (log)
  -h, --help            Show this help
  -v, --version         Show the version

Docs: https://perfolio.io
`;

function printHelp(): void {
  info(HELP.trimEnd());
}

async function main(): Promise<number> {
  const raw = process.argv.slice(2);
  const first = raw[0];

  if (!first || first === "-h" || first === "--help" || first === "help") {
    printHelp();
    return 0;
  }
  if (first === "-v" || first === "--version") {
    info(getVersion());
    return 0;
  }

  switch (first) {
    case "auth":
      return runAuth(parseArgs(raw.slice(1)));
    case "log":
      return runLog(parseArgs(raw.slice(1)));
    case "mcp": {
      const sub = raw[1];
      if (sub === "install") return runMcpInstall(parseArgs(raw.slice(2)));
      error(`Unknown mcp subcommand${sub ? ` "${sub}"` : ""}. Did you mean: pfl mcp install?`);
      return 1;
    }
    default:
      error(`Unknown command "${first}".`);
      info(style.dim("Run `pfl --help` to see available commands."));
      return 1;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
