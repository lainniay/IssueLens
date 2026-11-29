import { Hono } from "hono";
import { RepositoryId, ImportRepository } from "@issuelens/contracts";
import { parseBody } from "../../http/parse.ts";
import { DomainError } from "../../http/errors.ts";
import type { DbPool } from "../../db/client.ts";
import { listRepositories, publishedSnapshots, importRepo } from "./repo.ts";
export function repositoryRoutes(pool: DbPool) {
  return new Hono()
    .get("/", async (c) => c.json(await listRepositories(pool)))
    .get("/:id/snapshots", async (c) =>
      c.json(
        await publishedSnapshots(pool, RepositoryId.parse(c.req.param("id"))),
      ),
    )
    .post("/", async (c) => {
      const { githubUrl } = await parseBody(c, ImportRepository),
        url = new URL(githubUrl);
      const match = /^\/([\w.-]+)\/([\w.-]+?)\/?$/.exec(
        url.pathname.replace(/\.git\/?$/, ""),
      );
      if (url.origin !== "https://github.com" || !match?.[1] || !match[2])
        throw new DomainError("ValidationError", "请输入 GitHub 仓库 URL");
      return c.json(
        await importRepo(pool, match[1].toLowerCase(), match[2].toLowerCase()),
      );
    });
}
