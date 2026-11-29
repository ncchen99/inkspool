export type Op<T> = { op: "equal"; a: T[]; b: T[] } | { op: "replace"; a: T[]; b: T[] };

/**
 * LCS diff of two unit sequences, returned as alternating equal / replace hunks
 * (a replace hunk may have an empty side = pure insertion or deletion).
 * O(n·m) memory-bounded; callers pass windows of at most `MAX_DIFF` units per side.
 */
export const MAX_DIFF = 1500;

export function diff<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): Op<T>[] {
  if (a.length > MAX_DIFF || b.length > MAX_DIFF) throw new RangeError("diff window too large");
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = eq(a[i]!, b[j]!) ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  const ops: Op<T>[] = [];
  const push = (kind: "equal" | "replace", x: T | null, y: T | null) => {
    const last = ops[ops.length - 1];
    if (last && last.op === kind) {
      if (x !== null) last.a.push(x);
      if (y !== null) last.b.push(y);
    } else ops.push({ op: kind, a: x !== null ? [x] : [], b: y !== null ? [y] : [] } as Op<T>);
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!)) {
      push("equal", a[i]!, b[j]!);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) {
      push("replace", a[i]!, null);
      i++;
    } else {
      push("replace", null, b[j]!);
      j++;
    }
  }
  while (i < n) push("replace", a[i++]!, null);
  while (j < m) push("replace", null, b[j++]!);
  return ops;
}

export interface Alignment<T> {
  ops: Op<T>[];
  /** primary units before the aligned region (free end gap) */
  head: T[];
  /** primary units after the aligned region (free end gap) */
  tail: T[];
}

const SCORE = { match: 2, mismatch: -1, open: -3, extend: -0.5 };
const NEG = -1e9;

/**
 * Semi-global alignment with affine gaps (Gotoh). The secondary segment `b` is aligned end to end
 * against a *substring* of the primary window `a`: gaps at the primary edges are free, gaps inside
 * cost open + extend. Among alignments with equal matches this prefers one contiguous region, so a
 * phrase repeated from the previous sentence (inside the time window) does not create a fake gap.
 */
export function alignSemiGlobal<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): Alignment<T> {
  if (a.length > MAX_DIFF || b.length > MAX_DIFF) throw new RangeError("alignment window too large");
  const n = a.length;
  const m = b.length;
  if (m === 0) return { ops: [], head: [...a], tail: [] };
  if (n === 0) return { ops: [{ op: "replace", a: [], b: [...b] }], head: [], tail: [] };
  const w = m + 1;
  const size = (n + 1) * w;
  const M = new Float32Array(size).fill(NEG);
  const X = new Float32Array(size).fill(NEG); // a-unit vs gap (primary-only)
  const Y = new Float32Array(size).fill(NEG); // gap vs b-unit (secondary-only)
  const tM = new Uint8Array(size); // 0 M, 1 X, 2 Y, 3 start
  const tX = new Uint8Array(size); // 0 M, 1 X, 2 Y
  const tY = new Uint8Array(size); // 0 M, 1 Y, 2 X, 3 start
  const best = (i: number, j: number): [number, number] => {
    if (j === 0) return [0, 3];
    const k = i * w + j;
    const mv = M[k]!, xv = X[k]!, yv = Y[k]!;
    if (mv >= xv && mv >= yv) return [mv, 0];
    return xv >= yv ? [xv, 1] : [yv, 2];
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const k = i * w + j;
      if (i > 0) {
        const [pv, ps] = best(i - 1, j - 1);
        M[k] = pv + (eq(a[i - 1]!, b[j - 1]!) ? SCORE.match : SCORE.mismatch);
        tM[k] = ps;
        const u = (i - 1) * w + j;
        const xm = M[u]! + SCORE.open, xx = X[u]! + SCORE.extend, xy = Y[u]! + SCORE.open;
        if (xm >= xx && xm >= xy) { X[k] = xm; tX[k] = 0; } else if (xx >= xy) { X[k] = xx; tX[k] = 1; } else { X[k] = xy; tX[k] = 2; }
      }
      const l = k - 1;
      if (j === 1) {
        Y[k] = SCORE.open;
        tY[k] = 3;
      } else {
        const ym = M[l]! + SCORE.open, yy = Y[l]! + SCORE.extend, yx = X[l]! + SCORE.open;
        if (ym >= yy && ym >= yx) { Y[k] = ym; tY[k] = 0; } else if (yy >= yx) { Y[k] = yy; tY[k] = 1; } else { Y[k] = yx; tY[k] = 2; }
      }
    }
  }
  // free trailing primary gap: best end row in the last column
  let endI = 0;
  let endScore = NEG;
  let endState = 0;
  for (let i = 0; i <= n; i++) {
    const [v, st] = best(i, m);
    if (v > endScore) { endScore = v; endI = i; endState = st; }
  }
  const cols: [T | null, T | null][] = [];
  let i = endI;
  let j = m;
  let state = endState;
  while (j > 0) {
    const k = i * w + j;
    if (state === 0) {
      cols.push([a[i - 1]!, b[j - 1]!]);
      state = tM[k]!;
      i--; j--;
    } else if (state === 1) {
      cols.push([a[i - 1]!, null]);
      state = [0, 1, 2][tX[k]!]!;
      i--;
    } else if (state === 2) {
      cols.push([null, b[j - 1]!]);
      const t = tY[k]!;
      state = t === 0 ? 0 : t === 1 ? 2 : t === 2 ? 1 : 3;
      j--;
    } else break; // start
  }
  cols.reverse();
  const ops: Op<T>[] = [];
  for (const [x, y] of cols) {
    const kind = x !== null && y !== null && eq(x, y) ? "equal" : "replace";
    const last = ops[ops.length - 1];
    if (last && last.op === kind) {
      if (x !== null) last.a.push(x);
      if (y !== null) last.b.push(y);
    } else ops.push({ op: kind, a: x !== null ? [x] : [], b: y !== null ? [y] : [] } as Op<T>);
  }
  return { ops, head: a.slice(0, i), tail: a.slice(endI) };
}

const NUMERIC_UNIT = /^(?:\d+(?:[.,]\d+)*|[零〇一二兩两三四五六七八九十百千萬万億亿])$/;

/** Grow replace hunks that touch a number so the whole number is shown ("十五" vs "五", not "十" vs ""). */
export function expandNumericHunks<T extends { norm: string }>(ops: Op<T>[]): Op<T>[] {
  const out = ops.map((o) => ({ ...o, a: [...o.a], b: [...o.b] })) as Op<T>[];
  const isNum = (u: T | undefined) => !!u && NUMERIC_UNIT.test(u.norm);
  for (let k = 0; k < out.length; k++) {
    const o = out[k]!;
    if (o.op !== "replace") continue;
    if (![...o.a, ...o.b].some(isNum) && !isNum(out[k - 1]?.a.at(-1)) && !isNum(out[k + 1]?.a[0])) continue;
    const prev = out[k - 1];
    while (prev && prev.op === "equal" && isNum(prev.a.at(-1))) {
      o.a.unshift(prev.a.pop()!);
      o.b.unshift(prev.b.pop()!);
    }
    const next = out[k + 1];
    while (next && next.op === "equal" && isNum(next.a[0])) {
      o.a.push(next.a.shift()!);
      o.b.push(next.b.shift()!);
    }
  }
  return out.filter((o) => o.a.length > 0 || o.b.length > 0);
}
