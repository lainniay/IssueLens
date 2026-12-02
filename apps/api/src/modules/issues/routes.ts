import { graphHasEntity } from "../graph/repo.ts";
import { DomainError } from "../../http/errors.ts";
import { Hono } from "hono";
import { z } from "zod";
import { RepositoryId, SnapshotId } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../../db/client.ts";
import { issueView, resolveSnapshot } from "../../usecases/issue-view.ts";
import { IssueListView, IssueTagMutation } from "@issuelens/contracts";
import { triagePage, mutateTag } from "../triage/repo.ts";
import { parseBody } from "../../http/parse.ts";
import { member } from "./repo.ts";
export function issueRoutes(db: DbPool) {
  return new Hono()
    .get("/:id/issues", async (c) => {
      const q = z
        .object({
          snapshotId: SnapshotId.optional(),
          view: IssueListView.default("focus"),
          status: z
            .enum([
              "",
              "verified",
              "partial",
              "unknown",
              "not_found",
              "unreviewed",
            ])
            .default(""),
          tag: z.string().default(""),
          module: z.string().default(""),
          q: z.string().default(""),
          label: z.string().default(""),
          cursor: z.coerce.number().int().nonnegative().default(0),
        })
        .parse(c.req.query());
      const { snap, openAnalysis } = await resolveSnapshot(
        db,
        RepositoryId.parse(c.req.param("id")),
        q.snapshotId,
      );
      if (!openAnalysis)
        throw new DomainError(
          "NotFound",
          "Analyze this repository to prepare its open issues",
        );
      return c.json(await triagePage(db, snap, q));
    })
    .post("/:id/issues/:number/tags", async (c) => {
      const i = await parseBody(c, IssueTagMutation);
      const n = z.coerce.number().int().positive().parse(c.req.param("number"));
      await withTransaction(db, async (tx) => {
        await resolveSnapshot(
          tx,
          RepositoryId.parse(c.req.param("id")),
          i.snapshotId,
          false,
          true,
        );
        await member(tx, i.snapshotId, n);
        if (
          i.action === "add" &&
          i.tagKey.startsWith("module:") &&
          !(await graphHasEntity(tx, i.snapshotId, i.tagKey))
        )
          throw new DomainError(
            "ValidationError",
            "Module is not in this snapshot",
          );
        await mutateTag(tx, n, i);
      });
      return c.json({ ok: true });
    })
    .get("/:id/issues/:number", async (c) =>
      c.json(
        await issueView(
          db,
          RepositoryId.parse(c.req.param("id")),
          z.coerce.number().int().positive().parse(c.req.param("number")),
          SnapshotId.optional().parse(c.req.query("snapshotId")),
        ),
      ),
    );
}
