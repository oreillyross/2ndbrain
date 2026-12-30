import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { ArrowLeft, Search, X } from "lucide-react";
import "@fontsource/oxanium/latin-400.css";
import "@fontsource/oxanium/latin-600.css";
import { trpc } from "../lib/trpc";
import { buildModel, type MapModel } from "../map/graph";
import { layoutModel } from "../map/layout";
import { groupColor, Scene, type Focus } from "../map/scene";

export default function MapPage() {
  // Always load fresh: notes and links change between visits.
  const { data, error, refetch, isFetching } = trpc.graph.get.useQuery(undefined, {
    gcTime: 0,
    staleTime: Infinity,
    refetchOnReconnect: false,
  });
  const model = useMemo(() => (data ? buildModel(data) : null), [data]);

  return (
    <div
      className="fixed inset-0 overflow-hidden bg-[#05060a] text-[#f4eee8] select-none"
      style={{ fontFamily: "Oxanium, ui-monospace, monospace", colorScheme: "dark" }}
    >
      {model && model.nodes.length > 0 ? (
        <MapView model={model} total={data!.total} />
      ) : (
        <>
          <BackLink />
          <Centre>
            {error ? (
              <>
                <p>The map could not load your notes.</p>
                <button onClick={() => refetch()} disabled={isFetching} className={ACTION}>
                  Try again
                </button>
              </>
            ) : model ? (
              <>
                <p>There are no notes to map yet.</p>
                <Link href="/" className={ACTION}>
                  Write a note
                </Link>
              </>
            ) : (
              <p role="status">Loading your notes…</p>
            )}
          </Centre>
        </>
      )}
    </div>
  );
}

const ACTION =
  "inline-block rounded-sm bg-[#ffb27a] px-4 py-2 text-sm font-semibold text-[#1a0d05] hover:bg-[#ffc79d] " +
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffb27a]";
const PANEL = "border border-[#ffb27a]/25 bg-[#08090f]/80 backdrop-blur-md";
const ROW =
  "flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm hover:bg-[#ffb27a]/10 " +
  "focus-visible:bg-[#ffb27a]/15 focus-visible:outline-none";

function MapView({ model, total }: { model: MapModel; total: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const panel = useRef<HTMLElement>(null);
  const scene = useRef<Scene | null>(null);
  const [focus, setFocus] = useState<Focus>(() => focusFromUrl(model));
  const [epoch, setEpoch] = useState(0);
  const [failed, setFailed] = useState(false);
  const layout = useMemo(() => layoutModel(model), [model]);

  useEffect(() => {
    const el = canvas.current!;
    try {
      scene.current = new Scene(el, overlay.current!, model, layout, {
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        onPick: setFocus,
      });
    } catch (err) {
      console.error("map: cannot draw", err);
      // Only drawing can tell whether the browser is able to draw.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
      return;
    }
    // Phones drop the graphics context in the background; draw again when it is back.
    const lost = (e: Event) => {
      e.preventDefault();
      scene.current?.dispose();
    };
    const restored = () => setEpoch((n) => n + 1);
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", restored);
    return () => {
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", restored);
      scene.current?.dispose();
      scene.current = null;
    };
  }, [model, layout, epoch]);

  // Move the view after the panel has its new size, so the target is not under it.
  useEffect(() => {
    const box = panel.current?.getBoundingClientRect();
    const wide = window.innerWidth >= 768;
    scene.current?.setInset({
      left: wide ? 276 : 0,
      right: box && wide ? window.innerWidth - box.left : 0,
      bottom: box && !wide ? window.innerHeight - box.top : 0,
    });
    scene.current?.setFocus(focus);
    // Keep the note in the address, so Back from a note returns to its star.
    const query = focus?.kind === "note" ? `?note=${model.nodes[focus.index].id}` : "";
    window.history.replaceState(window.history.state, "", `/map${query}`);
  }, [focus, model, epoch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocus(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const close = useCallback(() => setFocus(null), []);

  return (
    <>
      <canvas ref={canvas} className="absolute inset-0 h-full w-full touch-none cursor-grab" aria-hidden />
      <canvas ref={overlay} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />
      {failed && (
        <Centre>
          <p>This browser cannot draw the map, because it has no WebGL 2. You can still use the groups and search.</p>
        </Centre>
      )}

      <header className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3">
        <BackLink />
        <Finder model={model} onPick={setFocus} />
      </header>

      <Groups model={model} total={total} focus={focus} onPick={setFocus} />
      {focus && <Details ref={panel} key={focusKey(focus)} model={model} focus={focus} onPick={setFocus} onClose={close} />}
    </>
  );
}

function BackLink() {
  return (
    <Link
      href="/"
      className="pointer-events-auto relative z-10 inline-flex items-center gap-2 p-4 text-sm font-semibold hover:text-[#ffb27a] md:p-6"
    >
      <ArrowLeft className="h-4 w-4" />
      2ndBrain
    </Link>
  );
}

function Centre({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 px-8 text-center">{children}</div>
  );
}

function Finder({ model, onPick }: { model: MapModel; onPick: (f: Focus) => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const results = useMemo(
    () =>
      q
        ? model.nodes.flatMap((n, index) => (n.title.toLowerCase().includes(q) ? [index] : [])).slice(0, 7)
        : [],
    [model, q],
  );
  const choose = (index: number) => {
    setQuery("");
    (document.activeElement as HTMLElement | null)?.blur();
    onPick({ kind: "note", index });
  };
  return (
    <div className="pointer-events-auto relative z-20 m-3 w-52 md:m-5 md:w-72">
      <label className={`flex items-center gap-2 rounded-sm px-3 ${PANEL} focus-within:border-[#ffb27a]`}>
        <Search className="h-4 w-4 shrink-0 text-[#ffb27a]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results.length) choose(results[0]);
            if (e.key === "Escape") setQuery("");
          }}
          placeholder="Find a note"
          aria-label="Find a note"
          className="w-full bg-transparent py-2 text-base outline-none placeholder:text-[#f4eee8]/60 md:text-sm"
        />
      </label>
      {q && (
        <ul className={`absolute inset-x-0 top-full mt-1 rounded-sm py-1 ${PANEL}`}>
          {results.map((i) => (
            <li key={model.nodes[i].id}>
              <NoteRow model={model} index={i} onPick={() => choose(i)} />
            </li>
          ))}
          {results.length === 0 && <li className="px-4 py-2 text-sm text-[#f4eee8]/70">No note has that title</li>}
        </ul>
      )}
    </div>
  );
}

function Groups({
  model, total, focus, onPick,
}: { model: MapModel; total: number; focus: Focus; onPick: (f: Focus) => void }) {
  const item = (key: string, name: string, count: number, color: string, on: boolean, target: Focus) => (
    <li key={key} className="shrink-0">
      <button
        onClick={() => onPick(on ? null : target)}
        aria-pressed={on}
        className={`flex items-center gap-2.5 whitespace-nowrap rounded-sm border px-3 py-2 text-sm md:w-full md:border-transparent md:bg-transparent md:px-2 md:py-1.5 ${
          on ? "border-[#ffb27a] bg-[#ffb27a]/15 md:bg-[#ffb27a]/15" : "border-[#ffb27a]/25 bg-[#08090f]/80 hover:bg-[#ffb27a]/10"
        } focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#ffb27a]`}
      >
        <Dot color={color} />
        <span className="max-w-[11rem] truncate">{name}</span>
        <span className="tabular-nums text-[#f4eee8]/65 md:ml-auto">{count}</span>
      </button>
    </li>
  );
  const shown = model.nodes.length;
  const mentions = model.edges.some((e) => e.mention);
  return (
    <nav
      aria-label="Groups of notes"
      className={`absolute inset-x-0 bottom-0 md:inset-x-auto md:bottom-6 md:left-5 md:w-64 md:rounded-sm md:border md:border-[#ffb27a]/15 md:bg-[#08090f]/70 md:p-3 md:backdrop-blur-md ${focus ? "hidden md:block" : ""}`}
    >
      <ul className="flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:max-h-[50vh] md:flex-col md:gap-0 md:overflow-y-auto md:px-0">
        {model.groups.map((g, i) =>
          item(String(i), g.name, g.members.length, groupColor(i), focus?.kind === "group" && focus.index === i, {
            kind: "group", index: i,
          }),
        )}
        {model.adrift.length > 0 &&
          item("adrift", "Adrift", model.adrift.length, groupColor(-1), focus?.kind === "adrift", { kind: "adrift" })}
      </ul>
      <p className="px-4 pb-4 pt-3 text-xs leading-relaxed text-[#f4eee8]/70 md:px-2 md:pb-0">
        {total > shown ? `Newest ${shown} of ${total} notes` : count(shown, "note")}, {count(model.edges.length, "connection")}
        {mentions && ". Dashed lines are [[mentions]] in the text"}
      </p>
    </nav>
  );
}

function Details({
  ref, model, focus, onPick, onClose,
}: {
  ref: React.Ref<HTMLElement>;
  model: MapModel;
  focus: NonNullable<Focus>;
  onPick: (f: Focus) => void;
  onClose: () => void;
}) {
  const node = focus.kind === "note" ? model.nodes[focus.index] : null;
  const groupIndex = node ? node.group : focus.kind === "group" ? focus.index : -1;
  const group = model.groups[groupIndex];
  const list = node ? node.near : group ? group.members : model.adrift;
  return (
    <section
      ref={ref}
      aria-label={node ? "Note" : "Group"}
      className={`absolute inset-x-0 bottom-0 flex max-h-[42dvh] flex-col md:inset-x-auto md:bottom-6 md:right-5 md:max-h-[70vh] md:w-80 md:rounded-sm ${PANEL}`}
      style={{ borderTopColor: groupColor(groupIndex) }}
    >
      <div className="flex items-start gap-3 p-4 pb-3">
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-3 break-words text-lg font-semibold leading-snug">
            {node ? node.title : group ? group.name : "Adrift"}
          </h1>
          {node && group ? (
            <button
              onClick={() => onPick({ kind: "group", index: groupIndex })}
              className="mt-1 flex max-w-full items-center gap-2 text-sm text-[#f4eee8]/75 hover:text-[#f4eee8]"
            >
              <Dot color={groupColor(groupIndex)} />
              <span className="truncate">{group.name}</span>
            </button>
          ) : (
            <p className="mt-1 text-sm text-[#f4eee8]/75">
              {node
                ? "Not connected to other notes yet"
                : group
                  ? count(group.members.length, "note")
                  : "Notes with no connections. Open one and link it to bring it into a group."}
            </p>
          )}
        </div>
        <button onClick={onClose} aria-label="Close" className="-m-2 p-2 text-[#f4eee8]/75 hover:text-[#f4eee8]">
          <X className="h-5 w-5" />
        </button>
      </div>
      {node && (
        <div className="px-4 pb-3">
          <Link href={`/note/${node.id}`} className={ACTION}>
            Open note
          </Link>
        </div>
      )}
      {list.length > 0 && (
        <ul className="min-h-0 overflow-y-auto border-t border-[#ffb27a]/15 py-1">
          {list.slice(0, 200).map((i) => (
            <li key={model.nodes[i].id}>
              <NoteRow model={model} index={i} onPick={() => onPick({ kind: "note", index: i })} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NoteRow({ model, index, onPick }: { model: MapModel; index: number; onPick: () => void }) {
  const node = model.nodes[index];
  return (
    <button onClick={onPick} className={ROW}>
      <Dot color={groupColor(node.group)} />
      <span className="min-w-0 flex-1 truncate">{node.title}</span>
    </button>
  );
}

function Dot({ color }: { color: string }) {
  return <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 8px ${color}` }} />;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const focusKey = (f: NonNullable<Focus>) => (f.kind === "adrift" ? "adrift" : `${f.kind}${f.index}`);

function focusFromUrl(model: MapModel): Focus {
  const id = new URLSearchParams(window.location.search).get("note");
  const index = id ? model.nodes.findIndex((n) => n.id === id) : -1;
  return index >= 0 ? { kind: "note", index } : null;
}
