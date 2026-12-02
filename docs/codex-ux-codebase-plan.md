# IssueLens 交互逻辑重构与代码库检查能力升级计划

> **本步目标**：先彻底重构**产品交互逻辑（DeepWiki 式“全量 Open Issues 预生成完成后进入” + GitHub 式列表页/详情页两级清晰结构）**，并给 Worker / Pi Agent 补齐**真实可插拔的代码库检查能力**（支持浅克隆固定 SHA 代码检索、Manifest 检查、多语言依赖图与可选 `codegraph` 外部插件），**全界面与 AI 输出统一使用简洁英文**。
>
> **工程纪律保持不变**：
> - 100% 基于单一 OceanBase 标准 SQL + 原生 `VECTOR(1024)` HNSW（不引入 Neo4j / Redis / 外挂向量库）；
> - 严禁 `any`、严守 5 包单向依赖与模块数据所有权边界（`pnpm typecheck && pnpm check:boundaries` 必过）；
> - 只在系统边缘解析输入，禁止模块内部重复防御检查与吞错 `try/catch`；
> - 严禁覆盖已有 `.env`（保留 `deepseek-flash`、`GITHUB_TOKEN`、`qwen3-embedding:0.6b` 配置）或删 OceanBase 数据卷。

---

## 1. 核心交互逻辑重构（DeepWiki 预生成 + GitHub 两级页面）

### 1.1 只聚焦 Open Issues 的 DeepWiki 式完整分析流水线
当前扫描拉取了 `state=all` 把几百条已关闭旧 Issue 混进主列表，且导入后还要人工逐条点 `Deep Review`，体验割裂。改为：

1. **抓取范围明确区分**：
   - **Open Issues（全量）**：分页拉取仓库**全部 `state=open` Issues**（排除 PR），作为本快照的主分诊与审查对象（在 `issue_versions` / `snapshot_issues` 中保留 `issue_state: "open" | "closed"`，或仅把 open issues 放进默认分诊视图）；
   - **历史参考（可选、受限）**：可额外拉取最近少量已关闭 Issue/PR 摘要（如最近 50 条）仅作历史重复/修复线索参考，**绝不混入 Open Issues 待办列表**。
2. **一键全量预生成流水线（DeepWiki 模式）**：
   - 用户输入 GitHub URL 点击 `Analyze Repository` 后，如果该仓库尚无已完成的分析快照，页面进入清晰的 **Repository Analysis Progress** 视图，实时展示分阶段进度（由 `tasks` / `task_attempts` 的结构化进度阶段驱动）：
     1. `1. Fetching open issues & codebase snapshot`（拉取全部 Open Issues + 固定 `headSha` 浅克隆代码库）
     2. `2. Indexing codebase graph & OceanBase embeddings`（运行代码库插件提取模块/文件/测试依赖图 + Qwen3 向量化写入 OceanBase）
     3. `3. Clustering duplicates & tagging open issues`（OceanBase HNSW 粗召回 + DeepSeek 精判聚类、总结与初始打标）
     4. `4. Reviewing open issues with codebase evidence`（批量并发上限可控地自动完成全部/首批 Open Issues 的 Pi 代码检查审查，默认并发 `2~3`，可配置上限如全量 open issues 或每批推进，全部完成后自动进入工作台）
   - 完成后自动跳转至工作台，**打开每一条 Open Issue 都已经有现成的 AI Review、代码证据、标签建议与关联文件**，不再让用户面对空壳逐条手动点按钮（单条详情页仍保留 `Re-run Review` 按钮按需重跑）。

### 1.2 彻底简化为 GitHub + DeepWiki 两级清晰页面（消除冗杂分屏）
放弃当前“左窄栏挤满 Filter + 右栏上下堆叠 Report / Issue / Files / Graph”的拥挤排版，改为清晰的两级结构：

1. **顶部极简栏（单行，纯英文）**：
   - 左侧：`IssueLens` 品牌 + 仓库 URL 输入框 + `Analyze` 按钮；
   - 右侧：紧凑的仓库切换下拉（支持删除不需要的仓库）+ `System Status` 抽屉（收纳 OceanBase 4.3.5.6 版本、快照切换、向量数、任务账单）。
2. **左侧精简导航栏（固定 `220px`，像 DeepWiki / GitHub 侧栏，不再放长议题列表！）**：
   - **Views**（单行带数字角标）：
     - `Open Triage`（默认：隐藏 `useless` 并折叠重复簇）
     - `Duplicate Clusters`
     - `Missing Tests`
     - `Low Signal`
     - `All Open`
   - **Modules**（DeepWiki 风格仓库模块目录）：
     - 列出 AI + 代码图谱识别出的模块（如 `cli`、`indexer`、`mcp`、`auth`），点击即筛选该模块下的 Open Issues，并在列表顶部显示该模块的一句话职责与测试覆盖率摘要。
3. **主视区（宽敞单主区，在「List View」和「Detail View」之间切换，完全模仿 GitHub Issues）**：
   - **List View（GitHub Issues 列表页）**：
     - 顶部一行干净的筛选工具栏：`Search issues...` 输入框 + `Label` 下拉 + `Status`（`Verified / Partial / Insufficient Evidence`）下拉；
     - 下方是宽敞、呼吸感充足的 GitHub Issues 列表行：
       - 左侧：状态圆点 + **加粗标题** + 紧随其后的精简彩色 Label pills（最多展示关键标签，视觉整洁）；若为重复簇，标题旁附一个蓝色胶囊 `4 merged` 并在第二行展示一行简短的英文簇总结；
       - 右侧：对齐展示 `#issueNumber` + AI 审查结论徽章（`Verified` / `Partial` / `Needs Info`）+ 关联文件数（如 `3 files`）。
   - **Detail View（点击任意 Issue 进入标准 GitHub Issue Detail 两栏页）**：
     - 顶部面包屑：`← Back to Issues` + `#5 Codegraphe does not work under Node v24.` + 右侧 `Re-run Review` 按钮 +（若有多份历史报告）`History (N)` 下拉；
     - **主栏（左 `70%`）**：
       1. **Duplicate Cluster Callout**（若属于重复簇）：展示英文总结与可点击跳转的簇内成员；
       2. **AI Review & Code Evidence Card**（直接默认展示最新一份完整审查结果，无需先点 `Latest Report` 再跳出来！）：结论徽章 + 英文分析总结 + 明确列出找到的代码证据卡片（`package.json (L12–L28)`、`src/...` 可展开代码与高亮引用行）+ 重复候选与未决缺口（精简为清晰条目列表，不再堆大段中文废话）；
       3. **Original Issue Body**：折叠或紧跟在下方呈现原始 Issue 内容，保持清晰阅读体验。
     - **右侧元数据栏（右 `30%`，标准 GitHub Issue Sidebar 风格）**：
       1. **Labels**：紧凑标签区（实心已确认 + 虚线 AI 建议一键 `✓` 采纳 / `×` 移除 + `Accept all` + `+ Add label`）；
       2. **Module & Related Code**：DeepWiki 模块简介 + OceanBase 召回/图谱关联的源码与测试文件列表（点击预览该固定 SHA 代码片段）；
       3. **Maintainer Decision**：简洁的 `Accept / Override / Reject` + `Rationale` 复核台（完整保留 409 冲突保护与草稿保留）；
       4. **Knowledge Graph & Similar Issues**：紧凑折叠项，按需展开查看图谱与相似历史议题。

---

## 2. 可插拔的代码库检查能力（`apps/worker/src/codebase/`）

彻底解决实测 `colbymchenry/codegraph` 时出现的“AI 想读 `package.json` 查 Node 引擎版本与 `tree-sitter` 依赖却完全查不到，只能返回 `unknown`”问题：

### 2.1 固定 SHA 浅克隆只读工作区（`checkout.ts`）
- Worker 在扫描或审查真实仓库时，将目标仓库在固定 `headSha` 下浅克隆/复用到本地只读缓存目录（如 `/tmp/issuelens-repos/<owner>__<repo>/<sha>`，通过 `git clone --depth=1` 或 `git fetch --depth=1 origin <sha>`，不依赖逐文件调 GitHub REST API，且受单仓库磁盘上限保护与只读路径穿越检查）；
- 离线演示仓使用内存虚拟只读文件系统适配同一套接口。

### 2.2 模块化插件接口（`CodebasePlugin`）
在 `apps/worker/src/codebase/plugin.ts` 定义清晰窄接口，便于后续按语言或工具扩展而不牵连主流程：
```ts
export interface CodebasePlugin {
  readonly id: string;
  /** 扫描阶段：向 OceanBase 知识图谱贡献文件/符号/依赖/测试边 */
  index?(ctx: CodebaseContext): Promise<CodebaseGraphContribution>;
  /** 审查阶段：向 Pi Agent 暴露只读代码检查工具 */
  tools?(ctx: ReviewToolContext): AgentState["tools"];
}
```

第一批落地 **3 个高内聚插件**（通过 `apps/worker/src/codebase/registry.ts` 统一装配）：

1. **`CoreRepoPlugin`（内置必选，零原生编译依赖，覆盖全部语言）**：
   - **修复文件索引盲区**：`isIndexableFile` 除源码与测试文件外，**显式纳入项目清单与配置文件**（`package.json`、`tsconfig.json`、`Cargo.toml`、`pyproject.toml`、`go.mod`、`pom.xml`、`build.gradle`、`Dockerfile`、`Makefile`、`.github/workflows/*.yml`），写入 `graph_entities` 与 `file_embeddings`；
   - **新增 Pi 只读代码检查工具**（全部接入 `BudgetTracker` 限额与 `task_evidence_reads` 证据台账登记）：
     - `list_files(dir?, pattern?, limit?)`：列出固定 SHA 仓库的目录结构与匹配文件（让 AI 立刻知道仓库里有哪些文件）；
     - `search_code(query, pathPrefix?, limit?)`：在固定 SHA 浅克隆目录内做受限文本/正则搜索，返回命中文件路径、行号与上下文片段（并可直接登记 `source_span` 证据！）；
     - `inspect_manifests()`：自动汇总仓库的 `package.json`（含 `engines`、`dependencies`、`peerDependencies`、`scripts`）、`pyproject.toml`、`Cargo.toml`、`go.mod` 等关键元数据，彻底解决依赖/版本兼容类 Issue 查不到配置的痛点；
     - 保留并强化 `read_source_span(path, start, end)`：优先从固定 SHA 本地只读工作区读取（更快、无 GitHub API 限流），计算真实 Git `blobSha` 并登记 `evidence_id`。
2. **`StaticImportGraphPlugin`（内置必选，轻量多语言依赖与测试覆盖图谱）**：
   - 在扫描阶段对常见语言（TS/JS `import/require`、Python `import/from`、Go `import`、Rust `use/mod`）做静态相对导入解析与测试文件配对（如 `foo.test.ts` / `test_foo.py` / `foo_test.go` → `foo.*`），将真实的 `file -> imports -> file` 和 `test -> covers -> file` 边写入 OceanBase `graph_edges`，让“有没有测试、关联哪些文件”基于真实代码结构而非猜测！
3. **`CodegraphPlugin`（可选外部插件，原生适配 `@colbymchenry/codegraph` 等外部代码图谱工具）**：
   - 通过环境变量 `CODEGRAPH_BIN`（可选，默认关闭/自动探测）接入 `@colbymchenry/codegraph` CLI（或其他兼容外部代码图谱分析器）；
   - 当环境存在该二进制且执行成功时，调用其构建/查询符号定义与调用图（`find_symbol` / `get_symbol_references`），把高价值符号调用关系补充进 Pi 工具与 OceanBase 图谱；若未安装或因 Node 版本不兼容执行失败，**自动静默降级到 `CoreRepoPlugin + StaticImportGraphPlugin` 并记录插件状态，绝不阻塞扫描或 Docker 构建**。

---

## 3. 全英文统一（UI + AI Prompt）

- 将 `apps/worker/src/scan/module-map.ts`、`apps/worker/src/triage/cluster-tagger.ts`、`apps/worker/src/review/runner.ts`、`apps/worker/src/review/loop.ts` 的全部 system prompt 与输出指示统一为 **concise, technical English**，要求 DeepSeek 输出英文总结、英文理由、英文缺口说明与英文模块职责，彻底消除英文 UI 里面出现大段中文报告的违和感；
- 离线演示仓 `apps/worker/src/scan/fixture.ts` 与 `replay.ts` 同步统一为英文（保持高质量多模块演示数据）；
- `apps/web/` 保持 100% 英文界面，删除任何残留中文文案。

---

## 4. 验收标准（实测 `colbymchenry/codegraph` 必须达标）

1. **代码与测试门禁**：
   - `pnpm typecheck`、`pnpm check:boundaries`、`pnpm test`、`pnpm --filter @issuelens/web build`、`pnpm --filter @issuelens/api test:db` 全部通过；
   - 新增插件单元测试：验证 `list_files`、`search_code`、`inspect_manifests`、`StaticImportGraphPlugin`（导入边与测试覆盖边）、`CodegraphPlugin` 可用/不可用降级，以及 `BudgetTracker` 对新工具字节上限的严格约束；
   - 更新 `tests/e2e/browser.ts` 覆盖新的 **List View → Detail View（`← Back to Issues`）**、左侧 Views/Modules 导航与 DeepWiki 进度闭环。
2. **真实仓库端到端实测（必须实际跑通 `https://github.com/colbymchenry/codegraph`）**：
   - 重新扫描 `colbymchenry/codegraph`：仅聚焦 **open issues**，生成非空的模块列表、文件向量（含 `package.json` 等）、真实 `imports / covers` 图谱边、聚类与标签；
   - 检查实测的 Node v24 / tree-sitter 相关 Issue（如 `#5`）：Pi Agent 必须能通过 `inspect_manifests` / `search_code` / `read_source_span` 真实读取到仓库中的 `package.json` 及相关源码文件并给出带真实行号引用的英文审查报告，不再出现“两轮返回空结果、读不到 `package.json`”的情况；
   - 重建并验证 `docker compose up -d --build api worker web`。
