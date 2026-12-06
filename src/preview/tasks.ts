/**
 * Task-list write-back (FR-pv-01 "勾选回写文档", §6.3).
 *
 * The preview checkbox is a *view* of the source. Clicking it must edit the
 * source doc through the editor's undo stack, so we need the exact source line
 * of the clicked item. Blocks carry their line range, and the nth task item in
 * the rendered block corresponds to the nth task marker line in that block's
 * source — a cheap, dependency-free mapping.
 */

const TASK_RE = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/;

export function isTaskLine(line: string): boolean {
  return TASK_RE.test(line);
}

/**
 * Find the source line (1-based) of the `taskIndex`-th task item in the block
 * that starts at `blockStartLine`. Returns null when the index is out of range
 * (stale DOM after a concurrent edit) — callers then ignore the click.
 */
export function taskSourceLine(lines: string[], blockStartLine: number, blockEndLine: number, taskIndex: number): number | null {
  let seen = 0;
  for (let ln = blockStartLine; ln <= blockEndLine; ln++) {
    const text = lines[ln - 1];
    if (text === undefined) break;
    if (!isTaskLine(text)) continue;
    if (seen === taskIndex) return ln;
    seen++;
  }
  return null;
}

/** toggle `[ ]` <-> `[x]` on one source line; null when it is not a task line */
export function toggleTaskText(line: string): string | null {
  const m = TASK_RE.exec(line);
  if (!m) return null;
  const done = m[2] !== " ";
  return line.slice(0, m[1]!.length) + (done ? "[ ]" : "[x]") + line.slice(m[1]!.length + 3);
}

/** offset of the checkbox marker inside a source line, for precise dispatch */
export function taskMarkerRange(line: string): { from: number; to: number } | null {
  const m = TASK_RE.exec(line);
  if (!m) return null;
  const from = m[1]!.length;
  return { from, to: from + 3 };
}
