import { useEffect, useRef, useState } from "react";
import type {
  Infer,
  IssuePage,
  IssueListView,
  RepositoryId,
  SnapshotId,
} from "@issuelens/api-client";
import { TaskId, ApiClientError } from "@issuelens/api-client";
import { api } from "../../app/api.ts";
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconExternalLink,
  IconFileCode,
  IconFilter,
  IconFlask,
  IconGroup,
  IconLayers,
  IconList,
  IconModule,
  IconOverview,
  IconSearch,
  IconTag,
  IconTarget,
  IconVolumeOff,
  IconX,
} from "../../ui/icons.tsx";
import {
  bucketIssues,
  formatTagLabel,
  githubIssueUrl,
  groupAvailableTags,
  repoSlug,
  verdictMeta,
  type IssueRow,
} from "../../ui/labels.ts";
import { Tag } from "./Tags.tsx";
import { VerdictIcon } from "../reviews/Review.tsx";
import { IssueDetails } from "./IssueDetails.tsx";

type ViewId = Infer<typeof IssueListView>;

const navViews: readonly {
  id: ViewId;
  label: string;
}[] = [
  { id: "focus", label: "待处理" },
  { id: "clusters", label: "聚合问题" },
  { id: "missing_tests", label: "缺少测试" },
  { id: "useless", label: "低价值" },
  { id: "all", label: "全部 Issue" },
];

const statusOptions = [
  { value: "", label: "全部结论" },
  { value: "verified", label: "已确认" },
  { value: "partial", label: "部分相关" },
  { value: "not_found", label: "待实现" },
  { value: "unknown", label: "待补充" },
  { value: "unreviewed", label: "待分析" },
];

function ViewIcon({ id, size = 15 }: { id: ViewId; size?: number }) {
  switch (id) {
    case "focus":
      return <IconTarget size={size} />;
    case "clusters":
      return <IconLayers size={size} />;
    case "missing_tests":
      return <IconFlask size={size} />;
    case "useless":
      return <IconVolumeOff size={size} />;
    case "all":
      return <IconList size={size} />;
  }
}

export function Issues({
  repo,
  snap,
  githubUrl,
  headSha,
  revision,
  homeSignal,
  onReviewed,
}: {
  repo: RepositoryId;
  snap: SnapshotId;
  githubUrl: string;
  headSha: string | undefined;
  revision: number;
  homeSignal: number;
  onReviewed: () => void;
}) {
  const prefix = "#" + snap + "/issues/";
  function readLocation() {
    const hash = window.location.hash;
    const value = hash.startsWith(prefix) ? hash.slice(prefix.length) : "";
    return /^[1-9]\d*$/.test(value) ? Number(value) : undefined;
  }

  const [selected, setSelected] = useState(readLocation);
  const [overview, setOverview] = useState(() => readLocation() === undefined);
  const [view, setView] = useState<ViewId>("focus");
  const [module, setModule] = useState("");
  const [q, search] = useState("");
  const [label, setLabel] = useState("");
  const [status, setStatus] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [collapsedBuckets, setCollapsedBuckets] = useState<
    Record<string, boolean>
  >({});
  const [pages, setPages] = useState<string[]>([]);
  const [openFilter, setOpenFilter] = useState<"label" | "status" | null>(null);
  const filterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (homeSignal > 0) {
      window.location.hash = "";
      setSelected(undefined);
      setOverview(true);
      setModule("");
      setView("focus");
      setPages([]);
    }
  }, [homeSignal]);

  useEffect(() => {
    const sync = () => {
      const num = readLocation();
      setSelected(num);
      if (num !== undefined) setOverview(false);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [snap]);

  useEffect(() => {
    if (!openFilter) return;
    function onDocClick(e: MouseEvent) {
      if (
        filterRef.current &&
        !filterRef.current.contains(e.target as Node)
      ) {
        setOpenFilter(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpenFilter(null);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [openFilter]);

  function select(n: number | undefined) {
    window.location.hash = n === undefined ? "" : prefix + n;
    setSelected(n);
  }

  const [data, setData] = useState<Infer<typeof IssuePage>>();
  const [error, fail] = useState("");
  const [refresh, reload] = useState(0);
  const taskPrefix = "issuelens.review." + snap + ".";
  const [jobs, setJobs] = useState<Record<number, TaskId>>(() => {
    const pending: Record<number, TaskId> = {};
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(taskPrefix)) continue;
      const id = TaskId.safeParse(sessionStorage.getItem(key));
      if (id.success) pending[Number(key.slice(taskPrefix.length))] = id.data;
    }
    return pending;
  });
  const [messages, setMessages] = useState<Record<number, string>>({});

  function finish(n: number, message: string) {
    sessionStorage.removeItem(taskPrefix + n);
    setJobs((previous) => {
      const next = { ...previous };
      delete next[n];
      return next;
    });
    setMessages((previous) => ({ ...previous, [n]: message }));
    onReviewed();
  }

  const cursor = pages.at(-1);
  useEffect(() => {
    let active = true;
    fail("");
    api
      .issues(repo, {
        snapshotId: snap,
        q: overview ? "" : q,
        tag: overview ? "" : label,
        status: overview ? "" : status,
        module: overview ? "" : module,
        view: overview ? "focus" : view,
        ...(!overview && cursor ? { cursor } : {}),
      })
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [
    repo,
    snap,
    overview,
    q,
    label,
    status,
    module,
    view,
    cursor,
    revision,
    refresh,
  ]);

  function navigateView(v: ViewId) {
    setOverview(false);
    setView(v);
    setModule("");
    setPages([]);
    select(undefined);
  }

  function navigateModule(moduleKey: string) {
    setOverview(false);
    setView("all");
    setModule(moduleKey);
    setPages([]);
    select(undefined);
  }

  function clearFilters() {
    search("");
    setLabel("");
    setStatus("");
    setPages([]);
  }

  const currentModule = data?.moduleDetails.find((m) => m.key === module);
  const currentViewMeta = navViews.find((v) => v.id === view)!;
  const backLabel = overview
    ? "总览"
    : currentModule?.title ?? currentViewMeta.label;
  const hasFilters = Boolean(q || label || status);
  const tagGroups = groupAvailableTags(data?.availableTags ?? []);
  const buckets = data ? bucketIssues(data.items) : [];

  function isBucketCollapsed(id: string, defaultCollapsed?: boolean) {
    return id in collapsedBuckets
      ? Boolean(collapsedBuckets[id])
      : Boolean(defaultCollapsed);
  }

  function toggleBucket(id: string, defaultCollapsed?: boolean) {
    const currently = isBucketCollapsed(id, defaultCollapsed);
    setCollapsedBuckets((prev) => ({ ...prev, [id]: !currently }));
  }

  function renderIssueRow(i: IssueRow, hideModuleKey?: string) {
    const verdict = verdictMeta(i.conclusionStatus, i.tags);
    const visibleTags = i.tags
      .filter((t) => !hideModuleKey || t.tagKey !== hideModuleKey)
      .slice(0, 4);
    const ghHref = githubIssueUrl(githubUrl, i.issueNumber);
    const isMerged = Boolean(i.cluster && i.cluster.memberCount >= 2);
    const headline = isMerged ? i.cluster!.title : i.title;
    const summaryText = i.cluster?.summary ?? i.summary;

    return (
      <div
        className="issue-row"
        key={i.issueNumber}
        role="button"
        tabIndex={0}
        onClick={() => select(i.issueNumber)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            select(i.issueNumber);
          }
        }}
      >
        <div className="issue-row-icon">
          <VerdictIcon status={i.conclusionStatus} size={16} />
        </div>

        <div className="issue-row-body">
          <div className="issue-row-title-line">
            <span className="issue-row-title">{headline}</span>
            {isMerged && (
              <span className="cluster-pill">
                <IconLayers size={11} />
                合并 {i.cluster!.memberCount} 条
              </span>
            )}
          </div>

          {summaryText && (
            <p className="issue-row-summary">{summaryText}</p>
          )}

          <div className="issue-row-meta">
            <span className="issue-num">
              {isMerged
                ? `主 #${i.issueNumber} (+${i.cluster!.memberCount - 1})`
                : `#${i.issueNumber}`}
            </span>
            <span className="verdict-inline" data-tone={verdict.tone}>
              {verdict.label}
            </span>
            {visibleTags.map((t) => (
              <Tag key={t.tagKey} tag={t} />
            ))}
          </div>
        </div>

        <div className="issue-row-right">
          {i.fileCount > 0 && (
            <span className="file-count-pill" title="关联代码文件数">
              <IconFileCode size={13} />
              {i.fileCount}
            </span>
          )}
          <a
            className="icon-btn"
            href={ghHref}
            target="_blank"
            rel="noreferrer"
            title={`在 GitHub 打开 #${i.issueNumber}`}
            onClick={(e) => e.stopPropagation()}
          >
            <IconExternalLink size={14} />
          </a>
        </div>
      </div>
    );
  }

  return (
    <main
      className={selected === undefined ? "workspace" : "workspace is-detail"}
    >
      {Object.entries(jobs).map(([n, id]) => (
        <ReviewWatcher
          key={id}
          id={id}
          finish={(message) => finish(Number(n), message)}
        />
      ))}

      {selected === undefined && (
        <aside className="sidebar" aria-label="工作台导航">
          <div className="sidebar-section">
            <div className="sidebar-heading">工作台</div>
            <button
              type="button"
              className={"nav-item" + (overview ? " is-active" : "")}
              onClick={() => {
                setOverview(true);
                setModule("");
                select(undefined);
              }}
            >
              <IconOverview size={15} />
              <span className="nav-label">总览</span>
            </button>
            {navViews.map((v) => {
              const active = !overview && !module && view === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  className={"nav-item" + (active ? " is-active" : "")}
                  onClick={() => navigateView(v.id)}
                >
                  <ViewIcon id={v.id} size={15} />
                  <span className="nav-label">{v.label}</span>
                  <span className="nav-count">
                    {data?.counts[v.id] ?? "—"}
                  </span>
                </button>
              );
            })}
          </div>

          {data && data.moduleDetails.length > 0 && (
            <div className="sidebar-section">
              <div className="sidebar-heading">代码模块</div>
              {data.moduleDetails.map((m) => {
                const active = !overview && module === m.key;
                return (
                  <button
                    key={m.key}
                    type="button"
                    className={"nav-item" + (active ? " is-active" : "")}
                    onClick={() => navigateModule(m.key)}
                  >
                    <IconModule size={15} />
                    <span className="nav-label">{m.title}</span>
                    {m.files > 0 && (
                      <span
                        className="nav-sub"
                        title={`${m.covered} / ${m.files} 个文件关联测试`}
                      >
                        {m.covered}/{m.files}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      )}

      <div className="main-pane">
        {error && (
          <div className="banner banner-error" role="alert">
            {error}
          </div>
        )}

        {selected !== undefined ? (
          <IssueDetails
            key={selected}
            repo={repo}
            snap={snap}
            githubUrl={githubUrl}
            headSha={headSha}
            number={selected}
            modules={data?.modules ?? []}
            backLabel={backLabel}
            revision={revision}
            back={() => select(undefined)}
            select={select}
            selectModule={navigateModule}
            reviewing={Boolean(jobs[selected])}
            message={messages[selected] ?? ""}
            onReview={(id) => {
              sessionStorage.setItem(taskPrefix + selected, id);
              setJobs((previous) => ({ ...previous, [selected]: id }));
            }}
            onEdit={() => reload((n) => n + 1)}
          />
        ) : overview ? (
          <div className="overview-shell">
            <header className="page-header">
              <div>
                <div className="repo-title-line">
                  <h1>{repoSlug(githubUrl)}</h1>
                  {headSha && (
                    <span className="sha-badge">{headSha.slice(0, 7)}</span>
                  )}
                </div>
                <p className="page-subtitle">
                  {data
                    ? `${data.counts.all} 条开放 Issue 收敛为 ${data.counts.focus} 项待处理问题 · ${data.moduleDetails.length} 个代码模块`
                    : "正在加载仓库总览…"}
                </p>
              </div>
              <a
                className="btn btn-subtle btn-sm"
                href={githubUrl}
                target="_blank"
                rel="noreferrer"
              >
                <span>GitHub 仓库</span>
                <IconExternalLink size={13} />
              </a>
            </header>

            <section className="kpi-grid" aria-label="问题统计">
              <button
                type="button"
                className="kpi-card"
                onClick={() => navigateView("focus")}
              >
                <div className="kpi-top">
                  <span className="kpi-icon">
                    <IconTarget size={15} />
                  </span>
                  <span className="kpi-title">待处理</span>
                </div>
                <strong className="kpi-number">
                  {data?.counts.focus ?? "—"}
                </strong>
              </button>

              <button
                type="button"
                className="kpi-card"
                onClick={() => navigateView("clusters")}
              >
                <div className="kpi-top">
                  <span className="kpi-icon">
                    <IconLayers size={15} />
                  </span>
                  <span className="kpi-title">聚合问题</span>
                </div>
                <strong className="kpi-number">
                  {data?.counts.clusters ?? "—"}
                </strong>
              </button>

              <button
                type="button"
                className="kpi-card"
                onClick={() => navigateView("missing_tests")}
              >
                <div className="kpi-top">
                  <span className="kpi-icon">
                    <IconFlask size={15} />
                  </span>
                  <span className="kpi-title">缺少测试</span>
                </div>
                <strong className="kpi-number">
                  {data?.counts.missing_tests ?? "—"}
                </strong>
              </button>

              <button
                type="button"
                className="kpi-card"
                onClick={() => navigateView("useless")}
              >
                <div className="kpi-top">
                  <span className="kpi-icon">
                    <IconVolumeOff size={15} />
                  </span>
                  <span className="kpi-title">低价值</span>
                </div>
                <strong className="kpi-number">
                  {data?.counts.useless ?? "—"}
                </strong>
              </button>
            </section>

            {data && data.moduleDetails.length > 0 && (
              <section className="section-block">
                <div className="section-head">
                  <h2>代码模块</h2>
                </div>
                <div className="module-grid">
                  {data.moduleDetails.map((m) => {
                    const pct =
                      m.files > 0
                        ? Math.round((m.covered / m.files) * 100)
                        : 0;
                    return (
                      <button
                        type="button"
                        className="module-card"
                        key={m.key}
                        onClick={() => navigateModule(m.key)}
                      >
                        <div className="module-card-head">
                          <span className="module-card-title">
                            <IconModule size={15} />
                            <strong>{m.title}</strong>
                          </span>
                          <IconChevronRight
                            size={15}
                            className="module-arrow"
                          />
                        </div>
                        {m.summary && (
                          <p className="module-card-summary">{m.summary}</p>
                        )}
                        <div className="module-card-foot">
                          <div className="coverage-bar">
                            <div
                              className="coverage-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="coverage-label">
                            测试覆盖 {m.covered}/{m.files}（{pct}%）
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {data && data.items.length > 0 && (
              <section className="section-block">
                <div className="section-head">
                  <h2>优先处理</h2>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => navigateView("focus")}
                  >
                    查看全部（{data.counts.focus}）
                    <IconChevronRight size={14} />
                  </button>
                </div>
                <div className="card list-card">
                  {data.items.slice(0, 6).map((i) => renderIssueRow(i))}
                </div>
              </section>
            )}
          </div>
        ) : (
          <div className="list-shell">
            <header className="page-header">
              <div>
                <h1>{currentModule?.title ?? currentViewMeta.label}</h1>
                {currentModule && (
                  <p className="page-subtitle">
                    {currentModule.summary}{" "}
                    <span className="coverage-inline">
                      · 测试覆盖 {currentModule.covered}/{currentModule.files}
                    </span>
                  </p>
                )}
              </div>

              <div className="segmented" role="group" aria-label="视图模式">
                <button
                  type="button"
                  className={grouped ? "is-active" : ""}
                  onClick={() => setGrouped(true)}
                >
                  <IconGroup size={14} />
                  <span>分组</span>
                </button>
                <button
                  type="button"
                  className={!grouped ? "is-active" : ""}
                  onClick={() => setGrouped(false)}
                >
                  <IconList size={14} />
                  <span>列表</span>
                </button>
              </div>
            </header>

            <div className="filter-bar" ref={filterRef}>
              <div className="filter-search">
                <IconSearch size={15} className="search-icon" />
                <input
                  aria-label="搜索问题"
                  placeholder="搜索标题、摘要或 #编号…"
                  value={q}
                  onChange={(e) => {
                    search(e.target.value);
                    setPages([]);
                  }}
                />
                {q && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="清除搜索"
                    onClick={() => {
                      search("");
                      setPages([]);
                    }}
                  >
                    <IconX size={13} />
                  </button>
                )}
              </div>

              <div className="dropdown">
                <button
                  type="button"
                  className={
                    "btn btn-subtle btn-sm" + (label ? " is-filtered" : "")
                  }
                  aria-expanded={openFilter === "label"}
                  onClick={() =>
                    setOpenFilter((f) => (f === "label" ? null : "label"))
                  }
                >
                  <IconTag size={14} />
                  <span>{label ? formatTagLabel(label) : "标签"}</span>
                  <IconChevronDown size={13} />
                </button>
                {openFilter === "label" && (
                  <div className="popover-panel filter-popover">
                    <div className="popover-header">
                      <span>按标签筛选</span>
                      {label && (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            setLabel("");
                            setPages([]);
                            setOpenFilter(null);
                          }}
                        >
                          清除
                        </button>
                      )}
                    </div>
                    <div className="tag-popover-groups">
                      {tagGroups.map((g) => (
                        <div className="tag-group" key={g.id}>
                          <div className="tag-group-title">{g.label}</div>
                          <div className="tag-group-items">
                            {g.tags.map((k) => (
                              <button
                                key={k}
                                type="button"
                                className={
                                  "tag-option" +
                                  (label === k ? " is-selected" : "")
                                }
                                onClick={() => {
                                  setLabel(label === k ? "" : k);
                                  setPages([]);
                                  setOpenFilter(null);
                                }}
                              >
                                <span className="tag-option-check">
                                  {label === k ? <IconCheck size={12} /> : null}
                                </span>
                                <span>{formatTagLabel(k)}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                      {tagGroups.length === 0 && (
                        <p className="popover-empty">暂无可用标签</p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="dropdown">
                <button
                  type="button"
                  className={
                    "btn btn-subtle btn-sm" + (status ? " is-filtered" : "")
                  }
                  aria-expanded={openFilter === "status"}
                  onClick={() =>
                    setOpenFilter((f) => (f === "status" ? null : "status"))
                  }
                >
                  <IconFilter size={14} />
                  <span>
                    {statusOptions.find((o) => o.value === status)?.label ??
                      "结论"}
                  </span>
                  <IconChevronDown size={13} />
                </button>
                {openFilter === "status" && (
                  <div className="popover-panel status-popover">
                    <div className="popover-header">
                      <span>按结论筛选</span>
                    </div>
                    <div className="status-options">
                      {statusOptions.map((opt) => (
                        <button
                          key={opt.value || "all"}
                          type="button"
                          className={
                            "tag-option" +
                            (status === opt.value ? " is-selected" : "")
                          }
                          onClick={() => {
                            setStatus(opt.value);
                            setPages([]);
                            setOpenFilter(null);
                          }}
                        >
                          <span className="tag-option-check">
                            {status === opt.value ? (
                              <IconCheck size={12} />
                            ) : null}
                          </span>
                          <span>{opt.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {hasFilters && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={clearFilters}
                >
                  重置
                </button>
              )}
            </div>

            {!data ? (
              <div className="card">
                <div className="loading-state">正在加载…</div>
              </div>
            ) : data.items.length === 0 ? (
              <div className="card">
                <div className="empty-state">
                  <p>当前条件下暂无匹配问题</p>
                  {hasFilters && (
                    <button
                      type="button"
                      className="btn btn-subtle btn-sm"
                      onClick={clearFilters}
                    >
                      清除筛选
                    </button>
                  )}
                </div>
              </div>
            ) : grouped ? (
              <div className="bucket-stack">
                {buckets.map((bucket) => {
                  const collapsed = isBucketCollapsed(
                    bucket.id,
                    bucket.defaultCollapsed,
                  );
                  return (
                    <section
                      className="card bucket-card"
                      data-tone={bucket.tone}
                      key={bucket.id}
                    >
                      <button
                        type="button"
                        className="bucket-header"
                        aria-expanded={!collapsed}
                        onClick={() =>
                          toggleBucket(bucket.id, bucket.defaultCollapsed)
                        }
                      >
                        <span className="bucket-left">
                          {collapsed ? (
                            <IconChevronRight size={15} />
                          ) : (
                            <IconChevronDown size={15} />
                          )}
                          <span
                            className="bucket-dot"
                            data-tone={bucket.tone}
                          />
                          <strong>{bucket.title}</strong>
                        </span>
                        <span className="bucket-count">
                          {bucket.items.length}
                        </span>
                      </button>
                      {!collapsed && (
                        <div className="bucket-body">
                          {bucket.items.map((i) => renderIssueRow(i, module))}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            ) : (
              <section className="card list-card" aria-label="问题列表">
                {data.items.map((i) => renderIssueRow(i, module))}
              </section>
            )}

            {(pages.length > 0 || data?.nextCursor) && (
              <div className="pagination">
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  disabled={!pages.length}
                  onClick={() => setPages((p) => p.slice(0, -1))}
                >
                  上一页
                </button>
                <span className="muted">第 {pages.length + 1} 页</span>
                <button
                  type="button"
                  className="btn btn-subtle btn-sm"
                  disabled={!data?.nextCursor}
                  onClick={() =>
                    data?.nextCursor && setPages([...pages, data.nextCursor])
                  }
                >
                  下一页
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

function ReviewWatcher({
  id,
  finish,
}: {
  id: TaskId;
  finish: (message: string) => void;
}) {
  const callback = useRef(finish);
  callback.current = finish;
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const task = await api.task(id);
        if (!active) return;
        if (task.status === "succeeded" || task.status === "failed") {
          callback.current(
            (task.status === "succeeded" ? "重新分析已完成" : "分析失败") +
              (task.attempts.at(-1)?.failure?.message
                ? " · " + task.attempts.at(-1)?.failure?.message
                : ""),
          );
          return;
        }
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiClientError && error.status === 404) {
          callback.current("分析任务已失效");
          return;
        }
      }
      timer = setTimeout(poll, 700);
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id]);
  return null;
}
