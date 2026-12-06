// Seeded RNG (mulberry32). The state is a single number kept on GameState so a
// match is reproducible from its seed and the agents' decisions.

export interface RngHolder { rng: number }

export function nextFloat(h: RngHolder): number {
  h.rng = (h.rng + 0x6d2b79f5) | 0;
  let t = h.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function nextInt(h: RngHolder, n: number): number {
  return Math.floor(nextFloat(h) * n);
}

export function pick<T>(h: RngHolder, items: readonly T[]): T {
  return items[nextInt(h, items.length)];
}

export function shuffle<T>(h: RngHolder, items: readonly T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = nextInt(h, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function pickWeighted<T>(h: RngHolder, items: readonly T[], weight: (t: T) => number): T {
  const weights = items.map(weight);
  const total = weights.reduce((a, b) => a + b, 0);
  let r = nextFloat(h) * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}
