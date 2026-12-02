import { useState, useEffect } from "react";
import { api } from "../../app/api.ts";
import type {
  Infer,
  RepositoryId,
  SnapshotId,
  SnapshotUsage,
  TaskView,
} from "@issuelens/api-client";

export function SnapshotReviewUsage({
  repo,
  snap,
  revision,
}: {
  repo: RepositoryId;
  snap: SnapshotId;
  revision: number;
}) {
  const [usage, setUsage] = useState<Infer<typeof SnapshotUsage>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api
      .reviewUsage(repo, snap)
      .then((value) => {
        if (active) {
          setUsage(value);
          setError("");
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [repo, snap, revision]);

  return (
    <div className="system-block">
      <div className="system-block-title">快照分析消耗</div>
      {error ? (
        <p className="system-error" role="alert">
          {error}
        </p>
      ) : usage ? (
        <div className="usage-lines">
          <span>
            {usage.reviews} 次诊断 · {usage.turns} 轮推理 · {usage.files} 次读码
          </span>
          <span>
            读取 {(usage.bytes / 1024).toFixed(1)} KB ·{" "}
            {usage.tokens?.toLocaleString("en-US") ?? "—"} tokens
          </span>
        </div>
      ) : (
        <span className="muted">加载中…</span>
      )}
    </div>
  );
}

export function TaskPanel({ task }: { task: Infer<typeof TaskView> }) {
  return (
    <div className="system-block" aria-live="polite">
      <div className="system-block-head">
        <span className="system-block-title">最近任务</span>
        <span className="chip" data-tone="neutral">
          {task.status}
        </span>
      </div>
      {task.attempts.map((a, index) => (
        <div key={a.attemptId} className="attempt-line">
          <span>
            第 {index + 1} 次：{a.status}（{a.usage.turns} 轮，{a.usage.files}{" "}
            文件）
          </span>
          {a.failure && <span className="system-error">{a.failure.message}</span>}
        </div>
      ))}
    </div>
  );
}
