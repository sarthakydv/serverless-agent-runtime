/**
 * The one line in `public/client.html` that says whether the Durable Object was
 * evicted, run against the page's real source.
 *
 * ## Why this file exists
 *
 * The page prints a verdict on reconnect — SAME instance, DIFFERENT instance,
 * or first sighting. Until feat-021's follow-up it computed that by comparing
 * the `resumed` frame's instance id against `els.instance.textContent`, which
 * the **`attached`** handler had overwritten milliseconds earlier, on the same
 * connection, with the same instance. So it compared a value against itself: it
 * read SAME on every connection, and its DIFFERENT branch was unreachable.
 *
 * Nothing failed. The page kept resuming correctly — feat-008's byte-for-byte
 * proof is untouched by this — it simply could not report an eviction, while
 * looking exactly like a page that could. That is the failure mode a test has
 * to catch, because reading the code is what missed it the first time.
 *
 * ## How it runs the page without a browser
 *
 * `public/client.html` is deliberately one file with no build step, so there is
 * nothing to import. The `<script>` block is therefore extracted from the
 * shipped file and executed as-is against stubbed `document` / `localStorage` /
 * `WebSocket`, with one appended line exposing the handles a test needs. The
 * logic under test is the page's own, byte for byte — if someone edits the
 * page, this test runs the edit.
 *
 * The `localStorage` stub is shared across page loads on purpose: that is what
 * makes a "closed and reopened tab" distinguishable from a fresh profile, and
 * the closed tab is the case the demo is about.
 */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";

const html = readFileSync("public/client.html", "utf8");
const SOURCE = html.slice(
  html.indexOf("<script>") + "<script>".length,
  html.lastIndexOf("</script>"),
);

const ELEMENT_IDS = [
  "base", "thread", "secret", "model", "prompt", "status", "answer", "summary",
  "log", "evidence", "connect", "disconnect", "send", "kill", "forget",
  "cursor", "instance",
];

interface ElementStub {
  textContent: string;
  value: string;
  className: string;
  disabled: boolean;
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  classList: { add(): void; remove(): void };
  addEventListener(): void;
  append(text: string): void;
}

function makeElement(): ElementStub {
  const el: ElementStub = {
    textContent: "",
    value: "",
    className: "",
    disabled: false,
    scrollHeight: 0,
    scrollTop: 0,
    clientHeight: 0,
    classList: { add() {}, remove() {} },
    addEventListener() {},
    append(text: string) {
      el.textContent += text;
    },
  };
  return el;
}

interface Page {
  onFrame(raw: string): void;
  setWs(socket: unknown): void;
  getLog(): string;
}

/** One page load, sharing `store` the way a browser profile shares localStorage. */
function loadPage(store: Map<string, string>): Page {
  const els: Record<string, ElementStub> = {};
  for (const id of ELEMENT_IDS) els[id] = makeElement();
  els.base!.value = "wss://example.invalid";
  els.thread!.value = "verdict-test";

  const sandbox = {
    document: { getElementById: (id: string) => els[id] ?? makeElement() },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    WebSocket: Object.assign(function WebSocketStub() {}, { OPEN: 1 }),
    btoa: (s: string) => Buffer.from(s, "binary").toString("base64"),
    performance: { now: () => 0 },
    console,
  };

  const factory = new Function(
    ...Object.keys(sandbox),
    `${SOURCE}\n; return { onFrame, setWs: (v) => { ws = v; }, getLog: () => els.log.textContent };`,
  );
  const page = factory(...Object.values(sandbox)) as Page;
  // The transport, not the logic under test: the `attached` handler answers
  // with a resume frame, and a null socket would throw before anything is read.
  page.setWs({ send() {}, readyState: 1 });
  return page;
}

const attached = (id: string, boots: number) =>
  JSON.stringify({
    type: "attached",
    thread: "verdict-test",
    lastEventSeq: 0,
    instance: { id, boots, ageMs: 0, sockets: 1 },
  });

const resumed = (id: string, boots: number) =>
  JSON.stringify({
    type: "resumed",
    from: 0,
    replaying: 0,
    turnInFlight: false,
    instance: { id, boots, ageMs: 0, sockets: 1 },
  });

/** Every line of the page's log that renders an instance verdict. */
const verdicts = (page: Page): string[] =>
  page
    .getLog()
    .split("\n")
    .filter((l) => /sighting|SAME instance|DIFFERENT instance/.test(l))
    .map((l) => l.trim());

// Real instance ids out of feat-008's evidence, so the strings under test are
// the shape the server actually mints.
const FIRST = "1311a7e6-f248-45ce-829e-d94162509523";
const SUCCESSOR = "24dd046a-9d52-47b2-9eec-b92e3d70bff4";

describe("client.html instance verdict", () => {
  test("a page that has never seen this thread says so, once", () => {
    const page = loadPage(new Map());
    page.onFrame(attached(FIRST, 1));
    page.onFrame(resumed(FIRST, 1));
    expect(verdicts(page)).toEqual([
      "--- first sighting of this instance on this page.",
    ]);
  });

  test("reconnecting to the same instance reports SAME, and quotes boots", () => {
    const store = new Map<string, string>();
    const first = loadPage(store);
    first.onFrame(attached(FIRST, 1));
    first.onFrame(resumed(FIRST, 1));

    // A second page load against the same profile: a reopened tab.
    const second = loadPage(store);
    second.onFrame(attached(FIRST, 1));
    second.onFrame(resumed(FIRST, 1));

    const said = verdicts(second);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("SAME instance as the last connection");
    expect(said[0]).toContain("boots still 1");
    expect(said[0]).toContain("nothing was evicted");
  });

  test("reconnecting to a successor reports DIFFERENT — the branch that was unreachable", () => {
    const store = new Map<string, string>();
    const first = loadPage(store);
    first.onFrame(attached(FIRST, 1));
    first.onFrame(resumed(FIRST, 1));

    const second = loadPage(store);
    second.onFrame(attached(SUCCESSOR, 2));
    second.onFrame(resumed(SUCCESSOR, 2));

    const said = verdicts(second);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("DIFFERENT instance");
    // Both halves, because neither is derived from the other: the id is minted
    // in instance memory, `boots` is a durable row only the constructor writes.
    expect(said[0]).toContain("1311a7e6 -> 24dd046a");
    expect(said[0]).toContain("boots 1 -> 2");
  });

  test("the verdict is taken once per connection, on attached and not on resumed", () => {
    const store = new Map<string, string>();
    const first = loadPage(store);
    first.onFrame(attached(FIRST, 1));

    const second = loadPage(store);
    second.onFrame(attached(SUCCESSOR, 2));
    expect(verdicts(second)).toHaveLength(1);

    // The regression: `resumed` must add no second verdict. Before the fix this
    // frame was where the verdict came from, comparing the connection with
    // itself.
    second.onFrame(resumed(SUCCESSOR, 2));
    expect(verdicts(second)).toHaveLength(1);

    const resumeLines = second
      .getLog()
      .split("\n")
      .filter((l) => l.includes("resumed:"));
    expect(resumeLines).toHaveLength(1);
    expect(resumeLines[0]).not.toMatch(/SAME|DIFFERENT|sighting/);
  });

  test("an eviction between two connections of ONE page load is still reported", () => {
    // Disconnect, wait, reconnect — no tab close, so nothing is reloaded. The
    // saved instance has to carry the verdict across the gap in memory too, not
    // only across localStorage.
    const store = new Map<string, string>();
    const page = loadPage(store);
    page.onFrame(attached(FIRST, 1));
    page.onFrame(resumed(FIRST, 1));
    page.onFrame(attached(SUCCESSOR, 2));

    const said = verdicts(page);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("first sighting");
    expect(said[1]).toContain("DIFFERENT instance");
    expect(said[1]).toContain("boots 1 -> 2");
  });

  test("a saved state written before this field existed reads as never-seen", () => {
    // The shape localStorage held until feat-021's follow-up. It must not be
    // compared against, and must not throw.
    const store = new Map<string, string>([
      ["sar:v1:wss://example.invalid|verdict-test", JSON.stringify({ lastSeq: 7, text: "old" })],
    ]);
    const page = loadPage(store);
    page.onFrame(attached(FIRST, 1));
    expect(verdicts(page)).toEqual([
      "--- first sighting of this instance on this page.",
    ]);
  });
});
