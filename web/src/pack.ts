// Saved model states (checkpoints) are packed without loss so they download faster: the
// surface and the highest surface are stored XOR the bed, which is zero on dry land; the four
// statistics are stored as separate planes rather than interleaved; and the bytes are grouped
// (byte 0 of every value, then byte 1, ...), so similar bytes sit together for compression.
// Unpacking undoes each step exactly (web/test/pack.test.ts). Little-endian throughout.

export const PACK_FORMAT = 2;

/** One grid's state as the engine holds it; stats are four values per cell, interleaved. */
export interface GridState { eta: Float32Array; hu: Float32Array; hv: Float32Array; stats: Float32Array }

/** FNV-1a over the bed's bytes: a checkpoint must be unpacked against the bed it was packed with. */
export function bedHash(z: Float32Array): string {
  const b = new Uint8Array(z.buffer, z.byteOffset, z.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const u32 = (a: Float32Array) => new Uint32Array(a.buffer, a.byteOffset, a.length);

export function pack(grids: { state: GridState; z: Float32Array }[]): Uint8Array {
  const total = grids.reduce((s, g) => s + 7 * g.z.length, 0);
  const words = new Uint32Array(total);
  let at = 0;
  for (const { state, z } of grids) {
    const n = z.length;
    if (state.eta.length !== n || state.hu.length !== n || state.hv.length !== n || state.stats.length !== 4 * n) {
      throw new Error(`pack: state arrays do not match a grid of ${n} cells`);
    }
    const zb = u32(z), e = u32(state.eta), st = u32(state.stats);
    for (let k = 0; k < n; k++) words[at + k] = e[k] ^ zb[k];
    words.set(u32(state.hu), at + n);
    words.set(u32(state.hv), at + 2 * n);
    for (let k = 0; k < n; k++) {
      words[at + 3 * n + k] = st[4 * k] ^ zb[k];
      words[at + 4 * n + k] = st[4 * k + 1];
      words[at + 5 * n + k] = st[4 * k + 2];
      words[at + 6 * n + k] = st[4 * k + 3];
    }
    at += 7 * n;
  }
  const src = new Uint8Array(words.buffer);
  const out = new Uint8Array(src.length);
  for (let b = 0; b < 4; b++) for (let i = 0; i < total; i++) out[b * total + i] = src[4 * i + b];
  return out;
}

export function unpack(bytes: Uint8Array, beds: Float32Array[]): GridState[] {
  const total = beds.reduce((s, z) => s + 7 * z.length, 0);
  if (bytes.length !== 4 * total) throw new Error(`unpack: ${bytes.length} bytes, expected ${4 * total}`);
  const words = new Uint32Array(total);
  const dst = new Uint8Array(words.buffer);
  for (let b = 0; b < 4; b++) for (let i = 0; i < total; i++) dst[4 * i + b] = bytes[b * total + i];
  const out: GridState[] = [];
  let at = 0;
  for (const z of beds) {
    const n = z.length;
    const zb = u32(z);
    const eta = new Float32Array(n), stats = new Float32Array(4 * n);
    const e = u32(eta), st = u32(stats);
    for (let k = 0; k < n; k++) e[k] = words[at + k] ^ zb[k];
    const hu = new Float32Array(words.buffer.slice((at + n) * 4, (at + 2 * n) * 4));
    const hv = new Float32Array(words.buffer.slice((at + 2 * n) * 4, (at + 3 * n) * 4));
    for (let k = 0; k < n; k++) {
      st[4 * k] = words[at + 3 * n + k] ^ zb[k];
      st[4 * k + 1] = words[at + 4 * n + k];
      st[4 * k + 2] = words[at + 5 * n + k];
      st[4 * k + 3] = words[at + 6 * n + k];
    }
    out.push({ eta, hu, hv, stats });
    at += 7 * n;
  }
  return out;
}
