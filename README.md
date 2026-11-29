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

## 五步演示

1. 打开 [本地审查台](http://127.0.0.1:8080)，查看 OceanBase 版本、向量数与队列。首页直接打开已发布的演示仓，也可以点仓库名浏览。需要新快照时点击“加载／更新离线演示”，查看本次扫描的读取字节数。
2. 选择 #5，查看相似议题的距离和相似度，打开回放报告查看关联 #1 的历史证据。
3. 在 #1 的局部图谱点击文件节点，运行 Pi 审查。任务完成后打开报告，展开固定 SHA 的源码片段。
4. 对照 #4 的 unknown 报告与 #1 的 verified 报告，观察 attempt 轮数与读取字节数。两个浏览器窗口打开同一报告后分别复核，后提交的窗口将保留草稿并展示版本冲突。
5. 再次扫描，用快照选择器返回旧快照，核对原报告、证据和裁决。demo 种子通过固定幂等键生成双快照，页面新扫描具有独立任务标识。

真实仓库扫描在 Worker 上配置 `EMBEDDING_URL`（兼容 OpenAI embeddings 的 BGE-M3 完整端点）。真实审查另需 `PI_PROVIDER`、`PI_MODEL` 和对应凭据。GitHub 只读令牌可通过 `GITHUB_TOKEN` 配置。外部服务的可用性与费用由部署环境决定。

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
