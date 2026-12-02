import { useEffect, useRef, useState } from "react";
import {
  GraphEntityKey,
  type Infer,
  type IssueDetail,
  type RepositoryId,
  type SnapshotId,
  type TaskId,
  type ReviewView,
  type ReportId,
  type Neighborhood,
  type Candidates,
  type FileCandidates,
} from "@issuelens/api-client";
import { api, newTaskKey } from "../../app/api.ts";
import {
  IconArrowLeft,
  IconChevronDown,
  IconChevronRight,
  IconCircleDot,
  IconExternalLink,
  IconFileCode,
  IconLayers,
  IconModule,
  IconNetwork,
  IconRefresh,
  IconSparkles,
} from "../../ui/icons.tsx";
import { githubIssueUrl, verdictMeta } from "../../ui/labels.ts";
import { Graph } from "../graph/Graph.tsx";
import { Review, VerdictIcon } from "../reviews/Review.tsx";
import { FileRow } from "./FileRow.tsx";
import { Tags } from "./Tags.tsx";

interface RelatedIssueEntry {
  issueNumber: number;
  title: string;
  role: "主 Issue" | "合并" | "相关";
}

export function IssueDetails({
  repo,
  snap,
  githubUrl,
  headSha,
  number,
  modules,
  backLabel,
  revision,
  back,
  select,
  selectModule,
  onReview,
  onEdit,
  reviewing,
  message,
}: {
  repo: RepositoryId;
  snap: SnapshotId;
  githubUrl: string;
  headSha: string | undefined;
  number: number;
  modules: string[];
  backLabel: string;
  revision: number;
  back: () => void;
  select: (n: number) => void;
  selectModule: (moduleKey: string) => void;
  onReview: (id: TaskId) => void;
  onEdit: () => void;
  reviewing: boolean;
  message: string;
}) {
  const [detail, setDetail] = useState<Infer<typeof IssueDetail>>();
  const [report, setReport] = useState<Infer<typeof ReviewView>>();
  const [history, pick] = useState<ReportId>();
  const [files, setFiles] = useState<Infer<typeof FileCandidates>>();
  const [graph, setGraph] = useState<Infer<typeof Neighborhood>>();
  const [hits, setHits] = useState<Infer<typeof Candidates>>();
  const entity = GraphEntityKey.parse("issue:" + number);
  const [graphOpen, setGraphOpen] = useState(false);
  const [error, fail] = useState("");
  const [edit, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const active = useRef(true);

  useEffect(() => {
    window.scrollTo(0, 0);
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    api
      .issue(repo, number, snap)
      .then((d) => {
        if (current) setDetail(d);
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [repo, snap, number, revision, edit]);

  const id = history ?? detail?.reports[0]?.reportId;
  useEffect(() => {
    if (!id) {
      setReport(undefined);
      return;
    }
    let current = true;
    api
      .report(id)
      .then((r) => {
        if (current) setReport(r);
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [id]);

  useEffect(() => {
    let current = true;
    api
      .files({
        repositoryId: repo,
        snapshotId: snap,
        issueNumber: number,
        limit: 10,
      })
      .then((r) => {
        if (current) setFiles(r);
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [repo, snap, number, revision]);

  useEffect(() => {
    let current = true;
    api
      .candidates({
        repositoryId: repo,
        snapshotId: snap,
        issueNumber: number,
        limit: 6,
      })
      .then((r) => {
        if (current) setHits(r);
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [repo, snap, number]);

  useEffect(() => {
    if (!graphOpen) return;
    let current = true;
    api
      .graph({ snapshotId: snap, entityKey: entity, depth: 2, limit: 24 })
      .then((r) => {
        if (current) setGraph(r);
      })
      .catch((e) => {
        if (current) fail(String(e));
      });
    return () => {
      current = false;
    };
  }, [snap, entity, graphOpen]);

  async function rerun() {
    setBusy(true);
    try {
      const t = await api.enqueue({
        type: "review",
        repositoryId: repo,
        idempotencyKey: newTaskKey(),
        params: { issueNumber: number, snapshotId: snap },
      });
      onReview(t.taskId);
      if (active.current) pick(undefined);
    } catch (e) {
      if (active.current) fail(String(e));
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const issueHref = githubIssueUrl(githubUrl, number);
  const latestStatus =
    report?.conclusionStatus ?? detail?.reports[0]?.conclusionStatus ?? null;
  const latestVerdict = verdictMeta(latestStatus, detail?.tags);
  const assignedModules =
    detail?.nodes.filter((n) => n.key.startsWith("module:")) ?? [];

  const relatedIssues: RelatedIssueEntry[] = [];
  if (detail) {
    const seen = new Set<number>();
    relatedIssues.push({
      issueNumber: number,
      title: detail.issue.title,
      role: "主 Issue",
    });
    seen.add(number);
    for (const m of detail.members) {
      if (seen.has(m.issueNumber)) continue;
      seen.add(m.issueNumber);
      relatedIssues.push({
        issueNumber: m.issueNumber,
        title: m.title,
        role: "合并",
      });
    }
    for (const h of hits?.items ?? []) {
      if (seen.has(h.issueNumber)) continue;
      seen.add(h.issueNumber);
      relatedIssues.push({
        issueNumber: h.issueNumber,
        title: h.title,
        role: "相关",
      });
    }
  }

  const problemTitle = detail?.cluster?.title ?? detail?.issue.title ?? "";

  return (
    <div className="detail-shell">
      <div className="detail-topbar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={back}>
          <IconArrowLeft size={15} />
          <span>返回{backLabel}</span>
        </button>

        <div className="detail-topbar-actions">
          {detail && detail.reports.length > 1 && (
            <select
              className="compact-select"
              aria-label="历史分析版本"
              value={id ?? ""}
              onChange={(e) =>
                pick(
                  detail.reports.find((r) => r.reportId === e.target.value)
                    ?.reportId,
                )
              }
            >
              {detail.reports.map((r, i) => (
                <option key={r.reportId} value={r.reportId}>
                  {i === 0
                    ? `最新（共 ${detail.reports.length} 次）`
                    : (r.createdAt?.slice(0, 16) ?? "历史版本")}{" "}
                  · {verdictMeta(r.conclusionStatus).label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="btn btn-subtle btn-sm"
            disabled={busy || reviewing}
            onClick={() => void rerun()}
          >
            <IconRefresh
              size={14}
              className={busy || reviewing ? "spin" : undefined}
            />
            <span>{busy || reviewing ? "分析中…" : "重新分析"}</span>
          </button>
          <a
            className="btn btn-dark btn-sm"
            href={issueHref}
            target="_blank"
            rel="noreferrer"
          >
            <span>GitHub #{number}</span>
            <IconExternalLink size={13} />
          </a>
        </div>
      </div>

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}
      {message && !reviewing && (
        <div className="banner banner-info" role="status">
          {message}
        </div>
      )}

      {!detail ? (
        <div className="loading-state">正在加载问题详情…</div>
      ) : (
        <>
          <header className="detail-header">
            <div className="detail-title-row">
              <h1>{problemTitle}</h1>
              {detail.cluster && (
                <span className="cluster-pill">
                  <IconLayers size={12} />
                  合并 {detail.cluster.memberCount} 条
                </span>
              )}
            </div>
            <div className="detail-meta-row">
              <span className="verdict-pill" data-tone={latestVerdict.tone}>
                <VerdictIcon status={latestStatus} size={13} />
                {latestVerdict.label}
              </span>
              <span className="meta-sep">·</span>
              <Tags
                tags={detail.tags}
                modules={modules}
                edit={async (mutation) => {
                  try {
                    await api.tags(repo, number, {
                      ...mutation,
                      snapshotId: snap,
                    });
                    if (active.current) {
                      refresh((n) => n + 1);
                      onEdit();
                    }
                  } catch (e) {
                    if (active.current) fail(String(e));
                  }
                }}
              />
            </div>
          </header>

          <div className="detail-grid">
            <div className="detail-main">
              {detail.cluster && (
                <section className="card cluster-banner">
                  <div className="card-header">
                    <div className="card-title-row">
                      <IconLayers size={15} className="cluster-icon" />
                      <h3>聚合问题综述</h3>
                    </div>
                    <span className="muted-count">
                      {detail.cluster.memberCount} 条 Issue
                    </span>
                  </div>
                  <div className="card-body">
                    <p className="cluster-desc">{detail.cluster.summary}</p>
                  </div>
                </section>
              )}

              {report && id === report.reportId ? (
                <Review
                  report={report}
                  changed={
                    detail.changedSinceSnapshot || report.snapshotId !== snap
                  }
                  githubUrl={githubUrl}
                  tags={detail.tags}
                  onSelectIssue={select}
                />
              ) : id ? (
                <section className="card">
                  <div className="card-body loading-state">
                    正在加载诊断结论…
                  </div>
                </section>
              ) : (
                <section className="card">
                  <div className="card-body empty-review">
                    <IconSparkles size={18} className="brief-sparkle" />
                    <div>
                      <h3>暂无诊断报告</h3>
                    </div>
                    <button
                      type="button"
                      className="btn btn-dark btn-sm"
                      disabled={busy || reviewing}
                      onClick={() => void rerun()}
                    >
                      {busy || reviewing ? "分析中…" : "立即分析"}
                    </button>
                  </div>
                </section>
              )}

              <section className="card">
                <button
                  type="button"
                  className="card-collapse-trigger"
                  aria-expanded={graphOpen}
                  onClick={() => setGraphOpen((v) => !v)}
                >
                  <span className="card-title-row">
                    <IconNetwork size={15} />
                    <span>知识图谱</span>
                  </span>
                  {graphOpen ? (
                    <IconChevronDown size={15} />
                  ) : (
                    <IconChevronRight size={15} />
                  )}
                </button>
                {graphOpen && (
                  <div className="card-body graph-card-body">
                    {graph ? (
                      <Graph
                        data={graph}
                        githubUrl={githubUrl}
                        headSha={headSha}
                        currentIssue={number}
                        onSelectIssue={select}
                      />
                    ) : (
                      <p className="muted">正在加载图谱…</p>
                    )}
                  </div>
                )}
              </section>
            </div>

            <aside className="detail-rail">
              <section className="card rail-card">
                <div className="card-header">
                  <div className="card-title-row">
                    <IconCircleDot size={15} />
                    <h3>关联 Issue</h3>
                  </div>
                  <span className="muted-count">{relatedIssues.length}</span>
                </div>
                <div className="card-body rail-file-list">
                  {relatedIssues.map((item) => (
                    <a
                      key={item.issueNumber}
                      className="file-link-row"
                      href={githubIssueUrl(githubUrl, item.issueNumber)}
                      target="_blank"
                      rel="noreferrer"
                      title={`#${item.issueNumber} ${item.title}`}
                    >
                      <span
                        className={
                          "file-icon" +
                          (item.role === "主 Issue"
                            ? " is-primary"
                            : item.role === "合并"
                              ? " is-merged"
                              : "")
                        }
                      >
                        <IconCircleDot size={13} />
                      </span>
                      <span className="file-info">
                        <span className="issue-rail-title">
                          <code>#{item.issueNumber}</code> {item.title}
                        </span>
                        <span className="file-sub">{item.role}</span>
                      </span>
                      <IconExternalLink size={13} className="file-ext" />
                    </a>
                  ))}
                </div>
              </section>

              <section className="card rail-card">
                <div className="card-header">
                  <div className="card-title-row">
                    <IconFileCode size={15} />
                    <h3>关联代码</h3>
                  </div>
                  {files && (
                    <span className="muted-count">{files.items.length}</span>
                  )}
                </div>
                <div className="card-body rail-file-list">
                  {!files && <p className="muted rail-pad">正在加载文件…</p>}
                  {files?.items.length === 0 && (
                    <p className="muted rail-pad">暂无关联代码文件</p>
                  )}
                  {files?.items.map((f) => (
                    <FileRow
                      key={f.key}
                      file={f}
                      githubUrl={githubUrl}
                      headSha={headSha}
                    />
                  ))}
                </div>
              </section>

              {assignedModules.length > 0 && (
                <section className="card rail-card">
                  <div className="card-header">
                    <div className="card-title-row">
                      <IconModule size={15} />
                      <h3>所属模块</h3>
                    </div>
                  </div>
                  <div className="card-body rail-body">
                    {assignedModules.map((m) => (
                      <button
                        type="button"
                        className="module-rail-item"
                        key={m.key}
                        onClick={() => selectModule(m.key)}
                      >
                        <strong>{m.label}</strong>
                        {m.summary && <span>{m.summary}</span>}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
