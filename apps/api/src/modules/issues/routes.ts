import { Hono } from "hono";
import { z } from "zod";
import { RepositoryId, SnapshotId } from "@issuelens/contracts";
import type { DbPool } from "../../db/client.ts";
import { issueView, resolveSnapshot } from "../../usecases/issue-view.ts";
import { members } from "./repo.ts";
export function issueRoutes(db: DbPool) {
  return new Hono()
    .get("/:id/issues", async (c) => {
      const q = z
        .object({
          snapshotId: SnapshotId.optional(),
          q: z.string().default(""),
          label: z.string().default(""),
          cursor: z.coerce.number().int().nonnegative().default(0),
        })
        .parse(c.req.query());
      const { snap } = await resolveSnapshot(
        db,
        RepositoryId.parse(c.req.param("id")),
        q.snapshotId,
      );
      const rows = await members(db, snap, q.cursor, q.q, q.label);
      return c.json({
        items: rows.slice(0, 50),
        nextCursor: rows.length > 50 ? String(rows[49]?.issueNumber) : null,
      });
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
