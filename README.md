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

交互式 treemap 位于 `analyze-report/client.html`（由 `webpack-bundle-analyzer` 生成）。**GitHub 不会直接渲染 HTML**，请下载到本地浏览器打开。treemap 里占据主导的是：

- `@ant-design/agentic-ui/dist/Components/lotties/`
- `@ant-design/agentic-ui/dist/Components/Robot/lotties/`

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

### 1. 🟢 一行修复：在 `package.json` 声明 `sideEffects`

```json
{
  "sideEffects": ["**/*.css", "**/*.less", "**/*.scss"]
}
```

（保留 CSS 作为例外，避免样式文件被误摇掉。）

这一行改动就能让下游项目的 tree-shaker 放心摇掉未使用的 Lottie 子模块，预计可为大多数只用核心组件的消费者直接省下 ~16 MB。**建议优先发一个 patch 版本**，ROI 极高。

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

## 下游项目目前采用的 workaround

在 pnpm monorepo 里，修改 `pnpm-workspace.yaml`：

```yaml
packageExtensions:
  '@ant-design/agentic-ui':
    sideEffects: false
```

这只是下游打的补丁，并不理想——其他包管理器（npm、yarn）的消费者没有等价机制。根本解决还是需要上游在 `package.json` 里声明 `sideEffects`。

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
