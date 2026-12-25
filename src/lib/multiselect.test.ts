import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeKeys,
  initialState,
  isInteractive,
  multiSelect,
  reduce,
  renderLines,
  type PickerInput,
  type PickerItem,
  type PickerOutput,
} from "./multiselect";

const ITEMS: PickerItem[] = [
  { id: "a", label: "Alpha", checked: true },
  { id: "b", label: "Beta" },
  { id: "c", label: "Gamma", hint: "note" },
];

test("the initial selection is exactly the pre-checked items", () => {
  const state = initialState(ITEMS);
  assert.deepEqual([...state.selected], [0]);
  assert.equal(state.cursor, 0);
  assert.equal(state.done, null);
});

test("the cursor wraps in both directions", () => {
  let state = initialState(ITEMS);
  state = reduce(state, "up", 3);
  assert.equal(state.cursor, 2);
  state = reduce(state, "down", 3);
  assert.equal(state.cursor, 0);
});

test("toggle, all, none and finishing keys behave", () => {
  let state = initialState(ITEMS);
  state = reduce(reduce(state, "down", 3), "toggle", 3);
  assert.deepEqual([...state.selected].sort(), [0, 1]);
  state = reduce(state, "toggle", 3);
  assert.deepEqual([...state.selected], [0]);
  assert.deepEqual([...reduce(state, "all", 3).selected].sort(), [0, 1, 2]);
  assert.equal(reduce(state, "none", 3).selected.size, 0);
  assert.equal(reduce(state, "enter", 3).done, "confirm");
  assert.equal(reduce(state, "cancel", 3).done, "cancel");
  // Once finished, later keys change nothing.
  const done = reduce(state, "enter", 3);
  assert.equal(reduce(done, "toggle", 3), done);
});

test("decodeKeys reads arrows, several keys in one chunk, and skips unknown sequences", () => {
  assert.deepEqual(decodeKeys("\u001b[A"), ["up"]);
  assert.deepEqual(decodeKeys("\u001b[B"), ["down"]);
  assert.deepEqual(decodeKeys("\u001bOB"), ["down"]);
  assert.deepEqual(decodeKeys("j j\r"), ["down", "toggle", "down", "enter"]);
  // Right-arrow and Ctrl-Left are skipped whole; only the space after them counts.
  assert.deepEqual(decodeKeys("\u001b[C\u001b[1;5D x"), ["toggle"]);
  assert.deepEqual(decodeKeys("\u001b"), ["cancel"]);
  assert.deepEqual(decodeKeys("\u0003"), ["cancel"]);
  assert.deepEqual(decodeKeys("an"), ["all", "none"]);
});

test("renderLines shows every item, the pointer, the boxes, hints and the count", () => {
  const lines = renderLines("Pick", ITEMS, initialState(ITEMS)).join("\n");
  assert.match(lines, /Pick/);
  assert.match(lines, /Alpha/);
  assert.match(lines, /Gamma.*\(note\)/);
  assert.match(lines, /1 selected/);
});

// --- driver ---------------------------------------------------------------

type Handler = (...args: never[]) => void;

function fakeTerminal(isTTY = true) {
  const handlers = new Map<string, Set<Handler>>();
  const raw: boolean[] = [];
  let paused = 0;
  const input: PickerInput = {
    isTTY,
    setRawMode: (mode: boolean) => void raw.push(mode),
    resume: () => undefined,
    pause: () => void paused++,
    setEncoding: () => undefined,
    on(event, listener) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)?.add(listener);
    },
    removeListener(event, listener) {
      handlers.get(event)?.delete(listener);
    },
  };
  const written: string[] = [];
  const output: PickerOutput = { isTTY: true, write: (text) => void written.push(text) };
  const exitHooks = new Set<() => void>();
  const processLike = {
    once: (_event: string, listener: () => void) => void exitHooks.add(listener),
    removeListener: (_event: string, listener: () => void) => void exitHooks.delete(listener),
  } as unknown as Pick<NodeJS.Process, "once" | "removeListener">;
  const send = (chunk: string) => handlers.get("data")?.forEach((handler) => (handler as (c: string) => void)(chunk));
  const emit = (event: string) => handlers.get(event)?.forEach((handler) => (handler as () => void)());
  return { input, output, processLike, raw, written, exitHooks, handlers, send, emit, paused: () => paused };
}

test("confirm returns the chosen ids in list order and restores the terminal", async () => {
  const term = fakeTerminal();
  const pending = multiSelect({ title: "Pick", items: ITEMS, input: term.input, output: term.output, processLike: term.processLike });
  term.send("j \r"); // down, toggle Beta, enter
  assert.deepEqual(await pending, ["a", "b"]);
  assert.deepEqual(term.raw, [true, false]);
  assert.equal(term.paused(), 1);
  assert.equal(term.exitHooks.size, 0, "exit hook removed");
  assert.equal([...term.handlers.values()].every((set) => set.size === 0), true, "listeners removed");
});

test("Esc and Ctrl-C cancel with null and still restore raw mode", async () => {
  for (const key of ["\u001b", "\u0003"]) {
    const term = fakeTerminal();
    const pending = multiSelect({ title: "Pick", items: ITEMS, input: term.input, output: term.output, processLike: term.processLike });
    term.send(key);
    assert.equal(await pending, null);
    assert.deepEqual(term.raw, [true, false]);
  }
});

test("a closed input stream cancels instead of hanging with raw mode on", async () => {
  const term = fakeTerminal();
  const pending = multiSelect({ title: "Pick", items: ITEMS, input: term.input, output: term.output, processLike: term.processLike });
  term.emit("close");
  assert.equal(await pending, null);
  assert.deepEqual(term.raw, [true, false]);
});

test("the process-exit hook restores raw mode if we die mid-prompt", () => {
  const term = fakeTerminal();
  void multiSelect({ title: "Pick", items: ITEMS, input: term.input, output: term.output, processLike: term.processLike });
  assert.equal(term.exitHooks.size, 1);
  [...term.exitHooks][0]();
  assert.deepEqual(term.raw, [true, false]);
});

test("it refuses to run without an interactive terminal", async () => {
  const term = fakeTerminal(false);
  assert.equal(isInteractive(term.input, term.output), false);
  await assert.rejects(multiSelect({ title: "Pick", items: ITEMS, input: term.input, output: term.output }));
  assert.deepEqual(term.raw, []);
});
