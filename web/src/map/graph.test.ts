import { describe, it, expect } from "vitest";
import type { NoteGraph } from "../../../shared";
import { buildModel, communities } from "./graph";

describe("communities", () => {
  it("should split two triangles joined by one edge", () => {
    const c = communities(6, [
      [0, 1, 1], [1, 2, 1], [0, 2, 1],
      [3, 4, 1], [4, 5, 1], [3, 5, 1],
      [2, 3, 1],
    ]);

    expect(c[0]).toBe(c[1]);
    expect(c[1]).toBe(c[2]);
    expect(c[3]).toBe(c[4]);
    expect(c[4]).toBe(c[5]);
    expect(c[0]).not.toBe(c[3]);
  });

  it("should keep every vertex apart when there are no edges", () => {
    expect(new Set(communities(4, [])).size).toBe(4);
  });
});

describe("buildModel", () => {
  it("should return an empty model when there are no notes", () => {
    expect(buildModel(graph([], []))).toEqual({ nodes: [], edges: [], groups: [], adrift: [] });
  });

  it("should name a group after its most connected note when there is no theme", () => {
    const m = buildModel(graph(["Bread", "Flour", "Oven"], [["Flour", "Bread"], ["Oven", "Bread"]]));

    expect(m.groups.map((g) => g.name)).toEqual(["Bread"]);
    expect(m.groups[0].members).toHaveLength(3);
  });

  it("should name a group after the theme that at least half of its notes share", () => {
    const m = buildModel(graph(["Bread", "Flour"], [["Flour", "Bread"]], { Flour: "Baking" }));

    expect(m.groups[0].name).toBe("Baking");
  });

  it("should group notes that share a theme but have no links", () => {
    const m = buildModel(graph(["Bread", "Flour", "Taxes"], [], { Bread: "Baking", Flour: "Baking" }));

    expect(m.groups.map((g) => g.name)).toEqual(["Baking"]);
    expect(m.adrift.map((i) => m.nodes[i].title)).toEqual(["Taxes"]);
  });

  it("should give two groups in one theme different names", () => {
    const titles = Array.from({ length: 12 }, (_, i) => `N${i}`);
    const clique = (from: number): [string, string][] =>
      [0, 1, 2, 3, 4, 5].flatMap((a) =>
        [0, 1, 2, 3, 4, 5].filter((b) => b > a).map((b): [string, string] => [`N${from + a}`, `N${from + b}`]),
      );
    const m = buildModel(
      graph(titles, [...clique(0), ...clique(6)], Object.fromEntries(titles.map((t) => [t, "Baking"]))),
    );

    const names = m.groups.map((g) => g.name);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  it("should put each note in one place, and never leave a connected note adrift", () => {
    // Fixed pseudo-random graphs of many shapes, from sparse to dense.
    let s = 1;
    const rand = (n: number) => (s = (s * 48271) % 2147483647) % n;
    for (let round = 0; round < 200; round++) {
      const titles = Array.from({ length: 1 + rand(30) }, (_, i) => `N${i}`);
      const pairs = new Map<string, [string, string]>();
      for (let k = rand(60); k > 0; k--) {
        const a = rand(titles.length);
        const b = rand(titles.length);
        if (a < b) pairs.set(`${a},${b}`, [titles[a], titles[b]]);
      }
      const themes = Object.fromEntries(titles.filter(() => rand(3) === 0).map((t) => [t, `T${rand(4)}`]));

      const m = buildModel(graph(titles, [...pairs.values()], themes));

      const placed = [...m.adrift, ...m.groups.flatMap((g) => g.members)].sort((a, b) => a - b);
      expect(placed).toEqual(titles.map((_, i) => i));
      for (const i of m.adrift) expect(m.nodes[i].near).toEqual([]);
      for (const g of m.groups) expect(g.members.length).toBeGreaterThan(1);
    }
  });
});

// Helpers

/** Uses titles as ids, and theme names as theme ids. */
function graph(titles: string[], links: [string, string][], themes: Record<string, string> = {}): NoteGraph {
  return {
    notes: titles.map((t) => ({ id: t, title: t, themeId: themes[t] ?? null })),
    themes: [...new Set(Object.values(themes))].map((t) => ({ id: t, name: t })),
    edges: links.map(([from, to]) => ({ from, to, kind: "link" as const })),
    total: titles.length,
  };
}
