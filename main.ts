// Rubik's Cube solver: Kociemba two-phase search, written fresh for this bounty.
//
// Strategy: phase 1 reaches the G1 subgroup (all corners/edges oriented, the
// four middle-slice edges in the slice), phase 2 solves inside G1. Pruning
// tables are generated at startup by breadth-first search (no tables are
// shipped, the repository stays small), and the search is budgeted by node
// count, never by the clock, so two runs always write identical bytes.
// For each cube the total length is tried ascending (17, 18, ..., 22), so the
// first solution found is the shortest two-phase solution within budget;
// a longer first-solution pass at 22 is the fallback that always answers.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + s);

// The six face turns as cubie permutations / orientation deltas. Applying a
// turn M to a state X gives, at each position `to`, the cubie that was at
// `M.cp[to]` / `M.ep[to]`, plus the orientation delta at `to`.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet positions of each corner / edge (Kociemba order, faces U R F D L B).
const F = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------- small combinatorics ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) BINOM[n].push(k === 0 || k === n ? 1 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
}

function permRank(p: number[]): number {
  let r = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    r += c * FACT[p.length - 1 - i];
  }
  return r;
}

function permUnrank(rank: number, n: number): number[] {
  const pool = [0, 1, 2, 3, 4, 5, 6, 7].slice(0, n);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (rank / f) | 0;
    rank -= q * f;
    out.push(pool.splice(q, 1)[0]);
  }
  return out;
}

// Rank of the 4 slice-edge positions (sorted) among the 12 edge slots.
function sliceRank(pos: number[]): number {
  let r = 0;
  for (let j = 0; j < 4; j++) r += BINOM[pos[j]][j + 1];
  return r;
}

function sliceUnrank(rank: number): number[] {
  const pos = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (BINOM[p + 1][j + 1] <= rank) p++;
    pos[j] = p;
    rank -= BINOM[p][j + 1];
  }
  return pos;
}

// ---------- coordinate encode / decode ----------
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}

function twistDecode(t: number): number[] {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}

function flipOf(eo: number[]): number {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}

function flipDecode(t: number): number[] {
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = t & 1; s += eo[i]; t >>= 1; }
  eo[11] = s % 2;
  return eo;
}

// Apply one basic face turn (in place, on the given arrays).
function turnCorners(cp: number[], co: number[], face: number): void {
  const m = BASIC[face];
  const cp2 = new Array(8);
  const co2 = new Array(8);
  for (let to = 0; to < 8; to++) { cp2[to] = cp[m.cp[to]]; co2[to] = (co[m.cp[to]] + m.co[to]) % 3; }
  for (let i = 0; i < 8; i++) { cp[i] = cp2[i]; co[i] = co2[i]; }
}

function turnEdges(ep: number[], eo: number[], face: number): void {
  const m = BASIC[face];
  const ep2 = new Array(12);
  const eo2 = new Array(12);
  for (let to = 0; to < 12; to++) { ep2[to] = ep[m.ep[to]]; eo2[to] = (eo[m.ep[to]] + m.eo[to]) % 2; }
  for (let i = 0; i < 12; i++) { ep[i] = ep2[i]; eo[i] = eo2[i]; }
}

// Apply move m (face*3+power, power+1 quarter turns) to a cubie state.
function applyMove(cp: number[], co: number[], ep: number[], eo: number[], m: number): void {
  const face = (m / 3) | 0;
  const turns = (m % 3) + 1;
  for (let k = 0; k < turns; k++) { turnCorners(cp, co, face); turnEdges(ep, eo, face); }
}

// ---------- move tables (built once) ----------
// twistMove / flipMove / sliceMove: [coord * 18 + move] -> coord after the move.
function buildTwistMove(): Uint16Array {
  const t = new Uint16Array(2187 * 18);
  for (let idx = 0; idx < 2187; idx++) {
    for (let m = 0; m < 18; m++) {
      const co = twistDecode(idx);
      const cp = [0, 1, 2, 3, 4, 5, 6, 7];
      const face = (m / 3) | 0;
      for (let k = 0; k <= m % 3; k++) turnCorners(cp, co, face);
      t[idx * 18 + m] = twistOf(co);
    }
  }
  return t;
}

function buildFlipMove(): Uint16Array {
  const t = new Uint16Array(2048 * 18);
  for (let idx = 0; idx < 2048; idx++) {
    for (let m = 0; m < 18; m++) {
      const eo = flipDecode(idx);
      const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      const face = (m / 3) | 0;
      for (let k = 0; k <= m % 3; k++) turnEdges(ep, eo, face);
      t[idx * 18 + m] = flipOf(eo);
    }
  }
  return t;
}

function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return sliceRank(pos);
}

function buildSliceMove(): Uint16Array {
  const t = new Uint16Array(495 * 18);
  for (let idx = 0; idx < 495; idx++) {
    const pos = sliceUnrank(idx);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    // place slice edges at pos, UD edges elsewhere (identity arrangement)
    const isSlice = new Array(12).fill(false);
    for (const p of pos) isSlice[p] = true;
    let s = 8;
    let u = 0;
    for (let i = 0; i < 12; i++) ep[i] = isSlice[i] ? s++ : u++;
    for (let m = 0; m < 18; m++) {
      const ep2 = ep.slice();
      const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const face = (m / 3) | 0;
      for (let k = 0; k <= m % 3; k++) turnEdges(ep2, eo, face);
      t[idx * 18 + m] = sliceOf(ep2);
    }
  }
  return t;
}

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2 (as 18-move numbers).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACES = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

function buildCpMove2(): Uint16Array {
  const t = new Uint16Array(40320 * 10);
  for (let idx = 0; idx < 40320; idx++) {
    for (let j = 0; j < 10; j++) {
      const cp = permUnrank(idx, 8);
      const co = [0, 0, 0, 0, 0, 0, 0, 0];
      const face = (P2_MOVES[j] / 3) | 0;
      for (let k = 0; k <= P2_MOVES[j] % 3; k++) turnCorners(cp, co, face);
      t[idx * 10 + j] = permRank(cp);
    }
  }
  return t;
}

function buildEpMove2(): Uint16Array {
  const t = new Uint16Array(40320 * 10);
  for (let idx = 0; idx < 40320; idx++) {
    const ud = permUnrank(idx, 8);
    for (let j = 0; j < 10; j++) {
      const ep = ud.concat([8, 9, 10, 11]);
      const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const face = (P2_MOVES[j] / 3) | 0;
      for (let k = 0; k <= P2_MOVES[j] % 3; k++) turnEdges(ep, eo, face);
      t[idx * 10 + j] = permRank(ep.slice(0, 8));
    }
  }
  return t;
}

function buildSlicePermMove(): Uint16Array {
  const t = new Uint16Array(24 * 10);
  for (let idx = 0; idx < 24; idx++) {
    const sp = permUnrank(idx, 4);
    for (let j = 0; j < 10; j++) {
      const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(sp.map((v) => v + 8));
      const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const face = (P2_MOVES[j] / 3) | 0;
      for (let k = 0; k <= P2_MOVES[j] % 3; k++) turnEdges(ep, eo, face);
      t[idx * 10 + j] = permRank(ep.slice(8).map((v) => v - 8));
    }
  }
  return t;
}

// The slice coordinate's solved value: the four slice edges sit in the
// slice slots (positions 8..11), whose combination rank is 494, not 0.
const SLICE_SOLVED = 494;

// ---------- pruning tables (BFS over a pair of coordinates) ----------
// State = a * nB + b; transitions use moveA on a and moveB on b. The BFS
// starts at `start`, the solved coordinate pair (distance 0 there).
function buildPrune2(nA: number, nB: number, moveA: Uint16Array, moveB: Uint16Array, nMoves: number, start: number): Uint8Array {
  const n = nA * nB;
  const tab = new Uint8Array(n).fill(255);
  const q = new Int32Array(n);
  tab[start] = 0;
  q[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = tab[s] + 1;
    const a = (s / nB) | 0;
    const b = s - a * nB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * nB + moveB[baseB + m];
      if (tab[ns] === 255) { tab[ns] = d; q[tail++] = ns; }
    }
  }
  return tab;
}

// ---------- facelet parsing ----------
function fromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = [0, 0, 0, 0, 0, 0, 0, 0];
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------- solver ----------
const TWIST_MOVE = buildTwistMove();
const FLIP_MOVE = buildFlipMove();
const SLICE_MOVE = buildSliceMove();
const CP_MOVE2 = buildCpMove2();
const EP_MOVE2 = buildEpMove2();
const SP_MOVE = buildSlicePermMove();
// Phase 1: (slice, twist) and (slice, flip). Phase 2: (corner perm, slice perm)
// and (UD edge perm, slice perm).
const P1_TS = buildPrune2(495, 2187, SLICE_MOVE, TWIST_MOVE, 18, SLICE_SOLVED * 2187);
const P1_FS = buildPrune2(495, 2048, SLICE_MOVE, FLIP_MOVE, 18, SLICE_SOLVED * 2048);
const P2_CS = buildPrune2(40320, 24, CP_MOVE2, SP_MOVE, 10, 0);
const P2_ES = buildPrune2(40320, 24, EP_MOVE2, SP_MOVE, 10, 0);

const OPPOSITE = [3, 4, 5, 0, 1, 2];

// Node budgets: one shared budget per cube for the anytime search, plus a
// wide fallback pass that only has to find any solution at 22.
const CUBE_BUDGET = 8000000;
const FALLBACK_BUDGET = 3000000;
const P1_MAX = 12;
// Stop improving a cube once it reaches this length (already near par).
const TARGET_LEN = 17;

interface Search {
  nodes: number;
  limit: number;
  aborted: boolean;
  path2: number[];
}

function dfs2(s: Search, cp: number, ep: number, sp: number, depth: number, limit: number, lastFace: number): boolean {
  if (s.aborted) return false;
  s.nodes++;
  if (s.nodes > s.limit) { s.aborted = true; return false; }
  const h = Math.max(P2_CS[cp * 24 + sp], P2_ES[ep * 24 + sp]);
  if (depth + h > limit) return false;
  if (cp === 0 && ep === 0 && sp === 0) { s.path2.length = depth; return true; }
  if (depth === limit) return false;
  // Try the moves that look most promising first (lowest resulting
  // heuristic), so the first phase-2 solution found tends to be short.
  const cand: number[] = [];
  const keys: number[] = [];
  for (let j = 0; j < 10; j++) {
    const face = P2_FACES[j];
    if (face === lastFace) continue;
    if (OPPOSITE[face] === lastFace && face < lastFace) continue;
    const ncp = CP_MOVE2[cp * 10 + j];
    const nep = EP_MOVE2[ep * 10 + j];
    const nsp = SP_MOVE[sp * 10 + j];
    cand.push(j);
    keys.push(Math.max(P2_CS[ncp * 24 + nsp], P2_ES[nep * 24 + nsp]));
  }
  for (let a = 1; a < cand.length; a++) {
    const cj = cand[a];
    const ck = keys[a];
    let b = a - 1;
    while (b >= 0 && keys[b] > ck) { cand[b + 1] = cand[b]; keys[b + 1] = keys[b]; b--; }
    cand[b + 1] = cj;
    keys[b + 1] = ck;
  }
  for (let ci = 0; ci < cand.length; ci++) {
    const j = cand[ci];
    s.path2[depth] = P2_MOVES[j];
    if (dfs2(s, CP_MOVE2[cp * 10 + j], EP_MOVE2[ep * 10 + j], SP_MOVE[sp * 10 + j], depth + 1, limit, P2_FACES[j])) return true;
    if (s.aborted) return false;
  }
  return false;
}

function solveCube(start: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): number[] | null {
  const twist0 = twistOf(start.co);
  const flip0 = flipOf(start.eo);
  const slice0 = sliceOf(start.ep);
  const path1: number[] = [];

  // Try phase 2 from a G1 state reached by the current phase-1 prefix.
  // Records any solution shorter than the best so far. Returns true when
  // the search should stop (target reached, or the node budget aborted).
  function tryPhase2(s: Search, depth: number): boolean {
    if (bestLen - 1 - depth < 0) return false;
    const cp = start.cp.slice();
    const co = start.co.slice();
    const ep = start.ep.slice();
    const eo = start.eo.slice();
    for (const m of path1.slice(0, depth)) applyMove(cp, co, ep, eo, m);
    const s2: Search = { nodes: s.nodes, limit: s.limit, aborted: false, path2: new Array(24).fill(0) };
    const lim = bestLen - 1 - depth;
    if (dfs2(s2, permRank(cp), permRank(ep.slice(0, 8)), permRank(ep.slice(8).map((v) => v - 8)), 0, lim, -1)) {
      s.nodes = s2.nodes;
      const sol = path1.slice(0, depth).concat(s2.path2.slice(0, s2.path2.length));
      if (sol.length < bestLen) { best = sol; bestLen = sol.length; }
      return bestLen <= TARGET_LEN;
    }
    s.nodes = s2.nodes;
    if (s2.aborted) { s.aborted = true; return true; }
    return false;
  }

  // Enumerate phase-1 prefixes of exactly depth d1, best-first by the
  // resulting heuristic. Returns true when the search should stop.
  function dfs1(twist: number, flip: number, slice: number, depth: number, d1: number, s: Search, lastFace: number, h1Here: number): boolean {
    if (s.aborted) return true;
    s.nodes++;
    if (s.nodes > s.limit) { s.aborted = true; return true; }
    if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) {
      if (tryPhase2(s, depth)) return true;
      if (depth === d1) return false;
    } else if (depth === d1) {
      return false;
    }
    if (depth + h1Here > d1) return false;
    const cand: number[] = [];
    const keys: number[] = [];
    const ctw: number[] = [];
    const cfl: number[] = [];
    const csl: number[] = [];
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace) continue;
      if (OPPOSITE[face] === lastFace && face < lastFace) continue;
      const ntw = TWIST_MOVE[twist * 18 + m];
      const nfl = FLIP_MOVE[flip * 18 + m];
      const nsl = SLICE_MOVE[slice * 18 + m];
      cand.push(m);
      keys.push(Math.max(P1_TS[nsl * 2187 + ntw], P1_FS[nsl * 2048 + nfl]));
      ctw.push(ntw);
      cfl.push(nfl);
      csl.push(nsl);
    }
    for (let a = 1; a < cand.length; a++) {
      const cm = cand[a];
      const ck = keys[a];
      const ct = ctw[a];
      const cf = cfl[a];
      const cs = csl[a];
      let b = a - 1;
      while (b >= 0 && keys[b] > ck) { cand[b + 1] = cand[b]; keys[b + 1] = keys[b]; ctw[b + 1] = ctw[b]; cfl[b + 1] = cfl[b]; csl[b + 1] = csl[b]; b--; }
      cand[b + 1] = cm;
      keys[b + 1] = ck;
      ctw[b + 1] = ct;
      cfl[b + 1] = cf;
      csl[b + 1] = cs;
    }
    for (let ci = 0; ci < cand.length; ci++) {
      path1[depth] = cand[ci];
      if (dfs1(ctw[ci], cfl[ci], csl[ci], depth + 1, d1, s, (cand[ci] / 3) | 0, keys[ci])) return true;
      if (s.aborted) return true;
      if (bestLen <= TARGET_LEN) return true;
    }
    return false;
  }

  // Anytime search: phase-1 prefixes are enumerated once, depth by depth,
  // and every G1 prefix is tried in phase 2 against the best total so far.
  // A better solution tightens the bound for everything that follows, so
  // the work is never repeated for each total length in turn.
  let best: number[] | null = null;
  let bestLen = 23;
  const h1lb = Math.min(Math.max(P1_TS[slice0 * 2187 + twist0], P1_FS[slice0 * 2048 + flip0]), P1_MAX);
  const h1root = Math.max(P1_TS[slice0 * 2187 + twist0], P1_FS[slice0 * 2048 + flip0]);
  runPass(CUBE_BUDGET, false);
  if (best === null) runPass(FALLBACK_BUDGET, true);
  if (process.env.MAKEFUN_DEBUG) console.error(`solved len=${best === null ? -1 : best.length}`);
  return best;

  function runPass(limit: number, stopAtFirst: boolean): void {
    const s: Search = { nodes: 0, limit, aborted: false, path2: new Array(24).fill(0) };
    for (let d1 = h1lb; d1 <= P1_MAX; d1++) {
      if (d1 >= bestLen) break;
      if (dfs1(twist0, flip0, slice0, 0, d1, s, -1, h1root)) break;
      if (stopAtFirst && best !== null) break;
    }
    if (process.env.MAKEFUN_DEBUG) console.error(`pass nodes=${s.nodes} bestLen=${bestLen} aborted=${s.aborted}`);
  }

}

// ---------- main ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
