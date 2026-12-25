import { style } from "./output";

/**
 * Arrow-key multi-select for the terminal. All the logic (cursor, toggling,
 * key decoding, rendering) is pure so it can be tested; `multiSelect` is a thin
 * driver around it that owns the TTY and always puts it back.
 */

export type PickerItem = {
  id: string;
  label: string;
  hint?: string;
  checked?: boolean;
};

export type PickerKey = "up" | "down" | "toggle" | "all" | "none" | "enter" | "cancel";

export type PickerState = {
  cursor: number;
  selected: ReadonlySet<number>;
  done: "confirm" | "cancel" | null;
};

const ESC = "\u001b";

export function initialState(items: readonly PickerItem[]): PickerState {
  const selected = new Set<number>();
  items.forEach((item, index) => {
    if (item.checked) selected.add(index);
  });
  return { cursor: 0, selected, done: null };
}

export function reduce(state: PickerState, key: PickerKey, count: number): PickerState {
  if (state.done || count === 0) return state;
  switch (key) {
    case "up":
      return { ...state, cursor: (state.cursor - 1 + count) % count };
    case "down":
      return { ...state, cursor: (state.cursor + 1) % count };
    case "toggle": {
      const selected = new Set(state.selected);
      if (selected.has(state.cursor)) selected.delete(state.cursor);
      else selected.add(state.cursor);
      return { ...state, selected };
    }
    case "all":
      return { ...state, selected: new Set(Array.from({ length: count }, (_, i) => i)) };
    case "none":
      return { ...state, selected: new Set() };
    case "enter":
      return { ...state, done: "confirm" };
    case "cancel":
      return { ...state, done: "cancel" };
  }
}

/**
 * Decodes one chunk of raw input into keys. A chunk can hold several keys (a
 * paste, or fast typing) or a full escape sequence; unknown sequences are
 * skipped whole so they never leak stray characters into the picker.
 */
export function decodeKeys(chunk: string): PickerKey[] {
  const keys: PickerKey[] = [];
  let i = 0;
  while (i < chunk.length) {
    const ch = chunk[i];
    if (ch === ESC) {
      const next = chunk[i + 1];
      if (next === "[" || next === "O") {
        // CSI / SS3: parameters, then one final byte in 0x40-0x7e.
        let j = i + 2;
        while (j < chunk.length && !(chunk.charCodeAt(j) >= 0x40 && chunk.charCodeAt(j) <= 0x7e)) j++;
        const final = chunk[j];
        if (final === "A") keys.push("up");
        else if (final === "B") keys.push("down");
        i = j + 1;
        continue;
      }
      // A lone Esc (nothing follows in this chunk) cancels.
      if (next === undefined) keys.push("cancel");
      i += 1;
      continue;
    }
    if (ch === "\u0003" || ch === "q") keys.push("cancel");
    else if (ch === "\r" || ch === "\n") keys.push("enter");
    else if (ch === " ") keys.push("toggle");
    else if (ch === "a") keys.push("all");
    else if (ch === "n") keys.push("none");
    else if (ch === "k") keys.push("up");
    else if (ch === "j") keys.push("down");
    i += 1;
  }
  return keys;
}

export function renderLines(
  title: string,
  items: readonly PickerItem[],
  state: PickerState
): string[] {
  const lines = [
    style.bold(title),
    style.dim("  ↑/↓ move · space toggle · a all · n none · enter confirm · esc cancel"),
  ];
  items.forEach((item, index) => {
    const here = index === state.cursor;
    const pointer = here ? style.cyan("❯") : " ";
    const box = state.selected.has(index) ? style.green("◉") : style.dim("◯");
    const hint = item.hint ? ` ${style.dim(`(${item.hint})`)}` : "";
    lines.push(`${pointer} ${box} ${here ? style.bold(item.label) : item.label}${hint}`);
  });
  lines.push(style.dim(`  ${state.selected.size} selected`));
  return lines;
}

/** The slice of a TTY stream the driver uses; lets tests supply a fake. */
export type PickerInput = {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  resume(): unknown;
  pause(): unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  on(event: string, listener: (...args: never[]) => void): unknown;
  removeListener(event: string, listener: (...args: never[]) => void): unknown;
};

export type PickerOutput = { isTTY?: boolean; write(text: string): unknown };

export function isInteractive(
  input: PickerInput = process.stdin,
  output: PickerOutput = process.stderr
): boolean {
  return Boolean(input.isTTY) && Boolean(output.isTTY) && typeof input.setRawMode === "function";
}

/**
 * Runs the picker on the terminal. Resolves with the selected ids (in list
 * order), or null if the user cancelled or the input closed. Raw mode is always
 * restored: on confirm, cancel, a closed stream, and on process exit.
 */
export function multiSelect(opts: {
  title: string;
  items: readonly PickerItem[];
  input?: PickerInput;
  output?: PickerOutput;
  /** Process-like object used to restore the terminal if we exit mid-prompt. */
  processLike?: Pick<NodeJS.Process, "once" | "removeListener">;
}): Promise<string[] | null> {
  const input = opts.input ?? process.stdin;
  const output = opts.output ?? process.stderr;
  const proc = opts.processLike ?? process;
  const { items } = opts;

  if (!isInteractive(input, output)) {
    return Promise.reject(new Error("multiSelect requires an interactive terminal"));
  }

  return new Promise((resolve) => {
    let state = initialState(items);
    let rendered = 0;

    const clear = () => {
      if (rendered > 0) output.write(`${ESC}[${rendered}A${ESC}[0J`);
      rendered = 0;
    };
    const draw = () => {
      clear();
      const lines = renderLines(opts.title, items, state);
      output.write(`${lines.join("\n")}\n`);
      rendered = lines.length;
    };

    const restore = () => {
      try {
        input.setRawMode?.(false);
      } catch {
        // The terminal may already be gone.
      }
    };
    const finish = (result: string[] | null) => {
      input.removeListener("data", onData);
      input.removeListener("end", onClosed);
      input.removeListener("close", onClosed);
      proc.removeListener("exit", restore);
      clear();
      restore();
      input.pause();
      resolve(result);
    };
    const onClosed = () => finish(null);
    const onData = (chunk: string) => {
      for (const key of decodeKeys(chunk)) {
        state = reduce(state, key, items.length);
        if (state.done) {
          finish(
            state.done === "cancel"
              ? null
              : items.filter((_, index) => state.selected.has(index)).map((item) => item.id)
          );
          return;
        }
      }
      draw();
    };

    proc.once("exit", restore);
    input.setRawMode?.(true);
    input.resume();
    input.setEncoding("utf8");
    input.on("data", onData);
    input.on("end", onClosed);
    input.on("close", onClosed);
    draw();
  });
}
