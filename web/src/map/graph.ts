import type { NoteGraph } from "../../../shared";

/** Weight of "these notes share a theme", next to 1 for a link. */
const THEME_WEIGHT = 0.5;

export type MapNode = {
  id: string;
  title: string;
  theme: string | null;
  /** Index in MapModel.groups, or -1 when the note is adrift. */
  group: number;
  /** Indexes of connected notes. */
  near: number[];
};
export type MapEdge = { a: number; b: number; mention: boolean };
export type MapGroup = { name: string; members: number[] };
export type MapModel = { nodes: MapNode[]; edges: MapEdge[]; groups: MapGroup[]; adrift: number[] };

type Weighted = [a: number, b: number, weight: number];

/**
 * Louvain community detection: returns a community number for each of `n`
 * vertices. Deterministic, because vertices are always visited in order.
 */
export function communities(n: number, edges: Weighted[]): number[] {
  const member = Array.from({ length: n }, (_, i) => i);
  let size = n;
  let current = edges;

  for (;;) {
    const adj: Map<number, number>[] = Array.from({ length: size }, () => new Map());
    const degree = new Float64Array(size);
    let twoM = 0;
    for (const [a, b, w] of current) {
      degree[a] += w;
      degree[b] += w;
      twoM += 2 * w;
      if (a === b) continue;
      adj[a].set(b, (adj[a].get(b) ?? 0) + w);
      adj[b].set(a, (adj[b].get(a) ?? 0) + w);
    }
    if (twoM === 0) return member;

    const comm = Array.from({ length: size }, (_, i) => i);
    const total = Float64Array.from(degree);
    let movedAny = false;
    for (let pass = 0, moved = true; moved && pass < 50; pass++) {
      moved = false;
      for (let v = 0; v < size; v++) {
        const from = comm[v];
        const toComm = new Map<number, number>([[from, 0]]);
        for (const [u, w] of adj[v]) toComm.set(comm[u], (toComm.get(comm[u]) ?? 0) + w);
        total[from] -= degree[v];
        let best = from;
        let bestGain = toComm.get(from)! - (total[from] * degree[v]) / twoM;
        for (const [c, w] of toComm) {
          const gain = w - (total[c] * degree[v]) / twoM;
          if (gain > bestGain + 1e-9) {
            best = c;
            bestGain = gain;
          }
        }
        total[best] += degree[v];
        if (best !== from) {
          comm[v] = best;
          moved = movedAny = true;
        }
      }
    }
    if (!movedAny) return member;

    // Collapse each community to one vertex and go again.
    const index = new Map<number, number>();
    for (const c of comm) if (!index.has(c)) index.set(c, index.size);
    for (let i = 0; i < n; i++) member[i] = index.get(comm[member[i]])!;
    const merged = new Map<number, Weighted>();
    for (const [a, b, w] of current) {
      const x = index.get(comm[a])!;
      const y = index.get(comm[b])!;
      const lo = Math.min(x, y);
      const hi = Math.max(x, y);
      const key = lo * index.size + hi;
      const e = merged.get(key);
      if (e) e[2] += w;
      else merged.set(key, [lo, hi, w]);
    }
    current = [...merged.values()];
    size = index.size;
  }
}

/** Turns the API graph into nodes, edges and named groups, largest group first. */
export function buildModel(g: NoteGraph): MapModel {
  const n = g.notes.length;
  const indexOf = new Map(g.notes.map((note, i) => [note.id, i]));
  const themeIndex = new Map(g.themes.map((t, i) => [t.id, i]));

  const nodes: MapNode[] = g.notes.map((note) => ({
    id: note.id,
    title: note.title,
    theme: note.themeId ? (g.themes[themeIndex.get(note.themeId) ?? -1]?.name ?? null) : null,
    group: -1,
    near: [],
  }));
  const edges: MapEdge[] = [];
  const weighted: Weighted[] = [];
  for (const e of g.edges) {
    const a = indexOf.get(e.from);
    const b = indexOf.get(e.to);
    if (a === undefined || b === undefined) continue;
    edges.push({ a, b, mention: e.kind === "mention" });
    weighted.push([a, b, 1]);
    nodes[a].near.push(b);
    nodes[b].near.push(a);
  }
  // A theme is an extra, unseen vertex that pulls its notes together.
  g.notes.forEach((note, i) => {
    const t = note.themeId ? themeIndex.get(note.themeId) : undefined;
    if (t !== undefined) weighted.push([i, n + t, THEME_WEIGHT]);
  });

  const member = communities(n + g.themes.length, weighted);
  // A connected note is never adrift: if it ended up alone, it joins a neighbour.
  const sizes = new Map<number, number>();
  for (let i = 0; i < n; i++) sizes.set(member[i], (sizes.get(member[i]) ?? 0) + 1);
  for (let i = 0; i < n; i++) {
    if (sizes.get(member[i]) !== 1 || nodes[i].near.length === 0) continue;
    member[i] = member[nodes[i].near[0]];
    sizes.set(member[i], sizes.get(member[i])! + 1);
  }

  const byCommunity = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const list = byCommunity.get(member[i]);
    if (list) list.push(i);
    else byCommunity.set(member[i], [i]);
  }

  const used = new Set<string>();
  const groups = [...byCommunity.values()]
    .filter((m) => m.length > 1)
    .sort((x, y) => y.length - x.length)
    .map((members, gi) => {
      for (const i of members) nodes[i].group = gi;
      members.sort((x, y) => nodes[y].near.length - nodes[x].near.length);
      const hub = nodes[members[0]].title;
      const theme = commonTheme(members.map((i) => nodes[i].theme));
      const name = !theme ? hub : used.has(theme) ? `${theme}: ${hub}` : theme;
      used.add(name);
      return { name, members };
    });
  const adrift = nodes.flatMap((node, i) => (node.group < 0 ? [i] : []));
  return { nodes, edges, groups, adrift };
}

/** The theme that at least half of the notes share, if there is one. */
function commonTheme(names: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top && top[1] * 2 >= names.length ? top[0] : null;
}
