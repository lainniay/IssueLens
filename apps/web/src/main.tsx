import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  ApiClientError,
  SnapshotId,
  type Health,
  type Infer,
  type Repository,
  type SnapshotInfo,
  type TaskId,
  type TaskView,
} from "@issuelens/api-client";
import { api, newTaskKey } from "./app/api.ts";
import { LatestRequest } from "./app/request.ts";
import { Repositories } from "./features/repositories/Repositories.tsx";
import { Issues } from "./features/issues/Issues.tsx";
import { TaskPanel, SnapshotReviewUsage } from "./features/tasks/TaskPanel.tsx";
import { AnalysisProgress } from "./features/tasks/AnalysisProgress.tsx";
import { IconSparkles } from "./ui/icons.tsx";
import { repoSlug } from "./ui/labels.ts";
import "./app/style.css";

type Repo = Infer<typeof Repository>;

function App() {
  const [health, setHealth] = useState<Infer<typeof Health> | null>(null);
  const [removedIds] = useState(() => new Set<Repo["repositoryId"]>());
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repo, setRepo] = useState<Repo>();
  const [snap, setSnap] = useState<SnapshotId>();
  const [history, setHistory] = useState<Infer<typeof SnapshotInfo>[]>([]);
  const [tracked, track] = useState<TaskId>();
  const [task, setTask] = useState<Infer<typeof TaskView>>();
  const [error, fail] = useState("");
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selection] = useState(() => new LatestRequest());
  const [notice, notify] = useState("");
  const [visit, setVisit] = useState(0);
  const [homeSignal, setHomeSignal] = useState(0);

  function browse(r: Repo) {
    if (removedIds.has(r.repositoryId)) return;
    selection.invalidate();
    notify("");
    setVisit((n) => n + 1);
    sessionStorage.setItem("issuelens.repository", r.githubUrl);
    setRepo(r);
    setSnap(r.snapshotId ?? undefined);
    setHistory([]);
    fail("");
    setLoading(false);
    setTask(undefined);
    track(r.analysisTaskId ?? undefined);
  }

  useEffect(() => {
    const current = selection.begin("initial");
    Promise.all([api.repositories(), api.health()])
      .then(([rows, h]) => {
        setHealth(h);
        if (!current()) return;
        setRepos(rows);
        const first =
          rows.find(
            (r) =>
              r.githubUrl === sessionStorage.getItem("issuelens.repository"),
          ) ??
          rows.find((r) => r.analysisTaskId) ??
          rows.find(
            (r) =>
              r.snapshotId && !r.githubUrl.endsWith("/issuelens-demo/auth"),
          ) ??
          rows.find((r) => r.snapshotId);
        if (current() && first) browse(first);
      })
      .catch((e) => fail(String(e)));
  }, [selection]);

  useEffect(() => {
    if (!repo) return;
    let active = true;
    api
      .snapshots(repo.repositoryId)
      .then((rows) => {
        if (active) setHistory(rows);
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [repo]);

  useEffect(() => {
    if (!tracked || !repo) return;
    const id = tracked;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api.task(id);
        if (!active) return;
        if (result.status === "succeeded") {
          const [rows, repositories, h] = await Promise.all([
            api.snapshots(repo!.repositoryId),
            api.repositories(),
            api.health(),
          ]);
          if (!active) return;
          setHistory(rows);
          setSnap(rows[0]?.snapshotId);
          setRepos(repositories);
          setHealth(h);
          refresh((n) => n + 1);
        } else if (result.status !== "failed") {
          timer = setTimeout(poll, 600);
        }
        if (active) {
          setTask(result);
          fail("");
        }
      } catch (e) {
        if (active) {
          fail(String(e));
          timer = setTimeout(poll, 1800);
        }
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [tracked, repo]);

  async function analyze(url: string, force = false) {
    const current = selection.begin(url);
    fail("");
    notify("");
    setLoading(true);
    try {
      const r = await api.importRepository({ githubUrl: url });
      if (!current() || removedIds.has(r.repositoryId)) return false;
      let id = r.analysisTaskId;
      if (!id && (!r.snapshotId || force)) {
        try {
          id = (
            await api.enqueue({
              type: "scan",
              repositoryId: r.repositoryId,
              params: {},
              idempotencyKey: newTaskKey(),
            })
          ).taskId;
        } catch (e) {
          if (
            !(
              e instanceof ApiClientError &&
              e.conflict &&
              "activeTaskId" in e.conflict
            )
          )
            throw e;
          id = e.conflict.activeTaskId;
        }
      }
      if (!current() || removedIds.has(r.repositoryId)) return false;
      const updated = { ...r, analysisTaskId: id ?? null };
      setRepos((rows) => [
        updated,
        ...rows.filter((x) => x.repositoryId !== r.repositoryId),
      ]);
      window.history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search,
      );
      browse(updated);
      if (!id) {
        notify(`已打开 ${repoSlug(r.githubUrl)} 的最新快照`);
      }
      return true;
    } catch (e) {
      if (current()) fail(String(e));
      return false;
    } finally {
      if (current()) setLoading(false);
    }
  }

  async function removeRepository(r: Repo) {
    const id = r.repositoryId;
    if (removedIds.has(id)) return;
    removedIds.add(id);
    setRepos((rows) => rows.filter((row) => row.repositoryId !== id));
    if (repo?.repositoryId === id) {
      selection.invalidate();
      sessionStorage.removeItem("issuelens.repository");
      window.history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search,
      );
      setRepo(undefined);
      setSnap(undefined);
      setHistory([]);
      track(undefined);
      setTask(undefined);
      setLoading(false);
    }
    fail("");
    notify("");
    try {
      await api.deleteRepository(id);
    } catch (error) {
      let current: Repo | undefined;
      try {
        current = (await api.repositories()).find(
          (row) => row.repositoryId === id,
        );
      } catch {
        // Keep an entry to retry the idempotent request when connectivity returns.
        current = r;
      }
      if (current) {
        removedIds.delete(id);
        const restored = current;
        setRepos((rows) => [
          ...rows.filter((row) => row.repositoryId !== id),
          restored,
        ]);
        fail(
          `未能确认移除 ${repoSlug(r.githubUrl)}，可重试。 ${String(error)}`,
        );
        return;
      }
    }
    notify(`已移除 ${repoSlug(r.githubUrl)}，数据将在后台清理`);
  }

  async function retry() {
    if (!repo || !tracked) return;
    if (task?.analysis?.stage !== 4) {
      await analyze(repo.githubUrl, true);
      return;
    }
    const current = selection.begin(repo.githubUrl);
    try {
      const { taskId } = await api.retryAnalysis(repo.repositoryId, tracked);
      if (!current()) return;
      setTask(undefined);
      track(taskId);
    } catch (e) {
      if (current()) fail(String(e));
    }
  }

  const analyzing = Boolean(tracked) && task?.status !== "succeeded";
  const currentSnapshot = history.find((s) => s.snapshotId === snap);

  return (
    <div className="app-shell">
      <Repositories
        current={repo}
        repositories={repos.filter((r) => !removedIds.has(r.repositoryId))}
        browse={browse}
        health={health}
        busy={loading}
        scan={analyze}
        onHome={() => setHomeSignal((n) => n + 1)}
        rescan={
          repo && !analyzing
            ? () => void analyze(repo.githubUrl, true)
            : undefined
        }
        remove={removeRepository}
      >
        {repo && snap && history.length > 0 && (
          <div className="system-block">
            <label className="system-block-title" htmlFor="snapshot-select">
              快照版本
            </label>
            <select
              id="snapshot-select"
              className="compact-select full-width"
              value={snap}
              onChange={(e) => setSnap(SnapshotId.parse(e.target.value))}
            >
              {history.map((s) => (
                <option key={s.snapshotId} value={s.snapshotId}>
                  {s.headSha.slice(0, 7)} · {s.issueCount} 条 ·{" "}
                  {s.publishedAt.slice(0, 16)}
                </option>
              ))}
            </select>
          </div>
        )}
        {repo && snap && (
          <SnapshotReviewUsage
            key={snap}
            repo={repo.repositoryId}
            snap={snap}
            revision={revision}
          />
        )}
        {task && <TaskPanel task={task} />}
      </Repositories>

      <div className="app-body">
        {notice && (
          <div className="global-banner">
            <div className="banner banner-info" role="status">
              <span>{notice}</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => notify("")}
              >
                关闭
              </button>
            </div>
          </div>
        )}
        {error && (
          <div className="global-banner">
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          </div>
        )}

        {analyzing && repo ? (
          <AnalysisProgress
            repoSlug={repoSlug(repo.githubUrl)}
            task={task}
            retry={() => void retry()}
          />
        ) : repo && snap ? (
          <Issues
            key={snap + ":" + visit}
            repo={repo.repositoryId}
            snap={snap}
            githubUrl={repo.githubUrl}
            headSha={currentSnapshot?.headSha}
            revision={revision}
            homeSignal={homeSignal}
            onReviewed={() => refresh((n) => n + 1)}
          />
        ) : (
          <main className="empty-home">
            <div className="card empty-home-card">
              <span className="progress-badge">
                <IconSparkles size={15} />
                OceanBase + 代码图谱驱动
              </span>
              <h1>把海量 GitHub Issue 收敛为清晰的问题视图</h1>
              <p>
                在顶部输入任意 GitHub
                仓库地址，自动划分代码模块、聚合同类重复反馈并给出可溯源的代码证据。
              </p>
              <div className="empty-home-actions">
                {repo && (
                  <button
                    type="button"
                    className="btn btn-dark"
                    disabled={loading}
                    onClick={() => void analyze(repo.githubUrl, true)}
                  >
                    分析 {repoSlug(repo.githubUrl)}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-subtle"
                  disabled={loading}
                  onClick={() =>
                    void analyze("https://github.com/issuelens-demo/auth")
                  }
                >
                  打开示例仓库
                </button>
              </div>
            </div>
          </main>
        )}
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
