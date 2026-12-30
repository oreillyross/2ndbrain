import { describe, it, expect, beforeEach } from "vitest";
import { testDb, twoUsers, type TestDb } from "../test/helpers";
import { GRAPH_MAX_NOTES, type Repo } from "./repo";

let t: TestDb;
let repoA: Repo;
let repoB: Repo;

beforeEach(async () => {
  t = await testDb();
  ({ repoA, repoB } = await twoUsers(t));
});

describe("graph.get", () => {
  it("should return an empty graph when there are no notes", async () => {
    expect(await repoA.graph.get()).toEqual({ notes: [], themes: [], edges: [], total: 0 });
  });

  it("should return links between notes, and never note content", async () => {
    const [a, b] = await makeNotes(repoA, "Alpha", "Beta");
    await repoA.links.create({ fromId: a.id, toId: b.id, toTitle: "Beta" });

    const g = await repoA.graph.get();

    expect(g.edges).toEqual([{ from: a.id, to: b.id, kind: "link" }]);
    expect(g.total).toBe(2);
    for (const n of g.notes) expect(Object.keys(n).sort()).toEqual(["id", "themeId", "title"]);
  });

  it("should turn [[title]] text into a mention, ignoring case and unknown titles", async () => {
    const [b] = await makeNotes(repoA, "Beta");
    const a = await repoA.notes.create({ title: "Alpha", content: "see [[ beta ]] and [[Nowhere]]" });

    expect((await repoA.graph.get()).edges).toEqual([{ from: a.id, to: b.id, kind: "mention" }]);
  });

  it("should keep one edge for each pair, preferring the real link, and drop self-links", async () => {
    const a = await repoA.notes.create({ title: "Alpha", content: "[[Alpha]] [[Beta]]" });
    const [b] = await makeNotes(repoA, "Beta");
    await repoA.links.create({ fromId: b.id, toId: a.id, toTitle: "Alpha" });
    await repoA.links.create({ fromId: a.id, toId: b.id, toTitle: "Beta" });
    await repoA.links.create({ fromId: a.id, toId: a.id, toTitle: "Alpha" });

    const { edges } = await repoA.graph.get();

    expect(edges).toHaveLength(1);
    expect(edges[0].kind).toBe("link");
  });

  it("should not show links to a deleted note", async () => {
    const [a, b] = await makeNotes(repoA, "Alpha", "Beta");
    await repoA.links.create({ fromId: a.id, toId: b.id, toTitle: "Beta" });
    await repoA.notes.delete(b.id);

    expect((await repoA.graph.get()).edges).toEqual([]);
  });

  it("should never show another user's notes, themes, or titles", async () => {
    await repoB.notes.create({ title: "Secret" });
    await repoB.themes.create({ name: "Private" });
    const a = await repoA.notes.create({ title: "Alpha", content: "[[Secret]]" });

    const g = await repoA.graph.get();

    expect(g.notes.map((n) => n.id)).toEqual([a.id]);
    expect(g).toMatchObject({ themes: [], edges: [], total: 1 });
  });

  it("should not let links between older, hidden notes use up the link limit", async () => {
    const [old, a, b] = await makeNotes(repoA, "Old", "Alpha", "Beta");
    await t.raw.execute({ sql: "update notes set updated_at = 1 where id = ?", args: [old.id] });
    const fill = "with recursive n(i) as (select 1 union all select i + 1 from n where i < ?)";
    await t.raw.batch([
      {
        sql: `${fill} insert into notes (id, user_id, title) select 'f' || i, (select user_id from notes where id = ?), 'F' || i from n`,
        args: [GRAPH_MAX_NOTES - 2, a.id],
      },
      {
        sql: `${fill} insert into links (id, user_id, from_note_id, to_note_id, to_title) select 'l' || i, (select user_id from notes where id = ?), ?, ?, 'Old' from n`,
        args: [3000, a.id, old.id, old.id],
      },
    ]);
    await repoA.links.create({ fromId: a.id, toId: b.id, toTitle: "Beta" });

    const g = await repoA.graph.get();

    expect(g.notes.map((n) => n.id)).not.toContain(old.id);
    expect(g.edges).toEqual([{ from: a.id, to: b.id, kind: "link" }]);
  });

  it("should use one DB round trip", async () => {
    await makeNotes(repoA, "Alpha", "Beta");

    expect(await t.roundTrips(() => repoA.graph.get())).toBe(1);
  });
});

// Helpers

function makeNotes(repo: Repo, ...titles: string[]) {
  return Promise.all(titles.map((title) => repo.notes.create({ title })));
}
