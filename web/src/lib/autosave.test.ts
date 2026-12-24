import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutosaver, type NoteDraft, type SaveStatus } from "./autosave";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createAutosaver", () => {
  it("should save once typing pauses, with the latest text", async () => {
    const { autosaver, server } = setup();

    autosaver.change(draft("H"));
    await vi.advanceTimersByTimeAsync(300);
    autosaver.change(draft("Hello"));
    await vi.advanceTimersByTimeAsync(600);

    expect(server.received).toEqual([draft("Hello")]);
  });

  it("should save a change made only to the title", async () => {
    const { autosaver, server } = setup();

    autosaver.change({ title: "Renamed", content: "" });
    await vi.advanceTimersByTimeAsync(600);

    expect(server.received).toEqual([{ title: "Renamed", content: "" }]);
  });

  it("should not save when nothing changed", async () => {
    const { autosaver, server } = setup();

    autosaver.change(draft("a"));
    autosaver.change(draft(""));
    await vi.advanceTimersByTimeAsync(600);

    expect(server.received).toEqual([]);
  });

  it("should save text typed while an earlier save is in flight, after that save ends", async () => {
    const { autosaver, server } = setup();

    autosaver.change(draft("first"));
    await vi.advanceTimersByTimeAsync(600);
    autosaver.change(draft("first second"));
    await vi.advanceTimersByTimeAsync(600);
    const receivedDuringFirstSave = [...server.received];
    server.finish();
    await vi.advanceTimersByTimeAsync(0);

    expect(receivedDuringFirstSave).toEqual([draft("first")]);
    expect(server.received).toEqual([draft("first"), draft("first second")]);
  });

  it("should save pending text immediately on flush", async () => {
    const { autosaver, server } = setup();

    autosaver.change(draft("unsaved"));
    const flushed = autosaver.flush();
    await vi.advanceTimersByTimeAsync(0);
    server.finish();

    expect(await flushed).toBe(true);
    expect(server.received).toEqual([draft("unsaved")]);
  });

  it("should report text typed during a flush as not saved yet", async () => {
    const { autosaver, server } = setup();

    autosaver.change(draft("one"));
    const flushed = autosaver.flush();
    await vi.advanceTimersByTimeAsync(0);
    autosaver.change(draft("one two"));
    server.finish();

    expect(await flushed).toBe(false);
  });

  it("should report a failed save and retry the same text on the next flush", async () => {
    const { autosaver, server, statuses } = setup();
    const error = new Error("offline");

    autosaver.change(draft("keep me"));
    const first = autosaver.flush();
    await vi.advanceTimersByTimeAsync(0);
    server.fail(error);
    const firstResult = await first;
    const second = autosaver.flush();
    await vi.advanceTimersByTimeAsync(0);
    server.finish();

    expect(firstResult).toBe(false);
    expect(statuses).toContainEqual({ state: "error", error });
    expect(await second).toBe(true);
    expect(server.received).toEqual([draft("keep me"), draft("keep me")]);
  });
});

// Helpers

function draft(content: string): NoteDraft {
  return { title: "Idea", content };
}

/** An autosaver writing to a fake server whose saves end only when told to. */
function setup() {
  const received: NoteDraft[] = [];
  const statuses: SaveStatus[] = [];
  let pending: { resolve: () => void; reject: (e: Error) => void } | undefined;
  const autosaver = createAutosaver({
    initial: draft(""),
    delayMs: 600,
    save: (d) => {
      received.push(d);
      return new Promise<void>((resolve, reject) => {
        pending = { resolve, reject };
      });
    },
    onStatus: (s) => statuses.push(s),
  });
  const server = {
    received,
    finish: () => pending?.resolve(),
    fail: (e: Error) => pending?.reject(e),
  };
  return { autosaver, server, statuses };
}
