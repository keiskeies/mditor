/**
 * fzf-style fuzzy scoring (design doc §7.4.5).
 * Continuous-hit bonus, word-boundary bonus, first-char bonus.
 * Returns score + matched character indices (for highlighting), or null when no match.
 */
export interface FuzzyMatch {
  score: number;
  indices: number[];
}

const NEG = -1e18;

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  if (!query) return { score: 0, indices: [] };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const n = q.length;
  const m = t.length;
  if (m === 0) return null;

  // quick subsequence feasibility check
  let pos = -1;
  for (const ch of q) {
    pos = t.indexOf(ch, pos + 1);
    if (pos < 0) return null;
  }

  const bonusAt = (j: number): number => {
    let b = 1;
    if (j === 0) b += 3;
    else if (/[\s_\-/.\\]/.test(t.charAt(j - 1))) b += 4;
    return b;
  };

  // dp[i*(m+1) + j]: best score matching q[0..i] with q[i] aligned to t[j-1];
  // j ranges 0..m (column 0 is an "empty text" sentinel).
  const W = m + 1;
  const dp = new Float64Array(n * W).fill(NEG);
  const from = new Int32Array(n * W).fill(-1);
  const at = (r: number, j: number): number => dp[r * W + j] as number;
  const put = (r: number, j: number, v: number) => {
    dp[r * W + j] = v;
  };
  const link = (r: number, j: number, v: number) => {
    from[r * W + j] = v;
  };
  const linkAt = (r: number, j: number): number => from[r * W + j] as number;

  for (let j = 1; j <= m; j++) {
    if (t.charAt(j - 1) === q.charAt(0)) {
      put(0, j, bonusAt(j - 1));
      link(0, j, -2); // chain start marker
    }
  }
  if (n === 1) {
    let bestJ = -1;
    let best = NEG;
    for (let j = 1; j <= m; j++) {
      const v = at(0, j);
      if (v > best) {
        best = v;
        bestJ = j;
      }
    }
    if (bestJ < 0) return null;
    return { score: best, indices: [bestJ - 1] };
  }

  for (let i = 1; i < n; i++) {
    let bestPrev = NEG;
    let bestPrevJ = -1;
    for (let j = i + 1; j <= m; j++) {
      const candPrev = at(i - 1, j - 1);
      if (candPrev > bestPrev) {
        bestPrev = candPrev;
        bestPrevJ = j - 1;
      }
      if (bestPrev <= NEG) continue;
      if (t.charAt(j - 1) === q.charAt(i)) {
        const prevAtJ1 = at(i - 1, j - 1);
        const contig = prevAtJ1 > NEG ? 2 : 0; // consecutive-hit bonus
        put(i, j, bestPrev + bonusAt(j - 1) + contig);
        link(i, j, bestPrevJ);
      }
    }
  }

  let best = NEG;
  let bestJ = -1;
  for (let j = 1; j <= m; j++) {
    const v = at(n - 1, j);
    if (v > best) {
      best = v;
      bestJ = j;
    }
  }
  if (bestJ < 0 || best <= NEG) return null;

  const indices: number[] = [];
  let i = n - 1;
  let j = bestJ;
  while (i >= 0 && j >= 0) {
    indices.unshift(j - 1);
    const b = linkAt(i, j);
    if (b < 0) break;
    j = b;
    i--;
  }
  return { score: best, indices };
}

export function fuzzyFilter<T>(
  query: string,
  items: T[],
  key: (it: T) => string,
  limit = 50,
): Array<{ item: T; match: FuzzyMatch }> {
  const out: Array<{ item: T; match: FuzzyMatch }> = [];
  for (const item of items) {
    const m = fuzzyMatch(query, key(item));
    if (m) out.push({ item, match: m });
  }
  out.sort((a, b) => b.match.score - a.match.score);
  return out.slice(0, limit);
}
