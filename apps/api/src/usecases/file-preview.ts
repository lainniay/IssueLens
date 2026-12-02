import type {
  FilePreviewQuery,
  Infer,
  RepositoryId,
} from "@issuelens/contracts";
import type { DbPool } from "../db/client.ts";
import { getRepo, visibleSnapshot } from "../modules/repositories/repo.ts";
import { previewPath } from "../modules/graph/repo.ts";
import { DomainError } from "../http/errors.ts";
import { savedSnippet } from "../modules/reviews/repo.ts";

export async function filePreview(
  db: DbPool,
  repo: RepositoryId,
  input: Infer<typeof FilePreviewQuery>,
) {
  const snap = await visibleSnapshot(db, input.snapshotId);
  if (snap.repositoryId !== repo)
    throw new DomainError("NotFound", "Snapshot belongs to another repository");
  const file = await previewPath(db, input.snapshotId, input.key);
  const path = file?.label;
  if (!path || path.split("/").some((p) => p === ".." || p === "." || !p))
    throw new DomainError("NotFound", "File not in snapshot");
  const { githubUrl } = await getRepo(db, repo);
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const url = githubUrl + "/blob/" + snap.headSha + "/" + encoded;
  if (file.preview !== null)
    return {
      path,
      url,
      snippet: file.preview,
      truncated: file.preview_truncated,
    };
  const saved = await savedSnippet(db, input.snapshotId, path);
  if (saved) return { path, url, snippet: saved, truncated: false };
  if (githubUrl === "https://github.com/issuelens-demo/auth")
    return { path, url, snippet: null, truncated: false };
  const raw = new URL(
    new URL(githubUrl).pathname + "/" + snap.headSha + "/" + encoded,
    "https://raw.githubusercontent.com",
  );
  const response = await fetch(raw, {
    headers: { Range: "bytes=0-8192" },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404)
    return { path, url, snippet: null, truncated: false };
  if (!response.ok)
    throw new Error("GitHub file preview failed " + response.status);
  const reader = response.body!.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (size < 8193) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, 8193 - size);
      chunks.push(part);
      size += part.length;
    }
  } finally {
    await reader.cancel();
  }
  const bytes = Buffer.concat(chunks);
  return {
    path,
    url,
    snippet: bytes.includes(0)
      ? null
      : bytes.subarray(0, 8192).toString("utf8"),
    truncated: size > 8192,
  };
}
