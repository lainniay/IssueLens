# IssueLens 项目三人分工方案

本文档明确 **IssueLens** 项目的三人代码独占范围、核心职责、跨模块协作约定及工作量评估，便于团队开展研发协作、课程报告撰写与结题答辩汇报。

---

## 一、总体分工与工作量总览

| 成员 | 独占范围（精确到目录） | 文件数 | 核心逻辑行数<br>（TS/SQL/Shell/YAML） | 总行数<br>（含 CSS/JSON） | 工作量评估 |
| --- | --- | ---: | ---: | ---: | --- |
| 成员 A<br>OceanBase 与后端 API | `packages/contracts/`、`apps/api/`、`scripts/`、`evals/` | 70 | 5,231 | 5,847 | 核心主干：7 份迁移、8 模块 SQL 事务、HNSW 检索与评测 |
| 成员 B<br>Worker 与 AI 审查引擎 | `apps/worker/`（整包） | 29 | 3,519 | 3,544 | 行数略少但算法/AI 复杂度最高（浅克隆、静态导入图、向量化、聚类、Pi Agent 循环与预算熔断） |
| 成员 C<br>Web 前端、SDK 与容器部署 | `packages/api-client/`、`apps/web/`、`deploy/docker/`、`compose.yaml`、`tests/`、根目录配置文件（`package.json` 等） | 46 | 4,904<br>（扣 343 行 SVG 图标约 4,560） | 7,393<br>（含 2,330 行 CSS） | 全栈表现层 + 统一 SDK + Docker 编排 + 端到端集成验收 |

> **统计口径说明**：上述统计排除空占位文件（`.gitkeep`）、本地环境凭据（`.env`）、依赖锁文件（`pnpm-lock.yaml`）、本地运行数据（`data/`）及项目文档目录（`docs/`、`README.md`）。成员 C 的根目录配置文件涵盖工作区与构建脚手架（`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`tsconfig.json`、`.env.example`、`.dockerignore`、`.gitignore`、`compose.override.yaml`）。

---

## 二、各成员详细职责与核心交付物

### 成员 A：OceanBase 数据层、契约与后端 API

- **独占目录**：
  - `packages/contracts/`：全系统共享的 Zod Schema、ID 规范、错误码与前后端/Worker 接口契约。
  - `apps/api/`：Hono HTTP 服务、OceanBase 连接池与迁移器、7 份 SQL 迁移脚本、8 个领域仓储模块（`repositories`、`issues`、`retrieval`、`graph`、`tasks`、`reviews`、`triage`、`settings`）、17 个业务用例（`usecases/`）及数据库工作流集成测试。
  - `scripts/`：OceanBase 初始化脚本（`finish-oceanbase-init.sh`）、HNSW 向量索引冒烟验证（`smoke-oceanbase-hnsw.ts`）以及静态包依赖与 SQL 表归属检查器（`check-boundaries.ts`）。
  - `evals/`：重复议题公开评测集（`dataset/issue-pairs.json`）、评测运行脚本（`run-eval.ts`）与实测报告（`latest-report.md`）。
- **核心技术与交付亮点**：
  - 基于 **OceanBase CE 4.3.5.6** 单库多模架构，统一承载关系型表、1024 维 HNSW 向量索引、代码知识图谱与持久化租约任务队列。
  - 事务内严格校验：拦截跨尝试、伪造编号与越界行号证据（返回 `HTTP 422`），通过乐观锁防护并发复核覆盖（返回 `HTTP 409`）。
  - 完成关键词基线、精确向量与 HNSW 近似检索的 `Recall@5`、`Overlap@5`、P95 延迟与 `EXPLAIN` 执行计划对比评测。

### 成员 B：Worker 异步执行器与 AI 审查引擎

- **独占目录**：
  - `apps/worker/`（整包），涵盖以下子模块及对应单元测试：
    - `src/scan/`：GitHub 仓库 `open` 议题与元信息拉取（零源码正文读取）、模块映射与离线演示数据夹具（`fixture.ts`）。
    - `src/codebase/`：固定 Commit SHA 下的本地浅克隆缓存管理、文件读取、TypeScript AST 静态导入图解析与代码知识图谱构建。
    - `src/indexing/`：本地 Ollama（`qwen3-embedding:0.6b`）与离线回退的 1024 维向量生成。
    - `src/triage/`：基于相似召回结果的重复议题聚类、共因总结与建议标签生成。
    - `src/review/`：Pi Agent 受控审查循环、只读源码/事件/CI 取证工具、硬性预算熔断（最多 6 轮、12 文件、96 KB 源码）以及冻结回放机制。
    - `src/jobs/`：后台任务轮询守护进程（`daemon.ts`）、租约心跳续期与异常重试/失败上报。
- **核心技术与交付亮点**：
  - 实现“扫描阶段零源码读取 + 审查阶段按需取证”的两阶段分析流水线，避免全仓上下文溢出与模型幻觉。
  - 在只读沙箱与硬预算约束下输出可追溯的证据编号，线索不足时显式输出 `unknown` 结论。

### 成员 C：Web 前端工作台、统一 SDK、容器部署与集成验收

- **独占目录**：
  - `packages/api-client/`：基于 `packages/contracts/` 封装的类型安全 HTTP 客户端，包含供前端使用的 `public-client.ts`、供 Worker 使用的 `worker-client.ts` 及统一传输层 `transport.ts`。
  - `apps/web/`：React 19 + Vite 单页工作台，包括仓库导入与分析进度、Open Triage 重复簇折叠视图、模块过滤、固定 Commit 源码高亮预览、知识图谱可视化、历史审查对照、标签采纳与人工裁决侧栏（含 `HTTP 409` 乐观锁冲突草稿保留）。
  - `deploy/docker/`、`compose.yaml` 与根目录脚手架（`package.json`、`pnpm-workspace.yaml`、`tsconfig*.json`、`.env.example`、`.dockerignore` 等）：OceanBase、Ollama、API、Worker、Nginx/Web 多容器一键编排与工作区工程配置。
  - `tests/`：浏览器端到端验收测试（`tests/e2e/browser.ts`）、完整冻结回放业务闭环测试（`tests/e2e/worker-flow.ts`）与 Worker 异常恢复测试（`tests/e2e/worker-recovery.ts`）。
- **核心技术与交付亮点**：
  - 构建高信息密度的维护者分诊与取证复核界面，将不可变快照、AI 审查报告与人工裁决同屏分离呈现。
  - 统筹统一 HTTP SDK、全栈 Docker 容器化交付以及跨服务的端到端集成验收。

---

## 三、架构边界与跨成员协作约定

为避免目录独占后出现联调断点，三人协作遵循以下约定：

### 1. 包依赖与数据库访问边界（静态强制校验）

仓库通过 `scripts/check-boundaries.ts` 在类型检查阶段强制执行如下依赖 DAG：

```text
apps/web    ──▶ packages/api-client ──▶ packages/contracts
apps/worker ──▶ packages/api-client ──▶ packages/contracts
apps/api    ──────────────────────────▶ packages/contracts
```

- **数据库隔离**：仅 `apps/api/`（以及 `scripts/` 中的初始化/冒烟脚本）允许引入 `mysql2` 直连 OceanBase；`apps/web/` 与 `apps/worker/` 严禁直连数据库，必须通过 `packages/api-client/` 走契约化 HTTP 接口通信。
- **表归属隔离**：`apps/api/src/modules/<domain>/repo.ts` 严格按表归属访问各自数据表，禁止跨模块直接拼接 SQL。

### 2. 端到端业务流中的三人接力（围绕 OceanBase 的数据流分工）

在一次完整的“仓库分析 → 分诊审查 → 人工复核”闭环中，三位成员按如下链路接力协作：

1. **部署与触发（成员 C）**：通过 `compose.yaml` 与 `deploy/docker/` 编排启动 OceanBase、Ollama、API、Worker 与 Nginx/Web；维护者在前端工作台提交 GitHub 仓库链接，经 `public-client.ts` 发起分析请求。
2. **任务落库与调度（成员 A）**：`apps/api/` 在 OceanBase 事务中创建仓库记录与租约扫描任务，后续通过内部契约接口响应 Worker 的任务领取、心跳续期与数据写入。
3. **数据生产与 AI 取证（成员 B）**：`apps/worker/` 领取任务后经 `worker-client.ts` 回写数据——先完成零源码读取的轻扫描、固定 Commit 浅克隆、静态导入图解析、1024 维向量化与重复议题聚类；再由 Pi Agent 在硬预算内按需读取源码并登记证据、提交审查报告。
4. **检索校验与持久化（成员 A）**：OceanBase 负责 1024 维 HNSW 向量相似召回与图邻域查询；API 在落库事务内校验证据归属与行号区间（非法引用拦截返回 `HTTP 422`）及人工裁决版本（并发冲突拦截返回 `HTTP 409`）。
5. **消费展示与复核（成员 C）**：`apps/web/` 消费分页列表、重复簇、固定版本源码高亮片段与历史报告，并在 `HTTP 409` 并发冲突时保留维护者草稿，同时以 `tests/e2e/` 贯通上述全链路验收。

### 3. 契约变更与 SDK 同步机制

- `packages/contracts/` 由 **成员 A** 维护，是整个仓库的单一接口真源（Single Source of Truth）。
- `packages/api-client/` 同时服务于前端（`public-client.ts`）和 Worker（`worker-client.ts`），按包粒度由 **成员 C** 统一维护；当成员 A 调整契约或新增接口时，由成员 A 同步变更说明，成员 C 跟进更新 SDK 并向成员 B/C 暴露强类型调用方法。

### 4. 端到端集成测试与评测联动

- `tests/e2e/` 由 **成员 C** 作为集成验收负责人牵头维护。其中 `browser.ts` 聚焦前端交互，`worker-flow.ts` 与 `worker-recovery.ts` 覆盖 API 事务与 Worker 故障恢复全链路，联调时由成员 A、B 配合定位各自服务问题。
- `evals/` 由 **成员 A** 负责维护与执行，聚焦 OceanBase 向量检索质量、延迟与安全拦截验证，执行时会复用 `tests/e2e/worker-flow.ts` 中的冻结回放闭环及 `apps/worker/` 中的离线向量工具函数。

### 5. 公共文档共同维护

- `docs/` 目录与根目录 `README.md` 不划归单人独占，由三人按各自负责的架构层面（A：数据层/检索评测、B：Worker/AI 取证引擎、C：前端交互/容器部署/验收）分工撰写并共同校对。

---

## 四、分工合理性与工作量均衡说明

1. **边界清晰、零冲突**：三分法直接沿用仓库的 Monorepo 分层与 `check-boundaries.ts` 依赖约束，不存在多人同时修改同一领域表或同一核心服务内部逻辑的情况。
2. **代码量与复杂度互补均衡**：
   - 成员 A 代码文件数和核心逻辑行数最多，包含 7 份 DDL、8 模块仓储与较完整的数据库集成测试及评测代码；
   - 成员 B 代码行数相对精炼（约 3.5k 行），但几乎全为高密度的算法与状态机逻辑（Git 浅克隆、AST 静态分析、聚类、Agent 工具循环与预算熔断），单位代码研发与调试成本最高；
   - 成员 C 总行数最高（约 7.4k 行），但包含 2,330 行 CSS 样式与 343 行 SVG 图标，扣除样式与图标后的核心逻辑约 4,560 行，叠加 SDK、容器编排与 E2E 验收，实际工程投入与成员 A、B 基本持平。
3. **答辩展示切面完整**：三位成员分别对应**国产数据库与后端主干**、**代码理解与可信 AI 审查引擎**、**交互工作台与全栈工程交付**三个独立且互补的完整讲演视角。
