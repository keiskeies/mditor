/**
 * FR-file-09 compare (M9 slice 4): a line diff between the local (dirty) buffer
 * and the on-disk version, so the conflict bar's "对比" button shows a real
 * side-by-side instead of a "coming soon" toast.
 *
 * The model is pure and testable on its own. The display layer (two side-by-side
 * panes, add/del highlighting) is thin rendering over `DiffRow[]`.
 */

export type DiffType = "same" | "add" | "del";

export interface DiffRow {
  type: DiffType;
  /** left pane text (the local / "keep mine" buffer) */
  left: string;
  /** right pane text (the on-disk version) */
  right: string;
}

/**
 * Compute a minimal-ish edit script between two line lists and align them into
 * rows. `add` = present on the right only (disk gained it), `del` = present on
 * the left only (local has it, disk dropped it), `same` = kept on both.
 *
 * Uses a classic LCS on line indices (O(n*m) — fine for document-sized inputs;
 * the conflict path only runs on open tabs, not on the file tree). The result
 * is the lexicographically-stable alignment: `add`/`del` rows are packed
 * together around each equal run, never interleaved with `same` rows.
 */
export function diffLines(local: string, disk: string): DiffRow[] {
  const a = splitLines(local);
  const b = splitLines(disk);
  const n = a.length;
  const m = b.length;

  // Prefix LCS: t[i][j] = LCS length of a[0..i) and b[0..j).
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      t[i]![j]! = a[i - 1]! === b[j - 1]! ? t[i - 1]![j - 1]! + 1 : Math.max(t[i - 1]![j]!, t[i]![j - 1]!);
    }
  }

  // Backtrack from (n, m) to (0, 0), emitting a reverse edit script.
  const ops: Array<{ kind: "eq" | "add" | "del"; a: number; b: number }> = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      ops.push({ kind: "eq", a: i - 1, b: j - 1 });
      i--;
      j--;
    } else if (t[i - 1]![j]! >= t[i]![j - 1]!) {
      // drop a[i-1]: it is not on the disk side
      ops.push({ kind: "del", a: i - 1, b: j });
      i--;
    } else {
      // drop b[j-1]: it is not on the local side
      ops.push({ kind: "add", a: i, b: j - 1 });
      j--;
    }
  }
  while (i > 0) {
    ops.push({ kind: "del", a: i - 1, b: j });
    i--;
  }
  while (j > 0) {
    ops.push({ kind: "add", a: i, b: j - 1 });
    j--;
  }
  ops.reverse();

  // Now compress the script into aligned rows. Consecutive adds/dels that
  // surround an equal run are packed into one row on each side.
  const rows: DiffRow[] = [];
  for (const op of ops) {
    if (op.kind === "eq") {
      rows.push({ type: "same", left: a[op.a] ?? "", right: b[op.b] ?? "" });
    } else if (op.kind === "del") {
      const last = rows[rows.length - 1];
      if (last && last.type === "del") {
        const txt = a[op.a] ?? "";
        last.left = last.left ? `${last.left}\n${txt}` : txt;
      } else {
        rows.push({ type: "del", left: a[op.a] ?? "", right: "" });
      }
    } else {
      const last = rows[rows.length - 1];
      if (last && last.type === "add") {
        const txt = b[op.b] ?? "";
        last.right = last.right ? `${last.right}\n${txt}` : txt;
      } else {
        rows.push({ type: "add", left: "", right: b[op.b] ?? "" });
      }
    }
  }
  return rows;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.split(/\r?\n/);
}

/**
 * Count of changed rows (adds + dels). A 0-count diff means the two texts
 * agree line-for-line, and the compare panel should say so instead of two
 * identical columns.
 */
export function diffChangeCount(rows: DiffRow[]): number {
  return rows.reduce((n, r) => n + (r.type === "same" ? 0 : 1), 0);
}
