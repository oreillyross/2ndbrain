import type { MapModel } from "./graph";

export type Vec3 = [number, number, number];
export type Layout = {
  /** x, y, z for each note. Adrift notes start here and then orbit. */
  positions: Float32Array;
  centres: Vec3[];
  radii: number[];
  /** Distance from the centre to the farthest group edge. */
  extent: number;
};

/** World units. The black hole's horizon has radius 1; its disc ends at 6.5. */
const ADRIFT_INNER = 7.4;
const ADRIFT_OUTER = 9.6;
const GROUP_INNER = 11.5;

/** Small seeded generator (mulberry32), so the same notes give the same map. */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function layoutModel(model: MapModel): Layout {
  const rand = seeded(20261230);
  const positions = new Float32Array(model.nodes.length * 3);
  const radii = model.groups.map((g) => 1.5 * Math.cbrt(g.members.length) + 0.5);
  const centres = placeGroups(model, radii, rand);

  model.groups.forEach((g, gi) => {
    const local = settle(g.members, model, radii[gi], rand);
    g.members.forEach((node, k) => {
      for (let d = 0; d < 3; d++) positions[node * 3 + d] = centres[gi][d] + local[k * 3 + d];
    });
  });
  model.adrift.forEach((node, k) => {
    const angle = k * 2.39996;
    const r = ADRIFT_INNER + (ADRIFT_OUTER - ADRIFT_INNER) * rand();
    positions.set([Math.cos(angle) * r, (rand() - 0.5) * 0.9, Math.sin(angle) * r], node * 3);
  });

  const extent = centres.reduce(
    (max, c, i) => Math.max(max, Math.hypot(c[0], c[2]) + radii[i]),
    ADRIFT_OUTER,
  );
  return { positions, centres, radii, extent };
}

/** Puts groups around the hole: near it, near the groups they link to, never overlapping. */
function placeGroups(model: MapModel, radii: number[], rand: () => number): Vec3[] {
  const pull = new Map<string, number>();
  for (const { a, b } of model.edges) {
    const x = model.nodes[a].group;
    const y = model.nodes[b].group;
    if (x === y || x < 0 || y < 0) continue;
    const key = `${Math.max(x, y)},${Math.min(x, y)}`;
    pull.set(key, (pull.get(key) ?? 0) + 1);
  }
  const placed: Vec3[] = [];
  // Which side is heavy so far; the next group prefers the other side.
  const lean = [0, 0];
  radii.forEach((r, i) => {
    const offset = rand() * Math.PI * 2;
    let best: Vec3 | null = null;
    let bestCost = Infinity;
    for (let ring = GROUP_INNER + r, tries = 0; tries < 200; ring += 1.5, tries++) {
      // Rings only get farther away, so stop once distance alone costs more.
      if (best && ring - 1.6 * Math.hypot(...lean) > bestCost) break;
      for (let k = 0; k < 40; k++) {
        const angle = offset + (k / 40) * Math.PI * 2;
        const x = Math.cos(angle) * ring;
        const z = Math.sin(angle) * ring;
        if (placed.some((p, j) => Math.hypot(p[0] - x, p[2] - z) < radii[j] + r + 1.8)) continue;
        let cost = ring + 1.6 * (lean[0] * Math.cos(angle) + lean[1] * Math.sin(angle));
        placed.forEach((p, j) => {
          const w = pull.get(`${i},${j}`);
          if (w) cost += Math.min(w, 5) * 0.4 * Math.hypot(p[0] - x, p[2] - z);
        });
        if (cost < bestCost) {
          bestCost = cost;
          best = [x, 0, z];
        }
      }
    }
    const spot: Vec3 = best ?? [GROUP_INNER + i * 20, 0, 0];
    spot[1] = (rand() - 0.5) * 5;
    placed.push(spot);
    const away = Math.hypot(spot[0], spot[2]);
    lean[0] += (spot[0] / away) * r;
    lean[1] += (spot[2] / away) * r;
  });
  return placed;
}

/** Force layout of one group in a ball of radius `radius`. Hubs settle in the middle. */
function settle(members: number[], model: MapModel, radius: number, rand: () => number): Float32Array {
  const n = members.length;
  const slot = new Map(members.map((node, k) => [node, k]));
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++) p[i] = (rand() - 0.5) * radius;
  const springs: [number, number][] = [];
  members.forEach((node, k) => {
    for (const other of model.nodes[node].near) {
      const j = slot.get(other);
      if (j !== undefined && j > k) springs.push([k, j]);
    }
  });

  const ideal = radius / Math.cbrt(n);
  // Repulsion is n², so bigger groups get fewer rounds.
  const rounds = Math.max(12, Math.min(140, Math.floor(3e7 / (n * n))));
  const f = new Float32Array(n * 3);
  for (let round = 0; round < rounds; round++) {
    f.fill(0);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = p[i * 3] - p[j * 3];
        const dy = p[i * 3 + 1] - p[j * 3 + 1];
        const dz = p[i * 3 + 2] - p[j * 3 + 2];
        const push = (ideal * ideal) / (dx * dx + dy * dy + dz * dz + 0.01);
        f[i * 3] += dx * push;
        f[i * 3 + 1] += dy * push;
        f[i * 3 + 2] += dz * push;
        f[j * 3] -= dx * push;
        f[j * 3 + 1] -= dy * push;
        f[j * 3 + 2] -= dz * push;
      }
    }
    for (const [i, j] of springs) {
      for (let d = 0; d < 3; d++) {
        const delta = (p[j * 3 + d] - p[i * 3 + d]) * 0.5;
        f[i * 3 + d] += delta;
        f[j * 3 + d] -= delta;
      }
    }
    const heat = radius * 0.2 * (1 - round / rounds) + 0.01;
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      for (let d = 0; d < 3; d++) f[o + d] -= p[o + d] * 0.35;
      const len = Math.hypot(f[o], f[o + 1], f[o + 2]) || 1;
      const step = Math.min(len * 0.2, heat) / len;
      for (let d = 0; d < 3; d++) p[o + d] += f[o + d] * step;
    }
  }

  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, Math.hypot(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
  const scale = max > 0 ? (radius * 0.9) / max : 1;
  for (let i = 0; i < n * 3; i++) p[i] *= scale;
  return p;
}
