/**
 * 《03》 R-14 / 裁决 53: the statusbar's encoding readout.
 *
 * FR-file-15 promises 「LF/CRLF 检测并保存时保持原样式」 and `TabMeta` has carried `eol`
 * and `bom` since they were first detected (`bridge/index.ts:19`, `fs/docs.ts:210`) — but
 * nothing ever printed them, so a CRLF file and an LF file looked identical in a shipping
 * app while the promise was that the difference was being honoured. A detection nobody can
 * see cannot be trusted, which is why this cell exists: it is the readout that makes
 * FR-file-15 checkable by the user.
 *
 * The cell shows the line ending only, and the file type moved out of that slot
 * (裁决 53): 「Markdown」 describes an app-level mapping (`fileExtensions` decides it, see
 * `isMarkdownDoc`) and is already printed by the tab strip and the title bar, whereas the
 * line ending has no other permanent home. Same reasoning the 文件大小 cell got in 《01》
 * §5.8 — a permanent slot is earned by being the only place a reading appears.
 *
 * `UTF-8` stays in the tooltip rather than the cell: the app reads and writes one encoding
 * only (FR-file-15 「统一 UTF-8 读写」), so putting it in the cell would spend a
 * always-constant on the thing that varies. The tooltip states it because that is exactly
 * where a user checks 「which encoding」 without needing it to vary.
 *
 * `LF` / `CRLF` / `BOM` are deliberately not i18n keys, the same call `formatFileSize`
 * makes for `B/KB/MB`: they are the names of the byte sequences, identical in every
 * language 《01》§5.8 allows, and translating `CRLF` would hide the very bytes it names.
 */

/** The two endings FR-file-15 detects; the keys are that union, so a new one cannot be forgotten. */
const EOL_LABEL: Record<"lf" | "crlf", string> = { lf: "LF", crlf: "CRLF" };

/** `BOM` is appended rather than replacing: a BOM is a prefix, not a third line ending. */
const BOM_SUFFIX = " · BOM";

/** The encoding FR-file-15 fixes for every document, named in the tooltip. */
export const ENCODING_NAME = "UTF-8";

export interface EncodingFacts {
  eol: "lf" | "crlf";
  bom: boolean;
}

/** Cell text: `LF`, `CRLF`, `LF · BOM` or `CRLF · BOM`. */
export function encodingLabel(facts: EncodingFacts): string {
  return EOL_LABEL[facts.eol] + (facts.bom ? BOM_SUFFIX : "");
}

/** Tooltip: 「UTF-8 · LF」, 「UTF-8 · CRLF · BOM」. */
export function encodingTooltip(facts: EncodingFacts): string {
  return `${ENCODING_NAME} · ${encodingLabel(facts)}`;
}
