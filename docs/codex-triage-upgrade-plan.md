# IssueLens 知识图谱、智能分诊与极简 GitHub 审查台升级计划

> **目标**：在不破坏现有 5 包边界、OceanBase 强一致事务与零 `any` 强类型纪律的前提下，将 IssueLens 从“基础检索原型”升级为**真正能帮维护者做 Review 的 DeepWiki 风格知识图谱 + 聚类分诊 + 打标工作台**，并彻底净化 UI 信息噪音。
>
> **核心技术原则**：
> 1. **100% 基于单一国产关系型数据库 OceanBase（标准 SQL + 原生 `VECTOR(1024)` HNSW）**，严禁引入 Neo4j / Redis / 外挂向量库；
> 2. **严控过度防御与强类型**：只在 HTTP / 外部模型 / DB 映射边缘解析，模块内部信任强类型，严禁 `any`；
> 3. **控制 LLM 成本与延迟**：采用“**OceanBase 向量粗召回 + DeepSeek 批量轻分诊（聚类总结与初始打标）+ 按需深度 Pi 源码审查**”两段式 Agent 参与，绝不对全仓 Issue 逐条盲目调用 6 轮深度推理；
> 4. **保护已有数据与配置**：严禁覆写 `.env`（已配置 `deepseek/deepseek-flash`、`GITHUB_TOKEN` 与 `qwen3-embedding:0.6b`），严禁执行删卷命令。

---

## Phase A · OceanBase 数据库增量建模（标准 SQL 关系 + 向量扩展）

新增迁移 `apps/api/src/db/migrations/0004_triage_knowledge.sql`（**不修改 `0001`~`0003` 已有迁移**），在 OceanBase 内完成知识图谱增强、文件向量、标签体系与主题簇建模：

1. **知识图谱实体增强（DeepWiki 模块/文件语义）**：
   - `ALTER TABLE graph_entities ADD COLUMN summary TEXT;`（用于存储 `module:*` 模块职责简介、`file:*`/`test:*` 文件角色说明；保持向后兼容，可为空）。
2. **源码文件/模块向量表（归属 `retrieval` 模块）**：
   - 新增 `file_embeddings`：
     - 列：`repository_id CHAR(36) NOT NULL`、`snapshot_id CHAR(36) NOT NULL`、`entity_key VARCHAR(384) NOT NULL`、`model_version VARCHAR(64) NOT NULL`、`embedding VECTOR(1024) NOT NULL`；
     - 约束：`PRIMARY KEY (snapshot_id, entity_key, model_version)`、`KEY idx_file_snap_model (snapshot_id, model_version)`、`FOREIGN KEY (snapshot_id, entity_key) REFERENCES graph_entities(snapshot_id, entity_key)`；
     - 向量索引：`VECTOR INDEX vidx_file_embedding(embedding) WITH(distance=cosine,type=hnsw,lib=vsag)`。
3. **内置 Review 标签表（归属新增 `triage` 模块）**：
   - 新增 `issue_tags`：
     - 列：`snapshot_id CHAR(36) NOT NULL`、`github_issue_number INT NOT NULL`、`tag_key VARCHAR(64) NOT NULL`、`category VARCHAR(16) NOT NULL`（`priority | status | test | type | module`）、`origin VARCHAR(16) NOT NULL`（`github | ai_suggested | verified`）、`rationale TEXT`、`updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)`；
     - 约束：`PRIMARY KEY (snapshot_id, github_issue_number, tag_key)`、`KEY idx_snap_tag (snapshot_id, tag_key, origin)`、`FOREIGN KEY (snapshot_id, github_issue_number) REFERENCES snapshot_issues(snapshot_id, github_issue_number)`。
4. **重复 Issue 主题簇表（归属 `triage` 模块）**：
   - 新增 `issue_clusters`：`id CHAR(36) PRIMARY KEY`、`repository_id CHAR(36) NOT NULL`、`snapshot_id CHAR(36) NOT NULL`、`canonical_issue_number INT NOT NULL`、`title VARCHAR(255) NOT NULL`、`summary TEXT NOT NULL`、`module_key VARCHAR(384)`、`model_version VARCHAR(64) NOT NULL`、`created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)`；外键关联 `snapshots(id)` 与 `snapshot_issues(snapshot_id, canonical_issue_number)`。
   - 新增 `issue_cluster_members`：`cluster_id CHAR(36) NOT NULL`、`snapshot_id CHAR(36) NOT NULL`、`github_issue_number INT NOT NULL`、`role VARCHAR(16) NOT NULL`（`canonical | duplicate`）、`reason TEXT`、`similarity DOUBLE`；`PRIMARY KEY (snapshot_id, github_issue_number)`（约束同一快照内一条 Issue 至多属于一个主题簇），外键关联 `issue_clusters(id)` 与 `snapshot_issues(snapshot_id, github_issue_number)`。
5. **只读 SQL 视图与边界登记**：
   - 在 `scripts/check-boundaries.ts` 中将 `file_embeddings` 登记归属 `retrieval`，将 `issue_tags`、`issue_clusters`、`issue_cluster_members` 登记归属 `triage`；
   - 新增 `apps/api/src/modules/triage/repo.ts` 作为这三张表的唯一写入口，并复用 `INSERT ... SELECT` 在新建扫描草稿时继承父快照已确认（`verified`）的人工标签。

---

## Phase B · 契约、后端模块与数据库 SQL 过滤能力

### B.1 `@issuelens/contracts` 扩展（强类型单一事实源）
1. **内置标准 Review 标签体系（`packages/contracts/src/triage.ts`）**：
   - 固定分类 `TagCategory = "priority" | "status" | "test" | "type" | "module"`；
   - 内置固定 Tag 集合：
     - 优先级/价值：`priority:high`、`priority:normal`、`priority:low`、`useless`；
     - 仓库现状：`status:bug-confirmed`、`status:implemented`、`status:not-implemented`、`status:needs-info`；
     - 测试覆盖：`test:covered`、`test:missing`；
     - 问题类型：`type:bug`、`type:feature`、`type:question`、`type:duplicate`；
     - 模块归属：`module:<slug>`（与图谱 `module:*` 实体对应）。
   - 标签来源 `TagOrigin = "github" | "ai_suggested" | "verified"`。
2. **列表默认 Filter 视图（`IssueListView`）**：
   - `focus`（默认：隐藏 `useless`，并将重复簇的从属 `duplicate` 议题折叠进主议题的 `cluster` 摘要中，避免满屏重复）；
   - `clusters`（仅看成员数 ≥ 2 的重复问题簇及总结文案）；
   - `missing_tests`（筛选带 `test:missing` 标签的议题）；
   - `useless`（集中查看被标为 `useless` 的低价值议题）；
   - `all`（完整平铺全部议题）。
3. **扩展接口契约**：
   - `ReviewOutput` 新增可选 `suggestedLabels`（向后兼容旧报告读取），每项含 `tagKey`、`category`、`reason`；
   - 新增 `FileCandidatesQuery` / `FileCandidates`（OceanBase 向量召回相关源码与测试文件）；
   - 新增 `IssueTagMutation`（一键采纳 AI 建议标签、手动添加或移除标签）；
   - 新增仓库删除响应与快照可读元信息（`snapshots` 列表返回 `{ snapshotId, headSha, publishedAt, issueCount }`，前端彻底告别裸 36 位 UUID）。

### B.2 `apps/api` 新增用例与 SQL 能力
1. **仓库管理即开即用（`DELETE /v1/repositories/:id`）**：
   - 新增 `apps/api/src/usecases/delete-repository.ts`：在单个 ACID 事务中按外键依赖逆序安全删除指定仓库及其快照、图谱、向量、标签、簇、审查报告与任务记录（保证零孤儿数据，且不删其他仓库）。
2. **默认 Filter 与聚类折叠的 SQL 查询（`apps/api/src/modules/triage/repo.ts` + `issues/repo.ts`）**：
   - `GET /v1/repositories/:id/issues` 支持 `view=focus|clusters|missing_tests|useless|all`、`tag`、`module`、`q`、`cursor`，**直接在 OceanBase SQL 层完成过滤、标签/簇信息组装与计数统计**（同时返回各 Filter 视图的计数摘要，供顶部 Tab 展示角标）；
   - `GET /v1/repositories/:id/issues/:number` 返回：议题正文、全部标签（区分 `github / ai_suggested / verified`）、所属主题簇（含聚合总结文案与簇内全部关联 Issue 编号/标题）、关联模块与文件节点、历史审查报告摘要（带 `conclusionStatus`、`decisionVersion`、`createdAt` 而非仅返回裸 ID）。
3. **OceanBase 文件向量混合检索（`POST /v1/retrieval/files`）**：
   - 在 `apps/api/src/modules/retrieval/repo.ts` 新增 `rankRelatedFiles`：取目标 Issue 的 1024 维向量，在 `file_embeddings` 上通过 `WHERE snapshot_id=? AND model_version=? ORDER BY cosine_distance(embedding, ?) APPROXIMATE LIMIT ?` 召回 Top-K 相关源码/测试文件（并关联 `graph_entities` 的 `label` 与 `summary`），实现真正的 **Issue → 相关源码文件** OceanBase HNSW 向量检索；
   - 新增只读源码片段预览路由（或复用受控预览接口），允许维护者点击关联文件查看其模块归属与是否含测试覆盖。
4. **标签采纳与编辑（`POST /v1/repositories/:id/issues/:number/tags`）**：
   - 支持 `accept_suggested`（一键把某条/全部 AI 建议标签升级为 `verified`）、`add`、`remove`；
   - `deliver-review.ts` 交付深度审查报告时，同事务把报告中的 `suggestedLabels` 与 `modules` 写入 `issue_tags`（`origin='ai_suggested'`，不覆盖已存在的人工 `verified` 标签）和 `graph_edges`（`origin='inferred'`）。
5. **内部 Worker 扫描提交扩展**：
   - `submitDelta` 支持提交 `node.summary` 与 `fileVectors`；
   - 新增内部接口 `/v1/internal/worker/triage`（受 `WORKER_API_TOKEN + lease_token` 双层鉴权），在草稿快照写入完 Issue 向量后：
     1. 可查询草稿快照内的 OceanBase 高相似候选对（`similarity >= 0.65`）；
     2. 写入 DeepSeek 分诊产出的 `issue_clusters`、`issue_cluster_members` 与初始 `issue_tags`。

---

## Phase C · Worker 智能增强（DeepWiki 模块图谱 + 两段式 Agent 分诊 + DeepSeek 兼容）

1. **DeepSeek 与多模型兼容（`apps/worker/src/jobs/adapters.ts`）**：
   - 优先从 `builtinModels()` 查找 `PI_PROVIDER / PI_MODEL`（已配置 `deepseek/deepseek-flash` 直接命中）；若同一 provider 存在但模型名不在内置列表（如 `deepseek-chat`），基于该 provider 的模板动态构造 OpenAI 兼容模型，避免误报。
2. **真实仓库元数据增强（`apps/worker/src/scan/source.ts`）**：
   - 除目录树与 Issue 外，拉取根目录 `README.md` 摘要（截断 ≤ 8 KB）及最近最多 20 条 PR 的变更文件路径（`/pulls/{n}/files`），写入 `pr:* -> modifies -> file:* / test:*` 图谱边，保持导入期**源码实现文件正文读取数 = `0`**（README 仅作仓库概览，或明确区分统计）。
3. **DeepWiki 风格模块地图（`apps/worker/src/scan/module-map.ts`）**：
   - 扫描阶段把文件路径列表 + README 摘要发给 DeepSeek 做 **1 次轻量结构化调用**，识别仓库的 3~8 个核心模块（`module:<slug>`、模块中文职责 `summary`、归属目录/文件与测试文件映射），生成 `module:*` 节点和 `module -> owns_file -> file/test` 边；
   - 用 `qwen3-embedding:0.6b` 对每个源码/测试文件生成语义文本（`路径 + 所属模块名与职责 + 关联 PR 标题`）并批量计算 1024 维向量写入 `file_embeddings`！
4. **Agent 批量分诊与聚类精判（`apps/worker/src/triage/cluster-tagger.ts`）**：
   - 扫描写入草稿向量后，先从 OceanBase 拉取高相似候选 Issue 对（向量粗召回）；
   - 将最新最多 30 条 Issue（每批 8~10 条）连同模块地图与向量候选对交给 DeepSeek 做轻量分诊：
     - **不过度依赖向量相似度**：由 DeepSeek 判断语义是否真正同一根因，确认重复才合并成 Cluster，并生成面向维护者的**中文聚合总结文案**；
     - 为每条 Issue 生成初始内置 Tag（`priority:*` 或 `useless`、`type:*`、`module:*`、初步 `test:covered / test:missing` 判断及简短理由）；
   - 分诊步骤失败时降级记录 `coverageGaps`，绝不阻塞快照发布。
5. **深度 Pi 代码审查升级（`apps/worker/src/review/`）**：
   - 在工具集中增加 `search_related_files`（调用 `POST /v1/retrieval/files` 由 OceanBase HNSW 秒出相关源码/测试文件线索）；
   - 更新 Prompt 输出契约，要求 DeepSeek 基于实际读到的源码和测试文件输出 `suggestedLabels`（精准判定 `status:bug-confirmed / status:implemented / status:not-implemented` 与 `test:covered / test:missing`）；
   - **丰富离线演示仓（`apps/worker/src/scan/fixture.ts` & `replay.ts`）**：至少构建 3 个模块（`module:auth`、`module:webhook`、`module:pagination`）、6 个模拟源码与测试文件、2 个清晰的重复问题簇（含总结文案）、2 条 `useless` 样例和丰富的内置 Tag，确保无外网演示同样质感极佳。

---

## Phase D · 极简降噪 + 即开即用的 GitHub 审查台重构（`apps/web`）

彻底告别“工程师调试面板”，按 **GitHub Issues + DeepWiki** 信息层级重做页面：

1. **顶部极简“即开即用”栏**：
   - 左侧：品牌 `IssueLens` + **GitHub 仓库即开即用输入框**（粘贴任意 `https://github.com/owner/repo` 回车直接导入扫描并进入审查）；
   - 中部：紧凑的**最近仓库下拉菜单**（支持切换、每项右侧带 `×` 移除按钮调用 `DELETE /v1/repositories/:id`，以及一个“载入演示仓库”快捷入口）；
   - 右侧：仅保留一个紧凑的 **`OceanBase 系统状态`** 按钮（点击展开抽屉/弹层，展示 OceanBase `4.3.5.6` 版本、快照切换器 `#2 · 16:20 (2222222)`、Issue/文件向量数、队列与任务预算详情——**答辩时点开展示数据库核心数据，平时零视觉干扰**）。
2. **彻底清除面向用户的内部工程噪音**：
   - 主工作区不再出现 36 位随机 UUID、`issueVersionId`、`digestHash`、`source_span · UUID`、`offline_replay`、`fixture-hash-v1`、`复核版本 0` 或裸 `JSON.stringify(...)`；
   - 所有证据卡片人类可读化：源码证据显示 `src/session.ts (L1–L3)` + 代码块；历史议题证据显示 `#1 标题 + 摘要`；CI 证据显示 `GitHub Actions #runId (sha7)`。
3. **左侧主视图：默认 Filter + 聚类折叠列表**：
   - 顶部快捷 Filter 胶囊（带数量角标）：**`重点待办`（默认，折叠重复项并隐藏 useless）** | **`重复问题簇`** | **`缺少测试`** | **`低价值 / Useless`** | **`全部`**；
   - 辅助筛选：关键词搜索 + 模块/标签下拉筛选；
   - 列表项展示：
     - 若为**主题簇主卡片**：左上显示蓝色聚集徽章 `[合并 4 条]`，下方展示一两行 **AI 聚合总结文案** + 彩色内置 Tag（`priority:high`、`module:auth`、`test:missing`）；
     - 若为独立议题：显示 `#编号` + 标题 + 彩色内置 Tag（实心 = 已确认，虚线 = AI 建议）。
4. **右侧主工作台：真正辅助 Review 的 3 段清晰面板**：
   - **① 议题 / 主题簇总览卡**：标题 + 彩色 Tag 栏（**AI 建议标签支持一键“采纳全部”或逐个点选采纳/移除**，也可手动选内置标签添加）+ 若为簇则展示 **AI 总结卡片 & 可展开的簇内重复 Issue 列表** + 顶部右侧醒目主按钮 **`DeepSeek 深度审查`**（点击触发 Pi 读代码取证）。
   - **② DeepWiki 关联代码与模块卡（默认立即可见）**：
     - 展示所属模块及 DeepWiki 模块职责简介；
     - 展示由 **OceanBase 向量检索 + 图谱** 召回的 **相关源码文件与测试文件列表**（清晰标注 `源码` / `测试` 徽章与测试覆盖状态）；
     - 底部可折叠查看“相似历史议题”与“知识图谱关系”。
   - **③ 深度审查证据与人工复核卡**（有审查报告时清晰呈现）：
     - 结论徽章 + 简明结论摘要 + 可展开的 GitHub 风格源码片段证据卡；
     - 简洁的维护者裁决区（接受 / 修改 / 驳回 + 依据，继续完整保留 `409` 冲突保护与跨快照旧证据同屏对照）。

---

## Phase E · 验证、真实仓库实测与文档同步

1. **静态与自动化测试**：
   - `pnpm typecheck`、`pnpm check:boundaries`、`pnpm test`、`pnpm --filter @issuelens/web build`；
   - `pnpm --filter @issuelens/api test:db`（补充覆盖 `0004_triage_knowledge.sql`、`file_embeddings` HNSW 检索、`issue_tags` 一键采纳与默认 Filter SQL 过滤、`issue_clusters` 折叠查询、`DELETE /v1/repositories/:id` 级联清理）；
   - 更新 `tests/e2e/browser.ts` 与 `tests/e2e/worker-flow.ts` 对齐新 UI 与新交互并实测通过。
2. **真实模型端到端冒烟验证（使用 `.env` 中已配好的模型）**：
   - 确认 `ollama` 拥有 `qwen3-embedding:0.6b` 模型，并用真实 `deepseek/deepseek-flash` + `GITHUB_TOKEN` 对一个小型公开仓库（或受控测试仓库）实际跑通一次 `scan → 模块图谱 + 文件向量 + 聚类总结与打标 → 深度 Pi 审查`，验证真实 JSON 输出与 OceanBase 向量召回无报错。
3. **同步更新文档**：
   - 更新 `docs/architecture.md`（补充 `0004` 知识图谱/标签/簇表与两段式 Agent 架构）和 `README.md`（更新新界面演示步骤）。
