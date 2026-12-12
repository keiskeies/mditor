/**
 * 裁决 60（「这个右侧缩略图太缩略了吧」）—— minimap 纹理的**真实像素取证门禁**。
 *
 * 为什么纯层单测不够：`tests/m7-minimap.test.ts` 能证明掩码与列几何自洽，但**墨是绘制属性**——
 * 三代被否决的晶格都能通过旧的门禁：
 *
 *  - 第一代（「太缩略了」）：格距 1.8367 CSS-px 而笔宽 2px，第二笔在第一笔结束前就起笔，
 *    于是一段中文必然连成实心条；
 *  - 第二代（「怎么成这样了」）：格距 2 CSS-px 而笔宽 1px，任意两列之间必有底色，连词内也不例外，
 *    于是整列读成梳齿；
 *  - 第三代（「越来越高了」与「间隔比例完全不对」）：x 轴已经是出货晶格，只有 y 错——墨填满整条
 *    覆盖带，或在 22 CSS-px 行距里画死 3 CSS 像素。前两代立的所有判据都是横向的，对这两张图
 *    全绿（本门禁的 `vSlab`/`vThin` 负控实测即为此证据）。
 *
 * 旧门禁断言「每笔都是发丝（`worstRun ≤ dpr+1`）」与「存在底色缝隙（`narrowestGap ≥ x`）」——
 * 而**梳齿恰恰只有发丝和缝隙**，两条全中。判据本身错了：**缺陷也满足的条件不能当门禁**。
 * 于是本门禁改断言"墨随文字变化"，并把两代被否决的晶格各自复刻成负控同页并置：
 *
 *   1. **第一代负控**必须读成零间隙实心（`gapCount === 0` 且最粗墨段横跨大半列）。若它读成疏朗，
 *      量具看不见融合，任何"出货图有缝"的读数都无意义。
 *   2. **第二代负控**必须读成**固定周期**：同一段中文无论多长都只有 1 种墨段宽度，同时缝隙 plenty
 *      （`gapCount ≥ 1`）。这正是"缺陷满足旧判据"的实证——它缝隙大把，仍然是错的图。出货列读同
 *      一段文字必须有多种宽度，否则量具分不清词与梳齿。
 *   3. **正判据分列问**：词的主张只能在纯拉丁列上问准（每个多段行都含真空格，墨段宽度就是词长）；
 *      "宽字符点亮两格"只能在纯中文列上问（中文无词间空格，密块才是正确形状）。混排画布上这两问
 *      都问不出答案——Latin 字母缝与两个汉字融合的缝隙像素级同宽，而一条无空格的中文行会让"必留
 *      底缝"永远失败。
 *   4. **缩放只做两件事**：backing store 变宽（真分辨率），图形几何与纹理不变（段落填满列的比例
 *      漂移 ≤ 6%，中位墨段宽度换算成 CSS 像素漂移 ≤ 0.5）；同时最窄墨段必须随之变宽，否则 2×
 *      只是把 1 设备像素的墨放大成模糊。
 *   5. **读数来自新 backing store**：每次覆盖缩放后先用哨兵色涂满画布，哨兵消失才计时，排除
 *      "组件在旧画布上没重绘"这一恰好值得抓的失败。
 *
 * 阈值凡是能取**与同文负控之比**的一律取比值：一行 12 个汉字只推进 82 列里的 24 列，绝对阈值
 * （如"覆盖率 ≥ 0.7"）会要求文字里本不存在的墨。负控与出货列读同一段文字，比值就只关乎晶格。
 *
 * 第三代（「越来越高了」→「间隔比例完全不对」）把同一套治理搬到 **y 轴**，因为前两代的判据全是
 * 横向的，对纵向**完全失明**——本门禁据此再加两条：
 *
 *   6. **纵向目标是量出来的，不是抄来的**。用户比的是两张图（缩略图 vs 编辑器），故判据比的是
 *      页面里那套真实字体自己画出的墨:行框（`window.__editorInkRatios` 用 canvas 的
 *      actualBoundingBox 实测），而不是模块里的常数。模块常数另外单独对照实测（`FROZEN FRACTION
 *      STALE`），否则探针可能一直证明"缩略图与一个没人再用的编辑器相符"。
 *   7. **两个第三代负控必须只被纵向判据单独否决**：一个填满覆盖带（读成 ratio 1、整列一条），
 *      一个绝对 3 CSS 像素（读成 3/22 的固定周期）。它们与出货图**只差 y**，横向判据全绿——这正
 *      是"梳齿故事"在 y 轴重演的实证：若它们还挂了别的判据，纵向读数就只是搭了横向缺陷的便车。
 *
 * 本组**不在** `test:unit`（见 package.json 的 --exclude）：没有浏览器的机器上绿着跳过
 * （探针 exit 2），有浏览器的机器上做了真量测。由 `npm run test:layout` 跑。
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { fileURLToPath, URL as NodeURL } from "node:url";

const PROBE = fileURLToPath(new NodeURL("../scripts/minimap-texture-probe.mjs", import.meta.url));

interface ProbeRun {
  code: number;
  out: string;
  err: string;
}

function run(args: string[], timeoutMs: number): ProbeRun {
  try {
    const stdout = execFileSync(process.execPath, [PROBE, ...args], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out: stdout, err: "" };
  } catch (e: unknown) {
    const r = (e ?? {}) as { status?: number; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof r.status === "number" ? r.status : 1,
      out: typeof r.stdout === "string" ? r.stdout : "",
      err: typeof r.stderr === "string" ? r.stderr : String(r.message ?? e),
    };
  }
}

const cap = run(["--check"], 30_000);
const haveApparatus = cap.code === 0;
const maybe = (name: string, fn: () => void) => (haveApparatus ? it : it.skip)(name, fn, 300_000);

/** 一个 canvas 在一次缩放下的墨段形状（只声明本文件用到的字段）。 */
interface InkReading {
  ok: boolean;
  checks: {
    vocabulary: boolean;
    words: boolean;
    blobWidth: boolean;
    seam: boolean;
    notSaturated: boolean;
    /** 纵向墨带占行距的比例是否等于页面里实测的编辑器墨:行框（第三代起）。 */
    vRhythm: boolean;
    /** 是否真数出足够多条墨带（整列连成一条时此值为 1）。 */
    vBands: boolean;
  };
  /** 全画布墨段宽度的**种类数**：1 表示固定周期（梳齿/实心条），文字的图片必有多于 1 种。 */
  runWidthKinds: number;
  /** 全画布最宽的一段墨（设备像素）——「一段词是否跨多列」只能这样问。 */
  worstRun: number;
  /** 全画布最窄的一段墨（设备像素）——「2× 是否换来更锐的墨」问的是它。 */
  minBlob: number;
  /** 最窄的内部底色缝隙（设备像素）；只有在 `spacedRows ≥ 1` 时才有意义。 */
  narrowestGap: number;
  /** 有可能含词缝的行数（≥ 2 个墨段的行）。中文行没有空格，故中文列此值为 0 是**正确**的。 */
  spacedRows: number;
  coverageFrac: number;
  canvasW: number;
  inkedRows: number;
  /** 墨延伸到列底的比例（(最后墨行+1)/列高）——第四轮的判别量：短文档统一压缩后墨只在顶部薄层。 */
  inkExtentFrac: number;
  gapCount: number;
  /** 中位墨带高 / 中位底色带高（设备像素）——y 轴上的「墨段宽」与「缝隙宽」。 */
  vInkMed: number;
  vGapMed: number;
  /** 数出的墨带条数：整列连成一条时为 1，即纵向实心条。 */
  vBands: number;
  vGapCount: number;
  /** 无量纲的 `墨带 / (墨带 + 缝)`：任何 dpr 与任何 panel 压缩比下都该同值。 */
  vRatio: number;
}

/** 页面里那套真实字体自己画出的墨:行框——纵向判据的目标值来源（不是模块常数）。 */
interface EditorInk {
  lineHeightPx: number;
  latin: number;
  cjk: number;
  caps: number;
  /** 探针实际用作目标的那个（拉丁与中日韩里更小的一个）。 */
  target: number;
}

/** `scripts/minimap-texture-probe.mjs` 输出形状（只声明本文件用到的字段）。 */
interface TextureEvidence {
  chrome: string;
  shipped: {
    width: number;
    padX: number;
    cellCssPx: number;
    markCssPx: number;
    maxDpr: number;
    cols: number;
    /** 冻结的纵向墨高比例——必须与页面实测的编辑器墨:行框仍相符。 */
    bandFraction: number;
    stripeMinCssPx: number;
  };
  passes: {
    deviceScaleFactor: number;
    reportedDpr: number;
    repaintedAfterOverride: boolean;
    /** 同一页同一缩放下，编辑器自己那套字体的墨:行框（纵向判据的目标）。 */
    editorInk: EditorInk;
    /** 中文 + Latin 混排（用户报告的 README 形状）。 */
    app: InkReading;
    /** 纯拉丁：词宽即墨段宽，词缝必存在的画布。 */
    latin: InkReading;
    /** 纯中文：唯一能裁决「一个 CJK 字点亮两格 ⇒ 密块」的那张图。 */
    cjk: InkReading;
    /** 第一代被否决的**横向**晶格（1.8367 格距 / 2px 笔宽 / CJK 点亮两列）复刻。 */
    control: InkReading;
    /** 第二代被否决的**横向**晶格（格距两倍于笔宽 / CJK 只点亮一格）复刻，读同一段中文。 */
    comb: InkReading;
    /** 同一晶格读两条长短悬殊的拉丁行——「纹理由晶格而非文字决定」只能这样证。 */
    combLatin: InkReading;
    /** 第三代被否决的**纵向**读法一（墨填满覆盖带，「越来越高了」）：与出货图只差 y。 */
    vSlab: InkReading;
    /** 第三代被否决的**纵向**读法二（22 CSS 像素行距里画死 3 CSS 像素，「间隔比例完全不对」）。 */
    vThin: InkReading;
  }[];
  resolutionGrows: boolean;
  geometryInvariant: boolean;
  spanDrift: number;
  textureInvariant: boolean;
  textureDrift: number;
  inkScalesWithDpr: boolean;
  combUniform: boolean;
  combRicherThanFence: boolean;
  denserThanFence: boolean;
  widerThanFence: boolean;
  /** 两个第三代负控是否**只**被纵向判据否决（横向全绿）。 */
  vControlsReject: boolean;
  /** 冻结比例是否仍等于页面实测的编辑器墨:行框。 */
  fractionAgreesWithEditor: boolean;
  verdict: string;
}

let cached: TextureEvidence | null = null;
let cachedErr: Error | null = null;
function measure(): TextureEvidence {
  if (cachedErr) throw cachedErr;
  if (cached) return cached;
  const r = run([], 180_000);
  if (r.code !== 0) {
    cachedErr = new Error(
      `minimap 纹理量测未产出读数（exit ${r.code}）：装置已由 --check 确认可用，故这属于故障而非跳过。${r.err.slice(0, 500)}`,
    );
    throw cachedErr;
  }
  try {
    cached = JSON.parse(r.out) as TextureEvidence;
  } catch {
    cachedErr = new Error(`minimap 纹理量测输出不是 JSON：${r.out.slice(0, 300)}`);
    throw cachedErr;
  }
  return cached;
}

describe("minimap 纹理真实像素取证（裁决 60）", () => {
  it("取证装置可用：本机装有 Chromium，且 Node 暴露 WebSocket", () => {
    const info = JSON.parse(cap.out);
    expect(info.webSocket, "Node 必须有全局 WebSocket 才能免依赖走 CDP").toBe(true);
    expect(info.chromium, "没有 Chrome/Edge 就无法做真实像素量测").toBe(true);
    expect(info.chrome).toBeTruthy();
  });

  maybe("探针产出的是真读数（exit 0 且 JSON 可解析；拿不到读数即故障，不是跳过）", () => {
    const m = measure();
    expect(Array.isArray(m.passes)).toBe(true);
    expect(m.passes.length).toBeGreaterThanOrEqual(2);
    // 量的是 §5.1 那一列：读数必须与 shipped 常量同源，否则「PASS」可能来自别的列宽
    expect(m.shipped.width).toBe(90);
    expect(m.shipped.cols).toBe(82);
    // 一列的墨**填满该列**：格距 == 发丝线宽。严格更窄就把发丝线画进每个词里（梳齿），
    // 严格更宽就让空格消失（实心条）——两代负控正是这两侧。
    expect(m.shipped.markCssPx).toBe(m.shipped.cellCssPx);
  });

  maybe("拉丁列读成词：墨段宽度有多种，最宽者跨多列，且凡有空格处必留底色", () => {
    for (const p of measure().passes) {
      const dpr = p.deviceScaleFactor;
      const l = p.latin;
      // 词长 1..12 字符 ⇒ 一种宽度都不该缺席太多；1 种就是固定周期（梳齿的读数）
      expect(l.runWidthKinds, `dpr ${dpr}：拉丁列墨段宽度只有 ${l.runWidthKinds} 种，疏密不随文字变化`).toBeGreaterThanOrEqual(4);
      // 一段词必须跨多列（≥ 3 列），否则图里有字母没有词
      expect(l.worstRun, `dpr ${dpr}：最宽墨段 ${l.worstRun}px 不足三列`).toBeGreaterThanOrEqual(3 * dpr);
      // 词缝真实存在：本画布每个多段行都含真空格，故这条问得准
      expect(l.spacedRows, `dpr ${dpr}：无一行含词缝，缝通道无从验证`).toBeGreaterThanOrEqual(1);
      expect(l.narrowestGap, `dpr ${dpr}：最窄词缝 ${l.narrowestGap}px — 墨越过了列边界`).toBeGreaterThanOrEqual(1);
      expect(l.ok, `dpr ${dpr}：探针自身的拉丁列判据 ${JSON.stringify(l.checks)}`).toBe(true);
    }
  });

  maybe("混排列同样留缝：真实 README 形状（中文段 + Latin 段）里空格仍是底色", () => {
    for (const p of measure().passes) {
      const dpr = p.deviceScaleFactor;
      const a = p.app;
      expect(a.runWidthKinds, `dpr ${dpr}：混排列墨段宽度只有 ${a.runWidthKinds} 种`).toBeGreaterThanOrEqual(4);
      expect(a.worstRun, `dpr ${dpr}：混排列最宽墨段 ${a.worstRun}px 不足三列`).toBeGreaterThanOrEqual(3 * dpr);
      // 混排列里的 Latin 行有空格，故缝通道在此也可验；但**不要求每行都有缝**——
      // 中文行本就没有空格，要求之等于把正确的中文图判成失败。
      expect(a.spacedRows, `dpr ${dpr}：混排列无一行含词缝`).toBeGreaterThanOrEqual(1);
      expect(a.narrowestGap, `dpr ${dpr}：混排列最窄词缝 ${a.narrowestGap}px`).toBeGreaterThanOrEqual(1);
      expect(a.ok, `dpr ${dpr}：探针自身的混排判据 ${JSON.stringify(a.checks)}`).toBe(true);
    }
  });

  maybe("中文列读成密块：一行是一段宽墨，宽度随行长短参差，且几乎填满整列的饱和未出现", () => {
    for (const p of measure().passes) {
      const dpr = p.deviceScaleFactor;
      const c = p.cjk;
      // 一个 CJK 字 advance 两格并点亮两格 ⇒ 最窄的一段墨也宽达两列。
      // 这一条只能在纯中文画布上问：混排列里的 Latin 字母缝就是 1 CSS 像素，与融合像素级同宽。
      expect(c.minBlob, `dpr ${dpr}：中文列最窄墨段 ${c.minBlob}px — 宽字符又只点亮了一格`).toBeGreaterThanOrEqual(2 * dpr);
      // 密块的正确形状：无内部底色（中文没有词间空格）。这不是失败，而是本列的判据不要求它。
      expect(c.checks.seam, "中文列不应被要求词缝").toBe(true);
      // 但仍不是实心条：一行 12 字只推进 24/82 列，右缘必须参差
      expect(c.coverageFrac, `dpr ${dpr}：中文列覆盖 ${c.coverageFrac} 已饱和，失去参差右缘`).toBeLessThanOrEqual(0.99);
      expect(c.runWidthKinds, `dpr ${dpr}：中文行宽度只有 ${c.runWidthKinds} 种，行长按文变化而墨不随之变`).toBeGreaterThanOrEqual(2);
      expect(c.ok, `dpr ${dpr}：探针自身的中文列判据 ${JSON.stringify(c.checks)}`).toBe(true);
    }
  });

  maybe("第一代负控咬人：复刻旧晶格的 canvas 读成零间隙实心，故缝隙判据不是扫描器假象", () => {
    for (const p of measure().passes) {
      const k = p.control;
      // 1.8367 格距 / 2px 笔宽 / CJK 点亮两列 ⇒ 一笔未完下一笔已起，整行连成一条
      expect(k.gapCount, `dpr ${p.deviceScaleFactor}：旧晶格负控读出了内部缝隙，量具看不见融合`).toBe(0);
      expect(k.spacedRows, `dpr ${p.deviceScaleFactor}：旧晶格负控读出了多段行`).toBe(0);
      // 旧晶格把整行涂满：一段中文的墨横跨大半列，这正是用户看到的「色块」
      expect(k.worstRun, `dpr ${p.deviceScaleFactor}：旧晶格负控最粗墨段只 ${k.worstRun}px，不成条`).toBeGreaterThan(k.canvasW * 0.3);
      expect(k.inkedRows, "负控必须真的画了字，空画布会通过任何判据").toBeGreaterThan(0);
    }
  });

  maybe("第二代负控咬人：梳齿读成固定周期**且缝隙大把**——旧判据为何不能当门禁的实证", () => {
    for (const p of measure().passes) {
      const dpr = p.deviceScaleFactor;
      const c = p.comb;
      // 同一段中文，长短行都有：格距两倍于笔宽的晶格只给出 1 种墨段宽度
      expect(c.runWidthKinds, `dpr ${dpr}：梳齿负控出现 ${c.runWidthKinds} 种宽度，量具测不到「疏密不随文字变化」`).toBe(1);
      // …而它同时**满足**旧门禁的两条：缝隙存在且每一笔都是发丝。这就是判据本身错了的证据。
      expect(c.gapCount, `dpr ${dpr}：梳齿负控应充满底色缝隙`).toBeGreaterThanOrEqual(1);
      expect(c.narrowestGap, `dpr ${dpr}：梳齿负控的缝隙应清晰可数`).toBeGreaterThanOrEqual(1);
      expect(c.worstRun, `dpr ${dpr}：梳齿负控的墨段应窄到一列（旧判据「发丝」正中的是它）`).toBeLessThanOrEqual(dpr);
      // 纹理由晶格决定而非文字：另一张梳齿画布读两条长短悬殊的拉丁行（20 字符与 2 字符），
      // 同样只有 1 种宽度，且最宽墨段与中文那张**同宽**。一条文字证不了这条主张。
      expect(p.combLatin.runWidthKinds, `dpr ${dpr}：拉丁梳齿负控出现 ${p.combLatin.runWidthKinds} 种宽度`).toBe(1);
      expect(p.combLatin.worstRun, `dpr ${dpr}：两条悬殊长度的行给出不同墨段宽，纹理随文字变了`).toBe(c.worstRun);
      // 出货列读同一段文字必须有多种宽度，否则分不清词与梳齿
      expect(p.latin.runWidthKinds, `dpr ${dpr}：拉丁列宽度种类不多于梳齿`).toBeGreaterThan(c.runWidthKinds);
      expect(p.cjk.runWidthKinds, `dpr ${dpr}：中文列宽度种类不多于梳齿`).toBeGreaterThan(c.runWidthKinds);
      // 点亮 advance 让同文密度与最宽墨段同时翻倍——这两条把「密」与「多」区分开
      expect(p.cjk.coverageFrac, `dpr ${dpr}：中文列密度未达同文梳齿的 1.5×`).toBeGreaterThan(c.coverageFrac * 1.5);
      expect(p.cjk.worstRun, `dpr ${dpr}：中文列最宽墨段未显著宽于梳齿的一列`).toBeGreaterThan(c.worstRun * 4);
    }
  });

  maybe("缩放只做两件事：backing store 变宽，图形几何与纹理不变，最窄墨段随之变宽", () => {
    const m = measure();
    const one = m.passes[0];
    const two = m.passes[m.passes.length - 1];
    if (!one || !two) throw new Error(`探针只给出 ${m.passes.length} 次缩放读数，无法比较 1× 与 2×`);
    expect(one.repaintedAfterOverride, "1× 读数前组件必须重绘过").toBe(true);
    expect(two.repaintedAfterOverride, "2× 读数前组件必须重绘过（哨兵色已被抹去）").toBe(true);
    // ① 真分辨率：backing store 更宽
    expect(m.resolutionGrows, "2× 必须换来更宽的 backing store").toBe(true);
    expect(two.app.canvasW).toBeGreaterThan(one.app.canvasW);
    // ② 几何不变：同一段落填满列的比例相同（把格距钉在设备像素上会让这一条直接 halve）
    expect(m.geometryInvariant, `图形几何漂移 ${m.spanDrift}：同一段落随显示器缩放而变长即缺陷`).toBe(true);
    expect(m.spanDrift).toBeLessThanOrEqual(0.06);
    // ③ 纹理不变：中位墨段换算成 CSS 像素不移动——同一个词量两次必须同宽。
    //    直方图**逐点相等**过严（列位取整一动就多出 1 次计数的孤例），故由中位数承担主张。
    expect(m.textureInvariant, `纹理漂移 ${m.textureDrift} CSS-px：缩放改变了图形而非只改变锐度`).toBe(true);
    expect(m.textureDrift).toBeLessThanOrEqual(0.5);
    // ④ 2× 换来更锐的墨：最窄的那一段也变宽。钉死在 1 设备像素的笔保持几何却丢掉分辨率——
    //    与 ② 抓到的缺陷互为镜像。
    expect(m.inkScalesWithDpr, "2× 的最窄墨段必须更宽，否则缩放只放大模糊").toBe(true);
    expect(two.latin.minBlob, "2× 的拉丁列最窄墨段必须比 1× 宽").toBeGreaterThan(one.latin.minBlob);
    expect(two.cjk.minBlob, "2× 的中文列最窄墨段必须比 1× 宽").toBeGreaterThan(one.cjk.minBlob);
  });

  maybe("纵向节奏对得上文档：墨带占行距的比例 = 冻结带宽比（统一比例），且数得出多条墨带", () => {
    const m = measure();
    const bandFrac = m.shipped.bandFraction;
    for (const p of m.passes) {
      const dpr = p.deviceScaleFactor;
      const e = p.editorInk;
      // 编辑器那套字体的墨:行框仍须是真实量测（不是 0 或整框）——这条独立于判据，只是证明
      // `fractionAgreesWithEditor` 比对的两端都是活数。
      expect(e.lineHeightPx, `dpr ${dpr}：编辑器行框 ${e.lineHeightPx}px 不是合理行高`).toBeGreaterThanOrEqual(14);
      expect(e.lineHeightPx, `dpr ${dpr}：编辑器行框 ${e.lineHeightPx}px 不是合理行高`).toBeLessThan(40);
      for (const [script, v] of [["拉丁", e.latin], ["中日韩", e.cjk]] as [string, number][]) {
        expect(v, `dpr ${dpr}：${script}墨:行框 ${v} 不像一次真实测量`).toBeGreaterThan(0.3);
        expect(v, `dpr ${dpr}：${script}墨:行框 ${v} 等于整框，墨与行框无从区分`).toBeLessThan(0.95);
      }
      // 统一比例（第四轮）之后，缩略图的墨是其**自身带宽**的 60%——带宽 = 行距 × 缩放，
      // 故无量纲的「墨:行距」在短文档（缩放被 1/字符步进封顶、带宽变小）下不再是编辑器的
      // 0.6122，而是 0.6 ± 取整。一个 3 CSS 像素的带宽在 1× 读成 2/3（0.667）、在 2× 读成
      // 3/6（0.5），故容差放宽到 0.12 而非旧架构 21px 带下的 0.05。
      for (const key of ["app", "cjk", "latin"] as const) {
        const s = p[key];
        expect(
          Math.abs(s.vRatio - bandFrac),
          `dpr ${dpr}：${key} 列纵向比例 ${s.vRatio}（墨 ${s.vInkMed}/缝 ${s.vGapMed}）偏离冻结带宽比 ${bandFrac}`,
        ).toBeLessThanOrEqual(0.12);
        // 数得出多条独立墨带：整列连成一条就是用户说的「越来越高」那幅图。
        expect(s.vBands, `dpr ${dpr}：${key} 列只数出 ${s.vBands} 条墨带，行与行没有分开`).toBeGreaterThanOrEqual(5);
        // 统一比例（第四轮）的判别量：短文档的墨只占顶部薄层，不拉伸填满整列。同一张图的比例
        // 在「拉伸」与「统一压缩」下都是 0.6（~2.7px 带 vs 30px 带，墨:带同为 60%），所以单凭
        // 比例判据分辨不了这两幅图——extent 才是本轮改动自己的见证。实测顶部 ~0.03–0.09。
        expect(
          s.inkExtentFrac,
          `dpr ${dpr}：${key} 列墨延伸到列底 ${s.inkExtentFrac}，短文档被拉伸填满（旧行为）`,
        ).toBeLessThanOrEqual(0.4);
      }
    }
    // 冻结的带宽比本身要落在合理区间，且仍与页面里那套字体实测的墨:行框相符（统一比例改的是
    // 缩略图的纵向缩放，不改「墨占带宽 60%」这条比例，故这条对模块常数的护栏原样保留）。
    expect(m.shipped.bandFraction, "冻结的墨高比例不合理").toBeGreaterThan(0.3);
    expect(m.shipped.bandFraction).toBeLessThan(0.9);
    expect(m.fractionAgreesWithEditor, `冻结比例 ${m.shipped.bandFraction} 已与实测脱节`).toBe(true);
    for (const p of m.passes) {
      expect(
        Math.abs(p.editorInk.target - m.shipped.bandFraction),
        `dpr ${p.deviceScaleFactor}：实测 ${p.editorInk.target} 与冻结比例 ${m.shipped.bandFraction} 不符`,
      ).toBeLessThanOrEqual(0.08);
    }
  });

  maybe("第三代负控咬人：两张只差 y 的画布横向全绿、只被纵向判据单独否决", () => {
    const m = measure();
    // 探针自己也要认定「只挂了 vRhythm」，否则这里的逐条断言与探针裁决各说各话。
    expect(m.vControlsReject, "探针未认定两个纵向负控只被纵向判据否决").toBe(true);
    for (const p of m.passes) {
      const dpr = p.deviceScaleFactor;
      for (const key of ["vSlab", "vThin"] as const) {
        const s = p[key];
        // 横向读起来是**好图**——这正是「梳齿故事」在 y 轴重演的实证：前两代的判据看不见它。
        expect(s.checks.vocabulary, `dpr ${dpr}：${key} 横向词汇判据已失败，纵向读数便在搭便车`).toBe(true);
        expect(s.checks.words, `dpr ${dpr}：${key} 横向词宽判据已失败`).toBe(true);
        expect(s.checks.blobWidth, `dpr ${dpr}：${key} 横向墨宽判据已失败`).toBe(true);
        expect(s.checks.notSaturated, `dpr ${dpr}：${key} 横向饱和判据已失败`).toBe(true);
        // 只有 vRhythm 为假，且整列 ok 为假：门禁确实咬在 y 上。
        expect(s.checks.vRhythm, `dpr ${dpr}：${key} 的纵向比例没被否决，量具看不见第 3 代`).toBe(false);
        expect(s.ok, `dpr ${dpr}：${key} 判据 ${JSON.stringify(s.checks)} 竟然全绿`).toBe(false);
      }
      // 两个负控代表第 3 代的两种读法，必须落在目标**两侧**：一个填满覆盖带（比例 ≈ 1、整列一条），
      // 一个把绝对高度画进大行距（比例远小于目标）。同侧的两张图证不了区间两端。
      expect(p.vSlab.vRatio, `dpr ${dpr}：填满覆盖带的负控读出 ${p.vSlab.vRatio}，没有连成整条`).toBeGreaterThanOrEqual(0.95);
      expect(p.vSlab.vBands, `dpr ${dpr}：填满覆盖带的负控数出 ${p.vSlab.vBands} 条，条与条还分得开`).toBeLessThanOrEqual(2);
      expect(p.vThin.vRatio, `dpr ${dpr}：绝对高度负控读出 ${p.vThin.vRatio}，未显著偏细`).toBeLessThan(p.editorInk.target - 0.2);
      // 「偏细」不等于「墨少」：它与出货中文列读同一段文字、同一横向晶格，密度必须同级。
      expect(
        p.vThin.coverageFrac,
        `dpr ${dpr}：纵向负控横向也塌了（${p.vThin.coverageFrac} vs 中文列 ${p.cjk.coverageFrac}），比例对比失去意义`,
      ).toBeGreaterThan(p.cjk.coverageFrac * 0.5);
    }
  });

  maybe("verdict 是 PASS，且不落入任何失败/失效分支", () => {
    const m = measure();
    expect(m.verdict).toContain("PASS");
    for (const bad of [
      "CONTROL NOT SOLID",
      "CONTROL NOT UNIFORM",
      "CONTROL NOT REJECTED",
      "NO REPAINT",
      "NO RESOLUTION GAIN",
      "GEOMETRY DRIFTS",
      "TEXTURE DRIFTS",
      "INK NOT SHARPER",
      "SEAM CLOSED",
      "TEXTURE FLAT",
      "CJK NOT WIDE",
      "CJK SATURATED",
      "CJK NOT DENSER",
      "RHYTHM WRONG",
      "VERTICAL CONTROL NOT REJECTED",
      "FROZEN FRACTION STALE",
      "FAIL",
    ]) {
      expect(m.verdict, `verdict 命中 ${bad}`).not.toContain(bad);
    }
  });
});
