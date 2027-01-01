import { describe, expect, it, vi } from "vitest";
import { BACK_LEVEL, createBackStack, readBackDepth } from "./back-stack";

function browser(enabled = true) {
  const entries = [0];
  let position = 0;
  let timers: Array<() => void> = [];
  const stack = createBackStack({
    enabled: () => enabled,
    depth: () => entries[position],
    push: (depth) => { entries.splice(position + 1); entries.push(depth); position += 1; },
    go: (delta) => { timers.push(() => { position += delta; stack.popped(); }); },
    later: (run, ms) => { if (ms < 1000) timers.push(run); },
  });
  const flush = () => {
    while (timers.length) { const current = timers; timers = []; current.forEach((run) => run()); }
  };
  return {
    stack,
    flush,
    depth: () => entries[position],
    left: () => position < 0,
    back() { position -= 1; if (position >= 0) stack.popped(); flush(); },
  };
}

describe("back stack", () => {
  it("closes the top layer on Back and leaves the app only from the root", () => {
    const b = browser();
    const closed: string[] = [];
    const releaseView = b.stack.open(BACK_LEVEL.view, () => { closed.push("view"); releaseView(); });
    b.flush();
    const releaseDialog = b.stack.open(BACK_LEVEL.dialog, () => { closed.push("dialog"); releaseDialog(); });
    b.flush();
    expect(b.depth()).toBe(2);
    b.back();
    expect(closed).toEqual(["dialog"]);
    b.back();
    expect(closed).toEqual(["dialog", "view"]);
    expect(b.depth()).toBe(0);
    b.back();
    expect(b.left()).toBe(true);
  });

  it("drops the history entry when a layer is closed with its own button", () => {
    const b = browser();
    const close = vi.fn();
    const release = b.stack.open(BACK_LEVEL.dialog, close);
    b.flush();
    expect(b.depth()).toBe(1);
    release();
    b.flush();
    expect(b.depth()).toBe(0);
    expect(close).not.toHaveBeenCalled();
  });

  it("reuses the entry when one layer replaces another", () => {
    const b = browser();
    const release = b.stack.open(BACK_LEVEL.drawer, () => undefined);
    b.flush();
    release();
    b.stack.open(BACK_LEVEL.view, () => undefined);
    b.flush();
    expect(b.depth()).toBe(1);
  });

  it("orders layers by level, not by mount order", () => {
    const b = browser();
    const closed: string[] = [];
    const releaseRoom = b.stack.open(BACK_LEVEL.page, () => { closed.push("room"); releaseRoom(); });
    const releaseView = b.stack.open(BACK_LEVEL.view, () => { closed.push("view"); releaseView(); });
    b.flush();
    b.back();
    expect(closed).toEqual(["room"]);
  });

  it("restores the entry when a layer refuses to close", () => {
    const b = browser();
    b.stack.open(BACK_LEVEL.dialog, () => undefined);
    b.flush();
    b.back();
    expect(b.depth()).toBe(1);
  });

  it("leaves desktop history alone", () => {
    const b = browser(false);
    b.stack.open(BACK_LEVEL.view, () => undefined);
    b.flush();
    expect(b.depth()).toBe(0);
  });

  it("reads only valid depths from history state", () => {
    expect(readBackDepth(null)).toBe(0);
    expect(readBackDepth({ lsBackDepth: "2" })).toBe(0);
    expect(readBackDepth({ lsBackDepth: -1 })).toBe(0);
    expect(readBackDepth({ lsBackDepth: 2, other: true })).toBe(2);
  });
});
