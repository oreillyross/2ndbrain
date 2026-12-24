export type NoteDraft = { title: string; content: string };

export type SaveStatus =
  | { state: "idle" | "saving" | "saved" }
  | { state: "error"; error: unknown };

type Options = {
  /** What the server holds now. */
  initial: NoteDraft;
  delayMs: number;
  save: (draft: NoteDraft) => Promise<unknown>;
  onStatus: (status: SaveStatus) => void;
};

const same = (a: NoteDraft, b: NoteDraft) => a.title === b.title && a.content === b.content;

/**
 * Debounced one-way autosave: the draft goes to the server and server replies
 * never come back into it, so a slow save cannot undo typing. Saves run one at
 * a time, so an older draft cannot land after a newer one.
 */
export function createAutosaver({ initial, delayMs, save, onStatus }: Options) {
  let draft = initial;
  let saved = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  async function saveLatest(): Promise<boolean> {
    if (same(draft, saved)) return true;
    const sending = draft;
    onStatus({ state: "saving" });
    try {
      await save(sending);
    } catch (error) {
      onStatus({ state: "error", error });
      return false;
    }
    saved = sending;
    onStatus({ state: "saved" });
    return same(draft, saved);
  }

  /** Save now. Resolves to true when everything typed so far is on the server. */
  function flush(): Promise<boolean> {
    clearTimeout(timer);
    const result = queue.then(saveLatest);
    queue = result;
    return result;
  }

  function change(next: NoteDraft) {
    draft = next;
    clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
  }

  return { change, flush };
}
