import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  ApiClientError,
  type Health,
  type RepositoryId,
  type ReviewView,
  type TaskId,
  type TaskView,
  type Repository,
  type Infer,
  SnapshotId,
} from "@issuelens/api-client";
import { Review } from "./features/reviews/Review.tsx";
import { LatestRequest } from "./app/request.ts";
import { api } from "./app/api.ts";
import { Repositories } from "./features/repositories/Repositories.tsx";
import { Issues } from "./features/issues/Issues.tsx";
import { TaskPanel } from "./features/tasks/TaskPanel.tsx";
import "./app/style.css";
function App() {
  const [health, setHealth] = useState<Infer<typeof Health> | null>(null),
    [repo, setRepo] = useState<Infer<typeof Repository>>(),
    [snap, setSnap] = useState<SnapshotId>(),
    [history, setHistory] = useState<SnapshotId[]>([]);
  const [repositories, setRepositories] = useState<Infer<typeof Repository>[]>(
    [],
  );
  const [requests] = useState(() => ({
    selection: new LatestRequest(),
    poll: new LatestRequest(),
    history: new LatestRequest(),
  }));
  const [opened, openReport] = useState<{
    report: Infer<typeof ReviewView>;
    issueNumber: number;
  }>();
  function selectRepository(r: Infer<typeof Repository>) {
    if (r.repositoryId === repo?.repositoryId) return;
    requests.poll.invalidate();
    requests.history.invalidate();
    setError("");
    setTracked(undefined);
    setTask(undefined);
    openReport(undefined);
    setRepo(r);
    setHistory([]);
    setSnap(r.snapshotId ?? undefined);
  }
  function browse(r: Infer<typeof Repository>) {
    requests.selection.invalidate();
    selectRepository(r);
  }
  useEffect(() => {
    api
      .repositories()
      .then((rows) => {
        setRepositories(rows);
        const first =
          rows.find(
            (r) =>
              r.githubUrl === "https://github.com/issuelens-demo/auth" &&
              r.snapshotId,
          ) ?? rows.find((r) => r.snapshotId);
        if (first) setRepo((previous) => previous ?? first);
      })
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (!repo) return;
    const current = requests.history.begin(repo.repositoryId);
    api
      .snapshots(repo.repositoryId)
      .then((rows) => {
        if (current()) {
          setHistory(rows);
          setSnap((prev) => (prev && rows.includes(prev) ? prev : rows[0]));
        }
      })
      .catch((e) => {
        if (current()) setError(String(e));
      });
    return () => {
      requests.history.invalidate();
    };
  }, [repo]);
  type TrackedTask = {
    id: TaskId;
    repoId: RepositoryId;
    type: "scan" | "review";
  };
  const [tracked, setTracked] = useState<TrackedTask>(),
    [task, setTask] = useState<Infer<typeof TaskView>>(),
    [error, setError] = useState(""),
    [revision, rev] = useState(0);
  useEffect(() => {
    api
      .health()
      .then(setHealth)
      .catch((e) => setError(String(e)));
  }, []);
  function track(value: TrackedTask) {
    requests.poll.invalidate();
    setTask(undefined);
    setTracked(value);
  }
  useEffect(() => {
    if (!tracked) return;
    const { id, repoId, type } = tracked;
    const current = requests.poll.begin(repoId + "/" + id);
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await api.task(id);
        if (!current()) return;
        setTask(result);
        if (result.status === "succeeded") {
          if (type === "scan") {
            const latest = requests.history.begin(repoId);
            const published = await api.snapshots(repoId);
            if (!current() || !latest()) return;
            setHistory(published);
            setSnap(published[0]);
          }
          rev((n) => n + 1);
          const health = await api.health();
          if (current()) setHealth(health);
        } else if (result.status !== "failed") {
          timer = setTimeout(poll, 650);
        }
      } catch (error) {
        if (current()) setError(String(error));
      }
    }
    void poll();
    return () => {
      requests.poll.invalidate();
      clearTimeout(timer);
    };
  }, [tracked, requests]);

  async function scan(url: string) {
    const current = requests.selection.begin(url);
    setError("");
    try {
      const r = await api.importRepository({ githubUrl: url });
      if (!current()) return;
      selectRepository(r);
      setRepositories((rows) => [
        r,
        ...rows.filter((row) => row.repositoryId !== r.repositoryId),
      ]);
      let id: TaskId;
      try {
        const receipt = await api.enqueue({
          type: "scan",
          repositoryId: r.repositoryId,
          idempotencyKey: crypto.randomUUID(),
          params: {},
        });
        id = receipt.taskId;
      } catch (error) {
        if (
          !(
            error instanceof ApiClientError &&
            error.status === 409 &&
            error.conflict &&
            "activeTaskId" in error.conflict
          )
        )
          throw error;
        id = error.conflict.activeTaskId;
      }
      if (current()) track({ id, repoId: r.repositoryId, type: "scan" });
    } catch (error) {
      if (current()) setError(String(error));
    }
  }
  return (
    <main>
      <header>
        <h1>IssueLens</h1>
        <span>仓库审查台</span>
      </header>
      <Repositories
        repositories={repositories}
        browse={browse}
        health={health}
        busy={task?.status === "leased" || task?.status === "queued"}
        scan={scan}
      />
      {error && <p role="alert">{error}</p>}
      {task && <TaskPanel task={task} />}
      {repo && snap && (
        <>
          <label>
            已发布快照
            <select
              value={snap}
              onChange={(e) => setSnap(SnapshotId.parse(e.target.value))}
            >
              {history.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <Issues
            key={snap}
            repo={repo.repositoryId}
            snap={snap}
            revision={revision}
            onReport={(report, issueNumber) =>
              openReport({ report, issueNumber })
            }
            onSelectIssue={() => openReport(undefined)}
            onTaskStart={() => {
              const current = requests.selection.begin(
                repo.repositoryId + "/" + snap,
              );
              return (id) => {
                if (current())
                  track({ id, repoId: repo.repositoryId, type: "review" });
              };
            }}
          />
        </>
      )}
      {opened && (
        <div>
          <h2>议题 #{opened.issueNumber} 的审查报告</h2>
          <Review
            key={opened.report.reportId}
            initial={opened.report}
            changed={
              opened.report.snapshotId !== undefined &&
              (opened.report.snapshotId !== snap ||
                opened.report.snapshotId !== history[0])
            }
          />
        </div>
      )}
    </main>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
