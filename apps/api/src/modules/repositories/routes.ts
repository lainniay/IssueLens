import { retryAnalysis } from "../../usecases/complete-analysis.ts";
import { resolveSnapshot } from "../../usecases/issue-view.ts";
import { reviewUsage } from "../tasks/repo.ts";
import { filePreview } from "../../usecases/file-preview.ts";
import { FilePreviewQuery } from "@issuelens/contracts";
import { deleteRepository } from "../../usecases/delete-repository.ts";
import { Hono } from "hono";
import {
  RepositoryId,
  SnapshotId,
  TaskId,
  ImportRepository,
} from "@issuelens/contracts";
import { parseBody } from "../../http/parse.ts";
import { DomainError } from "../../http/errors.ts";
import type { DbPool } from "../../db/client.ts";
import { listRepositories, publishedSnapshots, importRepo } from "./repo.ts";
export function repositoryRoutes(pool: DbPool) {
  return new Hono()
    .delete("/:id", async (c) =>
      c.json(
        await deleteRepository(pool, RepositoryId.parse(c.req.param("id"))),
        202,
      ),
    )
    .get("/", async (c) => c.json(await listRepositories(pool)))
    .get("/:id/snapshots", async (c) =>
      c.json(
        await publishedSnapshots(pool, RepositoryId.parse(c.req.param("id"))),
      ),
    )
    .post("/:id/analyses/:task/retry", async (c) =>
      c.json(
        await retryAnalysis(
          pool,
          RepositoryId.parse(c.req.param("id")),
          TaskId.parse(c.req.param("task")),
        ),
        202,
      ),
    )
    .get("/:id/snapshots/:snap/usage", async (c) => {
      const repo = RepositoryId.parse(c.req.param("id"));
      const { snap } = await resolveSnapshot(
        pool,
        repo,
        SnapshotId.parse(c.req.param("snap")),
      );
      return c.json(await reviewUsage(pool, repo, snap));
    })
    .get("/:id/preview", async (c) =>
      c.json(
        await filePreview(
          pool,
          RepositoryId.parse(c.req.param("id")),
          FilePreviewQuery.parse(c.req.query()),
        ),
      ),
    )
    .post("/", async (c) => {
      const { githubUrl } = await parseBody(c, ImportRepository),
        url = new URL(githubUrl);
      const match = /^\/([\w.-]+)\/([\w.-]+?)\/?$/.exec(
        url.pathname.replace(/\.git\/?$/, ""),
      );
      if (url.origin !== "https://github.com" || !match?.[1] || !match[2])
        throw new DomainError(
          "ValidationError",
          "Enter a GitHub repository URL",
        );
      return c.json(
        await importRepo(pool, match[1].toLowerCase(), match[2].toLowerCase()),
      );
    });
}
