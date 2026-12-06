/**
 * F-16 —— 状态栏的保存状态（《01》§0.2「已保存状态」/ §5.4 StatusBar 的 saved/dirty/conflict
 * 三态 / F-03 一级常驻 / 《02》 画板 2 左端「已保存 14:32」）。
 *
 * 三态必须**在一处判定**：`dirty` 来自 CodeMirror 的事务、`conflict` 来自磁盘 mtime 巡检、
 * `path` 来自标签元数据，三个来源在状态栏里合成一句话。如果状态栏自己再算一遍「算不算已保存」
 * 就会出现第二种答案（同一文档，标签页显示脏点而状态栏说已保存），所以这里只读 store 已有的
 * 字段，不新增状态。
 *
 * 优先级 conflict > dirty > saved：磁盘被外部改过是「你现在写的地方已经不新鲜了」，比
 * 「有未保存修改」更紧急，banner 也在按这个顺序压在上面（§5.4）。
 */
import type { TabMeta } from "./stores";

export type SaveState = "conflict" | "dirty" | "saved";

/**
 * `conflicted` 是 `useConflict.forTab(tab.id)` 是否命中。保存状态与冲突是两件独立的事，
 * 但状态栏只有一格：冲突时显示冲突，因为那时「已保存」会误导 —— 磁盘上已经是别人的内容。
 */
export function saveStateOf(tab: TabMeta | null, conflicted: boolean): SaveState {
  if (conflicted) return "conflict";
  if (!tab) return "saved"; // 无文档：这一格整体不渲染，取值只为类型完整
  // 「未保存到任何地方」也算未保存：全新的 untitled 缓冲区 dirty=false，但它确实不在磁盘上
  if (tab.dirty || !tab.path) return "dirty";
  return "saved";
}

/** 三态 → i18n 键。与 `primaryCount` 同形：模型只给键，翻译发生在渲染处。 */
export function saveStateKey(state: SaveState): "status.saved" | "status.dirty" | "status.conflict" {
  return state === "saved" ? "status.saved" : state === "dirty" ? "status.dirty" : "status.conflict";
}

/**
 * `14:32` —— 《02》 画板 2 的写法。取磁盘那份内容的 mtime（`TabMeta.savedMtimeMs`）：
 * 它既是「磁盘这份是什么时候写下去的」，也正是「已保存」的时间含义，不需要再记一个时钟。
 *
 * 不用 `toLocaleTimeString()`：分组/上午下午是运行环境 locale 的函数，这一格的文本会被逐
 * 字符断言；而且中文界面里出现 `2:32 PM` 是第三种口径。永远 24 小时、补零。
 */
export function formatClock(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}
