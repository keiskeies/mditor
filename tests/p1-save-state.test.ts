/**
 * F-16 —— 保存状态三态（《01》§3.2 P1「已保存状态」/ §5.4 StatusBar「saved/dirty/conflict」/
 * §6.4 验收「状态栏显示保存状态」/ 《02》 画板 2 左端「已保存 14:32」）。
 *
 * 这一层只测判定与文本形状，界面部分在 `p1-save-state-dom.test.tsx`。三态的输入来自三个
 * 互不相干的来源（CodeMirror 事务 → dirty、磁盘巡检 → conflict、标签元数据 → path），所以
 * 这里穷举 2×2×2 的输入组合：一处判定错，状态栏就会与标签页的脏点互相打脸。
 */
import { describe, it, expect } from "vitest";
import { formatClock, saveStateKey, saveStateOf, type SaveState } from "../src/app/saveState";
import type { TabMeta } from "../src/app/stores";
import { dictKeys, t } from "../src/i18n";

function tab(over: Partial<TabMeta> = {}): TabMeta {
  return {
    id: "t1",
    path: "/Root/a.md",
    name: "a.md",
    dirty: false,
    eol: "lf",
    bom: false,
    savedMtimeMs: new Date(2026, 11, 6, 14, 32).getTime(),
    ...over,
  };
}

describe("F-16 saveStateOf: three states, one answer", () => {
  it("a clean file tab on disk is 已保存", () => {
    expect(saveStateOf(tab(), false)).toBe("saved");
  });

  it("an edit makes it 未保存", () => {
    expect(saveStateOf(tab({ dirty: true }), false)).toBe("dirty");
  });

  /**
   * 全新的 untitled 缓冲区 dirty=false —— 但「已保存」对它是一句假话：它没写在任何地方。
   * 这一条是三态里最容易写错的：直接读 `dirty` 的实现会在这里显示「已保存 14:32」，而磁盘
   * 上根本没有这个文件。
   */
  it("an untitled buffer is 未保存 even when dirty is false", () => {
    expect(saveStateOf(tab({ path: null, savedMtimeMs: undefined }), false)).toBe("dirty");
  });

  it("a dirty untitled buffer is 未保存 too (no double-negative)", () => {
    expect(saveStateOf(tab({ path: null, dirty: true, savedMtimeMs: undefined }), false)).toBe("dirty");
  });

  it("冲突压过一切：磁盘已是别人的内容时，「已保存」会误导", () => {
    // 语义上 conflict 只在「本地已保存过、磁盘又被外部改了」时出现，但优先级写死成
    // conflict > dirty，调用方就不需要自己排一次序。
    expect(saveStateOf(tab(), true)).toBe("conflict");
    expect(saveStateOf(tab({ dirty: true }), true)).toBe("conflict");
    expect(saveStateOf(tab({ path: null, dirty: true }), true)).toBe("conflict");
  });

  it("穷举三个输入维度，组合唯一决定状态", () => {
    const cases: [Partial<TabMeta> | null, boolean, SaveState][] = [];
    for (const p of ["/Root/a.md", null]) {
      for (const d of [false, true]) {
        for (const c of [false, true]) {
          const expected: SaveState = c ? "conflict" : d || !p ? "dirty" : "saved";
          cases.push([p === null ? { path: null, dirty: d } : { path: p, dirty: d }, c, expected]);
        }
      }
    }
    expect(cases).toHaveLength(8);
    for (const [over, conflicted, expected] of cases) {
      expect(saveStateOf(over ? tab(over) : null, conflicted), `${JSON.stringify(over)} +${conflicted}`).toBe(
        expected,
      );
    }
  });

  it("no document at all still yields a legal state (the cell simply is not rendered)", () => {
    expect(saveStateOf(null, false)).toBe("saved");
    expect(saveStateOf(null, true)).toBe("conflict");
  });

  it("每个状态都映射到一条三语字典里都存在的键", () => {
    const { zh, en } = dictKeys();
    const keys = ["saved", "dirty", "conflict"].map((s) => saveStateKey(s as SaveState));
    expect(keys).toEqual(["status.saved", "status.dirty", "status.conflict"]);
    for (const k of keys) {
      expect(zh).toContain(k);
      expect(en).toContain(k);
      expect(t(k)).not.toBe(k); // 键名漏进界面 = 用户看见 status.saved
    }
  });
});

describe("F-16 formatClock: 14:32，不是 2:32 PM", () => {
  it("两位补零的 24 小时制", () => {
    expect(formatClock(new Date(2026, 11, 6, 14, 32).getTime())).toBe("14:32");
    expect(formatClock(new Date(2026, 11, 6, 9, 5).getTime())).toBe("09:05");
    expect(formatClock(new Date(2026, 11, 6, 0, 0).getTime())).toBe("00:00");
    expect(formatClock(new Date(2026, 11, 6, 23, 59).getTime())).toBe("23:59");
  });

  /**
   * 「已保存 14:32」的时间来自磁盘 mtime；没有基线时宁可只说「已保存」，也不要
   * `已保存 Invalid Date` / `已保存 NaN:NaN` —— 会话恢复与旧设置文件都可能给出无 mtime 的标签。
   */
  it("没有基线就没有时间，也不会有 NaN", () => {
    expect(formatClock(undefined)).toBe("");
    expect(formatClock(NaN)).toBe("");
    expect(formatClock(Infinity)).toBe("");
  });

  it("用本地时区（用户看自己的钟，不是 UTC）", () => {
    // 同一个 Date 在 UTC 与本地可能差好几个小时；断言它等于本地读出来的时分，
    // 这样 CI 换时区也不会误判成 bug。
    const ms = Date.now();
    const d = new Date(ms);
    expect(formatClock(ms)).toBe(
      `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
    );
  });
});
