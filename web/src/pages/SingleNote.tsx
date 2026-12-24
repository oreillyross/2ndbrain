import { useState } from "react";
import { trpc } from "../lib/trpc";
import { useParams } from "wouter";
import { ThemeInlineSelector } from "../components/ThemeInlineSelector";
import { NoteConnections } from "../components/NoteConnections";
import { NoteEditor } from "../components/NoteEditor";
import { NoteMarkdown } from "../components/NoteMarkdown";

const formatDate = (d: Date | string) => new Date(d).toLocaleString();

export default function SingleNote() {
  const { id } = useParams<{ id: string }>();
  // Keyed so that edit state never carries over from one note to the next.
  return <NoteView key={id} noteId={id} />;
}

function NoteView({ noteId }: { noteId: string }) {
  const { data: note, isLoading } = trpc.notes.getById.useQuery({ id: noteId });
  const [isEditing, setIsEditing] = useState(
    () => new URLSearchParams(window.location.search).get("edit") === "true",
  );

  if (isLoading) return <div>Loading...</div>;
  if (!note) return <div>Note not found</div>;

  return (
    <div className="p-6 max-w-xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex justify-between">
        <button
          onClick={() => window.history.back()}
          className="text-sm text-gray-500"
        >
          ← Back
        </button>
        <ThemeInlineSelector noteId={note.id} themeId={note.themeId ?? null} />
        {!isEditing && (
          <button
            onClick={() => setIsEditing(true)}
            className="text-sm text-blue-500"
          >
            Edit
          </button>
        )}
      </div>

      {isEditing ? (
        <NoteEditor
          noteId={noteId}
          initial={{ title: note.title, content: note.content }}
          onDone={() => setIsEditing(false)}
        />
      ) : (
        <>
          <div className="text-lg font-semibold">{note.title}</div>
          <div className="prose prose-sm max-w-none text-gray-800">
            {note.content ? (
              <NoteMarkdown content={note.content} />
            ) : (
              <span className="text-gray-400 italic">No content yet...</span>
            )}
            <NoteConnections noteId={noteId} />
          </div>
        </>
      )}

      {/* Dates */}
      <div className="text-xs text-gray-400 space-x-4">
        <span>Created: {formatDate(note.createdAt)}</span>
        <span>Updated: {formatDate(note.updatedAt)}</span>
      </div>
    </div>
  );
}
