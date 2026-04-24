# agentic-ui 打包体积问题最小复现

**核心结论一句话**：在一个空白 Next.js 项目里只 import `@ant-design/agentic-ui` 的一个符号（这里用 `TaskList`）、写一个 `<TaskList items={[]} />`，首屏 initial JS 就会达到 **~6 MB**——其中大部分是 `MarkdownEditor` 的依赖链（Slate + Markdown 解析 + Galacean Effects + Three.js + Lottie 运行时 + KaTeX），即便 demo 完全不渲染任何 Markdown 编辑器。

## 环境

- Next.js 16.2.1（下方实测数据取自 `next build --webpack`——因为 `@next/bundle-analyzer` 不兼容 Turbopack 构建；Turbopack 构建行为一致）
- React 19
- `@ant-design/agentic-ui@2.31.2`（截至 2025-04-24 的最新版本）
- Node 20+、pnpm 9+

## 实测数据（本 demo）

在本仓库执行 `pnpm run analyze` 后：

### 首屏 initial load

**唯一的 HTML 静态产物 `/_next/static/chunks/*` 引用 ≈ 6.12 MB**（未压缩；gzip 后约 1.5-2 MB）。

几个大的 initial chunks：

```text
4331 KB   272-ae8fc2a5184d30cc.js   ← 真正的瓶颈：同时包含 slate / markdown / three / mermaid / katex
 545 KB   70583f31-*.js
 299 KB   eef9e134-*.js
 256 KB   fab3cf95-*.js
 217 KB   2406-*.js
 ...
```

单个 4.3 MB 的 chunk 贡献了 71% 的首屏体积。它里面不是用户写的业务代码，而是 `agentic-ui` 通过 barrel re-export 拖入的 `MarkdownEditor` 依赖链：

| 关键字 | 出现在 272 chunk | 含义 |
|---|---|---|
| `slate` | ✓ | `MarkdownEditor` 的富文本底座 |
| `markdown` | ✓ | Markdown 解析器 |
| `three` | ✓ | Three.js（经 `@galacean/effects` 传递引入） |
| `mermaid` | ✓ | 图表渲染 |
| `katex` | ✓ | 数学公式渲染 |

### 全部 chunks（含 lazy）

```text
.next/static/chunks/     29 MB 合计（190 个 chunks）
  └─ initial load（首屏实际加载）  6.12 MB / 13 个 chunks
  └─ lazy-loaded（按需加载）      ~23 MB / ~177 个 chunks
```

**上游对 Lottie JSON 的处理是对的**——源码里 `useAsyncLottieData` + `import('./xxx.json')` 是标准的动态 import，webpack/Turbopack 会把这些 JSON 拆到独立的 lazy chunk，首屏**不下载**。这部分**不是问题**。

真正影响首屏的不是 Lottie JSON（lazy），而是 **`MarkdownEditor` 的**运行时代码**本身**——它被 barrel re-export 从 `@ant-design/agentic-ui/dist/index.js` 拉进了消费者的 initial chunk 图。

### 构建日志还会输出

```
[Galacean Effects] Core version: 2.8.11.
[Galacean Effects] Player version: 2.8.11.
```

`@galacean/effects` 是 `agentic-ui` 的硬依赖，带入 `@react-three/fiber` + `three`（见 `package.json` 的 peer warning：`@react-three/fiber@8.18.0` 要求 `react@18`，和 `react@19` 不兼容但依然会被 install 并打入 bundle）。

交互式 treemap 见本仓库的 `analyze-report/client-before-fix.html`（GitHub 不会渲染 HTML，请下载到本地浏览器打开）。

## 真实生产项目的佐证数据

我们把同样的实测方式用在一个正式生产的 Next.js App Router 项目（一个投研 SaaS 的 `/ai` 路由），数据：

```text
/ai 路由 initial load = 4.93 MB（75 chunks 被引用）

Top 15 首屏 chunks 按大小排序，grep 关键字归因：
  544.9 KB   slate + @galacean
  298.6 KB   slate + lottie + three
  257.2 KB   slate
  246.1 KB   slate
  238.2 KB   markdown + slate + lottie
  216.8 KB   -
  208.9 KB   markdown + slate + three
  195.2 KB   -
  136.7 KB   slate
  114.9 KB   slate
  110.0 KB   polyfills
  104.8 KB   three
  104.7 KB   slate
  100.8 KB   slate
   93.1 KB   markdown
```

**12 个 top chunks 里 10 个带 slate，3 个带 markdown，3 个带 three，2 个带 lottie，1 个带 @galacean。**没有一个 top chunk 是业务代码或其他业务库。所有"被怀疑是业务重依赖的库"（`recharts`、`echarts`、`handsontable`、`pdfjs-dist`、`@xyflow/react`、`@antv/g2`、`mind-elixir` 等）都不在 top 15。

也就是说：**在一个规模比 demo 大几十倍的真实生产项目里，占据首屏 top 的仍然是 `agentic-ui` 拖进来的 MarkdownEditor 链路**——不是个别 demo 的 artifact，而是结构性问题。

## 复现步骤

```bash
pnpm install
pnpm run analyze
```

`analyze` 脚本会跑 `next build --webpack`，并在构建完成后打开浏览器展示 webpack-bundle-analyzer treemap。HTML 路径为 `.next/analyze/client.html`。

## 整个项目对 agentic-ui 的使用

`app/page.tsx` 里：

```tsx
import { TaskList } from '@ant-design/agentic-ui';
// ...
<TaskList items={[]} />
```

**就这一行 import**。没有 `PeekLottie` / `DazingLottie` / `MarkdownEditor` / 任何 Lottie 或 Markdown 组件被使用。

## 根因分析

### 真凶：barrel re-export + 缺 `exports` 字段

1. **根 `dist/index.js` 是全量 barrel**，顶层做了 `export * from './AgenticLayout'` / `export * from './MarkdownEditor'` / `export * from './ToolUseBar'` / `export * from './Workspace'` 等（见 `dist/index.js` 源码）。对打包器来说，`TaskList` 和 `MarkdownEditor` 共享同一条 import 链——即便消费者只 import `TaskList`，webpack/Turbopack 也要保留整个 barrel 图。

2. **`package.json` 未声明 `exports` 字段**，消费者无法写 `import { TaskList } from '@ant-design/agentic-ui/TaskList'` 这种子路径精确 import，只能走根 barrel。

3. **`MarkdownEditor` 在自身实现里静态 import 了重型依赖**：Slate（富文本）、Markdown 解析、KaTeX、Mermaid、Galacean Effects Player、Three.js——这些全都是同步 import。只要 `MarkdownEditor` 被 barrel 链接到，它的依赖链整个跟来。

4. **`sideEffects` 字段未声明**——tree-shaker 保守保留所有 barrel re-export，即便这个问题单独解决也不足以阻止上面第 3 条。

### 上游设计对的地方（值得保留）

**Lottie JSON 是用 `useAsyncLottieData` 异步加载的**。源码 `Components/lotties/*/index.js` 里：

```js
var loadJson = useMemo(function() {
    return function() {
        return import("./loading.json");  // ← 动态 import，会被打包器拆到 lazy chunk
    };
}, []);
var animationData = useAsyncLottieData(loadJson);
```

这让 5 MB+ 的 `loading.json` 不进首屏 chunk，只在 Lottie 组件真正被渲染时才下载。这是正确设计，**不要改**。

## 下游 workaround 实测：`sideEffects: false` 无效

加 `pnpm.packageExtensions` 注入 `sideEffects: false` 并 `pnpm install --force` 后重新构建，bundle 产物与原始构建**完全一致**（见 `analyze-report/client-after-packageextensions.html` vs `client-before-fix.html`）：

| 指标 | 原始构建 | 加 `sideEffects: false` |
|---|---|---|
| `.next/static/chunks/` 合计 | 29 MB | **29 MB** |
| 最大单 chunk | 4.33 MB | 4.2 MB（hash 字符差异） |
| chunks 数量 | ~190 | 190 |
| Top 8 chunk 大小序列 | 4.3/3.4/3.0/2.3/1.7×4 | 4.2/3.4/3.0/2.3/1.7×4（完全一致） |

**`sideEffects: false` 无效是因为**：它只让 tree-shaker 放心摘除 "没人 import 的" 模块。但 `MarkdownEditor` 及其依赖是**被 barrel chain 显式 import 的**——tree-shaker 看到 `export * from './MarkdownEditor'` 就当作被用，沿着 import 链保留整个 Slate/Three/Galacean 依赖。**barrel re-export 让所有子模块都变成"被 import"的状态**，`sideEffects` 解决不了这种情况。

## 建议的修复（按对下游的实际收益排序）

### 1. 🟢 **最高优先级**：在 `package.json` 新增 `exports` 字段

```json
{
  "exports": {
    ".": "./dist/index.js",
    "./TaskList": "./dist/Components/TaskList/index.js",
    "./ToolUseBar": "./dist/Components/ToolUseBar/index.js",
    "./MarkdownEditor": "./dist/MarkdownEditor/index.js",
    "./Robot": "./dist/Components/Robot/index.js",
    "./AnswerAlert": "./dist/Components/AnswerAlert/index.js",
    "./parserMdToSchema": "./dist/utils/parserMdToSchema.js",
    "./Types": "./dist/Types/index.js"
    // ... 按组件粒度暴露
  }
}
```

这是**唯一一条能让"只用 TaskList 的消费者真正不打包 MarkdownEditor"** 的改动。消费者改成：

```ts
import { TaskList } from '@ant-design/agentic-ui/TaskList';
// 不再触达根 barrel，MarkdownEditor 依赖链不会被拉入
```

预期收益：对"不用 MarkdownEditor"的消费者直接砍掉 3-4 MB 首屏。即便消费者继续用根 barrel（为了兼容），未来 tree-shaker 进步时也能摇得更彻底。

### 2. 🟡 在 `package.json` 声明 `sideEffects`

```json
{
  "sideEffects": ["**/*.css", "**/*.less", "**/*.scss"]
}
```

这是 ES Module tree-shaking 的基础卫生要求。**单独做这一项无效（已实测），但它是做 `exports` 字段后进一步 tree-shake 的必要条件**。建议和第 1 条同时做。

### 3. 🟡 `MarkdownEditor` 内部把重依赖动态 import

目前 `MarkdownEditor/index.js` 在首帧就静态 import 了 Slate、KaTeX、Mermaid 等——只要 `MarkdownEditor` 被 import（即便只是 barrel re-export 路径上），这些重依赖就进入 initial chunk。

把这些重依赖改为运行时动态 import（类似 `useAsyncLottieData` 的模式），能让"**即便消费者 import 了 MarkdownEditor**，这些依赖也进 lazy chunk"。

```js
// 在 MarkdownEditor 初始化时异步加载 Slate/Mermaid/KaTeX 扩展
const SlateEditor = await import('./vendor/slate-bundle');
```

### 4. 🔴 压缩 Lottie JSON 文件本身

`LoadingLottie/loading.json` 5.3 MB 远超健康 Lottie 动画体积（30-200 KB）。虽然这些 JSON 在 lazy chunk 里、不影响首屏，但会让"Lottie 第一次播放"等待几秒到十几秒。

优化工具：[LottieFiles Optimizer](https://lottiefiles.com/preview)、`.lottie`（dotLottie）格式、降低路径精度等。独立于前三条修复，但能显著改善 Lottie 动画的首次渲染体验。

## 下游在上游修复前可做的 workaround

鉴于实测 `sideEffects: false` 无效，下游仅剩的选项：

1. **Turbopack `resolveAlias` / webpack `NormalModuleReplacementPlugin`**：把 `@ant-design/agentic-ui/dist/MarkdownEditor` 等不用到的重模块 alias 到空 stub。前提是消费者确实不渲染它。
2. **patch-package**：手动 patch `dist/index.js`，移除 `export * from './MarkdownEditor'` 等 re-export 行。`postinstall` 保持持久。
3. **等上游**：第 1、3 条修复合并后，下游改成子路径 import，问题自然消失。

## 上游修复后的验证方法

作者合并 `exports` 字段版本后，消费者改 import 语句：

```diff
- import { TaskList } from '@ant-design/agentic-ui';
+ import { TaskList } from '@ant-design/agentic-ui/TaskList';
```

然后 `pnpm run analyze`，预期：

- 首屏 initial load 从 ~6 MB 降到 ~1-2 MB
- 最大 chunk 从 4.3 MB 降到 500 KB 级
- Slate / Three / Galacean / KaTeX / Mermaid 等关键字在 top 15 chunks 中**消失**

---

_issue 提交者：[@ruima-nyc](https://github.com/ruima-nyc)，实测数据来自一个正在生产的投研 SaaS 前端（~540 KB 的主业务代码体积）_
