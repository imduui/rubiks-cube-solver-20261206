// Rubik's Cube solver — Kociemba two-phase search, written from scratch.
//
// Reads /input/<id>/cube.txt (54 facelets, Kociemba order U,R,F,D,L,B) and writes
// /output/<id>/solution.txt with a short move string (half-turn metric).
//
// Method: the cube is tracked in three phase-1 coordinates (corner twist 3^7,
// edge flip 2^11, E-slice placement 11880) with pruning tables built at start-up,
// then in three phase-2 coordinates (corner permutation 8!, U/D edge permutation
// 8!, E-slice permutation 4!) once the cube is in the subgroup G1. Both phases
// are searched with iterative-deepening depth-first search. All work budgets are
// fixed node counts, never the wall clock, so two runs write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const DEBUG = process.env.MAKEFUN_DEBUG === '1';

// ---------------------------------------------------------------------------
// The six face turns, as cubie permutations and orientation deltas.
// cp/co describe the corners, ep/eo the edges; a turn moves the cubie at
// position m.cp[to] to position `to` and adds m.co[to] / m.eo[to] to its
// orientation. This is the published move definition of the competition.
// ---------------------------------------------------------------------------
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const IDENTITY = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

// Compose two moves: apply `a` first, then `b`.
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = a.cp[b.cp[to]]; co[to] = (a.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = a.ep[b.ep[to]]; eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVE18 = [];
for (let f = 0; f < 6; f++) {
  let cur = IDENTITY;
  for (let p = 0; p < 3; p++) { cur = compose(cur, BASIC[f]); MOVE18.push(cur); }
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Inverse edge permutation of each of the 18 moves: invEp[p] is where the edge
// currently at position p ends up.
const INV_EP = MOVE18.map((mv) => {
  const inv = new Array(12);
  for (let to = 0; to < 12; to++) inv[mv.ep[to]] = to;
  return inv;
});

// ---------------------------------------------------------------------------
// Facelet parsing (Kociemba order, faces U,R,F,D,L,B, nine facelets each).
// ---------------------------------------------------------------------------
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseCube(s) {
  const c = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// Apply a list of move numbers to a cubie state (copy in, new state out).
function applyMoves(init, moves) {
  const cp = init.cp.slice(), co = init.co.slice(), ep = init.ep.slice(), eo = init.eo.slice();
  for (const m of moves) {
    const mv = MOVE18[m];
    const ocp = cp.slice(), oco = co.slice(), oep = ep.slice(), oeo = eo.slice();
    for (let to = 0; to < 8; to++) { cp[to] = ocp[mv.cp[to]]; co[to] = (oco[mv.cp[to]] + mv.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { ep[to] = oep[mv.ep[to]]; eo[to] = (oeo[mv.ep[to]] + mv.eo[to]) % 2; }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates and their move tables.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: base-3 number over the first seven corners (the eighth is forced).
function twistOf(co) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
// Edge flip: base-2 number over the first eleven edges.
function flipOf(eo) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}

// E-slice placement: 24 * combination-rank + permutation-rank of the four middle
// edges (FR=8, FL=9, BL=10, BR=11) among the twelve edge slots. The combination
// is ranked on the reflected positions, so the solved placement {8,9,10,11}
// ranks 0 and the coordinate is 0 exactly on the solved cube.
function combRank(p) { // p: four positions, sorted ascending
  const q0 = 11 - p[3], q1 = 11 - p[2], q2 = 11 - p[1], q3 = 11 - p[0];
  return binom(q0, 1) + binom(q1, 2) + binom(q2, 3) + binom(q3, 4);
}
function combUnrank(c) { // inverse of combRank: four positions, sorted ascending
  let q3 = 0, q2 = 0, q1 = 0;
  for (let n = 11; n >= 3; n--) if (binom(n, 4) <= c) { q3 = n; c -= binom(n, 4); break; }
  for (let n = 10; n >= 2; n--) if (binom(n, 3) <= c) { q2 = n; c -= binom(n, 3); break; }
  for (let n = 9; n >= 1; n--) if (binom(n, 2) <= c) { q1 = n; c -= binom(n, 2); break; }
  const q0 = c;
  return [11 - q3, 11 - q2, 11 - q1, 11 - q0];
}
function sliceOf(ep) {
  const pos = [0, 0, 0, 0];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos[ep[i] - 8] = i;
  const p = pos.slice().sort((a, b) => a - b);
  const comb = combRank(p);
  // permutation rank of the edges sitting at p[0..3], in that order
  const seq = p.map((q) => ep[q] - 8);
  let perm = 0;
  const rem = [0, 1, 2, 3];
  for (let i = 0; i < 4; i++) {
    const d = rem.indexOf(seq[i]);
    perm += d * FACT[3 - i];
    rem.splice(d, 1);
  }
  return comb * 24 + perm;
}
function decodeSlice(v) {
  const comb = (v / 24) | 0, perm = v % 24;
  const pos = combUnrank(comb);
  const rem = [8, 9, 10, 11];
  const seq = [];
  let p = perm;
  for (let i = 0; i < 4; i++) { const f = FACT[3 - i], d = (p / f) | 0; p %= f; seq.push(rem.splice(d, 1)[0]); }
  return { pos, seq };
}

// Factorial rank of a permutation of 0..n-1.
function permRank(a) {
  let r = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    r += cnt * FACT[n - 1 - i];
  }
  return r;
}
function unrankPerm(r, n) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  const a = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i], d = (r / f) | 0; r %= f; a[i] = rem.splice(d, 1)[0]; }
  return a;
}

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CPERM_MOVE, EPERM_MOVE, SLICE2_MOVE;
let TWIST_FLIP_PRUNE, SLICE_PRUNE, SLICE_TWIST_PRUNE, SLICE_FLIP_PRUNE, SLICE_CORNER_PRUNE, SLICE_EDGE_PRUNE;

function buildMoveTables() {
  // Twist table: 2187 x 18.
  TWIST_MOVE = new Uint16Array(2187 * 18);
  {
    const co = new Array(8);
    for (let v = 0; v < 2187; v++) {
      let x = v, sum = 0;
      for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
      co[7] = (3 - (sum % 3)) % 3;
      for (let m = 0; m < 18; m++) {
        const mv = MOVE18[m];
        let nv = 0;
        for (let i = 6; i >= 0; i--) nv = nv * 3 + ((co[mv.cp[i]] + mv.co[i]) % 3);
        TWIST_MOVE[v * 18 + m] = nv;
      }
    }
  }
  // Flip table: 2048 x 18.
  FLIP_MOVE = new Uint16Array(2048 * 18);
  {
    const eo = new Array(12);
    for (let v = 0; v < 2048; v++) {
      let x = v, sum = 0;
      for (let i = 0; i < 11; i++) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; }
      eo[11] = sum % 2;
      for (let m = 0; m < 18; m++) {
        const mv = MOVE18[m];
        let nv = 0;
        for (let i = 10; i >= 0; i--) nv = nv * 2 + ((eo[mv.ep[i]] + mv.eo[i]) % 2);
        FLIP_MOVE[v * 18 + m] = nv;
      }
    }
  }
  // Slice table: 11880 x 18.
  SLICE_MOVE = new Uint16Array(11880 * 18);
  for (let v = 0; v < 11880; v++) {
    const { pos, seq } = decodeSlice(v);
    for (let m = 0; m < 18; m++) {
      const inv = INV_EP[m];
      const pairs = [];
      for (let k = 0; k < 4; k++) pairs.push([inv[pos[k]], seq[k]]);
      pairs.sort((a, b) => a[0] - b[0]);
      const p = pairs.map((x) => x[0]);
      const comb = combRank(p);
      const s2 = pairs.map((x) => x[1] - 8);
      let perm = 0;
      const rem = [0, 1, 2, 3];
      for (let i = 0; i < 4; i++) { const d = rem.indexOf(s2[i]); perm += d * FACT[3 - i]; rem.splice(d, 1); }
      SLICE_MOVE[v * 18 + m] = comb * 24 + perm;
    }
  }
  // Phase-2 move tables (10 moves: U,U2,U',D,D2,D',R2,L2,F2,B2).
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  CPERM_MOVE = new Uint16Array(40320 * 10);
  EPERM_MOVE = new Uint16Array(40320 * 10);
  SLICE2_MOVE = new Uint8Array(24 * 10);
  for (let v = 0; v < 40320; v++) {
    const cp = unrankPerm(v, 8);
    for (let i = 0; i < 10; i++) {
      const mv = MOVE18[P2[i]];
      const ncp = new Array(8);
      for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
      CPERM_MOVE[v * 10 + i] = permRank(ncp);
    }
  }
  for (let v = 0; v < 40320; v++) {
    const ep = unrankPerm(v, 8);
    for (let i = 0; i < 10; i++) {
      const mv = MOVE18[P2[i]];
      const nep = new Array(8);
      for (let to = 0; to < 8; to++) nep[to] = ep[mv.ep[to]];
      EPERM_MOVE[v * 10 + i] = permRank(nep);
    }
  }
  for (let v = 0; v < 24; v++) {
    const ep = unrankPerm(v, 4).map((x) => x + 8);
    for (let i = 0; i < 10; i++) {
      const mv = MOVE18[P2[i]];
      const nep = new Array(4);
      for (let to = 0; to < 4; to++) nep[to] = ep[mv.ep[to + 8] - 8];
      SLICE2_MOVE[v * 10 + i] = permRank(nep.map((x) => x - 8));
    }
  }
}

// Breadth-first pruning table over a pair of coordinates. The frontier is kept
// as one bitset per value of the first coordinate, so all reads and writes for
// one (move, first-coordinate) step land in a single short row of the table
// instead of scattered across it; that is what makes this fast.
function bfs2(sizeA, sizeB, moveA, moveB, nMoves) {
  const size = sizeA * sizeB;
  const prune = new Uint8Array(size).fill(255);
  // Transposed move tables, so the inner loop walks them in order.
  const moveAT = new Uint16Array(nMoves * sizeA);
  const moveBT = new Uint16Array(nMoves * sizeB);
  for (let a = 0; a < sizeA; a++) for (let m = 0; m < nMoves; m++) moveAT[m * sizeA + a] = moveA[a * nMoves + m];
  for (let b = 0; b < sizeB; b++) for (let m = 0; m < nMoves; m++) moveBT[m * sizeB + b] = moveB[b * nMoves + m];
  const W = Math.ceil(sizeB / 32);
  let front = new Uint32Array(sizeA * W);
  let nxt = new Uint32Array(sizeA * W);
  const nextFlag = new Uint8Array(sizeA);
  prune[0] = 0;
  front[0] = 1;
  let active = [0];
  let depth = 0;
  while (active.length > 0) {
    depth++;
    nxt.fill(0);
    nextFlag.fill(0);
    for (let m = 0; m < nMoves; m++) {
      const baseAT = m * sizeA, baseBT = m * sizeB;
      for (let ai = 0; ai < active.length; ai++) {
        const a = active[ai];
        const a2 = moveAT[baseAT + a];
        const rowBase = a * W, rowBase2 = a2 * W, pruneRow = a2 * sizeB;
        for (let w = 0; w < W; w++) {
          let word = front[rowBase + w];
          while (word !== 0) {
            const lsb = word & -word;
            const bit = 31 - Math.clz32(lsb);
            const b = w * 32 + bit;
            word ^= lsb;
            if (b >= sizeB) continue;
            const b2 = moveBT[baseBT + b];
            const idx2 = pruneRow + b2;
            if (prune[idx2] === 255) {
              prune[idx2] = depth;
              nxt[rowBase2 + (b2 >> 5)] |= (1 << (b2 & 31));
              nextFlag[a2] = 1;
            }
          }
        }
      }
    }
    active = [];
    for (let a = 0; a < sizeA; a++) if (nextFlag[a]) active.push(a);
    const tmp = front; front = nxt; nxt = tmp;
  }
  // Unreachable entries (none expected) stay admissible as 0.
  for (let i = 0; i < size; i++) if (prune[i] === 255) prune[i] = 0;
  return prune;
}
function bfs1(size, move, nMoves) {
  const prune = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  prune[0] = 0;
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const idx = q[head++];
    const d = prune[idx] + 1;
    const base = idx * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const j = move[base + m];
      if (prune[j] === 255) { prune[j] = d; q[tail++] = j; }
    }
  }
  for (let i = 0; i < size; i++) if (prune[i] === 255) prune[i] = 0;
  return prune;
}

function buildPruneTables() {
  TWIST_FLIP_PRUNE = bfs2(2187, 2048, TWIST_MOVE, FLIP_MOVE, 18);
  SLICE_PRUNE = bfs1(11880, SLICE_MOVE, 18);
  SLICE_TWIST_PRUNE = bfs2(11880, 2187, SLICE_MOVE, TWIST_MOVE, 18);
  SLICE_FLIP_PRUNE = bfs2(11880, 2048, SLICE_MOVE, FLIP_MOVE, 18);
  SLICE_CORNER_PRUNE = bfs2(24, 40320, SLICE2_MOVE, CPERM_MOVE, 10);
  SLICE_EDGE_PRUNE = bfs2(24, 40320, SLICE2_MOVE, EPERM_MOVE, 10);
}

// ---------------------------------------------------------------------------
// Search. Budgets are node counts, never the clock, so runs are deterministic.
// ---------------------------------------------------------------------------
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = P2.map((m) => (m / 3) | 0);
const MAX_P1 = 14;   // phase-1 legs beyond 12 can still win: a longer leg may leave a much shorter phase-2 leg
const MAX_P2 = 18;   // no phase-2 leg longer than 18 is ever needed
const TOTAL_BUDGET = 9000000; // nodes per cube, shared by all passes
const P2_BUDGET = 500000;      // nodes per single phase-2 attempt (one G1 state)

let nodes = 0;
let nodes1 = 0;
let nodes2 = 0;
let g1count = 0;
let p2start = 0;
let nodeLimit = 0;
let abort = false;
let solution = null;
const path1 = new Array(MAX_P1 + 1);
const path2 = new Array(MAX_P2 + 1);

// Phase-2 depth-first search with iterative deepening done by the caller.
// Returns 1 solved, 0 failed, -1 total budget exhausted, -2 attempt budget exhausted.
function dfs2(depth, maxDepth, lastFace, cp, ep, s2) {
  nodes2++;
  if (++nodes > nodeLimit) { abort = true; return -1; }
  if (nodes2 - p2start > P2_BUDGET) return -2;
  const pc = SLICE_CORNER_PRUNE[s2 * 40320 + cp];
  const pe = SLICE_EDGE_PRUNE[s2 * 40320 + ep];
  const p = pc > pe ? pc : pe;
  if (p > maxDepth - depth) return 0;
  if (p === 0) return 1;
  if (depth === maxDepth) return 0;
  for (let i = 0; i < 10; i++) {
    const f = P2_FACE[i];
    if (f === lastFace) continue;
    // Opposite faces commute: keep only one ordering (U before D, R before L, F before B).
    if (lastFace >= 0 && ((f + 3) % 6) === lastFace && f < lastFace) continue;
    const r = dfs2(depth + 1, maxDepth, f, CPERM_MOVE[cp * 10 + i], EPERM_MOVE[ep * 10 + i], SLICE2_MOVE[s2 * 10 + i]);
    if (r !== 0) { if (r === 1) path2[depth] = P2[i]; return r; }
  }
  return 0;
}

// Phase-2 with increasing limits; returns the depth used (>= 0) on success,
// -1 on total abort, -2 when no solution fits within maxDepth.
function solvePhase2(cp, ep, s2, maxDepth, lastFace) {
  const lb = Math.max(SLICE_CORNER_PRUNE[s2 * 40320 + cp], SLICE_EDGE_PRUNE[s2 * 40320 + ep]);
  if (lb > maxDepth) return -2;
  p2start = nodes2;
  for (let lim = lb; lim <= maxDepth; lim++) {
    if (abort) return -1;
    const r = dfs2(0, lim, lastFace, cp, ep, s2);
    if (r === 1) return lim;
    if (r === -1) return -1;
    if (r === -2) return -2; // this G1 state is too expensive; let phase 1 move on
  }
  return -2;
}

// Phase-1 depth-first search. `init` is the scrambled cube (for replaying the
// phase-1 leg to recover the full state when the cube reaches G1). Whenever a
// solution shorter than the best so far is found it replaces it, and the search
// keeps going (branch and bound) until the budget is spent or the space is
// exhausted. Returns -1 on total budget abort, else 0.
function dfs1(depth, maxDepth, lastFace, tw, fl, sl, init) {
  nodes1++;
  if (++nodes > nodeLimit) { abort = true; return -1; }
  const ptf = TWIST_FLIP_PRUNE[tw * 2048 + fl];
  const ps = SLICE_PRUNE[sl];
  const pst = SLICE_TWIST_PRUNE[sl * 2187 + tw];
  const psf = SLICE_FLIP_PRUNE[sl * 2048 + fl];
  let p = ptf > ps ? ptf : ps;
  if (pst > p) p = pst;
  if (psf > p) p = psf;
  if (p > maxDepth - depth) return 0;
  if (p === 0) {
    g1count++;
    // In G1: only try phase 2 if it could still beat the best solution so far.
    const cap = solution ? solution.length - 1 - depth : 30;
    if (cap >= 0) {
      const st = applyMoves(init, path1.slice(0, depth));
      const cp = permRank(st.cp);
      const ep = permRank(st.ep.slice(0, 8));
      const s2 = permRank(st.ep.slice(8).map((x) => x - 8));
      const maxD2 = Math.min(MAX_P2, cap);
      const d2 = solvePhase2(cp, ep, s2, maxD2, lastFace);
      if (d2 >= 0) solution = path1.slice(0, depth).concat(path2.slice(0, d2));
      else if (d2 === -1) return -1;
    }
    // A longer phase-1 leg from here may still reach a better total.
  }
  if (depth === maxDepth) return 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && ((f + 3) % 6) === lastFace && f < lastFace) continue;
    path1[depth] = m;
    const r = dfs1(depth + 1, maxDepth, f, TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m], init);
    if (r !== 0) return r;
  }
  return 0;
}

function solveCube(init) {
  const tw0 = twistOf(init.co), fl0 = flipOf(init.eo), sl0 = sliceOf(init.ep);
  const lb1 = Math.max(TWIST_FLIP_PRUNE[tw0 * 2048 + fl0], SLICE_PRUNE[sl0]);
  solution = null;
  nodes = 0; nodes1 = 0; nodes2 = 0; g1count = 0; abort = false;
  nodeLimit = TOTAL_BUDGET;
  // One iterative-deepening branch-and-bound pass over the phase-1 depth.
  // Once a solution of length L is held, only phase-1 depths below L can
  // still improve it, so the loop stops there.
  for (let d1 = lb1; d1 <= Math.min(MAX_P1, solution ? solution.length - 1 : MAX_P1) && !abort; d1++) {
    dfs1(0, d1, -1, tw0, fl0, sl0, init);
  }
  return solution;
}

// ---------------------------------------------------------------------------
// Driver.
// ---------------------------------------------------------------------------
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruneTables();
  const ids = readdirSync(I).sort();
  for (const id of ids) {
    const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const init = parseCube(s);
    let sol = solveCube(init);
    if (!sol) sol = []; // never leave an instance unwritten
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
    if (DEBUG) console.error(`${id}: ${sol.length} moves, nodes1=${nodes1} nodes2=${nodes2} g1=${g1count}: ${sol.map(moveName).join(' ')}`);
  }
}

main();
