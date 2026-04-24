# agentic-ui 打包体积问题复现与修复验证

> **TL;DR**：2025-04 我们在生产项目里发现 `@ant-design/agentic-ui@2.31.2` 只要 import 任意一个符号（如 `TaskList`），就会把整个 `MarkdownEditor` 依赖链（Slate + Markdown + Three.js + Galacean Effects + Lottie + KaTeX）拖进首屏 ~6 MB initial chunk。作者在收到本仓库反馈后**当天发布 2.31.3**，补上了 `sideEffects` + `exports` 字段。实测升级后首屏从 **6.12 MB → 1.12 MB，-82%**；全部 chunks 从 **29 MB → 3.8 MB，-87%**。消费者**无需改 import 语句**，升级即享收益。

## 实测数据一览

Demo：一个 Next.js 16.2.1 + React 19 的 Hello World，整个项目**唯一**的 agentic-ui 使用点是 `<TaskList items={[]} />`。`npm run analyze` 用 webpack 构建配 `@next/bundle-analyzer` 产出产物。

| 版本 / import 方式 | 首屏 initial load | 最大 chunk | 全部 chunks（含 lazy） | chunks 数量 | analyzer HTML |
|---|---|---|---|---|---|
| **2.31.2** 原始 barrel import | 6.12 MB | 4.33 MB | 29 MB | 190 | `analyze-report/client-v2.31.2-barrel.html` |
| **2.31.2** + `sideEffects:false` 下游补丁 | 6.12 MB | 4.33 MB | 29 MB | 190 | `analyze-report/client-v2.31.2-barrel-with-sideeffects-patch.html` |
| **2.31.3** barrel import（不改代码） | **1.12 MB** | 317 KB | 3.80 MB | 19 | `analyze-report/client-v2.31.3-barrel.html` |
| **2.31.3** subpath import（可选） | 1.12 MB | 317 KB | 3.77 MB | 19 | `analyze-report/client-v2.31.3-subpath.html` |

观察：

- **2.31.2 的下游 `sideEffects:false` 补丁（通过 `pnpm.packageExtensions` 注入）完全无效**——产物与原始构建逐字节等价。这也是为什么上游修复必须发生在 package.json 层面。
- **2.31.3 的修复对 barrel import 和 subpath import 效果完全一致**——下游不需要改任何 import 语句就能享受全部收益。subpath import 是锦上添花（避免未来意外引入新的重型依赖），不是必须。
- **首屏 −82%**、**全部 chunks −87%**、**chunks 数量 190 → 19**（约 −90%）。

交互式 treemap HTML 已 commit 到 `analyze-report/` 目录下。GitHub 不会直接渲染 HTML，请下载到本地浏览器打开对比。

## 本仓库的时间线

1. **2025-04**：生产项目的 `/ai` 路由首屏 ~5 MB，排查后定位到 `@ant-design/agentic-ui`
2. 尝试下游常见的 `packageExtensions: sideEffects: false` 补丁 → **实测无效**
3. 建立本 repro 仓库 + 写 issue
4. **几小时内作者发布 2.31.3**，加上 `sideEffects` 和 `exports` 字段
5. 实测升级后首屏 −82% ✅

非常感谢作者对 issue 的快速响应。本仓库保留所有历史构建产物（包括"修复无效"的对比数据）以供工程档案和后续类似场景参考。

## 原始问题的根因回顾（2.31.2 及之前）

### 真凶：barrel re-export + 缺 `sideEffects` 声明

1. **根 `dist/index.js` 是全量 barrel**，顶层做了 `export * from './AgenticLayout'` / `export * from './MarkdownEditor'` / `export * from './ToolUseBar'` / `export * from './Workspace'` 等。对打包器来说，`TaskList` 和 `MarkdownEditor` 共享同一条 import 链——即便消费者只 import `TaskList`，webpack/Turbopack 也要保留整个 barrel 图。

2. **`MarkdownEditor` 在自身实现里静态 import 了重型依赖**：Slate（富文本）、Markdown 解析、KaTeX、Mermaid、`@galacean/effects` Player、Three.js——这些全都是同步 import。只要 `MarkdownEditor` 被 barrel 链接到，它的依赖链整个跟来。

3. **`package.json` 未声明 `sideEffects`**——tree-shaker 保守保留所有 barrel re-export，即便消费者完全不使用这些符号。

4. **未声明 `exports` 字段**——消费者无法写 `import { TaskList } from '@ant-design/agentic-ui/TaskList'` 这种子路径精确 import，只能走根 barrel。

### 上游本来就做对的地方：Lottie JSON 是异步加载的

源码 `Components/lotties/*/index.js` 里：

```js
var loadJson = useMemo(function() {
    return function() {
        return import("./loading.json");  // ← 动态 import，会被打包器拆到 lazy chunk
    };
}, []);
var animationData = useAsyncLottieData(loadJson);
```

这让 5 MB+ 的 `loading.json` 不进首屏 chunk，只在 Lottie 组件真正被渲染时才下载。排查过程里一度误以为"Lottie 被塞进主 bundle"——实际上 bundle-analyzer treemap 里出现 Lottie JSON 并不等于"首屏加载"，它们绝大多数在 lazy chunk。真正污染首屏的是 `MarkdownEditor` 的**运行时代码**（Slate/Three/Galacean 等），不是 Lottie 资源。

## 2.31.3 作者的修复

作者在 2.31.3 的 `package.json` 加了：

```json
{
  "sideEffects": ["**/*.css", "**/*.less", "**/*.scss"],
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "default": "./dist/index.js"
    },
    "./MarkdownEditor": { ... },
    "./TaskList": { ... },
    "./ToolUseBar": { ... },
    "./Components/Robot": { ... },
    "./ReadonlyMarkdownEditorView": { ... },
    "./dist/*": "./dist/*",
    "./package.json": "./package.json"
  }
}
```

**起关键作用的是 `sideEffects`**。它允许 webpack / Turbopack 从 barrel 图中摇掉"被 export 但没被下游实际使用"的子模块。实测这一行改动让 barrel import 的下游也能直接享受 82% 的首屏瘦身。

`exports` 字段是双保险：
- 让有意识的下游可以写 `import { TaskList } from '@ant-design/agentic-ui/TaskList'`，保证未来不会因为根 barrel 新增重型组件而"被动增肥"
- 把 `MarkdownEditor` 等大组件明确命名为独立入口，下游有清晰的 public API 边界

## 如何复现和验证

### 验证修复后的产物

```bash
pnpm install   # 装的是 2.31.3
pnpm run analyze
```

`analyze` 脚本会跑 `next build --webpack`，构建完成后打开浏览器展示 webpack-bundle-analyzer treemap。期望：

- 首屏 chunks 合计 ~1 MB
- 最大 chunk < 400 KB
- Slate / Three / Galacean / KaTeX / Mermaid 等关键字不应再出现在首屏 top chunks 中

### 复现 2.31.2 的原始问题

将 `package.json` 里的 `"@ant-design/agentic-ui"` 版本锁到 `"2.31.2"`，`rm -rf node_modules pnpm-lock.yaml .next && pnpm install && pnpm run analyze`。或直接查看已经 commit 的 `analyze-report/client-v2.31.2-barrel.html`。

## 给作者的其他建议（可选，非紧迫）

### 独立优化：Lottie JSON 文件本身体积

`LoadingLottie/loading.json` 5.3 MB 远超健康 Lottie 动画体积（30-200 KB）。虽然这些 JSON 在 lazy chunk 里、不影响首屏，但会让 "Lottie 第一次播放" 等待几秒到十几秒。可考虑：

- 用 [LottieFiles Optimizer](https://lottiefiles.com/preview) 或 `.lottie`（dotLottie）格式压缩
- 降低路径精度（4 位小数 → 2 位）
- 评估移除嵌入图层/位图资源

### 3D 引擎 peer dep 版本

`@react-three/fiber@8.18.0` 的 peer dep 要求 `react@">=18 <19"`，和 `react@19` 不兼容（`pnpm install` 会 warn 但仍允许安装）。升级 `@react-three/fiber@9.x` 即可支持 react@19。

---

_实测与 issue 提交者：[@ruima-nyc](https://github.com/ruima-nyc)，数据来自一个生产的投研 SaaS 前端项目。_
