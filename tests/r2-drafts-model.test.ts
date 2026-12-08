/**
 * 《03》 R-01 — the *pure* draft model (`src/fs/draftModel.ts`).
 *
 * No bridge, no DOM, no stores: the model exists precisely so the hard parts —
 * the persist predicate, the two caps, the tolerant reader, byte fidelity —
 * are decidable here, without an app to boot. The adapter/mount behavior lives
 * in `r2-drafts-app.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import type { TabMeta } from "../src/app/stores.js";
import {
  DRAFT_ENVELOPE_VERSION,
  DRAFT_MAX_DOC_BYTES,
  DRAFT_MAX_DOCS,
  decodeDrafts,
  draftByteSize,
  draftPlan,
  draftsOf,
  encodeDrafts,
  mergeOnRestore,
} from "../src/fs/draftModel.js";

/** minimal TabMeta: untitled + dirty, the persist shape; overrides for the rest */
function tab(id: string, over: Partial<TabMeta> = {}): TabMeta {
  return { id, path: null, name: id, dirty: true, eol: "lf", bom: false, ...over };
}

/** a getText seam backed by a plain map; unknown ids read as `null` (no session) */
function textOf(map: Record<string, string>) {
  return (id: string): string | null => map[id] ?? null;
}

describe("draftsOf: the persist predicate (《03》§5.1 实现步骤 1, verbatim)", () => {
  it("keeps dirty untitled tabs, drops clean ones", () => {
    const tabs = [tab("t1"), tab("t2", { dirty: false })];
    const docs = draftsOf(tabs, textOf({ t1: "kept", t2: "dropped" }));
    expect(docs.map((d) => d.id)).toEqual(["t1"]);
    expect(docs[0]?.text).toBe("kept");
  });

  it("keeps a dirty *empty* untitled tab (deleted-back-to-empty is still deliberate work)", () => {
    // the predicate is `path === null && dirty && text !== null` — nothing in it
    // exempts "", and the acceptance row 「新建→空→重启：不出现空标签」 only rules
    // out the *clean* empty tab, which the `dirty` term already drops.
    const docs = draftsOf([tab("t1")], textOf({ t1: "" }));
    expect(docs).toEqual([{ id: "t1", name: "t1", text: "" }]);
  });

  it("drops pathed tabs (disk + autosave own them) and tabs with no editor session", () => {
    const tabs = [tab("t1", { path: "/Root/a.md" }), tab("t2")];
    const docs = draftsOf(tabs, textOf({ t1: "irrelevant" })); // t2 has no text ⇒ null
    expect(docs).toEqual([]);
  });

  it("attaches the selection when the seam has one, and omits it otherwise", () => {
    const tabs = [tab("t1"), tab("t2")];
    const sels: Record<string, [number, number] | null> = { t1: [0, 3], t2: null };
    const docs = draftsOf(tabs, textOf({ t1: "abc", t2: "abc" }), (id) => sels[id] ?? null);
    expect(docs[0]?.sel).toEqual([0, 3]);
    expect("sel" in (docs[1] ?? {})).toBe(false);
  });
});

describe("caps (《03》§5.1 存储设计 上限 row)", () => {
  /** N dirty untitled tabs t1..tN with short text */
  function many(n: number): { tabs: TabMeta[]; getText: ReturnType<typeof textOf> } {
    const tabs: TabMeta[] = [];
    const map: Record<string, string> = {};
    for (let i = 1; i <= n; i++) {
      tabs.push(tab(`t${i}`));
      map[`t${i}`] = `body ${i}`;
    }
    return { tabs, getText: textOf(map) };
  }

  it("exactly DRAFT_MAX_DOCS drafts persist untouched — the cap is >, not >=", () => {
    const { tabs, getText } = many(DRAFT_MAX_DOCS);
    const plan = draftPlan(tabs, getText);
    expect(plan.docs).toHaveLength(DRAFT_MAX_DOCS);
    expect(plan.droppedOverCap).toBe(0);
  });

  it("one over the cap drops the *oldest* (head), keeping the newest tail", () => {
    const { tabs, getText } = many(DRAFT_MAX_DOCS + 1);
    const plan = draftPlan(tabs, getText);
    expect(plan.droppedOverCap).toBe(1);
    expect(plan.docs).toHaveLength(DRAFT_MAX_DOCS);
    expect(plan.docs[0]?.id).toBe("t2"); // t1 (oldest) is the victim
    expect(plan.docs[plan.docs.length - 1]?.id).toBe(`t${DRAFT_MAX_DOCS + 1}`);
  });

  it("an over-size draft is dropped and counted; a right-at-cap one survives", () => {
    const atCap = "a".repeat(DRAFT_MAX_DOC_BYTES); // latin ⇒ 1 byte/char
    const over = "a".repeat(DRAFT_MAX_DOC_BYTES - 2) + "中"; // 中 is 3 UTF-8 bytes
    expect(draftByteSize(atCap)).toBe(DRAFT_MAX_DOC_BYTES);
    expect(draftByteSize(over)).toBe(DRAFT_MAX_DOC_BYTES + 1);
    const plan = draftPlan([tab("t1"), tab("t2")], textOf({ t1: atCap, t2: over }));
    expect(plan.droppedTooBig).toBe(1);
    expect(plan.docs.map((d) => d.id)).toEqual(["t1"]);
  });

  it("sizes in UTF-8 bytes, not UTF-16 units (the cap protects the disk/IPC payload)", () => {
    const cjk = "中".repeat(Math.floor(DRAFT_MAX_DOC_BYTES / 3) + 1); // 3 bytes each
    expect(cjk.length).toBeLessThan(DRAFT_MAX_DOC_BYTES); // under if misread as UTF-16
    expect(draftByteSize(cjk)).toBeGreaterThan(DRAFT_MAX_DOC_BYTES);
    expect(draftsOf([tab("t1")], textOf({ t1: cjk }))).toEqual([]);
  });
});

describe("envelope: encode → decode round-trip (《03》§5.1 存储设计)", () => {
  it("writes the v/at/docs shape and reads itself back byte-for-byte, CRLF included", () => {
    const docs = [
      { id: "t1", name: "untitled", text: "line one\r\nline two\r\n\r\ntail", sel: [2, 9] as [number, number] },
      { id: "t2", name: "untitled2", text: "只存中文与 emoji 😀" },
    ];
    const raw = encodeDrafts(docs, 1700000000000);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["v", "at", "docs"]);
    expect(parsed.v).toBe(DRAFT_ENVELOPE_VERSION);
    expect(parsed.at).toBe(1700000000000);
    const back = decodeDrafts(raw);
    expect(back.droppedTooBig).toBe(0);
    expect(back.docs).toEqual(docs); // CRLF preserved verbatim — the reader never normalizes
    expect(back.docs[0]?.text).toContain("\r\n");
  });

  it("malformed JSON, wrong roots and unknown versions all read as empty, never throw", () => {
    for (const raw of ["", "{oops", "null", "[]", '"str"', "{}", '{"v":1}', '{"v":2,"docs":[]}', '{"v":"1","docs":[]}', '{"v":1,"docs":"nope"}']) {
      expect(decodeDrafts(raw)).toEqual({ docs: [], droppedTooBig: 0 });
    }
    expect(decodeDrafts(undefined)).toEqual({ docs: [], droppedTooBig: 0 });
  });

  it("skips malformed rows but keeps the healthy siblings", () => {
    const raw = JSON.stringify({
      v: 1,
      at: 1,
      docs: [
        { id: "t1", name: "ok", text: "kept" },
        { name: "no id", text: "x" },
        { id: "", name: "empty id", text: "x" },
        { id: "t3", name: "no text" },
        null,
        "scalar",
      ],
    });
    expect(decodeDrafts(raw).docs).toEqual([{ id: "t1", name: "ok", text: "kept" }]);
  });

  it("a hand-edited file re-applies both reader caps (size counted, count tail-trimmed)", () => {
    const huge = "a".repeat(DRAFT_MAX_DOC_BYTES + 1);
    const docs = [
      { id: "t0", name: "huge", text: huge },
      ...Array.from({ length: DRAFT_MAX_DOCS + 2 }, (_, i) => ({ id: `t${i + 1}`, name: "x", text: "body" })),
    ];
    const r = decodeDrafts(JSON.stringify({ v: 1, at: 1, docs }));
    expect(r.droppedTooBig).toBe(1);
    expect(r.docs).toHaveLength(DRAFT_MAX_DOCS);
    expect(r.docs[0]?.id).toBe("t3"); // t1, t2 (oldest) trimmed away
    expect(r.docs[r.docs.length - 1]?.id).toBe(`t${DRAFT_MAX_DOCS + 2}`);
  });

  it("clamps a caret past a truncated doc into range and rejects nonsense selections", () => {
    const decode = (sel: unknown) =>
      decodeDrafts(JSON.stringify({ v: 1, at: 1, docs: [{ id: "t1", name: "n", text: "short", sel }] })).docs[0];
    expect(decode([1, 99])?.sel).toEqual([1, 5]); // clamped to doc length
    expect(decode([-1, 2])?.sel).toBeUndefined();
    expect(decode([1.5, 2])?.sel).toBeUndefined();
    expect(decode("caret")?.sel).toBeUndefined();
    expect(decode([0])?.sel).toBeUndefined();
    expect("sel" in (decode(null) ?? {})).toBe(false);
  });

  it("falls back to the untitled display name when the row lost its name", () => {
    const r = decodeDrafts(JSON.stringify({ v: 1, at: 1, docs: [{ id: "t1", name: "", text: "x" }] }));
    expect(r.docs[0]?.name).toBe("untitled");
  });
});

describe("mergeOnRestore: only untitled id collisions are real collisions", () => {
  it("drops a saved entry whose id already names an open untitled tab", () => {
    // same id + untitled ⇒ the restore path ran twice over the same buffer;
    // restoring again would duplicate the user's text.
    const saved = [
      { id: "t1", name: "a", text: "A" },
      { id: "t2", name: "b", text: "B" },
    ];
    expect(mergeOnRestore(saved, [tab("t1")]).map((d) => d.id)).toEqual(["t2"]);
  });

  it("keeps an entry whose id matches a *pathed* tab (ids recycle across runs; different buffer)", () => {
    const saved = [{ id: "t1", name: "a", text: "A" }];
    expect(mergeOnRestore(saved, [tab("t1", { path: "/Root/x.md", dirty: false })])).toEqual(saved);
  });

  it("preserves input order (oldest → newest) — the cap rule depends on it", () => {
    const saved = [
      { id: "t1", name: "a", text: "A" },
      { id: "t2", name: "b", text: "B" },
      { id: "t3", name: "c", text: "C" },
    ];
    expect(mergeOnRestore(saved, [tab("t2")]).map((d) => d.id)).toEqual(["t1", "t3"]);
  });
});
