# agentic-ui 打包体积问题最小复现

本仓库是一个最小可复现 demo，用于证明：在一个空白 Next.js 项目里**只 import `@ant-design/agentic-ui` 的任意一个符号**（这里用 `TaskList`），就会把 **~29 MB 的客户端 JS** 打进生产 bundle，其中绝大部分是**项目从未使用**的 Lottie 动画 JSON 资源。

## 环境

- Next.js 16.2.1（为了走 bundle-analyzer 用了 webpack 构建；Turbopack 构建下行为一致）
- React 19
- `@ant-design/agentic-ui@2.31.2`（截至 2025-04-24 的最新版本）
- Node 20+、npm 10+

## 实测数据

在本仓库执行 `npm run analyze`（仅一个 `<TaskList items={[]} />` 的 Hello World）产物如下：

```text
.next/static/chunks/                 29 MB 合计
├── 3852-....js                      4.3 MB   ← 最大单个 chunk
├── 0f56d3ab....js                   3.4 MB
├── 5e882335....js                   3.0 MB
├── ffddd451....js                   2.3 MB
├── 045af58f....js                   1.7 MB
├── 0ebcc8c7....js                   1.7 MB
├── 5defe2a0....js                   1.7 MB
├── 93cb7c55....js                   1.7 MB
├── 487a0d51....js                   897 KB
├── c970de4c....js                   545 KB
├── mermaid.d3d5dd68d27dea88.js      299 KB   ← 连 mermaid.js 都被带进来了
└── ... (~620 个 chunk)
```

构建日志中还会输出：

```
[Galacean Effects] Core version: 2.8.11.
[Galacean Effects] Player version: 2.8.11.
```

说明 Galacean Effects 动画运行时也被默认打进所有消费者的 bundle，不管消费者是否使用。

交互式 treemap 位于 `analyze-report/client-before-fix.html`（由 `webpack-bundle-analyzer` 生成）。**GitHub 不会直接渲染 HTML**，请下载到本地浏览器打开。treemap 里占据主导的是：

- `@ant-design/agentic-ui/dist/Components/lotties/`
- `@ant-design/agentic-ui/dist/Components/Robot/lotties/`

## 下游 workaround 实测：`sideEffects: false` **无效**

本仓库也实测了下文提到的"pnpm `packageExtensions` 注入 `sideEffects: false`"这个常见 workaround。结论：**完全不起作用，bundle 大小无任何变化。**

对比（同一个 demo，唯一差别是 `pnpm.packageExtensions` 注入了 `sideEffects: false` 并 `pnpm install --force`）：

| 指标 | 原始构建 | 加 `sideEffects: false` 补丁后 |
|---|---|---|
| `.next/static/chunks/` 合计 | 29 MB | **29 MB**（无变化） |
| 最大单个 chunk | 4.3 MB | 4.2 MB（仅文件 hash 字符差异） |
| chunks 数量 | ~190 | 190 |
| Top 8 chunk 大小序列 | 4.3/3.4/3.0/2.3/1.7×4 | 4.2/3.4/3.0/2.3/1.7×4（**完全一致**） |

原始产物见 `analyze-report/client-before-fix.html`；加补丁后产物见 `analyze-report/client-after-packageextensions.html`。

**解读**：`sideEffects: false` 只让 tree-shaker 放心删除**从未被 import 的**模块。但 Lottie 目录被拉进 bundle 的路径并不是"未被 import"——agentic-ui 内部某处（最可能是 `Components/index.js` 或 `MarkdownEditor` / `TaskList` 等组件的实现）**直接 import 了 Lottie 资源**作为加载/占位动画。tree-shaker 看到"有 import 就是在被使用"，`sideEffects` 声明救不了。

这意味着：**仅靠 `sideEffects` 修复上游是不够的**，必须配合下文"建议的修复"里的第 2 条（`exports` 子路径）或第 3 条（Lottie 运行时懒加载）才能真正让未使用 Lottie 的消费者不打包 Lottie。

## 复现步骤

```bash
npm install
npm run analyze
```

`analyze` 脚本会跑 `next build --webpack`，并在构建完成后自动打开浏览器展示 `client.html`（也可以手动打开 `.next/analyze/client.html` 或本仓库里已经 commit 的 `analyze-report/client.html`）。

## 整个项目对 agentic-ui 的使用

参见 `app/page.tsx`：

```tsx
import { TaskList } from '@ant-design/agentic-ui';
// ...
<TaskList items={[]} />
```

**这是全部**。没有任何一处 import `PeekLottie` / `DazingLottie` / `LoadingLottie` 等 Lottie 组件，也没有使用 MarkdownEditor、Robot 之类的大模块。

## 我们的根因分析

1. **`package.json` 缺少 `sideEffects` 字段。** Turbopack / webpack / rollup 的 tree-shaker 在没有该声明时会保守假设所有模块都有副作用，从而保留 barrel re-export 链路上的所有模块。

2. **根 barrel `dist/index.js` 全量 re-export**，包括 `Components/lotties/index.js`，后者又 re-export 了每一个 Lottie 组件，每个 Lottie 组件代码里又静态 `import lottieJson from './xxx.json'`。叠加第 1 条，只要 import 了本包的任何一个符号，整个 `lotties/` 目录就会被带进 bundle。

3. **未声明 `exports` 字段**，消费者没办法通过 `@ant-design/agentic-ui/TaskList` 这种子路径 import 绕开 barrel。

4. **单个 Lottie JSON 文件过大。** 比如 `LoadingLottie/loading.json` 解压后 5.3 MB，远超生产级 Lottie 动画的合理区间（10–500 KB）。这通常意味着 After Effects 导出时没有做任何优化。

## 建议的修复（按 ROI 排序）

### 1. 🟡 声明 `sideEffects`（必要但不充分）

```json
{
  "sideEffects": ["**/*.css", "**/*.less", "**/*.scss"]
}
```

这是 ES Module tree-shaking 的基础卫生要求，建议上游无论如何都加上。**但本仓库已实测：仅靠这一项下游仍然摇不掉 Lottie**（见上文"下游 workaround 实测"章节）。真正的收益要跟下面第 2 条或第 3 条配合才能体现。

原因：Lottie 资源**并非"无人引用"**，而是被 barrel 链上某个被使用的组件（推测是 `Components/index.js` 或 `MarkdownEditor` / `TaskList` 等）**显式 import** 过。tree-shaker 看到 import 就保留——`sideEffects: false` 只放行"没人用的模块"的摘除权，并不动"被用的模块"。

### 2. 🟢 新增 `exports` 字段，支持子路径 import

```json
{
  "exports": {
    ".": "./dist/index.js",
    "./MarkdownEditor": "./dist/MarkdownEditor/index.js",
    "./TaskList": "./dist/Components/TaskList/index.js",
    "./ToolUseBar": "./dist/Components/ToolUseBar/index.js",
    "./Robot": "./dist/Components/Robot/index.js",
    "./lotties/*": "./dist/Components/lotties/*/index.js"
  }
}
```

这样消费者可以 `import { MarkdownEditor } from '@ant-design/agentic-ui/MarkdownEditor'`，彻底不碰根 barrel。

### 3. 🟡 将 Lottie JSON 改为运行时懒加载

目前（推断）：

```js
import lottieJson from './loading.json';
export default function LoadingLottie() { /* 使用 lottieJson */ }
```

改为：

```tsx
export default function LoadingLottie() {
  const [data, setData] = useState<unknown>(null);
  useEffect(() => {
    import('./loading.json').then((m) => setData(m.default));
  }, []);
  if (!data) return null;
  // ...
}
```

更彻底的做法：把 Lottie JSON 托管到 CDN，组件内 `fetch()` 拉取——这样即便消费者使用了 Lottie 组件，JSON 也不进 bundle。

### 4. 🔴 独立优化：压缩 Lottie 文件本身

5.3 MB 的加载动画远超正常范围（健康 Lottie 通常 30–200 KB）。常见优化：

- [LottieFiles Optimizer](https://lottiefiles.com/preview)、`lottie-api`、`dotlottie` 等工具压缩
- 降低路径精度（4 位小数 → 2 位）
- 移除嵌入的图层/图片资源
- 考虑使用 dotLottie（`.lottie`，zip 打包格式），体积通常可再减 50%+

即使只做这一条，预期 16 MB → 2 MB 以下。

## 下游可行的 workaround（鉴于 `sideEffects` 补丁无效）

既然本仓库已经实测证明 `packageExtensions: sideEffects: false` 不起作用，下游若想在上游修复前就减体积，可选路径有：

1. **构建器 alias / module replacement**（推荐）。通过 webpack `NormalModuleReplacementPlugin` 或 Turbopack `resolveAlias`，把 `@ant-design/agentic-ui/dist/Components/lotties/**` 和 `.../Robot/lotties/**` 指向一个空 stub 模块。**前提是消费者确实不渲染任何 Lottie 组件**，否则运行时会报错。

   Turbopack 示例（Next 16 `next.config.mjs`）：
   ```js
   turbopack: {
     resolveAlias: {
       '@ant-design/agentic-ui/dist/Components/lotties': './stubs/empty-lottie.js',
       '@ant-design/agentic-ui/dist/Components/Robot/lotties': './stubs/empty-lottie.js',
     },
   },
   ```

2. **patch-package**。手动 patch `@ant-design/agentic-ui` 的 `dist/index.js`，删除 `export * from './Components/lotties'` 等 re-export 行。跨重装持久化需要 `patch-package` + `postinstall`。

3. **只能等上游**。根本解决见下面"建议的修复"第 2、3 条。

## 上游修复后的验证方法

作者发布新版本后，消费者只需：

```bash
npm install @ant-design/agentic-ui@latest
npm run analyze   # 或 next build --webpack
```

预期在 treemap 中：

- `dist/Components/lotties/` 整个目录消失
- `dist/Components/Robot/lotties/` 整个目录消失
- 生产产物规模从 ~29 MB 降到 ~2 MB 量级（仅保留实际使用的组件及其必要依赖）

---

_issue 提交者：[@ruima-nyc](https://github.com/ruima-nyc)，来自实际生产项目的 bundle 排查。_
