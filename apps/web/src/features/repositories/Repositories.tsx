import { useState } from "react";
import type { Health, Infer, Repository } from "@issuelens/api-client";
export function Repositories({
  repositories,
  browse,
  health,
  scan,
  busy,
}: {
  repositories: Infer<typeof Repository>[];
  browse: (r: Infer<typeof Repository>) => void;
  health: Infer<typeof Health> | null;
  scan: (url: string) => void;
  busy: boolean;
}) {
  const [url, setUrl] = useState("");
  return (
    <section>
      <h2>仓库与数据库</h2>
      <div className="metrics">
        {[
          ["数据库", health?.version.split("OceanBase_CE-v")[1]],
          ["已发布快照", health?.snapshots],
          ["向量文档", health?.vectors],
          ["排队任务", health?.queued],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{value ?? "—"}</strong>
          </div>
        ))}
      </div>
      <div className="nodes">
        {repositories.map((r) => (
          <button key={r.repositoryId} onClick={() => browse(r)}>
            {r.githubUrl.replace("https://github.com/", "")}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          scan(url);
        }}
      >
        <label>
          GitHub 仓库
          <input
            required
            type="url"
            placeholder="https://github.com/owner/project"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <button disabled={busy}>导入并扫描</button>
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => scan("https://github.com/issuelens-demo/auth")}
        >
          加载／更新离线演示
        </button>
      </form>
    </section>
  );
}
