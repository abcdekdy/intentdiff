# IntentDiff

**AI 代码可视化故事线速审工具** —— 3 分钟看清 AI 写的代码有没有偏离你的原本意图，不用逐行翻几百行 Git Diff。

---

## 为什么做这个工具？

AI 编程时代最大的瓶颈已经不是“写代码”，而是 **“验证与意图对齐（Intent Alignment）”**：

* AI 30 秒吐出 500 行代码，人逐行 review 要 30 分钟；
* 最隐蔽的不是语法 Bug，而是 **意图漂移（Intent Drift）**——代码能跑、测试能过，但 AI 悄悄做了你不认同的偷懒决策（例如把你要求的 Redis 锁降级成本地 `Map`、用 `catch` 静默吞掉支付超时、甚至改旧单测断言来骗过 CI）。

**IntentDiff** 采用 **「确定性静态分析骨架 + 故事线卡片速审 + 返工 Prompt 闭环」** 来解决这个问题：

1. **零配置即可离线运行**：内置确定性静态分析雷达，不依赖任何 API Key 也能把真实 Git Diff 重组成按风险降序排列的故事章节。
2. **破除“用 AI 审 AI”的信任悖论**：所有代码切片和风险高亮都严格锚定真实 `git diff` 的 `hunkId` 与行号；即使启用 LLM 编排模式，系统也会自动丢弃 LLM 编造的 `hunkId`、兜底补齐被 LLM 遗漏的 diff，并禁止 LLM 降级确定性高危告警。
3. **极低认知负担的故事线卡片（Story Card Flow）**：
   * 并排对比 **「AI 声称 / 提交摘要」** vs **「确定性静态分析 + 意图实测」**；
   * 展示精确的 **微 Diff 切片** 与 **爆炸半径（被项目内多少文件引用）**；
   * 支持键盘极速过审（`K/J` 切章、`A` 认可、`R` 打回、`C` 一键复制结构化返工 Prompt）。

---

## 快速开始

环境要求：Node.js `>= 20` 和 `git`。

```bash
git clone https://github.com/abcdekdy/intentdiff.git
cd intentdiff
npm install
npm run build
```

### 1. 立即体验内置真实 Diff 演示（零配置）

```bash
npm run demo
```

这会把内置的 **PR #142（订单退款加分布式锁与幂等性）** 真实统一 Diff 送进完整的解析器与静态雷达，并自动在浏览器打开故事线速审界面。

### 2. 审查你本地任意 Git 仓库的真实改动

```bash
# 审查当前仓库未提交改动（Working Tree + Staged）
node dist/src/cli.js --repo /path/to/your-repo --intent "给订单退款加 Redis 分布式锁和幂等，不要改旧单测"

# 审查最近一次提交
node dist/src/cli.js --repo /path/to/your-repo --range HEAD~1..HEAD

# 从 PRD / 设计文档读取原始意图
node dist/src/cli.js --repo /path/to/your-repo --intent-file ./PRD.md
```

### 3. 可选：开启 BYOK LLM 语义编排

支持任意 OpenAI 兼容接口（OpenAI / DeepSeek / OpenRouter / Ollama）、Google Gemini 和 Anthropic Claude，代码始终在本地处理，API Key 仅保存在当前本地进程内存：

```bash
# 方式一：通过环境变量自动识别
# OPENAI_API_KEY / DEEPSEEK_API_KEY / GEMINI_API_KEY / ANTHROPIC_API_KEY
export DEEPSEEK_API_KEY="sk-..."
node dist/src/cli.js --demo

# 方式二：直接在网页右上角「⚙️ 数据源 / LLM」抽屉里切换数据源与配置模型
```

---

## 确定性静态分析雷达（V0.1 内置规则）

| 规则 ID | 捕获的典型 AI 偷懒 / 越界行为 |
| :--- | :--- |
| `TEST_ASSERTION_TAMPERED` | 修改原有测试文件中的旧断言（例如把 `toBe(502)` 改成 `toBe(200)` 迎合错误实现） |
| `SILENT_CATCH` | 新增 `catch`/`except` 吞掉异常、删除原有 `throw` 并直接返回正常对象 |
| `LOCAL_STATE_DEGRADATION` | 原始意图要求 Redis/分布式/持久化，代码却降级为进程内 `new Map()`/`Set` |
| `TYPE_OR_LINT_ESCAPE` | 引入 `as any`、`@ts-ignore`、`eslint-disable`、`# type: ignore` 绕过检查 |
| `OUT_OF_SCOPE_SENSITIVE_FILE` | 触碰原始意图未提及的鉴权中间件、数据库迁移、依赖清单或全局配置 |
| `BLAST_RADIUS` | 通过 `git grep` 统计改动文件在项目中的引用数量，标出波及范围 |

---

## 项目结构

```text
intentdiff/
├── src/
│   ├── cli.ts        # CLI 入口、参数解析与浏览器启动
│   ├── server.ts     # 本地 HTTP 服务与 /api/review、/api/reanalyze 接口
│   ├── analyzer.ts   # 分析主管线（Git / Demo → 静态雷达 → 故事编排）
│   ├── git.ts        # 统一 Diff 解析器（生成可验证 hunkId）与引用计数
│   ├── radar.ts      # 确定性静态分析雷达与爆炸半径计算
│   ├── composer.ts   # 离线启发式编排 + BYOK LLM 编排与防幻觉 Grounding 校验
│   ├── demo.ts       # 内置 PR #142 真实统一 Diff 演示数据
│   └── types.ts      # 核心领域模型定义
├── web/              # 零构建依赖的方案 C（故事线卡片速审）前端
├── test/             # Node 原生单元测试与集成测试
└── package.json
```

---

## 运行测试

```bash
npm test
```

---

## Roadmap

* [x] **V0.1**：本地 CLI + 真实 `git diff` 解析 + 5 条核心静态雷达规则 + 方案 C 故事线卡片 UI + BYOK LLM（含防幻觉 Grounding 校验）+ 结构化返工 Prompt 导出
* [ ] **V0.2**：接入 `web-tree-sitter` 符号级 AST 分析、SSE 流式逐章渲染、多轮返工增量复审
* [ ] **V0.3**：封装为 **MCP Server**，让 Claude Code / Cursor / Antigravity 写完代码后自动弹窗速审并直接回收打回意见

---

## License

MIT
