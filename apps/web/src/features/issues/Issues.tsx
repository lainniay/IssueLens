import { useEffect, useLayoutEffect, useState } from "react";
import {
  GraphEntityKey,
  type Infer,
  type SnapshotId,
  type RepositoryId,
  type Issue,
  type IssueDetail,
  type ReviewView,
  type Candidates,
  type Neighborhood,
  type TaskId,
} from "@issuelens/api-client";
import { api } from "../../app/api.ts";
import { Graph } from "../graph/Graph.tsx";
import { LatestRequest } from "../../app/request.ts";
export function Issues({
  repo,
  snap,
  onTaskStart,
  revision,
  onReport,
  onSelectIssue,
}: {
  repo: RepositoryId;
  snap: SnapshotId;
  onTaskStart: () => (id: TaskId) => void;
  revision: number;
  onReport: (report: Infer<typeof ReviewView>, issueNumber: number) => void;
  onSelectIssue: () => void;
}) {
  const [q, search] = useState(""),
    [label, filter] = useState(""),
    [items, list] = useState<Infer<typeof Issue>[]>([]),
    [num, choose] = useState<number>(),
    [cursor, page] = useState<string>(),
    [next, more] = useState<string | null>(null);
  const [detail, show] = useState<Infer<typeof IssueDetail>>(),
    [hits, rank] = useState<Infer<typeof Candidates>>(),
    [graph, draw] = useState<Infer<typeof Neighborhood>>(),
    [candidateError, setCandidateError] = useState(""),
    [error, fail] = useState("");
  const [requests] = useState(() => ({
    graph: new LatestRequest(),
    report: new LatestRequest(),
    task: new LatestRequest(),
  }));
  useLayoutEffect(
    () => () => {
      requests.graph.invalidate();
      requests.report.invalidate();
      requests.task.invalidate();
    },
    [requests, repo, snap, num],
  );
  function selectIssue(number: number) {
    if (number !== num) onSelectIssue();
    choose(number);
  }
  const onError = (e: unknown) => fail(String(e));
  useEffect(() => {
    let active = true;
    api
      .issues(repo, {
        snapshotId: snap,
        q,
        label,
        ...(cursor ? { cursor } : {}),
      })
      .then((data) => {
        if (active) {
          list(data.items);
          choose((current) =>
            data.items.some((i) => i.issueNumber === current)
              ? current
              : data.items[0]?.issueNumber,
          );
          more(data.nextCursor);
        }
      })
      .catch((error) => {
        if (active) onError(error);
      });
    return () => {
      active = false;
    };
  }, [repo, snap, q, label, cursor]);
  useEffect(() => {
    let active = true;
    show(undefined);
    rank(undefined);
    setCandidateError("");
    draw(undefined);
    fail("");
    if (num === undefined) return;
    api
      .issue(repo, num, snap)
      .then((value) => {
        if (active) show(value);
      })
      .catch((error) => {
        if (active) onError(error);
      });
    api
      .candidates({
        repositoryId: repo,
        snapshotId: snap,
        issueNumber: num,
        limit: 5,
      })
      .then((value) => {
        if (active) rank(value);
      })
      .catch((error) => {
        if (active) setCandidateError(String(error));
      });
    const entityKey = GraphEntityKey.parse("issue:" + num);
    const current = requests.graph.begin([repo, snap, entityKey].join("/"));
    api
      .graph({ snapshotId: snap, entityKey, depth: 2, limit: 20 })
      .then((value) => {
        if (active && current()) draw(value);
      })
      .catch((error) => {
        if (active && current()) onError(error);
      });
    return () => {
      active = false;
    };
  }, [repo, snap, num, revision]);
  return (
    <div className="columns">
      <section>
        <h2>议题</h2>
        <input
          aria-label="关键词"
          placeholder="搜索标题或正文"
          value={q}
          onChange={(e) => {
            search(e.target.value);
            page(undefined);
          }}
        />
        <input
          aria-label="标签"
          placeholder="按标签筛选"
          value={label}
          onChange={(e) => {
            filter(e.target.value);
            page(undefined);
          }}
        />
        {items.map((i) => (
          <button
            className="issue"
            aria-pressed={num === i.issueNumber}
            key={i.issueVersionId}
            onClick={() => selectIssue(i.issueNumber)}
          >
            #{i.issueNumber}　{i.title}
          </button>
        ))}
        {next && <button onClick={() => page(next)}>下一页</button>}
      </section>
      <div>
        {error && <p role="alert">{error}</p>}
        {detail && (
          <section>
            <small>
              #{num} · {detail.issue.issueVersionId}
            </small>
            <h2>{detail.issue.title}</h2>
            <p>{detail.issue.body}</p>
            <button
              onClick={() => {
                const onTask = onTaskStart();
                const current = requests.task.begin(
                  [repo, snap, detail.issue.issueNumber].join("/"),
                );
                api
                  .enqueue({
                    repositoryId: repo,
                    type: "review",
                    params: {
                      issueNumber: detail.issue.issueNumber,
                      snapshotId: snap,
                    },
                    idempotencyKey: crypto.randomUUID(),
                  })
                  .then((t) => {
                    if (current()) onTask(t.taskId);
                  })
                  .catch((error) => {
                    if (current()) onError(error);
                  });
              }}
            >
              运行 Pi 审查
            </button>
            {detail.reportIds.map((id) => (
              <button
                className="secondary"
                key={id}
                onClick={() => {
                  const current = requests.report.begin(
                    [repo, snap, detail.issue.issueNumber, id].join("/"),
                  );
                  api
                    .report(id)
                    .then((value) => {
                      if (current()) onReport(value, detail.issue.issueNumber);
                    })
                    .catch((error) => {
                      if (current()) onError(error);
                    });
                }}
              >
                查看报告 {id.slice(0, 8)}
              </button>
            ))}
          </section>
        )}
        {candidateError && (
          <p role="status">相似议题暂不可用：{candidateError}</p>
        )}
        {hits && (
          <section>
            <h3>相似议题</h3>
            <small>
              {hits.modelVersion} ·{" "}
              {hits.usedFallback ? "已回退到精确检索" : "HNSW"}
            </small>
            {hits.items.map((h) => (
              <p key={h.issueVersionId}>
                <button
                  className="link"
                  onClick={() => selectIssue(h.issueNumber)}
                >
                  #{h.issueNumber} {h.title}
                </button>{" "}
                · 距离 {h.distance.toFixed(4)} · 相似度{" "}
                {h.similarity.toFixed(4)}
              </p>
            ))}
          </section>
        )}
        {graph && (
          <Graph
            data={graph}
            select={(entityKey) => {
              const current = requests.graph.begin(
                [repo, snap, entityKey].join("/"),
              );
              api
                .graph({ snapshotId: snap, entityKey, depth: 1, limit: 20 })
                .then((value) => {
                  if (current()) draw(value);
                })
                .catch((error) => {
                  if (current()) onError(error);
                });
            }}
          />
        )}
      </div>
    </div>
  );
}
