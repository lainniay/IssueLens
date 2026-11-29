import type { Infer, TaskView } from "@issuelens/api-client";
export function TaskPanel({ task }: { task: Infer<typeof TaskView> }) {
  return (
    <section aria-live="polite">
      <h2>
        任务记录 <small>{task.status}</small>
      </h2>
      <code>{task.taskId}</code>
      {task.attempts.map((a, index) => (
        <div key={a.attemptId} className="attempt">
          <b>
            尝试 {index + 1} · {a.status}
          </b>
          <span>
            {a.usage.turns}/6 轮 · {a.usage.files}/12 文件 · {a.usage.bytes} B ·{" "}
            {a.usage.tokens ?? "—"} tokens
          </span>
          <progress value={a.usage.bytes} max={96 * 1024} />
          {a.failure && <p>{a.failure.message}</p>}
        </div>
      ))}
    </section>
  );
}
