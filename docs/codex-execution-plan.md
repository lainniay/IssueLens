# IssueLens Codex 工程实现执行计划

> **使用方式**：本文档面向 Codex 作为完整原型开发的唯一执行蓝图。所有架构语义与数据不变式以 [architecture.md](./architecture.md) 为准，验收标准以 [Requirement.md](./Requirement.md) 为准。请严格按 **Phase 0 → Phase 6** 顺序推进；**每个 Phase 必须通过对应门禁验证并完成防过度防御自检后，方可进入下一阶段**。

---

## 0. 全局铁律（每一行代码必须遵守）

### 0.1 严格限制过度防御性编码（Parse at the Edge, Trust Inside）

1. **校验只发生在系统边缘，严禁在模块内部重复检查**：
   - **允许且必须做运行时解析的边缘（仅这 4 处）**：
     1. `apps/api` HTTP 路由入口（用 `@issuelens/contracts` Schema 将 `unknown` 一次性解析为强类型 DTO）；
     2. `apps/worker` 消费外部不可信响应（GitHub API、LLM 输出、环境变量配置）；
     3. `apps/api/src/db` 将数据库原始行映射为领域对象；
     4. `apps/web` 处理服务端返回的未知枚举降级展示。
   - **严禁在内部模块重复防御**：参数一旦经边界解析成为强类型，进入 `service.ts`、`repo.ts`、`usecases/`、`review/`、`features/` 内部后，**禁止**再写 `if (!id)`、`if (typeof x !== "string")`、`items ?? []`、`obj?.requiredField` 或重复的正则/范围检查。
2. **禁止吞错与虚假兜底**：
   - 不写捕获异常后仅 `console.warn` 并返回空数组 / `null` / 伪造默认值的 `try/catch`。
   - 仅在需要把底层错误翻译为确定业务语义时才捕获（例如 OceanBase `ER_DUP_ENTRY (1062)` → `409 Conflict`、乐观锁 `affectedRows === 0` → `409 Conflict`、可重试瞬时网络错误标记 `retryable: true`）；其余异常直接向上冒泡到统一的 HTTP 错误中间件或 Worker 任务失败边界。
3. **禁止过度抽象与空壳封装**：
   - 不为单一实现创建 `AbstractBaseService`、`FactoryProvider`、`Manager` 或无业务意义的转发层。
   - 仅在存在**真实替换点或测试隔离点**时提取极简窄接口（Narrow Interface）：`DbExecutor/TxSession`、`GitHubSource`（真实 vs 演示 Fixture）、`EmbeddingProvider`（BGE-M3 vs 离线确定性向量器）、`ReviewModelRuntime`（真实模型 vs 离线回放）。

### 0.2 强制强类型系统（Strict Strong Typing）

1. **编译器配置**：根目录建立 `tsconfig.base.json`，所有包继承，强制开启：
   - `strict: true`
   - `noUncheckedIndexedAccess: true`
   - `exactOptionalPropertyTypes: true`
   - `noImplicitReturns: true`
   - `noFallthroughCasesInSwitch: true`
   - `verbatimModuleSyntax: true`
   - `erasableSyntaxOnly: true`（严格兼容 Node.js 26 原生 TypeScript 执行，不使用 `enum` / `namespace` / 参数属性）。
2. **零 `any`、零盲目断言**：
   - 禁止 `any`、禁止无依据的 `as unknown as T`、禁止非必要 `!` 断言。
3. **用类型编码领域不变式**：
   - **Branded IDs**：在 `@issuelens/contracts` 中以名义品牌类型区分 `RepositoryId`、`SnapshotId`、`IssueVersionId`、`TaskId`、`AttemptId`、`LeaseToken`、`EvidenceId`、`ReportId`、`DecisionId`，在编译期消灭 ID 串用。
   - **判别联合（Discriminated Unions）+ `never` 穷尽检查**：
     - 三类取证记录：`EvidenceRecord`（`evidenceKind: "source_span" | "repo_event" | "ci_run"`）；
     - 任务规格：`TaskSpec`（`type: "scan" | "review"`）；
     - 审查结论：`ReviewConclusionStatus`（`"verified" | "partial" | "not_found" | "unknown"`）；
     - 失败分类：`AttemptFailure`（`retryable: true | false`）；
     - 所有分支切换必须通过 `assertNever(x)` 保证编译期穷尽。
   - **单一契约源**：在 `@issuelens/contracts` 使用 `zod` 定义运行时 Schema，并通过 `z.infer<typeof Schema>` 导出对应类型，严禁手写两套易漂移的类型与校验逻辑。

### 0.3 模块化与低耦合约束（避免牵一发而动全身）

1. **严格维持 5 包无环依赖**：
   - `web → api-client → contracts`
   - `worker → api-client → contracts`
   - `api → contracts`
   - 禁止跨包相对路径导入（如 `../../packages/...`），禁止从其他包的 `src/` 子路径绕过包入口，禁止 `web` 或 `worker` 引入数据库驱动。
2. **API 领域模块数据所有权隔离**：
   - `apps/api/src/modules/<domain>/` 固定为极简 4 文件结构（按需创建，不写空文件）：
     - `repo.ts`：**唯一有权读写本模块所属数据库表的文件**；接收 `DbExecutor`（支持普通连接或事务对象），只暴露面向领域意图的强类型原语。
     - `service.ts`：单模块内的业务规则与纯函数逻辑，不依赖 Hono `Context`。
     - `routes.ts`：HTTP 边缘适配层（鉴权、Zod 解析入参、调用 `service` 或 `usecase`、输出契约 JSON）。
     - `types.ts`（可选）：仅限模块内部的行结构与局部类型，不向外泄露持久化行细节。
   - **铁律**：模块 A 绝不能直接写 SQL 查改模块 B 拥有的表。跨 2 个及以上模块的原子事务统一收敛在 `apps/api/src/usecases/` 中，通过组合各模块公开的 `*Tx(tx, ...)` 原语完成（如 `claimTaskUseCase`、`publishSnapshotUseCase`、`deliverReviewUseCase`）。
3. **Web 垂直切片**：
   - `apps/web/src/features/{repositories,issues,graph,reviews,tasks}/` 各自封闭状态与展示组件；图谱布局实现严格封在 `features/graph/` 内，确保未来替换图谱渲染库不触碰业务数据或 API。
4. **环境与数据安全约束（遵循 `.codex/rules/docker.rules`）**：
   - 严禁执行 `docker compose down -v` / `--volumes` / `docker volume rm` / 各类 `prune`。
   - 严禁覆盖已有 `.env` 文件；任何初始化脚本或文档命令必须使用 `[ -f .env ] || (umask 077 && cp .env.example .env)`。

---

## 1. 目标目录结构规划

在保留现有工作区 5 包入口的基础上，按职责落地以下清晰边界：

```text
.
├── tsconfig.base.json
├── compose.yaml
├── deploy/docker/
│   ├── api.Dockerfile
│   ├── worker.Dockerfile
│   ├── web.Dockerfile
│   └── nginx.conf
├── packages/
│   ├── contracts/src/
│   │   ├── ids.ts               # Branded ID schemas & parsers
│   │   ├── errors.ts            # ApiError / ConflictDetails (409)
│   │   ├── repositories.ts      # Repository & Snapshot DTOs
│   │   ├── issues.ts            # IssueVersion & Snapshot listing/detail DTOs
│   │   ├── graph.ts             # Deterministic entityKey & neighborhood DTOs
│   │   ├── retrieval.ts         # Candidate recall & exact/HNSW comparison DTOs
│   │   ├── evidence.ts          # source_span | repo_event | ci_run discriminated union
│   │   ├── reviews.ts           # Report, Citation, Decision & 409 state DTOs
│   │   ├── tasks.ts             # Task, Attempt, BudgetUsage & retry classification
│   │   ├── worker-internal.ts   # /v1/internal/worker/* lease-gated payloads
│   │   └── index.ts
│   └── api-client/src/
│       ├── transport.ts         # Typed fetch wrapper, error decoding, idempotency header
│       ├── public-client.ts     # Browser-safe PublicApiClient
│       ├── worker-client.ts     # WorkerApiClient (Bearer WORKER_API_TOKEN + lease_token)
│       └── index.ts
├── apps/
│   ├── api/src/
│   │   ├── config.ts            # Edge env parser (zod)
│   │   ├── db/
│   │   │   ├── client.ts        # mysql2/promise pool + withTransaction(tx)
│   │   │   ├── migrate.ts       # Idempotent SQL migration runner
│   │   │   └── migrations/0001_init.sql
│   │   ├── http/
│   │   │   ├── app.ts           # Hono app factory (injectable for tests)
│   │   │   ├── auth.ts          # WORKER_API_TOKEN guard (never exposed to browser)
│   │   │   ├── parse.ts         # Single edge parser helper for JSON/query/params
│   │   │   └── errors.ts        # DomainError -> HTTP status & ApiError mapping
│   │   ├── modules/
│   │   │   ├── repositories/
│   │   │   ├── issues/
│   │   │   ├── graph/
│   │   │   ├── retrieval/
│   │   │   ├── reviews/
│   │   │   ├── tasks/
│   │   │   └── settings/
│   │   ├── usecases/            # Cross-module ACID transaction orchestrators
│   │   │   ├── enqueue-task.ts
│   │   │   ├── claim-task.ts
│   │   │   ├── submit-scan-delta.ts
│   │   │   ├── publish-snapshot.ts
│   │   │   ├── register-evidence.ts
│   │   │   └── deliver-review.ts
│   │   ├── seed/                # Idempotent offline demo repository & replay seed
│   │   └── main.ts
│   ├── worker/src/
│   │   ├── config.ts            # Edge env parser
│   │   ├── jobs/                # Polling loop, lease heartbeat, transient vs deterministic retry
│   │   ├── scan/                # GitHubSource interface (real + fixture), delta collector
│   │   ├── indexing/            # EmbeddingProvider (BGE-M3 + deterministic offline 1024-d)
│   │   ├── review/
│   │   │   ├── loop.ts          # Existing Pi loop (keep existing 5 tests passing)
│   │   │   ├── budget.ts        # Atomic synchronous pre-reservation budget tracker
│   │   │   ├── tools.ts         # Read-only AgentTools bound to (repo, snapshot, attempt)
│   │   │   ├── runner.ts        # Structured output contract + live / offline_replay adapter
│   │   │   └── loop.test.ts
│   │   └── main.ts              # Supports `daemon` mode and existing CLI `review` mode
│   └── web/
│       ├── index.html
│       ├── vite.config.ts
│       └── src/
│           ├── app/             # Router, shell layout, API client context
│           ├── features/
│           │   ├── repositories/
│           │   ├── issues/
│           │   ├── graph/
│           │   ├── reviews/
│           │   └── tasks/
│           └── main.tsx
├── scripts/
│   ├── finish-oceanbase-init.sh
│   ├── smoke-oceanbase-hnsw.ts  # Phase 0 pre-migration verification script
│   └── check-boundaries.ts      # Automated static boundary & zero-any check
├── evals/
│   ├── dataset/                 # 20+ annotated issues (4 categories, time-travel safe)
│   └── run-eval.ts              # Outputs Recall@5, HNSW-Exact Overlap@5, budget & latency
└── tests/
    ├── fixtures/                # Deterministic mini-repo & GitHub response fixtures
    └── e2e/                     # Full-stack integration & Docker deployment tests
```

---

## 2. 分阶段实施路线与门禁

### Phase 0 · 工程基座、静态边界检查与 OceanBase 4.3.5.6 HNSW 冒烟

**目标**：建立严格 TypeScript 编译与边界检查基线，在写任何业务 DDL 之前先在真实 OceanBase 4.3.5.6 实例上验证 HNSW 语法与参数。

1. 新增 `tsconfig.base.json` 及各包 `tsconfig.json`，根 `package.json` 添加 `typecheck`、`test`、`check:boundaries` 脚本。
2. 编写 `scripts/check-boundaries.ts`（轻量化静态扫描）：
   - 校验新增 `src/` 中不存在 `: any`、`as any`、`<any>`；
   - 校验无跨包相对导入；
   - 校验除 `apps/api` 与 `scripts/` 外无 `mysql2` 导入；
   - 校验 `apps/api/src/modules/<A>/` 内不直接操作其他模块拥有的表名。
3. 编写并执行 `scripts/smoke-oceanbase-hnsw.ts`（连接本地 `issuelens-oceanbase-1` 的 `test` 租户 / `issuelens` 库）：
   - 查询并打印 `SELECT VERSION()`、租户内存与 `SHOW VARIABLES LIKE 'ob_vector_memory_limit_percentage'`（**不硬编码修改为 30**；仅在实测建索引报错时按具体报错记录并调优）；
   - 创建临时表测试 `VECTOR(1024)` + `VECTOR INDEX ... WITH (distance=cosine, type=hnsw, lib=vsag)`、插入 10 条归一化测试向量、执行精确余弦 Top-5 与 `APPROXIMATE LIMIT 5` 检索并保存 `EXPLAIN` 输出，最后 `DROP TABLE` 清理临时表；
   - 将实测 DDL 语法确认结果记录到 `docs/oceanbase-smoke-notes.md`。

**Phase 0 门禁**：
- `pnpm typecheck` 与 `pnpm check:boundaries` 通过；
- `pnpm --filter @issuelens/worker test` 原有 5 项测试继续全绿；
- `smoke-oceanbase-hnsw.ts` 成功验证真实 OceanBase HNSW 建表、写入与检索。

---

### Phase 1 · `@issuelens/contracts` 与 `@issuelens/api-client`

**目标**：一次性冻结全部公开与内部传输契约、Branded IDs、三类证据判别联合和强类型客户端。

1. 在 `packages/contracts` 安装 `zod`，按领域拆分导出全部 Schema 与推导类型：
   - **IDs (`ids.ts`)**：`RepositoryId`、`SnapshotId`、`IssueVersionId`、`TaskId`、`AttemptId`、`LeaseToken`、`EvidenceId`、`ReportId`、`DecisionId` 及 `GraphEntityKey`（确定性格式校验：`^(issue|pr|commit|file|module|test):.+`）。
   - **Evidence (`evidence.ts`)**：严格按 `architecture.md` 4.1 节实现 `EvidenceRecordSchema` 判别联合：
     - `source_span`：`commitSha`、`blobSha`、`path`、`startLine`（≥1）、`endLine`（≥startLine）、`snippet` / `snippetRef`、`digestHash`；
     - `repo_event`：`eventType`（`issue | pr | commit`）、不可变引用（`issueVersionId` 或 `entityKey + refVersion`）、`digestHash`；
     - `ci_run`：`provider`、`runId`、`runAttempt`、`headSha`、`checkOrTestKey?`、`digestHash`。
     - 报告引用 `ReportCitationSchema` 同样为判别联合：仅 `source_span` 携带可选 `citedStartLine..citedEndLine` 子区间。
   - **Tasks & Budget (`tasks.ts`)**：`maxAttempts = 3` 常量、`AttemptBudgetLimits`（`maxTurns: 6`, `maxFiles: 12`, `maxBytes: 96 * 1024`）、`AttemptUsageSchema`、`AttemptFailureSchema`（`retryable: boolean`, `code`, `message`）。
   - **Reviews (`reviews.ts`)**：`conclusionStatus`（`verified | partial | not_found | unknown`）、`executionMode`（`live | offline_replay`）、模块归属建议、重复候选结论、未决缺口清单、人工裁决 `DecisionAction`（`accept | override | reject`）与 `Conflict409Payload`（含服务端最新版本号与最新裁决快照）。
   - **公开路由 & Worker 内部路由契约**：严格覆盖 `architecture.md` 5.3 节全部路由，公开接口统一使用 `repositoryId + issueNumber + snapshotId?`，严禁在公开响应 Schema 中出现 `leaseToken`。
2. 在 `packages/api-client` 实现：
   - `createPublicApiClient({ baseUrl, fetch? })`：全量强类型方法，自动解码结构化 `ApiClientError`（含 `409` 强类型 `conflict` 字段）；
   - `createWorkerApiClient({ baseUrl, workerToken, fetch? })`：自动注入 `Authorization: Bearer <workerToken>`，除 `claimTask` 外所有写方法签名强制要求 `{ taskId, attemptId, leaseToken }`。
3. 编写 `packages/contracts` 与 `packages/api-client` 单元测试（覆盖判别联合校验、未知枚举容错解码、旧版报告向后兼容、`409` 解析、Worker 鉴权头注入）。

**Phase 1 门禁**：
- `pnpm --filter @issuelens/contracts test` 与 `pnpm --filter @issuelens/api-client test` 全绿；
- `pnpm typecheck && pnpm check:boundaries` 通过。

---

### Phase 2 · OceanBase 迁移基座与 `apps/api` 边缘框架

**目标**：建立 OceanBase 连接池、事务封装、基于 Phase 0 实测语法的首份迁移 `0001_init.sql` 及 Hono HTTP 边缘层。

1. 在 `apps/api` 引入 `hono`、`@hono/node-server`、`mysql2`。
2. 实现 `apps/api/src/db/`：
   - `client.ts`：导出 `DbPool`、`DbExecutor`、`withTransaction(pool, fn)`（严格使用参数化查询，提供 `queryRows<T>` 与 `execAffecting` 返回 `affectedRows`）；
   - `migrations/0001_init.sql`：一次性建齐 `architecture.md` 4.1 & 4.2 节全部核心表、复合主键、唯一约束与外键：
     - `repositories`（含 `UNIQUE (github_owner, github_repo)`、`published_snapshot_id`、`sync_cursor_json`）；
     - `snapshots`（含 `attempt_id`、`parent_snapshot_id`、`head_sha`、`status`、`window_since`、`coverage_gaps_json`）；
     - `issue_versions`（含 `github_created_at`、`github_updated_at`、`captured_at`、`content_hash` 及不可变去重唯一键）；
     - `snapshot_issues`（`PRIMARY KEY (snapshot_id, github_issue_number)`，外键关联 `snapshots` 与 `issue_versions`）；
     - `issue_embeddings`（`PRIMARY KEY (issue_version_id, model_version)`、`KEY idx_repo_model (repository_id, model_version)`、`VECTOR INDEX vidx_issue_embedding (embedding) WITH (distance=cosine, type=hnsw, lib=vsag)`）；
     - `graph_entities`（`PRIMARY KEY (snapshot_id, entity_key)`）；
     - `graph_edges`（`PRIMARY KEY (snapshot_id, from_entity_key, to_entity_key, relation_type, origin)`，复合外键 `(snapshot_id, from_entity_key)` 与 `(snapshot_id, to_entity_key)` 强制同快照端点完整）；
     - `tasks`（含 `UNIQUE (repository_id, idempotency_key)`、`payload_hash`、`frozen_issue_version_id`、`status`、`attempt_count`、`max_attempts`）；
     - `task_attempts`（含 `UNIQUE (task_id, attempt_no)`、`UNIQUE (lease_token)`、`lease_owner`、`lease_expires_at`、`status`、`retryable`、`usage_json`、`error_code`）；
     - `task_evidence_reads`（三类证据判别联合表，源码专属列可空，绑定 `attempt_id`、`repository_id`、`snapshot_id`）；
     - `review_reports`（`UNIQUE (task_id)`、`attempt_id`、`issue_version_id`、`snapshot_id`、`conclusion_status`、`execution_mode`、`decision_version`、`report_payload_json`、`budget_usage_json`）；
     - `review_evidences`（关联 `report_id`、`evidence_id` 与可选源码子区间 `cited_start_line..cited_end_line`）；
     - `review_decisions`（`UNIQUE (report_id, version_seq)`）；
     - `settings`（配置版本、策略与脱敏凭据引用）。
   - `migrate.ts`：幂等维护 `schema_migrations` 表并支持命令行独立执行（供 `db-init` 容器复用）。
3. 实现 `apps/api/src/http/`：
   - `parse.ts`：统一边缘解析函数，校验失败直接抛出 `400 ValidationError`，模块内不再二次校验；
   - `auth.ts`：`/v1/internal/worker/*` 中间件校验 `Authorization: Bearer <WORKER_API_TOKEN>`（恒定时间比较）；
   - `errors.ts`：将领域错误（`NotFound`、`Conflict`、`LeaseInvalid`、`EvidenceInvalid`）映射为统一 `ApiError` JSON；
   - `GET /v1/health`：实测 OceanBase 查询并返回数据库版本、租户状态与已发布快照计数。

**Phase 2 门禁**：
- 在 OceanBase 独立测试库（如 `issuelens_test`）执行迁移 2 次均幂等成功；
- `GET /v1/health` 返回 `200` 且包含真实 OceanBase `4.3.5.6` 版本信息。

---

### Phase 3 · `apps/api` 领域模块与核心事务编排（数据库重点落地）

**目标**：严格按模块所有权实现 7 个业务模块和 6 个跨模块 ACID 事务用例，确保全部并发、快照隔离与向量检索不变式经真实 OceanBase 集成测试验证。

1. **核心模块实现（`apps/api/src/modules/*`）**：
   - `repositories`：规范化 GitHub URL 幂等建仓；管理快照创建、废止、库内 `INSERT ... SELECT` 克隆基线（`snapshot_issues` + `graph_entities` + `graph_edges`）、条件更新 `published_snapshot_id`（首次允许 `IS NULL`，非首次严格匹配 `parent_snapshot_id` 且断言 `affectedRows === 1`）。
   - `issues`：批量幂等写入不可变 `issue_versions`；仅在**已发布快照**内分页检索列表与查询单条 `issueNumber` 详情（附带历史报告列表及跨快照变更差异标识）。
   - `graph`：对 `building` 草稿应用差量节点/边增删改；按 `depth ≤ 2` 与节点上限查询局部邻域（仅限已发布或当前审查锁定快照）。
   - `retrieval`：
     - 批量幂等写入 `issue_embeddings`（校验维度与模型版本归属）；
     - 实现两套可切换/可对拍检索原语：
       1. `searchExactCandidates`：关联 `snapshot_issues` 完整成员集合（可选历史截止时间 `createdBefore`），限定 `repository_id + model_version`，排除同 `github_issue_number` 自身，按 `cosine_distance(embedding, ?) ASC, github_issue_number ASC` 取 `LIMIT K`；
       2. `searchHnswCandidates`：先在同仓库与模型空间的 HNSW 索引执行有上限过采样（如 `K * oversampleFactor`），返回**回退前的原始 HNSW 命中集合**，与目标 `snapshot_issues` 交集重排；若端到端模式不足 `K` 且可见集仍有候选，则自动回退到精确查询并记录 `usedFallback: true`；
     - 统一返回 `distance` 与 `similarity = 1 - distance`。
   - `tasks`：
     - `enqueueTaskTx`：幂等键查重（同键同 `payload_hash` 返回原任务，同键异参返回 `409`）；`scan` 任务额外检查同仓是否存在活跃 `queued/leased` 扫描任务，存在则返回 `409 Conflict` 并附带活跃 `taskId`；`review` 任务解析并冻结目标 `issueVersionId`；
     - `claimTaskTx`：`SELECT ... FROM tasks WHERE ... FOR UPDATE SKIP LOCKED` 原子抢占 `queued` 或已过期 `leased` 任务（且 `attempt_count < max_attempts`），插入新 `task_attempts` 记录并生成加密随机 `lease_token`；
     - `assertActiveLeaseTx(tx, { taskId, attemptId, leaseToken })`：所有内部写用例共享的唯一租约锁校验原语（在事务内 `FOR UPDATE` 锁定任务行，基于数据库 `NOW(3)` 校验 `leased`、当前 `attemptId`、`leaseToken` 与未过期）。
   - `reviews`：
     - 登记三类 `task_evidence_reads`；
     - 核验报告引用：检查全部 `evidence_id` 属于本次 `attempt_id` 与目标 `snapshot_id`，`source_span` 子区间满足 `read.startLine <= citedStartLine <= citedEndLine <= read.endLine`，非 `source_span` 禁止携带行子区间；
     - 人工复核 `submitDecisionTx`：`UPDATE review_reports SET decision_version = decision_version + 1 WHERE id = ? AND decision_version = ?`，`affectedRows === 0` 时返回 `409 Conflict` 并附带最新裁决快照。
   - `settings`：返回脱敏配置视图与运行时策略，响应与日志严禁输出任何 Secret/API Key。
2. **跨模块事务用例（`apps/api/src/usecases/*`）**：
   - `claim-task.ts`：若为 `scan` 任务，同事务废止旧 attempt 草稿 → 创建新 `building` 草稿 → 库内 `INSERT ... SELECT` 克隆父快照基线；
   - `submit-scan-delta.ts`：校验租约 → 写入新增 `issue_versions` / 差量 `snapshot_issues` / 图谱差量 / 缺失 `issue_embeddings`；
   - `publish-snapshot.ts`：校验租约与批次完整性 → 父指针条件更新发布快照 + 更新水位 + 完结 attempt 与 task；
   - `deliver-review.ts`：校验租约 → 校验全部三类证据引用 → 按 `task_id` 幂等落库 `review_reports` & `review_evidences` → 完结 attempt 与 task（重试重传按 `(task_id, attempt_id)` 原样返回）。
3. **编写 OceanBase 真实数据库集成测试**（独立测试库，覆盖全部 7 项核心并发/一致性用例）：
   1. 增量扫描 S1 → S2（1,000 条中仅改 1 条）：S2 仍可召回 S1 未变 Issue，且 S1 旧报告原样可回放；
   2. 父快照库内克隆后图谱边端点完整性验证，及同仓并发异参 `scan` 返回 `409`；
   3. Worker A 租约过期 → Worker B 接管后，A 的迟到续租、差量批写、取证登记、发布和报告结单全部被拒，且 B 不可引用 A 的 `evidence_id`；
   4. 未发布草稿快照对公开列表、图谱与向量召回 100% 不可见；
   5. 仅含 `repo_event` 证据的重复 Issue 报告合法落库，越界行号与伪造 `evidence_id` 被 100% 拦截；
   6. 复核并发双写触发 `409 Conflict` 且双方原始记录均保留；
   7. 同快照集合上精确 Top-K 与 HNSW Top-K 查询结果对拍验证。

**Phase 3 门禁**：
- `apps/api` 单元测试 + OceanBase 真实集成测试全绿；
- `pnpm typecheck && pnpm check:boundaries` 通过。

---

### Phase 4 · `apps/worker` 扫描、索引与受控 Pi 审查引擎

**目标**：打通后台任务守护进程、增量元数据扫描（导入源码读取严格为 `0`）、按需向量化，以及带原子预算预扣与三类证据工具的 Pi 审查引擎（同时支持真实与离线回放双模式）。

1. **保持并扩展 `apps/worker/src/review/loop.ts`**：
   - 保持 `maxTurns >= 1` 校验与现有 `loop.test.ts` 5 项单测全部通过；
   - 通过注入 `BudgetTracker` 与只读 `AgentTool[]` 实现软上限收敛：
     - `budget.ts`：单轮并行工具调用共享同步原子预扣器（`reserveSourceRead(estimatedBytes)` 在发起异步 I/O 前立即检查并扣减文件数与字节配额，完成后按真实字节 `settle(actualBytes)` 归还差额）；达到读取上限时工具不抛异常，而是返回结构化截断说明；进入倒数第二轮时向工具返回或上下文追加收束提示，引导最后一轮产出结构化 JSON（证据不足则产出 `conclusionStatus: "unknown"`）。
     - 若最后一轮模型仍调工具未产出文本，`runReview` 按既有行为抛错，上层 `runner.ts` 将该 attempt 标记为**确定性失败（`retryable: false`）**并上报已耗预算账单，避免重试空耗。
2. **三类只读证据工具（`apps/worker/src/review/tools.ts`）**：
   - `search_similar_issues` / `inspect_repo_event`：查询当前快照内相似历史 Issue、PR 或 Commit，并向 API 登记 `repo_event` 取证记录，向模型返回真实 `evidence_id`；
   - `get_graph_neighborhood`：获取受深度保护的局部图谱关联；
   - `read_source_span`：经 `BudgetTracker` 预扣额度后，按固定 `commitSha` 只读拉取指定路径与行段（跳过二进制/超大文件并记录原因，同 SHA Blob 内存缓存），调用 API 登记 `source_span` 返回 `evidence_id`；
   - `inspect_ci_run`：读取固定 `headSha` 关联的 CI 结果并登记 `ci_run` 返回 `evidence_id`。
3. **采集与索引（`scan/` & `indexing/`）**：
   - `GitHubSource` 窄接口提供两套实现：
     - 真实 GitHub REST 只读客户端（带分页游标、截断标记、请求计数器，确保导入阶段源码 Blob 读取数严格为 `0`）；
     - 离线 Fixture / Demo 数据源（零外网依赖，可复现演示增量扫描 S1 → S2）。
   - `EmbeddingProvider` 窄接口提供两套实现：
     - BGE-M3 HTTP Provider（OpenAI 兼容 `/v1/embeddings` 或本地服务）；
     - 离线确定性 1024 维特征哈希/TF 向量器（无外部模型服务时依然可在真实 OceanBase `VECTOR(1024)` HNSW 上完成语义相似召回与精确/HNSW 对拍）。
4. **任务守护与入口（`jobs/` & `main.ts`）**：
   - 支持 `pnpm --filter @issuelens/worker daemon`（守护消费模式，按 `scan` / `review` 分别限并发，自动租约续期，仅对瞬时故障上报 `retryable: true`）并保留原有 `pnpm --filter @issuelens/worker review "..."` CLI 能力；
   - 支持 `executionMode: "offline_replay"` 冻结模型回放适配器，确保离线演示稳定复现“证据充分 `verified`”与“证据不足 `unknown`”两类审查过程。

**Phase 4 门禁**：
- `apps/worker` 单元测试全绿（含原有 5 项 + 并行工具竞争最后一份预算不超额 + 软上限正常收敛 `unknown` + 硬上限抛错标记 `retryable: false` 不触发重试 + 导入阶段源码读取计数严格为 `0`）；
- 启动 API + Worker 跑通端到端“扫描发布 → 向量召回 → Pi 审查落库”真实闭环。

---

### Phase 5 · `apps/web` 维护者控制台与 5 步成果展示界面

**目标**：交付简洁、高信息密度的 Web SPA，完整呈现 `architecture.md` 7.1 节的全部 5 步成果展示动线，严格按 Feature 垂直解耦。

1. 在 `apps/web` 配置 React 19 + Vite + TypeScript（严格模式），所有请求仅通过 `@issuelens/api-client` 的 `PublicApiClient` 发出。
2. 按 Feature 实现 5 个核心视图：
   - **`features/repositories`（总览与仓库导入）**：展示 `/v1/health` 返回的 OceanBase 4.3.5.6 租户状态、快照数、向量文档数与任务队列概览；提供“一键导入/重置离线演示仓库”与“输入 GitHub URL 增量扫描”入口，明确显示导入期源码读取 = `0 B`。
   - **`features/issues`（快照议题列表与详情）**：顶部快照版本选择器（区分已发布版本）、关键词/标签筛选；详情页展示不可变 Issue 正文、OceanBase HNSW 召回的相似候选列表（同时展示 `distance`、`similarity` 及是否触发回退）与历史报告时间线。
   - **`features/graph`（局部关联图谱）**：将图谱布局与节点交互严格隔离在独立组件内（不泄露数据库结构），支持点选 Issue/PR/Commit/File/Test 节点过滤与超大邻域提示。
   - **`features/tasks`（异步任务与实时预算看板）**：轮询展示各 attempt 状态、租约重试历史、模型轮数/文件数/读取字节/Token 进度条及脱敏错误日志。
   - **`features/reviews`（证据溯源与人机协同复核台）**：
     - 显式标识 `live` 或 `offline_replay` 执行模式；
     - 展示结论状态（`verified / partial / not_found / unknown`）、模块归属建议、重复判断与缺口清单；
     - 点击三类证据标签（`source_span` / `repo_event` / `ci_run`）展开高亮对应 SHA 源码片段或事件快照；
     - 复核表单提交 `accept / override / reject` 与标签覆盖；收到 `409 Conflict` 时**保留用户本地草稿**并并排展示服务端最新裁决；切换或发布新快照后同屏保留“原报告旧 SHA 证据 + 新快照变更提示 + 既有裁决”；对未知枚举值原样展示并标待复核。

**Phase 5 门禁**：
- `pnpm --filter @issuelens/web typecheck`、`pnpm --filter @issuelens/web build` 与前端契约/状态测试（`409` 草稿保留、未知枚举渲染、历史报告读取）全部通过。

---

### Phase 6 · 全栈 Docker 封装、离线演示种子、评测脚本与最终交付

**目标**：实现一键容器化部署、内置演示数据、可复现量化评测脚本及完整运行文档，100% 闭环 [Requirement.md](./Requirement.md) 四项验收标准。

1. **Docker 容器化与全栈编排（`deploy/docker/` & `compose.yaml`）**：
   - 新增多阶段构建 `api.Dockerfile`、`worker.Dockerfile`、`web.Dockerfile` 与 `nginx.conf`（`8080` 托管静态资源，`/v1/*` 反向代理至 `api:3000`）；
   - 在保留现有 `oceanbase` 服务定义与数据卷路径不变的前提下，扩展 `compose.yaml` 增加 `db-init`（等待 OceanBase healthy → 幂等执行 `migrate.ts` → 可选注入演示种子）、`api`（healthcheck `/v1/health`）、`worker`（`daemon` 模式，携带 `WORKER_API_TOKEN`）、`web`（端口 `8080`）；
   - 更新 `.env.example`（补充 `WORKER_API_TOKEN` 等可选配置，并注释 `OB_TENANT_PASSWORD` 必须为纯字母数字），**绝不覆盖已有 `.env`**。
2. **离线演示种子与 `evals/` 量化评测**：
   - `apps/api/src/seed/`：幂等注入演示仓库的双快照（S1、S2）、向量、图谱及冻结回放配置，覆盖 5 步 Showcase 所需全部典型场景（证据充分缺陷、重复 Issue、预算/线索不足 `unknown`、并发复核 `409`、重扫旧报告回放）。
   - `evals/dataset/` 与 `evals/run-eval.ts`：构建 20+ 条带人工标注的评测样本（涵盖重复对、缺陷定位、功能问答、线索不足），严格执行时间截止过滤并剥离事后重复标记，自动产出并归档实测指标报告（`evals/latest-report.md`）：
     - 导入源码读取数（断言 = `0`）；
     - 单次 Attempt 与含重试任务预算分布；
     - 关键词 vs 精确向量 vs **回退前**原始 HNSW 的 `Duplicate Recall@5`、`HNSW–Exact Overlap@5`、回退次数、P95 延迟与 OceanBase `EXPLAIN`；
     - 相关源码文件 Top-5 召回率、模块归属准确率及 100% 证据引用合法性拦截结果。
3. **端到端验证与文档同步**：
   - 编写 `tests/e2e/` 端到端测试脚本，验证全栈 HTTP 闭环（含 `/v1/health`、增量扫描、向量召回、审查、复核 `409`、重扫回放）；
   - 更新根目录 `README.md`（软硬件要求、安全 `.env` 初始化步骤、全栈 `docker compose up -d --build` 启动指南、5 步演示剧本与 `evals/` 复现命令）；
   - 回填 [architecture.md](./architecture.md) 第 6 节将已验证通过的全栈启动说明标记为可用。

**Phase 6 门禁（最终交付标准）**：
- `docker compose config -q` 通过；
- 全栈容器拉起后 `curl -fsS http://127.0.0.1:8080/v1/health` 返回 `200` 且浏览器可走通 5 步 Showcase 全部操作；
- `pnpm typecheck`、`pnpm check:boundaries`、全部单元/集成/E2E 测试与 `evals/run-eval.ts` 全部通过并生成实测指标数字。

---

## 3. 每阶段结束强制自检清单（Codex 执行必查）

在宣布任一 Phase 完成前，必须依次执行并确认：

1. **类型与零 `any` 检查**：运行 `pnpm typecheck && pnpm check:boundaries`，零报错、零 `any`、零跨包非法导入、零跨模块表直连。
2. **反过度防御 Diff 审查**：逐个检查本阶段新增的 `service.ts` / `repo.ts` / `usecases/` / `review/` 文件，删除所有对强类型参数的多余运行时判空、重复正则校验与吞错 `try/catch`。
3. **真实验证不跳过**：凡涉及 OceanBase DDL、事务并发、向量检索或 Docker 编排的阶段，必须基于真实运行命令输出结果核验，不以 mock 替代数据库集成测试。
4. **文档同步**：任何实际落地的 DDL 微调（如 OceanBase 4.3.5.6 冒烟实测差异）同步回写到 [architecture.md](./architecture.md) 或 `docs/oceanbase-smoke-notes.md`，保持代码与文档一致。
