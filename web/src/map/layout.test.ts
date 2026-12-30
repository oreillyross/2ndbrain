import { describe, it, expect } from "vitest";
import type { NoteGraph } from "../../../shared";
import { buildModel } from "./graph";
import { layoutModel } from "./layout";

describe("layoutModel", () => {
  it("should give the same map for the same notes", () => {
    expect(layoutModel(chains(4, 6))).toEqual(layoutModel(chains(4, 6)));
  });

  it("should keep groups apart from each other and from the black hole", () => {
    const { centres, radii } = layoutModel(chains(30, 5));

    centres.forEach((c, i) => {
      expect(Math.hypot(c[0], c[2]) - radii[i]).toBeGreaterThan(9.6);
      for (let j = 0; j < i; j++) {
        expect(Math.hypot(c[0] - centres[j][0], c[2] - centres[j][2])).toBeGreaterThan(radii[i] + radii[j]);
      }
    });
  });

  it("should place every note inside its group", () => {
    const model = chains(5, 8);
    const { positions, centres, radii } = layoutModel(model);

    model.nodes.forEach((n, i) => {
      const c = centres[n.group];
      const away = Math.hypot(...[0, 1, 2].map((d) => positions[i * 3 + d] - c[d]));
      expect(away).toBeLessThanOrEqual(radii[n.group]);
    });
  });

  it("should put adrift notes between the disc and the groups", () => {
    const { positions } = layoutModel(buildModel({ notes: notes(20), themes: [], edges: [], total: 20 }));

    for (let i = 0; i < 20; i++) {
      const r = Math.hypot(positions[i * 3], positions[i * 3 + 2]);
      expect(r).toBeGreaterThan(6.5);
      expect(r).toBeLessThan(10);
    }
  });
});

// Helpers

function notes(n: number): NoteGraph["notes"] {
  return Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: `Note ${i}`, themeId: null }));
}

/** `count` separate chains of `size` notes. */
function chains(count: number, size: number) {
  const list = notes(count * size);
  return buildModel({
    notes: list,
    themes: [],
    edges: list.flatMap((n, i) => (i % size ? [{ from: list[i - 1].id, to: n.id, kind: "link" as const }] : [])),
    total: list.length,
  });
}
