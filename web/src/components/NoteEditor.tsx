import { useEffect, useRef, useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { trpc } from "../lib/trpc";
import { createAutosaver, type NoteDraft, type SaveStatus } from "../lib/autosave";

const AUTOSAVE_DELAY_MS = 600;
const EMPTY_TITLE = "Title can't be empty";

function errorText(error: unknown): string {
  if (error instanceof TRPCClientError && error.data?.code === "CONFLICT") return error.message;
  if (error instanceof Error && error.message === EMPTY_TITLE) return EMPTY_TITLE;
  return "Not saved. Press Done to retry.";
}

/**
 * Title and content editor. Mount it with a loaded note; from then on the local
 * draft is the source of truth and is never overwritten by query data.
 */
export function NoteEditor({
  noteId,
  initial,
  onDone,
}: {
  noteId: string;
  initial: NoteDraft;
  onDone: () => void;
}) {
  const utils = trpc.useUtils();
  const { mutateAsync } = trpc.notes.update.useMutation({
    onSuccess: (updated) => {
      utils.notes.getById.setData({ id: noteId }, updated);
      utils.notes.list.invalidate();
    },
  });

  const [draft, setDraft] = useState(initial);
  const [status, setStatus] = useState<SaveStatus>({ state: "idle" });
  const [autosaver] = useState(() =>
    createAutosaver({
      initial,
      delayMs: AUTOSAVE_DELAY_MS,
      onStatus: setStatus,
      save: async ({ title, content }) => {
        if (!title.trim()) throw new Error(EMPTY_TITLE);
        // The theme can change while editing, so read it at save time.
        const themeId = utils.notes.getById.getData({ id: noteId })?.themeId ?? null;
        await mutateAsync({ id: noteId, title, content, themeId });
      },
    }),
  );

  // Start typing at the end of the content. On mount only: saves must not move focus.
  const contentRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = contentRef.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // Leaving the page must not drop the last moments of typing.
  useEffect(() => () => void autosaver.flush(), [autosaver]);

  function edit(change: Partial<NoteDraft>) {
    const next = { ...draft, ...change };
    setDraft(next);
    autosaver.change(next);
  }

  async function done() {
    if (await autosaver.flush()) onDone();
  }

  return (
    <>
      <input
        aria-label="Title"
        value={draft.title}
        onChange={(e) => edit({ title: e.target.value })}
        className="w-full text-lg font-semibold border-b outline-none"
      />
      <textarea
        aria-label="Content"
        ref={contentRef}
        value={draft.content}
        onChange={(e) => edit({ content: e.target.value })}
        className="w-full h-40 border p-3 text-sm"
      />
      <div className="flex gap-2 text-sm">
        <button onClick={done} className="text-green-600">
          Done
        </button>
        {status.state === "saving" && <span className="text-gray-500">Saving...</span>}
        {status.state === "saved" && <span className="text-gray-500">✓ Saved</span>}
        {status.state === "error" && (
          <span role="alert" className="text-red-500">
            {errorText(status.error)}
          </span>
        )}
      </div>
    </>
  );
}
