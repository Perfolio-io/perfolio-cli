/**
 * Minimal, dependency-free editing of Codex's `config.toml`.
 *
 * We never parse and re-serialise the document: that would risk mangling the
 * user's other settings and comments. Instead we drop any existing
 * `[mcp_servers.<name>]` table (and its subtables), put a fresh block where the
 * old one was (or at the end if there was none), and leave every other byte as
 * it was. Where a safe edit is impossible (the server is defined as dotted keys
 * or an inline table, or the file is clearly malformed) we refuse and say why,
 * because appending a second definition would produce an invalid TOML file and
 * break the user's whole Codex setup.
 */

export type TomlUpsertResult =
  | { ok: true; text: string; replaced: boolean }
  | { ok: false; reason: string };

/** Quotes a value as a TOML basic string, escaping everything that needs it. */
export function tomlString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0) as number;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

const BARE_KEY = /[A-Za-z0-9_-]/;

type ParsedKey = { parts: string[]; end: number };

function skipSpaces(text: string, from: number): number {
  let i = from;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  return i;
}

/** Parses one bare, "basic" or 'literal' key part starting at `from`. */
function parseKeyPart(text: string, from: number): { value: string; end: number } | null {
  const first = text[from];
  if (first === '"') {
    let value = "";
    let i = from + 1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "\\" && i + 1 < text.length) {
        value += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') return { value, end: i + 1 };
      value += ch;
      i++;
    }
    return null;
  }
  if (first === "'") {
    const close = text.indexOf("'", from + 1);
    return close === -1 ? null : { value: text.slice(from + 1, close), end: close + 1 };
  }
  let i = from;
  while (i < text.length && BARE_KEY.test(text[i])) i++;
  return i === from ? null : { value: text.slice(from, i), end: i };
}

/** Parses a dotted key (`a.b."c d"`), tolerating spaces around the dots. */
function parseDottedKey(text: string, from: number): ParsedKey | null {
  const parts: string[] = [];
  let i = skipSpaces(text, from);
  for (;;) {
    const part = parseKeyPart(text, i);
    if (!part) return null;
    parts.push(part.value);
    i = skipSpaces(text, part.end);
    if (text[i] !== ".") return { parts, end: i };
    i = skipSpaces(text, i + 1);
  }
}

/** `[a.b]` or `[[a.b]]` → its key parts; anything else (including array rows) → null. */
function parseHeader(trimmed: string): string[] | null {
  if (!trimmed.startsWith("[")) return null;
  const isArray = trimmed.startsWith("[[");
  const key = parseDottedKey(trimmed, isArray ? 2 : 1);
  if (!key) return null;
  const close = isArray ? "]]" : "]";
  if (!trimmed.startsWith(close, key.end)) return null;
  const rest = trimmed.slice(key.end + close.length).trim();
  if (rest && !rest.startsWith("#")) return null;
  return key.parts;
}

/** `key.path = value` → the key parts, else null. */
function parseKeyValue(trimmed: string): string[] | null {
  const key = parseDottedKey(trimmed, 0);
  if (!key) return null;
  return trimmed[skipSpaces(trimmed, key.end)] === "=" ? key.parts : null;
}

/**
 * Where we are inside a value that spans lines: inside a multi-line string, or
 * inside an array / inline table that has been opened but not yet closed.
 */
type Lex = { multiline: string | null; depth: number };

const CLEAN: Lex = { multiline: null, depth: 0 };

function endOfBasicString(line: string, from: number): number {
  let i = from + 1;
  while (i < line.length) {
    if (line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] === '"') return i + 1;
    i++;
  }
  return line.length;
}

function findClosing(line: string, from: number, delimiter: string): number {
  let i = from;
  while (i < line.length) {
    if (delimiter === '"""' && line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line.startsWith(delimiter, i)) return i;
    i++;
  }
  return -1;
}

/**
 * Advances the lexer over one line, ignoring comments and anything inside
 * quotes, so a `"""` in a trailing comment or a `[` inside a string never
 * changes the state.
 */
function scanLine(line: string, lex: Lex): Lex {
  let multiline = lex.multiline;
  let depth = lex.depth;
  let i = 0;
  while (i < line.length) {
    if (multiline) {
      const close = findClosing(line, i, multiline);
      if (close === -1) return { multiline, depth };
      i = close + 3;
      multiline = null;
      continue;
    }
    const ch = line[i];
    if (ch === "#") break;
    if (line.startsWith('"""', i)) {
      multiline = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      multiline = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i = endOfBasicString(line, i);
      continue;
    }
    if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      i = end === -1 ? line.length : end + 1;
      continue;
    }
    if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    i++;
  }
  return { multiline, depth };
}

type LineInfo = { header: string[] | null; blankOrComment: boolean };

type Analysis = {
  infos: LineInfo[];
  conflict: string | null;
  unterminated: boolean;
};

function isOurs(parts: readonly string[], name: string): boolean {
  return parts[0] === "mcp_servers" && parts[1] === name;
}

function analyze(lines: readonly string[], name: string): Analysis {
  const infos: LineInfo[] = [];
  let lex = CLEAN;
  let table: string[] = [];
  let conflict: string | null = null;

  for (const line of lines) {
    // The middle of a multi-line string, array or inline table is value text,
    // never a header, a key, or a comment between tables.
    if (lex.multiline || lex.depth > 0) {
      infos.push({ header: null, blankOrComment: false });
      lex = scanLine(line, lex);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      infos.push({ header: null, blankOrComment: true });
      continue;
    }
    const header = parseHeader(trimmed);
    if (header) {
      table = header;
      infos.push({ header, blankOrComment: false });
      continue;
    }
    infos.push({ header: null, blankOrComment: false });

    if (!conflict && !isOurs(table, name)) {
      const keyParts = parseKeyValue(trimmed);
      if (keyParts) {
        const full = [...table, ...keyParts];
        if (full[0] === "mcp_servers" && (full.length === 1 || full[1] === name)) {
          conflict = `defines mcp_servers.${name} with dotted keys or an inline table`;
        }
      }
    }
    lex = scanLine(trimmed, lex);
  }
  return { infos, conflict, unterminated: lex.multiline !== null || lex.depth > 0 };
}

/**
 * Inserts or replaces the Perfolio server in a Codex config.toml string. An
 * existing block is replaced where it stands (so comments above it stay
 * attached); otherwise the block is appended. Idempotent: running it twice
 * yields the same text.
 */
export function upsertCodexServer(
  existing: string,
  name: string,
  url: string,
  token: string
): TomlUpsertResult {
  const bom = existing.startsWith("﻿") ? "﻿" : "";
  const body = bom ? existing.slice(1) : existing;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);

  const before = analyze(lines, name);
  if (before.unterminated) {
    return { ok: false, reason: "has an unterminated string, array or table, so it looks malformed" };
  }
  if (before.conflict) return { ok: false, reason: before.conflict };

  const kept: string[] = [];
  let insertAt: number | null = null;
  let dropping = false;
  let pending: string[] = [];
  let replaced = false;

  lines.forEach((line, index) => {
    const { header, blankOrComment } = before.infos[index];
    if (header) {
      if (isOurs(header, name)) {
        if (header.length === 2) replaced = true;
        if (insertAt === null) insertAt = kept.length;
        dropping = true;
        pending = [];
        return;
      }
      // Comments directly above the next table belong to that table.
      if (dropping) kept.push(...pending);
      dropping = false;
      pending = [];
      kept.push(line);
      return;
    }
    if (dropping) {
      if (blankOrComment) pending.push(line);
      else pending = [];
      return;
    }
    kept.push(line);
  });

  const block = [
    `[mcp_servers.${name}]`,
    `url = ${tomlString(url)}`,
    "",
    `[mcp_servers.${name}.http_headers]`,
    `Authorization = ${tomlString(`Bearer ${token}`)}`,
  ];

  let out: string[];
  if (insertAt === null) {
    while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
    out = kept.length ? [...kept, "", ...block] : block;
  } else {
    const head = kept.slice(0, insertAt);
    const tail = kept.slice(insertAt);
    out = [...head, ...block, ...(tail.length && tail[0].trim() !== "" ? [""] : []), ...tail];
    while (out.length && out[out.length - 1].trim() === "") out.pop();
  }
  const text = `${bom}${out.join(eol)}${eol}`;

  // Prove the result has exactly one of each table and no leftover definition.
  const after = analyze(text.slice(bom.length).split(/\r?\n/), name);
  const tables = after.infos.flatMap((info) => (info.header ? [info.header] : []));
  const mains = tables.filter((parts) => parts.length === 2 && isOurs(parts, name)).length;
  const headers = tables.filter(
    (parts) => parts.length === 3 && isOurs(parts, name) && parts[2] === "http_headers"
  ).length;
  if (after.conflict || after.unterminated || mains !== 1 || headers !== 1) {
    return { ok: false, reason: "could not be edited safely" };
  }
  return { ok: true, text, replaced };
}
