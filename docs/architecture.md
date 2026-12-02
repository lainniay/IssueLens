# IssueLens 系统架构与工程设计文档

> 当前实现以 [Open Issues 交互与代码库检查计划](codex-ux-codebase-plan.md) 为准。以下原始设计中的增量元数据扫描与手动首轮审查已由全量开放议题扫描、固定 SHA 本地索引和发布前自动审查取代。旧快照及其裁决保留，可按原始报告回放。
>
> **文档定位**：本文档定义 IssueLens 的总体架构、技术权衡、OceanBase 数据库重点设计、关键模块详细流程、全栈 Docker 部署方案及量化验收标准，作为实施与验收基线。代码、部署与可复现实测见 [运行说明](../README.md) 和 [评测报告](../evals/latest-report.md)。

---

## 1. 系统定位与技术边界

开源仓库维护者在处理一个 Issue 时，需要区分三件生命周期完全不同的事：**在指定仓库版本中实际查到了什么事实**、**Agent 如何基于有限证据解释问题**、**维护者最终采纳了什么结论**。若将三者混写在同一状态字段中，仓库重扫或模型升级会直接覆盖人工判断，Agent 编造的代码位置也难以事后核查。

IssueLens 构建一个基于 Web 三层架构与国产数据库 **OceanBase** 的 Issue 取证审查与复核系统：将采集快照、Agent 审查报告与人工裁决通过不可变版本标识解耦存储，支持同屏对比“历史报告、最新源码证据与既有人工决定”。

### 1.1 系统边界（做什么 vs 明确不做什么）

| 维度 | 系统负责的核心能力（做什么） | 明确排除的技术边界（不做什么） |
| :--- | :--- | :--- |
| **仓库采集与索引** | 固定源码 Commit SHA，独立采集时间窗内的 Issue、PR、Commit 摘要、变更路径与显式引用；支持增量更新与快照原子发布 | **不在导入阶段全仓拉取源码正文或预切片调用 LLM**；默认导入期源码正文读取数 = `0` |
| **代码取证与检索** | 利用 OceanBase 在单库内完成关系过滤与向量 Top-K 混合召回；审查期按需、按定额（文件数/字节数/Token 预算）读取指定 SHA 下的源码片段 | **首版不做全语言重型 AST / LSP 全量预构建**；二进制文件、超大文件与构建产物只记录跳过原因，不强行送入上下文 |
| **AI 审查与可解释性** | 由 Pi Agent 在受控工具集与轮次上限内收集证据，输出模块归属、重复候选、未决问题及可校验的行号/事件引用；证据不足时显式输出 `Unknown` | **绝不在缺少证据或检索超时时强行编造确定性结论**；所有仓库文本与源码均视作不可信输入，禁止执行其中的指令 |
| **人工复核与写回** | 提供维护者复核交互、标签覆盖与乐观锁冲突保护，永久保留原报告与人工修改轨迹 | **不自动关闭 GitHub 远端 Issue、不自动合并 PR 或直接推送代码改动**，外部仓库始终以只读方式访问 |
| **架构与数据访问** | 仅 `@issuelens/api` 持有 OceanBase 连接并校验事务与权限；前后端与后台任务端通过契约化 HTTP 接口通信 | **禁止 `web` 或 `worker` 直连数据库**，禁止跨工作区包使用相对路径导入内部实现 |

---

## 2. 关键技术选型与权衡决策（Why A over B）

针对工程落地中的核心矛盾，系统做出以下三项显式技术权衡，避免无决策的简单增删改查设计：

### 2.1 取证路径权衡：轻量元数据快照 + 按需读取（A） vs 全仓源码预切片向量化（B）

| 对比维度 | 选定方案 A：导入期只建元数据与议题索引，审查期按需定额读源码 | 未选方案 B：导入期全仓拉取源码切片并全量 Embedding |
| :--- | :--- | :--- |
| **核心思路** | 记录源码 SHA，独立采集 Issue/PR/Commit 摘要与变更路径清单；审查具体 Issue 时，先由栈帧、报错文本和相似历史 PR 定位候选路径，再按 SHA 定向拉取源码片段 | 每次导入或同步仓库时遍历全部源码文件，切片生成向量写入数据库，审查时直接对代码向量库做相似度检索 |
| **选择理由** | 真实仓库中大量目录（文档、历史迁移、第三方产物）与当前 Issue 无关；按需读取使导入成本与源码体量解耦，Token 与存储开销可控且行号精确 | 大型仓库首次导入极慢、Embedding 成本高；增量维护还需追踪切片变化与失效 |
| **承担的代价** | 1. 首次审查某个冷门路径时需实时发起只读文件拉取（通过同 SHA Blob 缓存缓解）；<br>2. 当 Issue 完全不含报错词、文件名或历史相似线索时，Agent 可能需要额外的工具调用先展开目录树探测 | — |

### 2.2 存储与基础设施权衡：OceanBase 一体化承载（A） vs 关系库 + 专用向量库 + Redis 拼装（B）

| 对比维度 | 选定方案 A：OceanBase CE 4.3 单库承载关系事务 + 原生向量检索 + 租约队列 | 未选方案 B：常规关系库 + Milvus/Qdrant + Redis 队列多组件架构 |
| :--- | :--- | :--- |
| **核心思路** | 利用 OceanBase MySQL 兼容租户同时存储业务关系表、`VECTOR` 嵌入列（HNSW 索引）与 `tasks` 持久化租约队列表 | 业务元数据存关系库，检索文档同步至独立向量库，异步任务交由 Redis/BullMQ 调度 |
| **选择理由** | 1. **强一致快照可见性**：召回通过成员表与已发布快照关联过滤，彻底消除跨库双写延迟导致的“查到半成品快照”问题；<br>2. **部署收敛**：减少外部中间件数量，契合 Docker 快速一键部署目标 | 多存储之间无分布式事务保障，快照回滚、重试去重和容器编排故障面成倍增加 |
| **承担的代价** | 1. 单机 mini 模式的冷启动时间需在交付环境测量，需配套健康检查与租户自愈脚本；<br>2. 向量索引与事务争用租户内存，需要测量内存、队列吞吐和查询延迟 | — |

### 2.3 数据演进权衡：不可变快照 + 追加式报告与复核分离（A） vs 原地覆盖状态（B）

- **为什么选 A 不选 B**：若采用方案 B（重新扫描直接覆盖 Issue 表、重新审查直接覆盖旧报告结论），维护者将无法判断“结论变化是因为代码更新了，还是因为切换了大模型”，人工复核记录也会丢失。方案 A 规定快照、报告、人工裁决各自追加版本并通过不可变 ID 关联。
- **承担的代价**：API 查询当前视图时需组合最新已发布快照、最新报告及关联裁决记录；`packages/contracts` 在演进字段时必须维护历史序列化结构的向后兼容解码。

---

## 3. Web 三层总体架构与模块化设计

### 3.1 运行时三层架构图

系统由表现层（Web 前端）、业务逻辑与异步执行层（API 服务 + Worker 执行器）、数据存储层（OceanBase 国产数据库）组成标准三层架构：

```mermaid
flowchart TB
    Maintainer["仓库维护者 (浏览器)"]

    subgraph Tier1["表现层 (Presentation Tier)"]
        Web["@issuelens/web (SPA: 仓库导入 / 列表筛选 / 图谱与证据视图 / 复核台)"]
    end

    subgraph Tier2["业务逻辑与执行层 (Application & Worker Tier)"]
        Client["@issuelens/api-client + @issuelens/contracts (统一契约与客户端)"]
        API["@issuelens/api (Hono HTTP 服务: 权限校验 / 快照发布 / 证据核验 / 事务控制)"]
        Worker["@issuelens/worker (任务轮询领取 / GitHub 只读采集 / 向量化 / Pi Agent 审查)"]
    end

    subgraph Tier3["国产数据库层 (Data Tier)"]
        OB[("OceanBase CE 4.3.5-lts (MySQL 租户: 关系事务表 + HNSW 向量索引 + 持久化任务队列)")]
    end

    subgraph External["外部依赖服务"]
        GH["GitHub REST / GraphQL API (按固定 SHA 只读访问)"]
        LLM["LLM & Qwen3 Embedding 服务 (可插拔 Provider)"]
    end

    Maintainer --> Web
    Web -->|"HTTP JSON (/v1/*)"| Client
    Worker -->|"领取租约 / 批量写快照 / 提交报告 (/v1/*)"| Client
    Client --> API
    API -->|"SQL / ACID 事务 / 向量混合检索 (2881)"| OB
    Worker -->|"只读拉取元数据与指定 SHA 源码"| GH
    Worker -->|"向量生成与多轮工具推理"| LLM
```

### 3.2 工作区包划分与静态依赖度量

仓库采用 pnpm Monorepo 管理 5 个包。应用间仅通过 HTTP 通信；共享包通过包名入口导出，静态包依赖环严格为 `0`：

```mermaid
flowchart LR
    Web["@issuelens/web"] --> Client["@issuelens/api-client"]
    Worker["@issuelens/worker"] --> Client
    Client --> Contracts["@issuelens/contracts"]
    API["@issuelens/api"] --> Contracts
```

| 工作区包 | 角色与职责 | 传入依赖 Ca | 传出依赖 Ce | 不稳定度 `I = Ce / (Ca + Ce)` |
| :--- | :--- | ---: | ---: | ---: |
| `@issuelens/web` | 维护者交互流程、图谱与证据高亮展示、人工复核工作台 | 0 | 1 | 1.00 |
| `@issuelens/worker` | 租约任务执行、GitHub 增量扫描、索引构建、Pi Agent 审查循环 | 0 | 1 | 1.00 |
| `@issuelens/api` | 唯一数据库访问入口、业务状态机与证据合法性校验、HTTP 路由 | 0 | 1 | 1.00 |
| `@issuelens/api-client` | 封装认证头、分页游标、幂等键透传与统一错误解码 | 2 | 1 | 0.33 |
| `@issuelens/contracts` | 前后端与执行器共享的请求/响应 Schema、证据引用结构与错误码 | 2 | 0 | 0.00 |

### 3.3 服务内部模块边界

**1）`apps/api/src/modules` 领域模块与数据所有权**

每个领域模块拥有对应数据表的写入规则与迁移定义（SQL 迁移集中存放于 `apps/api/src/db/migrations`），跨模块用例通过公开方法组合：

| API 模块 | 唯一拥有的数据 | 对外提供的核心操作 |
| :--- | :--- | :--- |
| `repositories` | 仓库标识、扫描快照、当前已发布快照指针（`published_snapshot_id`）与增量采集水位 | 规范化 GitHub URL、创建待构建快照、按父版本原子发布快照 |
| `issues` | 指定仓库下版本化的 Issue 标题、正文、源标签与外部编号 | 批量幂等写入采集版本、在已发布快照内分页筛选与全文检索 Issue |
| `graph` | 快照内的实体节点（Issue/PR/Commit/File/Module/Test）与有向关联边 | 批量写入图谱事实、核验代码文件节点、按深度与节点上限查询局部邻域 |
| `triage` | 快照议题标签、主题簇及成员 | SQL 视图过滤、计数、聚类保存与人工采纳 |
| `retrieval` | 文件向量、Issue 版本向量、`VECTOR` 向量列、Embedding 模型版本与索引空间 | 批量写入带版本向量、按仓库和快照执行关系过滤 + 向量 Top-K 混合检索 |
| `reviews` | Agent 结构化审查报告、重复候选判断、独立的人工裁决与标签覆盖记录 | 校验证据引用并保存报告、处理带乐观锁的人工复核、组装同屏对比视图 |
| `tasks` | `tasks`（任务身份、幂等键、参数哈希、终态与进度摘要）与 `task_attempts`（attempt 序号、唯一 `lease_token`、租约到期时间、重试分类、失败原因及读取/Token 账单明细） | 幂等入队与并发扫描冲突拦截、原子抢占领取、心跳续租、按 attempt 记账并标记完成或失败 |
| `settings` | 扫描窗口策略、模型厂商配置、预算上限与脱敏凭据引用 | 读取脱敏配置视图、向 Worker 下发运行时策略（响应与日志严格屏蔽密钥） |

**2）`apps/worker/src` 执行端职责划分**

- `jobs`：持 Worker 服务凭据轮询领取 `scan` / `review` 任务，维护携带 `lease_token` 的租约心跳与 `AbortSignal` 超时取消。
- `scan`：固定目标 Commit SHA，分页拉取时间窗内 Issue/PR/Commit 元数据与变更路径清单，记录分页游标与截断标志。
- `indexing`：基于服务端已从父快照克隆的草稿基线，仅将本次增量的实体/边/成员差量转换提交，用 Qwen3 对变更议题和当前文件语义文本生成向量。
- `review`：基于已实现的 `src/review/loop.ts`（`runReview`），每次审查 attempt 创建独立 Pi Agent 实例（`@earendil-works/pi-agent-core`），绑定仓库、快照与当次 `attempt_id`，独立执行第 5.3 节定义的单次 attempt 预算协议。

---

## 4. 核心重点：OceanBase 数据库设计、访问与部署

国产数据库 **OceanBase（社区版 `4.3.5-lts`，MySQL 兼容模式）** 是本系统的核心状态与检索引擎，统一承担**强一致版本元数据管理、高维向量相似检索、图谱邻域存储与无外部依赖的持久化任务队列**四项职责。

### 4.1 快照成员、版本与数据所有权

```mermaid
erDiagram
    REPOSITORIES ||--o{ SNAPSHOTS : owns
    SNAPSHOTS ||--o{ SNAPSHOT_ISSUES : contains
    ISSUE_VERSIONS ||--o{ SNAPSHOT_ISSUES : pins
    ISSUE_VERSIONS ||--o{ ISSUE_EMBEDDINGS : embeds
    TASKS ||--o{ TASK_ATTEMPTS : leases
    TASK_ATTEMPTS ||--o| SNAPSHOTS : builds
    TASK_ATTEMPTS ||--o{ TASK_EVIDENCE_READS : obtains
    TASK_ATTEMPTS ||--o| REVIEW_REPORTS : delivers
    REVIEW_REPORTS ||--o{ REVIEW_EVIDENCES : cites
    TASK_EVIDENCE_READS ||--o{ REVIEW_EVIDENCES : supports
    REVIEW_REPORTS ||--o{ REVIEW_DECISIONS : receives
    SNAPSHOTS ||--o{ GRAPH_ENTITIES : owns
    GRAPH_ENTITIES ||--o{ GRAPH_EDGES : source
    GRAPH_ENTITIES ||--o{ GRAPH_EDGES : target
```

- **repositories / snapshots** 保存当前发布指针、采集水位、父版本、源码 head SHA、元数据观察窗口及草稿状态。SHA 只能固定 Git 树。Issue 与 PR 的可编辑字段按实际采集时间保存，时间窗中途发生编辑时记录观察版本；仅有今天的正文不能用于还原过去的状态。
- **issue_versions** 保存仓库、Issue 编号、GitHub 创建与更新时间（`github_updated_at`）、`captured_at`、标题、正文、标签及内容哈希。以仓库、编号、上游版本时间与规范化内容哈希去重，旧行不可变。**snapshot_issues** 的主键为 `(snapshot_id, github_issue_number)`，映射到同仓库同编号的一个 `issue_version_id`。新建扫描草稿时由 API 在库内直接从父快照克隆完整成员映射，再应用 Worker 提交的新增、修改与有依据的删除；分页截断或接口暂不可用时记录范围缺口，禁止据此删除成员。发布后成员集合冻结。
- **issue_embeddings & graph_entities / graph_edges** 首版每个 Issue 版本、每个模型版本一条向量，未变化的成员直接复用原 `issue_version_id` 及其向量（例如 1,000 条 Issue 中只修改 1 条时，新快照仍有 1,000 条映射，至多 1 个新版本需向量化）。`graph_entities` 采用 `(snapshot_id, entity_key)` 联合主键（`entity_key` 为确定性业务键，如 `issue:123`、`pr:45`、`commit:<sha>`、`file:<path>`、`module:<name>`、`test:<id>`），`graph_edges` 直接引用 `(snapshot_id, from_entity_key, to_entity_key, relation_type, origin)` 并通过复合外键保证两端点同属该快照；API 在库内通过 `INSERT ... SELECT` 从父快照克隆图谱基线时无需重映射随机 ID。
- **tasks / task_attempts** `tasks` 保存稳定任务 ID、幂等键、参数哈希、冻结的目标版本（如审查任务的 `issue_version_id`）、任务终态与进度摘要；`task_attempts` 保存每次领取的 `attempt_id`、递增序号、唯一 `lease_token`、持有者、到期时间、是否可重试、失败原因及文件/字节/Token 账单明细。MVP 统一设定 `maxAttempts = 3`（首次执行 + 最多 2 次瞬时故障重试）；每次 scan 尝试拥有独立草稿快照，每次 review 尝试拥有独立的取证台账。
- **task_evidence_reads（三类证据判别联合台账）** 以 `evidence_kind IN ('source_span', 'repo_event', 'ci_run')` 做判别联合，三类共享必填的 `evidence_id`、`attempt_id`、`repository_id`、`snapshot_id`、`digest_hash` 与 `captured_at`：
  - `source_span`：要求 `commit_sha`、`blob_sha`、`path` 及从 1 开始的闭区间 `start_line..end_line` 与有界片段引用；非源码专属列置空。
  - `repo_event`：要求 `event_type`（`issue | pr | commit`）与不可变事件版本引用（如已核实的 `issue_version_id` 或快照内 `entity_key` + 版本时间/SHA）；源码行号列置空。
  - `ci_run`：要求 `provider`、`run_id`、`run_attempt`（支持重跑区分）及实际被测 `head_sha`（可选具体用例键）；源码行号列置空。
- **review_reports / review_evidences / review_decisions** 保存冻结的目标 `issue_version_id`、审查快照、成功 `attempt_id`、模型/策略版本、证据引用（仅 `source_span` 允许指定落在已读行范围内的引用子区间）和人工裁决。报告以 `task_id` 唯一，裁决以 `(report_id, version_seq)` 唯一。任务重试复用原目标版本，主动重新审查生成新的任务和报告。

### 4.2 OceanBase 向量检索与验证

以下为拟议迁移片段，须在实际 4.3.5 租户中先完成冒烟验证后冻结 DDL 与执行计划。此表的来源类型固定为 Issue；若以后接入通用来源表，候选 SQL 必须增加 `source_type = 'issue'`。

```sql
CREATE TABLE issue_embeddings (
  repository_id    VARCHAR(36) NOT NULL,
  issue_version_id VARCHAR(36) NOT NULL,
  model_version    VARCHAR(64) NOT NULL,
  embedding        VECTOR(1024) NOT NULL,
  PRIMARY KEY (issue_version_id, model_version),
  KEY idx_repo_model (repository_id, model_version),
  VECTOR INDEX vidx_issue_embedding (embedding)
    WITH (distance=cosine, type=hnsw, lib=vsag)
);
```

写入时校验版本归属及模型维度。模型维度变化须建新索引空间并回填。API 先授权访问仓库与已发布快照；历史审查也只能锁定当时已发布的版本。精确基线在完整成员集合上关联向量，限定同仓库、同模型版本，按 Issue 编号排除自身，按余弦距离升序并以编号打破并列，取 K 条。响应返回 distance 与 `similarity = 1 - distance`，相似度不解释为重复概率。

精确 Top-K 在 OceanBase 内关联 `retrieval_members` 只读视图与向量表，按快照与截止时间过滤后排序。检索模块通过视图读取议题元数据，成员与版本仍由议题模块写入。

HNSW 可先在同仓库和模型空间取有上限的过采样候选，再与指定快照成员相交、重排；历史回放另加第 7.2 节时间过滤。历史版本很多时即使放大候选池也可能漏召。若不足 K，回退至同一可见集合的精确查询（可见集合本身不足 K 则返回实际数量）。足 K 仍需评估近似误差。在真实租户保存两种查询的 EXPLAIN、参数、索引构建成本与结果；执行计划用于确认实际索引路径，召回质量由回退前的原始 HNSW 结果与精确结果对拍验证。

### 4.3 写入、发布与复核事务

1. **入队调度、领取与库内基线克隆。** 同仓库同幂等键同参数返回原任务，异参返回 `409`。作为节省外部配额的 MVP 调度策略，同一仓库最多允许存在一个活跃（`queued` 或 `leased`）的 `scan` 任务，并发异参扫描请求直接返回 `409 Conflict` 并附带当前活跃 `taskId`（快照正确性仍由发布阶段的父指针条件更新兜底）。领取任务使用行锁或条件更新，在 `attempt_count < 3` 时原子递增 attempt 序号并发放新 `lease_token`。领取 `scan` 时，API 在同一或紧随的初始化步骤中废弃旧草稿、新建绑定当前 `attempt_id` 的 `building` 草稿，并通过库内 `INSERT ... SELECT` 从 `parent_snapshot_id` 克隆 `snapshot_issues`、`graph_entities` 与 `graph_edges` 基线，Worker 仅需提交本次增量差量。
2. **双层鉴权与拒绝迟到写入。** 所有内部 Worker 写操作先验证服务级凭据（`WORKER_API_TOKEN`），再在事务内锁定任务行，使用数据库时间校验 `leased` 状态、当前 `attempt_id`、`lease_token` 与到期时间，校验产物归属并检查条件更新命中数；任一不符立即回滚。扫描差量批次仅能修改自己仍为 `building` 的草稿，旧 attempt 在租约有效期内已写入的草稿数据永不并入接管者的结果。
3. **原子发布。** 验证成员及图谱/向量差量批次完整后，按预期父指针对仓库行做条件更新（首次发布允许父指针为空）。必须恰好命中一行；发布标志、成员可见性、采集水位、attempt 成功态与任务成功态在同一事务提交。竞争失败保持原发布指针。所有常规读入口只接受已发布快照。
4. **登记三类取证记录。** 可信的只读工具适配器根据实际拉取或库内核查结果写入 `task_evidence_reads` 并返回 `evidence_id`，模型无权自行构造登记记录。`source_span` 由源码读取器解析实际内容后登记行区间与摘要哈希；`repo_event` 登记目标快照内真实存在的不可变事件版本引用；`ci_run` 登记真实查询到的 `run_id + run_attempt + head_sha`。报告仅能引用本次有效 attempt 的 `evidence_id`（仅 `source_span` 可声明落在已登记行区间内的子区间）；API 核验 attempt 归属、判别类型约束、子区间边界与摘要一致性，越界、伪造或跨 attempt 引用一律拒绝。因此即使重复 Issue 审查全程只调阅历史 Issue 而不读源码，也能合法产出有据可查的报告。
5. **交付和复核。** 在有效租约内原子提交报告、证据关联、attempt 终态与任务成功状态。若成功响应因网络中断丢失，重传按 `(task_id, attempt_id)` 幂等返回已提交报告，禁止覆盖。人工复核在同一事务内对 `decision_version` 做条件递增并追加裁决；版本落后返回 `409` 与当前服务端状态，客户端保留未提交草稿。

### 4.4 OceanBase 实例基线与迁移前冒烟检查

本地已部署的 OceanBase CE 实例版本为 **4.3.5.6**，运行 MySQL 兼容租户 `test` 与业务库 `issuelens`，挂载数据与 OBD 集群目录。根据 OceanBase 4.3.5 版本演进语义，BP3 之前 `ob_vector_memory_limit_percentage = 0` 表示不分配向量内存，而从 BP3 起（含 `4.3.5.6`）默认 `0` 表示自适应分配，不能仅凭参数为 `0` 假定建索引失败，也不应盲目硬编码固定百分比。编写正式迁移前，先在目标租户执行 HNSW 冒烟检查：记录实测版本号、租户总内存与 `ob_vector_memory_limit_percentage` 当前值，实测 `VECTOR(1024)` 建表、HNSW 建索引、写入、`EXPLAIN` 与查询；仅当实测报向量内存不足或索引异常时再按具体错误显式调整配额并记录前后差异。

## 5. 关键业务流程、状态机与接口契约

### 5.1 导入扫描 → 按需取证审查 → 人工复核全链路时序

```mermaid
sequenceDiagram
    actor M as 维护者 (Web)
    participant API as @issuelens/api
    participant OB as OceanBase 4.3
    participant W as @issuelens/worker
    participant Ext as GitHub / LLM

    M->>API: 1. POST /v1/repositories (导入仓库 URL) + POST /v1/tasks (scan)
    API->>OB: 登记仓库，校验无活跃同仓 scan 后写入 queued 任务
    W->>API: 2. 持服务凭据领取 scan 租约与 token，API 库内克隆父快照基线生成新草稿
    W->>Ext: 固定 Head SHA，分页拉取元数据与变更路径 (源码正文读取=0)
    W->>Ext: 只为缺少向量的 Issue 版本生成 Qwen3 向量
    W->>API: 分批幂等提交新增/变更版本、成员差量、图谱差量和缺失向量并请求发布
    API->>OB: 3. 单事务校验父版本与租约 token，切换 published_snapshot_id

    M->>API: 4. POST /v1/tasks (review: repositoryId + issueNumber + snapshotId?)
    API->>OB: 解析快照成员并冻结目标 issueVersionId，写入 queued 任务
    W->>API: 5. 领取 review 租约与 token，查询相似历史候选与图谱邻域
    API->>OB: 执行快照隔离的 HNSW 向量混合检索 + 局部图查询
    W->>Ext: 6. Pi Agent 循环(单次 attempt <=6轮)：按线索查源码/事件/CI 并登记 evidence_id
    W->>API: 7. 提交结构化报告、证据引用与当次 attempt 预算账单
    API->>OB: 核验本 attempt 的三类 evidence_id 与子区间，同事务写入报告并完结任务

    M->>API: 8. GET /v1/reviews/{reportId} 查看证据高亮与推断结论
    M->>API: 9. POST /v1/reviews/{reportId}/decisions (带 expectedVersion 复核)
    API->>OB: 乐观锁递增复核版本，追加写入 review_decisions
```

### 5.2 任务生命周期与审查结论状态机

系统严格区分**执行任务状态**与**业务证据结论状态**，避免将“模型超时失败”误标为“仓库未实现该功能”：

```mermaid
stateDiagram-v2
    [*] --> queued: POST /v1/tasks 入队
    queued --> leased: Worker 原子抢占租约 (attempt++)
    leased --> leased: 携带 lease_token 心跳续租
    leased --> queued: 瞬时故障或租约超时 且 attempt < maxAttempts(3)
    leased --> failed: 达到 maxAttempts(3) 或确定性轮数/预算耗尽不收敛
    leased --> succeeded: 产物校验通过并原子落库

    state succeeded {
        [*] --> ConclusionCheck
        ConclusionCheck --> verified: 源码与测试证据充分且可定位
        ConclusionCheck --> partial: 定位到部分实现但存在测试/边界缺口
        ConclusionCheck --> not_found: 检索范围覆盖充分且确认无相关实现
        ConclusionCheck --> unknown: 正常产出报告，证据不足或冲突
    }
```

### 5.3 核心 HTTP 接口契约、内部鉴权与预算协议

所有接口以 `/v1` 为前缀，请求与响应结构由 `@issuelens/contracts` 统一定义与运行时校验。公开接口统一使用 `repositoryId + issueNumber + snapshotId?` 寻址议题，由服务端在目标已发布快照中校验成员归属并解析不可变 `issueVersionId`：

| 公开接口路径 | 核心入参 | 返回语义与冲突/边界保障 |
| :--- | :--- | :--- |
| `POST /v1/repositories` | `githubUrl` | 返回规范化后的 `repositoryId` 与当前已发布快照信息；重复导入幂等返回同一记录 |
| `GET /v1/repositories` | 无 | 返回已导入仓库与各自的最新已发布快照，供首页直接浏览 |
| `GET /v1/repositories/{id}/issues` | `snapshotId?`, `q?`, `label?`, `cursor?` | 基于指定已发布快照（默认当前已发布）分页返回 Issue 及最新审查/复核状态摘要 |
| `GET /v1/repositories/{id}/issues/{issueNumber}` | `snapshotId?` | 返回该快照绑定的不可变 `issueVersion` 正文、标签、关联历史审查报告列表及跨快照变更提示 |
| `POST /v1/tasks` | `repositoryId`, `type`, `params`, `idempotencyKey` | 返回 `202` 与 `taskId`；审查入参含 `issueNumber + snapshotId?` 并在创建时冻结 `issueVersionId`；同键异参或同仓已有活跃异参 `scan` 返回 `409` |
| `GET /v1/tasks/{taskId}` | `taskId` | 返回任务状态、阶段摘要、各 attempt 累计读取字节/Token 消耗统计与脱敏错误日志（不含 `lease_token`） |
| `POST /v1/retrieval/candidates` | `repositoryId`, `issueNumber`, `snapshotId`, `limit` | 校验快照成员后排除同 `issueNumber` 自身，返回候选 Issue、`distance`、`similarity = 1 - distance` 与索引版本 |
| `GET /v1/graph/neighborhood` | `snapshotId`, `entityKey`, `depth`, `limit` | 返回受深度（≤2）与节点上限保护的关联 PR、Commit、源码文件与测试节点邻域 |
| `GET /v1/reviews/{reportId}` | `reportId` | 返回结论状态、模块归属建议、经核验的三类证据引用、预算账单及最新快照对比提示 |
| `POST /v1/reviews/{reportId}/decisions` | `action`, `labels`, `rationale`, `expectedVersion` | 记录维护者裁决；`expectedVersion` 不匹配时返回 `409 Conflict` 及服务端最新状态 |

**Worker 内部写接口与双层鉴权**：
- 内部接口集合（`/v1/internal/worker/*`）覆盖：领取任务、心跳续租、提交扫描差量批次、登记三类取证记录、请求快照发布、提交审查报告或失败结单。
- **双层鉴权约束**：URL 前缀本身不提供安全隔离。所有内部接口首先校验服务级共享凭据（`Authorization: Bearer <WORKER_API_TOKEN>`）以确认合法 Worker 身份；除领取外的全部写操作还须携带 `(taskId, attemptId, leaseToken)`，在数据库事务内核验当前 attempt 写权与租约有效期。浏览器端公开接口严禁接收或返回内部凭据与 `leaseToken`。

**单次 Attempt 预算与任务重试熔断协议**：
- **单次 Attempt 独立配额**：模型对话轮数 `≤ 6` 轮（契合现有 `runReview` 对 `maxTurns >= 1` 的正整数要求，单轮允许并行调用多个只读工具）、源码文件读取上限 `≤ 12` 个文件、累计源码正文读取 `≤ 96 KB`。
- **有限重试与故障分类**：统一设定 `maxAttempts = 3`（首次执行 + 最多 2 次重试；极端情况下单任务理论消耗上限为 18 轮、36 个文件读取额度、288 KB，Token 与费用按每次 attempt 独立记账并汇总）。**仅瞬时故障**（网络超时、Provider 5xx、Worker 进程失联导致租约过期）在 `attempt < 3` 时重排队列，新 attempt 获得完整的单次预算并重新建立本 attempt 的 `evidence_id` 台账；**确定性预算/轮数耗尽不收敛**或不可恢复的输入错误直接将任务标记为终态 `failed`，避免同一问题连续空耗三份预算。
- **软上限收束与并行预扣**：每轮模型请求先占用 1 轮额度；单轮并行工具调用共享同一个原子额度计数器，执行前先预留文件数与最大可读取字节数，读取完成后按实际字节结算并归还余量。达到读取软上限时拒绝新增源码读取并向模型返回截断说明；从倒数第二轮起注入收束提示，最后一轮仅依据已登记证据生成结论（证据不足则正常产出 `unknown` 报告并 `succeeded` 结单）。若最后一轮模型仍强行发起工具调用而无最终文本，现有 `runReview` 抛出轮数上限错误，该 attempt 记为确定性 `failed` 并保留已消耗账单。Worker 已接入只读工具、同步预算预扣与结构化报告校验。

## 6. 部署现状与全栈交付目标

Compose 已编排数据库、db-init、API、Worker、Web 与可选 seed。当前课程部署的 API 与迁移使用 test 租户凭据，Worker 使用独立服务令牌。

### 6.1 容器编排拓扑

```mermaid
flowchart LR
    subgraph ComposeNet["Docker Compose 网络 (issuelens_default)"]
        WebC["web 容器 (Nginx 静态托管 + /v1 反向代理, 端口 8080)"]
        ApiC["api 容器 (Node.js 26 原生 TS 运行 @issuelens/api, 端口 3000)"]
        WorkerC["worker 容器 (Node.js 26 运行 @issuelens/worker 守护进程)"]
        MigrateC["db-init 一次性容器 (服务凭据初始化与幂等 SQL 迁移)"]
        OBC[("oceanbase 容器 (oceanbase-ce:4.3.5-lts, 端口 2881)")]
    end

    Browser["宿主机浏览器 (http://localhost:8080)"] --> WebC
    WebC --> ApiC
    WorkerC --> ApiC
    OBC -.->|"1. healthcheck healthy"| MigrateC
    MigrateC -.->|"2. completed_successfully"| ApiC
    ApiC -.->|"3. healthcheck /v1/health"| WorkerC
    MigrateC --> OBC
    ApiC --> OBC
```

### 6.2 软硬件环境要求与部署文件组织

- **硬件建议**：x86_64 / ARM64 Linux 或 macOS（Docker Desktop / Engine 24+），分配内存 `≥ 8 GB`（OceanBase `mini` 模式需约 5~6 GB 内存）、磁盘可用空间 `≥ 15 GB`。
- 当前配置见 [compose.yaml](../compose.yaml)。deploy/docker 提供镜像与反向代理配置，apps/api/src/db/migrations 保存业务迁移。demo profile 的 seed 通过 API 请求真实 Worker 生成两次扫描与三条报告。报告应注明实际推理或离线回放模式。

### 6.3 当前可运行步骤

在项目根目录执行。首次安装创建本地配置后，填写两个非空密码；已有数据库应沿用原凭据。[初始化恢复脚本](../scripts/finish-oceanbase-init.sh) 要求 OB_TENANT_PASSWORD 仅含大小写英文字母和数字，这是该脚本的输入约束。

```bash
[ -f .env ] || (umask 077 && cp .env.example .env)
# 首次创建后先编辑 .env，填写 OB_SYS_PASSWORD 和 OB_TENANT_PASSWORD
docker compose config -q
docker compose --profile demo up -d --build
docker compose ps
```

若首次初始化中断，先查启动日志；确认集群已启动、业务租户初始化缺失时，可从根目录执行 `docker compose exec -T oceanbase sh -s < scripts/finish-oceanbase-init.sh`。当前健康检查验证业务库 SQL 连接。已在保留原数据库挂载的环境完成全栈构建、幂等迁移及经 8080 的健康检查。运行步骤与测试命令见 [README](../README.md)。

## 7. 成果展示动线、可测指标与工程验收

### 7.1 五步直观成果展示路径（Demo Showcase）

以下为目标演示。系统界面与数据设计围绕可观测、易验证的展示动线组织，评审时可在 5 分钟内完整呈现核心工程价值：

1. **三层架构与国产数据库状态总览**：打开 Web 控制台展示当前连接的 OceanBase 租户版本、快照统计、向量索引文档数与任务队列状态；支持一键加载内置演示仓库快照（目标离线模式使用冻结的推理回放），也可输入真实 GitHub 仓库触发增量扫描，直观看到**导入期源码读取字节数 = `0`**。
2. **OceanBase 向量 + 图谱混合召回演示**：点选一条典型缺陷 Issue（如“Token 刷新后并发请求认证失败”），界面展示由 OceanBase HNSW 向量索引召回的历史相似 Issue（含相似度分值）及关联 PR/Commit/测试文件局部知识图谱。
3. **受预算约束的 Pi Agent 按需取证过程**：发起或回放 AI 审查任务，实时展示每轮工具调用读取的具体文件路径、起止行号、累计读取字节数与 Token 进度条，直观体现“按需轻量取证”相比“全仓盲读”的低开销控制。
4. **可验证证据溯源 vs 诚实 `Unknown` 对照**：
   - 在证据充分的 Issue 报告中，点击证据标签直接高亮展开对应 Commit SHA 下的源码片段与单测断言；
   - 切换至一条故意缺失线索或已触达读取软上限的对比 Issue，展示系统诚实输出 `unknown` 并列出已排查范围与缺口，而非编造虚假文件名。
5. **版本不可变与乐观锁并发复核演示**：维护者提交人工裁决修改建议标签；模拟第二个窗口基于旧版本提交复核触发 `409 Conflict` 保护提示；随后触发仓库新快照扫描，展示页面同时保留“原报告关联的旧 SHA 证据、新快照变更提示与已有人工裁决”。

### 7.2 可测技术指标与验证目标值

当前源码定位与模块归属各验证一个冻结样例，真实仓库多场景标注尚待评测。

下表是待验证目标（向量召回与近似重合率阈值为拟定目标，先在独立开发集试跑校准后随评测协议一并冻结，不阻塞首份 DDL 迁移）。计划通过 `evals/` 与自动化测试脚本在固定标注评测集（含 20+ 条真实开源仓库标注 Issue，覆盖功能问答、缺陷定位、重复判断与线索不足四类场景）上产出实测数字：

| 指标类别 | 具体可测指标定义 | 基础达标要求 | 进阶目标值 | 验证方法与数据来源 |
| :--- | :--- | :--- | :--- | :--- |
| **轻量导入成本** | 导入/增量同步阶段的源码正文读取文件数与源码 LLM 调用次数 | 严格为 `0`（即使仓库新增大型无关源码目录仍为 `0`） | 严格为 `0` | 覆盖全部 `task_attempts`（含失败与过期重试）核查读取统计，并与 GitHub 客户端底层请求计数交叉断言 |
| **审查预算控制** | 单次 Attempt 读取源码字节与轮数上限 / 单任务最大尝试次数（`maxAttempts = 3`） | 单次 Attempt `≤ 96 KB` 且 `≤ 6` 轮（100% 不溢出）；确定性耗尽不触发重试 | 成功 Attempt 平均读取 `≤ 32 KB`、平均 `≤ 4` 轮 | 按 `task_attempts` 汇总成功、失败、过期明细；分别报告单次 Attempt 用量分布与含重试的任务总成本 |
| **重复议题向量召回** | 无时间穿越历史候选集上的重复 Issue 查询宏平均 `Duplicate Recall@5` | 拟定 `≥ 65%`（且优于同可见集合关键词检索基线） | 拟定 `≥ 80%` | 独立开发集校准阈值后在冻结评测集测算；单列无合格历史重复真值的查询数 |
| **近似索引保真度** | **触发精确回退前**原始 HNSW 结果与精确余弦 Top-5 的宏平均重合率 `HNSW–Exact Overlap@5` | 拟定 `≥ 95%` | 拟定 `≥ 98%`，且端到端混合检索 P95 `< 150 ms` | 同租户同快照对拍精确 Top-K 与回退前 HNSW 结果（精确候选不足 5 条时按实际条数归一） |
| **取证与归属质量** | 标注集相关源码文件 Top-5 召回率 / 模块归属建议准确率 | 文件召回率 `≥ 70%`，模块归属准确率 `≥ 75%` | 文件召回率 `≥ 85%`，模块归属准确率 `≥ 85%` | 运行 `evals/` 评测脚本比对人工标注真值表 |
| **证据引用真实性** | 落库报告中三类 `evidence_id` 归属合法性及源码子区间真实存在率 | `100%`（API 强校验拦截伪造 ID、跨 attempt 引用与越界行号） | `100%` | 注入伪造证据 ID、跨 attempt 引用与越界行号响应，执行契约与 API 拦截测试 |
| **数据库并发与隔离** | 未发布快照数据泄露率 / 同一任务并发有效租约比例 / 复核并发静默覆盖率 | 三项异常发生率均为 `0%` | 三项异常发生率均为 `0%` | 针对独立 OceanBase 测试库运行并发事务与租约接管集成测试 |

**补充验收与数据口径**

- **重复 Issue Recall@K 防穿越规则**：每条有人工金标准的查询，以命中的历史重复项数除以该查询全部合格历史重复项数，再做查询宏平均；单列无合格历史重复项的查询数。候选必须早于查询 Issue 创建时间，所有正文、标签、评论、图边和模型上下文仅取评测截止时刻可观察的历史版本；事后打上的重复标签、关联评论和未来修复 PR 仅供评分比对。无法重建当时可观察输入的样本排除并登记。
- **OceanBase 检索对拍口径**：在同一查询集与相同可见快照成员集合上对比关键词检索、精确向量 Top-K 与 HNSW Top-K。分别记录对人工真值的 `Duplicate Recall@K`、**回退前**原始 `HNSW–Exact Overlap@K`（避免精确回退掩盖近似漏召）、候选不足与回退触发次数、端到端 P95 延迟、HNSW 索引构建耗时及租户向量内存占用；归档 K 值、过采样倍数、快照 ID、模型版本、样本量与冷热缓存条件。
- **引用真实性 vs 证据充分性分离**：API 自动校验保障 100% 引用真实性（片段/事件/CI 确实在当次 attempt 读取且区间合法）；语义层面的“证据充分性”由人工标注所引证据能否支撑结论，单独报告支持项数、总评项数与标注分歧。
- **核心一致性集成用例**：① S1 未变 Issue 在 S2 增量克隆发布后仍可被向量与列表召回，且绑定 S1 的旧报告与冻结 `issueVersionId` 原样可回放；② 库内克隆父快照图谱后边端点完整性 100% 成立，同仓并发异参 `scan` 返回 `409`；③ Worker A 租约过期、Worker B 接管后，A 的迟到批次、续租和结单因 `lease_token` 不匹配全部被拒，且 B 不能引用 A 登记的 `evidence_id`；④ 仅使用 `repo_event` 证据的重复 Issue 审查可合法落库；⑤ 并行读取竞争最后一份预算额度时不超额，且确定性耗尽不触发额外重试。

### 7.3 分层自动化测试与增量交付切片

| 测试层级 | 运行环境与依赖 | 核心验证目标 |
| :--- | :--- | :--- |
| **单元与契约测试** | Node.js 原生测试运行器 + Pi faux provider（零网络依赖） | Schema 兼容性解码、审查轮数上限与取消信号、证据不足转 `unknown`、409 错误映射 |
| **OceanBase 存储集成测试** | Docker OceanBase 测试租户（真实 SQL 与向量索引） | HNSW 向量 Top-K 混合过滤准确性、快照父版本冲突拦截、租约抢占互斥与过期重领 |
| **端到端与容器部署测试** | `docker compose` 全栈容器 + 内置演示数据集 | 一键拉起全栈健康检查通过，走通“导入 → 扫描发布 → 检索 → 审查 → 人工复核 → 重扫保留原结论”闭环 |

**实施推进顺序**：
1. **切片一（数据库基座与仓库导入）**：落地 OceanBase 初始化与迁移机制，打通 `repositories`、`issues`、`tasks` 基础表与 Web 仓库/议题列表页；
2. **切片二（快照发布、图谱与向量混合检索）**：接入 `scan`、`indexing`、`graph` 与 `retrieval` HNSW 向量召回，完成未发布快照隔离验证；
3. **切片三（Pi 按需取证审查与人工复核台）**：将已验证的 `worker/review/loop.ts` 接入只读取证工具集、`reviews` 证据核验与乐观锁裁决界面；
4. **切片四（全栈 Docker 封装、演示数据集与评测实测）**：完善多阶段镜像构建与 `compose.yaml` 全栈编排，固化离线演示数据并运行 `evals/` 输出全部指标的实测验证报告。

## 快照分诊、文件召回与按需深审

增量迁移 `0004_triage_knowledge.sql` 在 OceanBase 中扩充图节点职责摘要和报告创建时间，并建立以下数据所有权。

| 模块 | 存储 | 读写约束 |
| --- | --- | --- |
| graph | graph_entities、graph_edges | 模块用 owns_file 关联源码或测试；PR 的 modifies 边来自 GitHub 变更文件元数据。 |
| retrieval | file_embeddings | 快照、实体与模型组成主键。Issue → 文件检索按同一模型使用 1024 维余弦 HNSW，关联 file_metadata 读取模块职责。 |
| triage | issue_tags、issue_clusters、issue_cluster_members | 快照内成员唯一。triage_issues 提供 SQL 视图过滤与计数；采纳后的 verified 标签优先于模型建议。 |

扫描仅读取目录树、议题、README 概览（最多 8 KiB）与最近 20 个 PR 的文件名。第一次轻量模型调用建立模块地图，Qwen 对路径、模块职责与 PR 标题生成文件向量。随后 Worker 携有效租约读取草稿最近 30 条议题及 OceanBase 余弦相似度至少 0.65 的候选对，每批最多 10 条交由模型判断共同根因、总结与打标。分诊错误写入快照覆盖缺口；发布的快照可继续浏览与审查。

维护者发起深审后，Pi 可用 search_related_files 定位实现与测试，再按字节和文件预算读取固定提交的源码。交付事务同时保存报告、引用、建议标签和已有模块的关系。采纳标签与提交报告裁决分别作用于快照议题和不可变报告。仓库删除在一个事务内依外键顺序清理全部派生数据，同时保留其他仓库。
