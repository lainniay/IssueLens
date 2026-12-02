# IssueLens

IssueLens 为维护者保存仓库快照，在 OceanBase 中定位相似历史议题，再由 Pi 通过只读工具收集证据。每条报告保留执行模式、证据归属和人工裁决。离线演示可在无模型密钥的环境中运行。

本项目仅供课程项目在本机 127.0.0.1 演示。公开 API 使用固定的本地维护者身份，请勿将 Web 或 API 入口转发到公网。

## 启动

建议为 Docker 分配 8 GB 内存和 15 GB 可用磁盘，使用支持 Compose v2 的 Docker。首次拉取基础镜像和构建依赖需要网络。宿主机开发及评测使用 Node.js 26、pnpm 12.23.0。

```sh
[ -f .env ] || (umask 077 && cp .env.example .env)
```

首次安装请在新建的配置中填写两个非空数据库密码。恢复脚本要求 `OB_TENANT_PASSWORD` 仅含大小写英文字母和数字。已有数据目录请沿用原凭据。随后在仓库根目录运行

```sh
docker compose config -q
docker compose --profile demo up -d --build
docker compose --profile demo ps -a
curl -fsS http://127.0.0.1:8080/v1/health
```

首次数据库初始化可持续数分钟。db-init 和 seed 成功后退出码为 0，API 和数据库应显示 healthy。去掉 `--profile demo` 可按需在页面导入。运行中的业务库文件挂载在 `data/oceanbase`，数据库端口默认绑定本机 2881，Web 入口绑定本机 8080。API 经 Nginx 访问，Worker 服务凭据由 db-init 在命名卷中生成，也可用至少 16 字符的 `WORKER_API_TOKEN` 覆盖。数据迁移记录 SQL 摘要并可重跑。

若首次创建业务租户中断，在日志中确认 observer 已就绪后可执行

```sh
docker compose logs --tail 100 oceanbase
docker compose exec -T oceanbase sh -s < scripts/finish-oceanbase-init.sh
docker compose --profile demo up -d
```

## Repository analysis

1. Paste a GitHub URL and choose **Analyze**. A new analysis fetches every open issue, checks out a fixed commit, indexes files in OceanBase, clusters and tags issues, and queues a review for each issue. The workspace opens after the last review succeeds. **Analyze again** in **System Status** creates a fresh snapshot.
2. Use **Open Triage** for cluster representatives, **All Open** for every open issue, or choose a module to see its responsibilities and test-file pairings. Search, label and conclusion filters apply across pages.
3. Open an issue to read the latest review, expand its pinned code excerpts and compare the original issue. Use **Re-run Review** to add a report and **History** to inspect earlier decisions and evidence.
4. Accept suggested labels or add a maintainer decision in the issue sidebar. A concurrent decision returns HTTP 409 and preserves the draft for resubmission.

**Load Demo Repository** uses an in-memory repository and deterministic Pi replay. Live workers use a private cache of shallow Git snapshots with a 512 MiB per-repository allowance. Source reads use tracked regular files, Git blob IDs and line offsets at the pinned SHA. Set `REVIEW_CONCURRENCY` to 1–12 (default 3). The optional `CODEGRAPH_BIN` points to an installed CodeGraph CLI inside the worker. Its disposable symbol index supplements the built-in plugins when available. Plugin availability is recorded with the snapshot. System Status shows the selected snapshot’s review attempts, file reads, bytes and tokens. When a batch finishes with failed reviews, **Retry analysis** resumes those issues against the same commit and preserves completed reviews.

真实仓库扫描默认使用 Compose 内的 Ollama 和 1024 维 Qwen3 Embedding。首次扫描前下载模型：

```sh
docker compose up -d ollama
docker compose exec -T ollama ollama pull qwen3-embedding:0.6b
```

模型保存在 `ollama-models` 卷中。Worker 通过 `http://ollama:11434/v1/embeddings` 访问模型。自定义服务时同时设置 `EMBEDDING_URL` 和 `EMBEDDING_MODEL`。真实审查另需 `PI_PROVIDER`、`PI_MODEL` 和对应凭据。GitHub 只读令牌可通过 `GITHUB_TOKEN` 配置。外部服务的可用性与费用由部署环境决定。

## 验证与复现

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm check:boundaries
pnpm test
pnpm --filter @issuelens/web build
docker compose exec -T oceanbase sh -c 'MYSQL_PWD="$OB_TENANT_PASSWORD" obclient -h127.0.0.1 -P2881 -uroot@test -e "CREATE DATABASE IF NOT EXISTS issuelens_test"'
OB_DATABASE=issuelens_test node --env-file=.env --test apps/api/src/db/*.test.ts
node tests/e2e/worker-recovery.ts
node tests/e2e/worker-flow.ts
OB_DATABASE=issuelens_test node --env-file=.env evals/run-eval.ts
```

集成测试和检索评测在 `issuelens_test` 中创建测试仓库。端到端验证经 8080 为离线演示仓库追加任务、快照与复核记录。浏览器验收运行 `node tests/e2e/browser.ts`，依赖匹配的 Chromium 和 ChromeDriver，可通过 `CHROME_BIN` 与 `CHROMEDRIVER` 指定路径。

实测样本、截止时间规则、回退前指标和执行计划见 [评测报告](evals/latest-report.md) 和 [样本说明](evals/dataset/README.md)。OceanBase 向量索引启动条件与实测 DDL 见 [冒烟记录](docs/oceanbase-smoke-notes.md)。模块边界与数据库事务设计见 [架构文档](docs/architecture.md)。
