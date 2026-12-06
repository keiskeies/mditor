/**
 * M9 slice 2 — FR-ed-10 粘贴图片自动落盘: the pure model.
 *
 * These tests enumerate the *rules* the adapter relies on: which formats are
 * nameable, where the file lands, how the name avoids collisions, and what the
 * inserted markdown looks like. The DOM/clipboard half is covered separately
 * (`m9-imagepaste-app`) because it needs a real EditorView.
 */
import { describe, expect, it } from "vitest";
import {
  IMAGE_MIME_EXT,
  bytesToBase64,
  dataUrlBytes,
  dedupeName,
  dirOf,
  imageMarkdown,
  imageMimeOf,
  joinPath,
  planImagePaste,
  timestampStem,
} from "../src/editor/imagePasteModel.js";

const never = (): boolean => false;

describe("FR-ed-10 model: the plan for a paste", () => {
  it("writes beside the document, into the configured folder", () => {
    const r = planImagePaste(
      { mime: "image/png", docPath: "/ws/notes/a.md", pasteDir: "images" },
      new Date(2026, 9, 26, 19, 30, 5),
      never,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // the doc lives in /ws/notes, so the image goes in /ws/notes/images
    expect(r.dir).toBe("/ws/notes/images");
    expect(r.stem).toBe("2026-10-26-19-30-05");
    expect(r.ext).toBe("png");
    // the *link* is relative to the document — never absolute, or moving the
    // folder would break every pasted image and leak the user's layout
    expect(r.linkPath).toBe("images/2026-10-26-19-30-05.png");
  });

  it("uses local time, not UTC, for the timestamp", () => {
    // a screenshot pasted at 23:30 local must be named today, not tomorrow
    const d = new Date(2026, 9, 26, 23, 30, 5);
    expect(timestampStem(d)).toBe("2026-10-26-23-30-05");
    // and every component is zero-padded to two digits
    expect(timestampStem(new Date(2026, 0, 1, 0, 0, 0))).toBe("2026-01-01-00-00-00");
  });

  it("an absolute pasteDir is used as-is and linked absolutely", () => {
    const r = planImagePaste(
      { mime: "image/png", docPath: "/ws/a.md", pasteDir: "D:/assets" },
      new Date(2026, 9, 26, 1, 2, 3),
      never,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dir).toBe("D:/assets");
    // an absolute directory cannot be expressed relatively
    expect(r.linkPath).toBe("D:/assets/2026-10-26-01-02-03.png");
  });

  it("nests a multi-level relative pasteDir", () => {
    const r = planImagePaste(
      { mime: "image/png", docPath: "/ws/docs/deep/a.md", pasteDir: "assets/img" },
      new Date(2026, 9, 26, 1, 2, 3),
      never,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dir).toBe("/ws/docs/deep/assets/img");
    expect(r.linkPath).toBe("assets/img/2026-10-26-01-02-03.png");
  });

  it("an empty pasteDir falls back to images/", () => {
    const r = planImagePaste({ mime: "image/png", docPath: "/ws/a.md", pasteDir: "" }, new Date(2026, 9, 26, 1, 2, 3), never);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.dir).toBe("/ws/images");
    expect(r.linkPath).toBe("images/2026-10-26-01-02-03.png");
  });

  it("an untitled document is refused instead of inventing a folder", () => {
    const r = planImagePaste({ mime: "image/png", docPath: null, pasteDir: "images" }, new Date(), never);
    expect(r).toEqual({ ok: false, reason: "untitled" });
  });

  it("no image on the clipboard is not an image paste", () => {
    expect(planImagePaste({ mime: null, docPath: "/ws/a.md", pasteDir: "images" }, new Date(), never)).toEqual({
      ok: false,
      reason: "no-image",
    });
  });

  it("refuses a MIME type it cannot name honestly", () => {
    for (const mime of ["image/tiff", "application/pdf", "text/plain", "image/x-icon"]) {
      expect(planImagePaste({ mime, docPath: "/ws/a.md", pasteDir: "images" }, new Date(), never), mime).toEqual({
        ok: false,
        reason: "unsupported-type",
      });
    }
  });

  it("accepts every format it does name", () => {
    for (const mime of Object.keys(IMAGE_MIME_EXT)) {
      const r = planImagePaste({ mime, docPath: "/ws/a.md", pasteDir: "images" }, new Date(2026, 9, 26, 1, 2, 3), never);
      expect(r.ok, mime).toBe(true);
    }
    // the extension really follows the MIME, not a hard-coded "png"
    const jpg = planImagePaste({ mime: "image/jpeg", docPath: "/ws/a.md", pasteDir: "images" }, new Date(2026, 9, 26, 1, 2, 3), never);
    expect(jpg.ok && jpg.ext).toBe("jpg");
    const svg = planImagePaste({ mime: "image/svg+xml", docPath: "/ws/a.md", pasteDir: "images" }, new Date(2026, 9, 26, 1, 2, 3), never);
    expect(svg.ok && svg.ext).toBe("svg");
  });
});

describe("FR-ed-10 model: name collisions", () => {
  it("the first free name wins", () => {
    expect(dedupeName("2026-10-26-01-02-03", "png", never, "/ws/images").name).toBe("2026-10-26-01-02-03.png");
  });

  it("a second paste in the same second gets -2, then -3", () => {
    const taken = new Set(["/ws/images/2026-10-26-01-02-03.png", "/ws/images/2026-10-26-01-02-03-2.png"]);
    const got = dedupeName("2026-10-26-01-02-03", "png", (p) => taken.has(p), "/ws/images");
    // overwriting an earlier paste is data loss, so the walk continues past 2
    expect(got.name).toBe("2026-10-26-01-02-03-3.png");
    expect(got.stem).toBe("2026-10-26-01-02-03-3");
  });

  it("is bounded — a pathological directory cannot spin forever", () => {
    let asked = 0;
    const got = dedupeName("2026-10-26-01-02-03", "png", () => {
      asked++;
      return true; // everything exists
    }, "/ws/images");
    expect(asked).toBeLessThanOrEqual(100);
    expect(got.name.endsWith(".png")).toBe(true);
    // and it still produces a *new* name rather than reusing the taken one
    expect(got.name).not.toBe("2026-10-26-01-02-03.png");
  });
});

describe("FR-ed-10 model: paths and payloads", () => {
  it("dirOf splits forward and back slashes the same way", () => {
    expect(dirOf("/ws/notes/a.md")).toBe("/ws/notes");
    expect(dirOf("C:\\ws\\notes\\a.md")).toBe("C:/ws/notes");
    expect(dirOf("/a.md")).toBe("");
    expect(dirOf("a.md")).toBe("");
  });

  it("joinPath honours an absolute child and normalises slashes", () => {
    expect(joinPath("/ws", "images")).toBe("/ws/images");
    expect(joinPath("/ws/", "images/")).toBe("/ws/images");
    expect(joinPath("/ws", "./images")).toBe("/ws/images");
    expect(joinPath("/ws", "/abs")).toBe("/abs");
    expect(joinPath("/ws", "D:/abs")).toBe("D:/abs");
    // a trailing slash on the base must not double up
    expect(joinPath("/ws", "")).toBe("/ws");
  });

  it("the inserted markdown is an image link with the stem as alt text", () => {
    expect(imageMarkdown("images/x.png", "x")).toBe("![x](images/x.png)");
    // spaces are percent-encoded so the link survives markdown parsing
    expect(imageMarkdown("images/a b.png", "a b")).toBe("![a b](images/a%20b.png)");
  });

  it("imageMimeOf picks the first image type and ignores the rest", () => {
    expect(imageMimeOf(["text/plain", "image/png"])).toBe("image/png");
    expect(imageMimeOf(["IMAGE/PNG"])).toBe("image/png");
    expect(imageMimeOf(["text/plain", "text/html"])).toBeNull();
    expect(imageMimeOf([])).toBeNull();
  });

  it("a data URL decodes to the same bytes a File would give", () => {
    // "PNG" + a zero byte: the zero is what a text path would mangle
    const b64 = bytesToBase64(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]));
    const r = dataUrlBytes(`data:image/png;base64,${b64}`);
    expect(r).not.toBeNull();
    expect(r!.mime).toBe("image/png");
    expect(Array.from(r!.bytes)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x00]);
  });

  it("a non-data-URL or corrupt payload is null, never half-decoded", () => {
    expect(dataUrlBytes("not a data url")).toBeNull();
    expect(dataUrlBytes("data:image/png;base64,!!!!")).toBeNull();
    expect(dataUrlBytes("data:image/png,rawbytes")).toBeNull();
  });

  it("bytesToBase64 survives a payload larger than the argument limit", () => {
    // String.fromCharCode(...bytes) throws above ~65k args — chunking is what makes
    // a real screenshot (megabytes) pasteable at all
    const big = new Uint8Array(200_000);
    for (let i = 0; i < big.length; i++) big[i] = i % 251;
    const b64 = bytesToBase64(big);
    const back = dataUrlBytes(`data:image/png;base64,${b64}`);
    expect(back).not.toBeNull();
    expect(back!.bytes.length).toBe(big.length);
    // spot-check the tail, where a chunking off-by-one would show
    expect(Array.from(back!.bytes.subarray(-8))).toEqual(Array.from(big.subarray(-8)));
  });
});
