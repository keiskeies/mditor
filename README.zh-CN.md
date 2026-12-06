<div align="center">

# MDitor

**致敬 Sublime Text 的 Markdown 编辑器，一套代码、三种编辑形态。**

[源码](#三种编辑模式) · [双栏](#三种编辑模式) · [直出视图](#三种编辑模式)

English version: [README.md](./README.md)

</div>

---

MDitor 是一个轻量级 Markdown 文件工具，它存在的理由只有一个交互想法：**同一个
buffer，三种渲染，随时切换，光标 / 选区 / 撤销栈一个都不丢。**

- **源码模式** —— 带语法着色的纯文本，和磁盘上的字节完全一致。
- **双栏模式** —— 左边源码、右边渲染结果，滚动同步。
- **直出视图（Live Preview）** —— 源码就地渲染（标题变大、`**粗体**` 变粗、`#`
  消失），一旦你开始编辑又还原成原始 Markdown。

底层是 Tauri 2，所以「文档」就是磁盘上的真实文件 —— 没有 vault、没有数据库、没有
导入步骤。打开一个文件夹，就地编辑。

## 目录

- [三种编辑模式](#三种编辑模式)
- [功能](#功能)
- [快捷键](#快捷键)
- [平台与产物](#平台与产物)
- [从源码构建](#从源码构建)
- [开发](#开发)
- [架构](#架构)
- [仓库结构](#仓库结构)
- [设计文档](#设计文档)
- [行尾约定](#行尾约定)
- [许可](#许可)

## 三种编辑模式

三种模式不是三个编辑器。全应用只有一个 CodeMirror 6 视图，模式改变的只是这个视图
如何给文档加装饰：

| 模式 | 你看到什么 | 怎么做到 |
|---|---|---|
| 源码 | 原始文本，按 token 着色 | CodeMirror + `@codemirror/lang-markdown`，主题由 CSS 自定义属性驱动 |
| 双栏 | 源码 + 渲染 HTML，滚动同步 | 另一栏走 markdown-it；滚动同步在**编辑器视图身份变化时重新绑定**（曾经 view 重建会让跟随滚动静默失效） |
| 直出 | 就地接近所见即所得 | 装饰层：替换 / 隐藏区间，图片、公式、表格、分割线用块级 widget |

`Ctrl+Alt+1 / 2 / 3`（macOS 为 `Cmd+Alt+…`）切换。按设计契约，切模式**永不重载文档**：
光标、选区、撤销栈全部存活，且每个标签记住自己的模式。

## 功能

**文件与标签**
- 多标签编辑，标签与窗口标题都有脏标记；关闭脏标签会问 *保存 / 不保存 / 取消*。
- 最近文件、模糊快速打开（`Ctrl+P`）、打开文件夹后的文件树侧栏、重命名 / 移动 /
  删除走系统回收站。
- 原子写入、BOM 与行尾探测、外部改动检测 + 冲突 diff、可选自动保存。
- 会话恢复：重开的标签回到你离开时的位置。
- Windows 下从资源管理器打开（NSIS 安装包写入文件关联，经单实例 IPC 转交给已在
  运行的实例）。

**写作**
- Markdown 格式化命令（标题、粗体、斜体、删除线、代码、链接、表格、任务列表），
  Markdown 感知的回车 / Tab / 列表续行。
- 专注模式与打字机滚动；写作字数统计；自动换行。
- 文档内查找替换（`Ctrl+F` / `Ctrl+H`），以及整个文件夹范围搜索（`Ctrl+Shift+F`）。
- minimap 画的是**逐列字形占用图**，不是实心色条 —— 所以 90px 宽度里还能读出行长、
  缩进和词间缝隙。

**阅读**
- markdown-it 走 CommonMark，外加表格、脚注、任务列表、KaTeX 公式、代码高亮
  （highlight.js）、链接净化（DOMPurify）。
- 相对路径图片经 Tauri 的 `asset:` 协议解析。
- 大纲树、面包屑、跳转行（`Ctrl+G`）、跳转标题（`Ctrl+R`）。
- 导出为独立可打开的 HTML 文件。

**界面**
- 深色 / 浅色两套主题，令牌契约由测试守住 —— 一个 CSS 变量拼错，不可能再像以前
  那样把所有语法色静默退成正文色。
- 命令面板（`Ctrl+Shift+P`），约 69 条命令，全部挂在同一条命令总线上。
- 窗口变窄时状态栏**分级降级**，而不是互相重叠。
- 界面双语：简体中文 / English，设置里切换、无需重启。
- 独立的移动端外壳（44px 触控目标、工具条、格式栏、标签面板），由宿主平台决定启用，
  **不是**由窗口宽度决定。

## 快捷键

`Mod` 在 Windows/Linux 是 `Ctrl`，在 macOS 是 `Cmd`。完整表见
[设计文档附录 A](./docs/design/00-设计需求文档.md)。

| 按键 | 动作 | 按键 | 动作 |
|---|---|---|---|
| `Mod+N` / `Mod+O` | 新建 / 打开文件 | `Mod+Shift+P` | 命令面板 |
| `Mod+Shift+O` | 打开文件夹 | `Mod+P` | 快速打开 |
| `Mod+S` / `Mod+Shift+S` | 保存 / 另存为 | `Mod+G` | 跳转行 |
| `Mod+Alt+S` | 全部保存 | `Mod+R` | 跳转标题 |
| `Mod+W` | 关闭标签 | `Mod+B` | 侧栏开关 |
| `Mod+Tab` / `Mod+PageDown` | 下一个标签 | `Mod+F` / `Mod+H` | 查找 / 替换 |
| `Mod+Shift+Tab` / `Mod+PageUp` | 上一个标签 | `Mod+Shift+F` | 全文件夹搜索 |
| `Mod+Alt+1/2/3` | 源码 / 双栏 / 直出 | `Mod+=` `Mod+-` `Mod+0` | 放大 / 缩小 / 复位 |

## 平台与产物

桌面三端已完整接入 CI。Android / iOS 有脚手架和文档化的构建步骤，但不在流水线里；
HarmonyOS Next 有 ArkTS 壳工程与桥接适配器，仅由契约测试验证。

下面每一行桌面产物都至少被一次真实构建产出过——macOS 与 Linux 在 GitHub runner 上，
Windows 在本机——但只有三端矩阵作业全部成功才会出现 GitHub Release，因为发布作业
`needs` 它们。没有任何签名，所以两个安装包和 `.dmg` 在发布者身份层面都未经验证。

| 平台 | 产物 | 状态 |
|---|---|---|
| Windows 10/11 x64 | NSIS 安装包（`.exe`）、WiX（`.msi`，en-US + zh-CN） | 已在本机构建并安装；`.msi` 要求 `fileAssociations.description` 是纯 ASCII（WiX codepage 1252） |
| macOS 12+（arm64 + x86_64） | universal `.dmg` 与 `.app` | CI；**未签名、未公证**，Gatekeeper 会拦 |
| Linux | `.AppImage`、`.deb`、`.rpm` | CI（`ubuntu-22.04`，glibc 兼容基线） |
| Android 8+ | `.apk` | 脚手架在 `src-tauri/android`，见 `platform/android/README.md` |
| iOS 15+ | `.ipa` | 配置在 `platform/ios`，需 Xcode + Apple Developer ID |
| HarmonyOS Next 5+ | `.hap` | ArkTS 壳在 `platform/harmony`，需 DevEco Studio |

### 出包

打一个 tag，流水线就会构建桌面三端，并把全部产物挂到 GitHub Release：

```bash
git tag v0.1.0
git push origin v0.1.0
```

在 Actions 页面手动运行 [Release 工作流](./.github/workflows/release.yml)，会得到
同样的产物但只作为 workflow artefact、不发布 Release —— 这是验证打包改动最省事的
方式。

全部产物均未代码签名。Windows SmartScreen 与 macOS Gatekeeper 都会告警；要消除需要
EV/OV 证书（Windows）以及 Apple Developer ID + 公证凭据（macOS），这些不在本仓库范围
之内。

## 从源码构建

前置依赖：

- **Node.js** 22.12 或更新 —— vitest 5 不接受 Node 20/21，所以 20 能构建但跑不了测试
  （CI 用 22）
- **Rust** 1.90 或更新 —— 这个下限来自 Tauri 2.12 这条线，不是本仓库自己定的
- Tauri 2 系统库：WebView2（Windows）、WebKitGTK 4.1 一整套（Linux）、Xcode 命令行
  工具（macOS）。Linux 的完整列表见
  [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)。

```bash
npm ci
npm run dev:web     # 只跑前端，在浏览器里 —— 不需要编译 Rust
npm run tauri dev   # 真正的桌面应用
```

> **部分机器上 1420 端口被占用。** Hyper-V / WSL2 会动态保留大段 TCP 端口，至少在一台
> 开发机上 1420 落在保留区间内，`npm run dev` 会直接 `EACCES`。用
> `netsh interface ipv4 show excludedportrange protocol=tcp` 确认，然后要么把端口抢回
> 来，要么换个端口跑 web 壳：
> `npx vite --mode web --port 1620 --strictPort`。

发布构建：

```bash
npm run build:exe                    # Windows：类型检查 + vite build + NSIS 安装包
npx tauri build --bundles nsis,msi           # Windows
npx tauri build --bundles dmg,app            # macOS
npx tauri build --bundles appimage,deb,rpm   # Linux
```

产物在 `src-tauri/target/release/bundle/<type>/`。

## 开发

```bash
npm run typecheck    # tsc --noEmit（strict + noUncheckedIndexedAccess）
npm run lint         # eslint src --max-warnings 0
npm run test:unit    # 123 个 vitest 文件里跑 121 个（jsdom）；两个基准被排除
npm run test:perf    # m5-live-bench + m4-bench，各自独占 CPU
npm run test         # 两个都跑
cargo test           # Rust 侧；在 src-tauri/ 里执行
```

关于测试装置，有两处是**刻意如此**，被"顺手修好"反而会出事：

1. **`test:unit` 排除两个基准文件，`test:perf` 让它们各自独占 CPU。** 性能预算是绝对值
   （`keystroke P95 ≤ 30ms`），且是在空闲机器上标定的。一百多个 worker 进程互相抢 CPU
   时，同一份代码会报出 `91.0 ≤ 90`、`303.9 < 300` —— 纯伪报。当时的处理是**拆分而不
   是放宽**，预算数字一个都没改。
2. **CI 里的 perf 只做参考，不做门禁。** GitHub runner 是共享硬件，所以
   [CI 工作流](./.github/workflows/ci.yml)把 `test:perf` 放在 `continue-on-error` 的
   job 里，并且 job 名字里就写明了。要卡这个指标，请在本地空闲机器上跑。

## 架构

```
 src/                     React 18 + TypeScript，渲染侧
   bridge/                唯一的平台接缝
   app/                   store、命令、键位、设置、断点
   editor/                CodeMirror 6：主题、装饰、直出预览、minimap
   preview/               markdown-it 流水线、滚动同步、阅读排版
   panels/                菜单栏、标签、侧栏、状态栏、面板、设置、移动端外壳
   fs/                    文件操作、会话、脏保护、导出
 src-tauri/src/           Rust：25 条 IPC 命令（文件、树、搜索、监视、文档）
 platform/                鸿蒙 ArkTS 壳、iOS 配置、Android 说明
 docs/                    三份设计文档 + 逐里程碑测试报告
 tests/                   123 个文件，jsdom + 真实 CodeMirror 实例
```

**只有一条接缝。** 所有平台差异都藏在 `MBridge`
（[`src/bridge/`](./src/bridge)）后面。`installBridge()` 按顺序探测 —— Tauri、然后鸿蒙
ArkWeb、最后 web 兜底 —— 应用其余部分从不询问自己跑在什么系统上。连"移动端外壳还是
桌面外壳"都来自宿主提供的 `appInfo().uiMode`，**而不是**视口宽度。

**可审计的 IPC。** Tauri capability 完全没有授予文件系统插件作用域；每个文件操作都走
本项目自己的 Rust 命令，所以攻击面是 25 个具名函数的清单，而不是一个通配符。

**单实例。** 第二次启动会把已存在的窗口唤到前台并交出文件路径，所以双击 `.md` 是开出
一个标签，而不是多出一个进程。

## 仓库结构

```
.github/workflows/    ci.yml（门禁）· release.yml（三端打包）
docs/design/          00 设计需求 · 01 体验优化 · 02 页面设计稿
docs/test-reports/    FUNCTIONAL.md + 每个里程碑一份报告（M0…M11）
shots/                被报告按文件名 + sha256 引用的取证帧
platform/             鸿蒙 / iOS / Android 宿主代码与说明
```

`shots/` 不是装饰：`docs/test-reports/FUNCTIONAL.md` 里把具体取证帧**按文件名和
sha256** 登记为证据。改名或另存里面的任何东西，都会让一条已记录的测量失效 —— 请把它
们当作不可变文件。

## 设计文档

设计文档就是规格说明书（中文，详细到不太寻常的程度：每个功能都是一个 `FR-*` 编号加
验收标准，每个版本的台账行都会写明由哪套测试守住它）。想理解代码**为什么长成这样**，
读它们最快。

| 文档 | 内容 |
|---|---|
| [`00-设计需求文档.md`](./docs/design/00-设计需求文档.md) | 需求总纲：架构、全量 `FR-*`、测试门禁、里程碑台账、变更记录 |
| [`01-体验优化设计文档.md`](./docs/design/01-体验优化设计文档.md) | 体验优化专项（F-01…F-23）+ 验收清单 |
| [`02-页面设计稿.md`](./docs/design/02-页面设计稿.md) | 视觉规格：画板、度量、令牌 |

## 行尾约定

`docs/design/00-设计需求文档.md` 与 `docs/test-reports/FUNCTIONAL.md` **必须保持
CRLF** —— `tests/m-doc-structure-contract.test.ts` 以 raw 方式导入它们并断言「CR 数量
必须等于 LF 数量」，这正是当初抓出「双倍行距」损坏的手段。`.gitattributes` 把这两个
文件、页面设计稿以及 `shots/` 整个目录钉成 `-text`，任何 checkout 或平台换行转换都改
不动它们。仓库其余部分在所有平台上都是 LF。

如果新克隆之后只有文档契约那一套测试失败，说明工作区行尾不对；重新 clone，或者
`git rm --cached -r . && git reset --hard` 按已提交的 `.gitattributes` 重新检出。

## 许可

MIT —— 见 [LICENSE](./LICENSE)。
