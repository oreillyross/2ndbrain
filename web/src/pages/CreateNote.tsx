import { useState, useRef, useEffect, useMemo } from "react";
import { trpc } from "../lib/trpc";

import { useLocation } from "wouter";
import { useKeyboardList } from "../lib/useKeyboardList";



export default function CreateNote() {
  const [title, setTitle] = useState("");
  const [debouncedTitle, setDebouncedTitle] = useState("");

  const [, navigate] = useLocation();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const utils = trpc.useUtils();

  // debounce input
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedTitle(title);
    }, 150);
    return () => clearTimeout(t);
  }, [title]);

  // 🔍 search existing notes
  const { data: results = [] } = trpc.notes.search.useQuery(
    { query: debouncedTitle },
    { enabled: debouncedTitle.length > 1 },
  );

  // ✅ FIX: stable reference
  const limitedResults = useMemo(() => results.slice(0, 5), [results]);

  const { activeIndex, onKeyDown } = useKeyboardList(limitedResults);
  // 🧠 create note
  const createNote = trpc.notes.create.useMutation({
    onSuccess: (newNote) => {
      setTitle("");
      utils.notes.list.invalidate();
      navigate(`/note/${newNote.id}`);
    },
  });

  // autofocus
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // ✅ FIXED keyboard logic
  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // With no results to pick from, the arrows move between the wrapped lines.
    if (limitedResults.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      onKeyDown(e);
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  }

  function submit() {
    const selected = limitedResults[activeIndex];

    // 👉 if result exists → open it
    if (selected) {
      navigate(`/note/${selected.id}`);
      return;
    }

    // 👉 otherwise create new
    if (title.trim()) {
      createNote.mutate({ title });
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    // Some phone keyboards send Enter only as a line break, not as a key press.
    if ((e.nativeEvent as InputEvent).inputType === "insertLineBreak") {
      submit();
      return;
    }
    // A title is one line of text, so pasted line breaks become spaces.
    setTitle(e.target.value.replace(/\n/g, " "));
  }

  return (
    <div className="flex justify-center">
      <div className="relative w-full max-w-xl">
        {/* The hidden copy of the text sets the height, so the box grows as lines wrap. */}
        <div className="grid text-lg">
          <div
            aria-hidden
            className="invisible col-start-1 row-start-1 min-w-0 p-2 whitespace-pre-wrap break-words"
          >
            {title + " "}
          </div>
          <textarea
            ref={inputRef}
            value={title}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            rows={1}
            enterKeyHint="go"
            placeholder="Type a thought..."
            className="col-start-1 row-start-1 min-w-0 w-full p-2 border-none outline-none resize-none overflow-hidden break-words"
          />
        </div>

        {limitedResults.length > 0 && title.length > 1 && (
          <div className="absolute mt-2 w-full bg-white border rounded shadow text-sm z-10">
            {limitedResults.map((note, i) => (
              <div
                key={note.id}
                onClick={() => navigate(`/note/${note.id}`)}
                className={`p-2 cursor-pointer ${
                  i === activeIndex ? "bg-blue-100" : "hover:bg-gray-100"
                }`}
              >
                {note.title}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
