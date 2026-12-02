import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { RepositoryId } from "@issuelens/contracts";
import {
  execAffecting,
  queryRows,
  withTransaction,
  type DbPool,
} from "../db/client.ts";
import {
  queueRepositoryCleanup,
  snapshotCleanup,
  repositoryCleanup,
} from "../modules/repositories/repo.ts";
import { reviewCleanup } from "../modules/reviews/repo.ts";
import { triageCleanup } from "../modules/triage/repo.ts";
import {
  snapshotFileCleanup,
  vectorCleanup,
} from "../modules/retrieval/repo.ts";
import { graphCleanup } from "../modules/graph/repo.ts";
import { memberCleanup, versionCleanup } from "../modules/issues/repo.ts";
import { taskCleanup } from "../modules/tasks/repo.ts";

export async function deleteRepository(db: DbPool, id: RepositoryId) {
  await withTransaction(db, (tx) => queueRepositoryCleanup(tx, id));
  return { ok: true };
}

// Step numbers are persisted. Keep their meaning stable across deployments.
const snapshotSteps = [
  ...reviewCleanup,
  ...triageCleanup,
  snapshotFileCleanup,
  ...graphCleanup,
  memberCleanup,
];
const repositorySteps = [
  vectorCleanup,
  versionCleanup,
  ...snapshotCleanup,
  ...taskCleanup,
  repositoryCleanup,
];
const jobRow = z.object({
  repository_id: RepositoryId,
  unit_id: z.string(),
  step: z.number().int().nonnegative(),
});
const batchSize = 100;

export async function cleanRepositoryBatch(db: DbPool) {
  let claimed: z.infer<typeof jobRow> | undefined;
  try {
    return await withTransaction(db, async (tx) => {
      const [job] = await queryRows(
        tx,
        "SELECT repository_id,unit_id,step FROM repository_cleanup WHERE remaining_snapshots=0 AND ready_at<=NOW(3) ORDER BY ready_at,repository_id,unit_id LIMIT 1 FOR UPDATE SKIP LOCKED",
        [],
        jobRow,
      );
      if (!job) return false;
      claimed = job;
      const { repository_id: repo, unit_id: unit, step } = job;
      const steps = unit ? snapshotSteps : repositorySteps;
      const sql = steps[step];
      if (!sql) throw new Error("Unknown repository cleanup step " + step);
      const removed = await execAffecting(tx, sql + " LIMIT ?", [
        unit || repo,
        batchSize,
      ]);
      const next = removed < batchSize ? step + 1 : step;
      if (next < steps.length) {
        await execAffecting(
          tx,
          "UPDATE repository_cleanup SET step=?,ready_at=NOW(3) WHERE repository_id=? AND unit_id=?",
          [next, repo, unit],
        );
      } else {
        await execAffecting(
          tx,
          "DELETE FROM repository_cleanup WHERE repository_id=? AND unit_id=?",
          [repo, unit],
        );
        if (unit)
          await execAffecting(
            tx,
            "UPDATE repository_cleanup SET remaining_snapshots=remaining_snapshots-1 WHERE repository_id=? AND unit_id=''",
            [repo],
          );
      }
      return true;
    });
  } catch (error) {
    if (claimed) {
      const { repository_id, unit_id, step } = claimed;
      console.error(
        "Repository cleanup batch failed",
        repository_id,
        unit_id,
        step,
      );
      await execAffecting(
        db,
        "UPDATE repository_cleanup SET ready_at=DATE_ADD(NOW(3),INTERVAL 5 SECOND) WHERE repository_id=? AND unit_id=? AND step=?",
        [repository_id, unit_id, step],
      );
    }
    throw error;
  }
}

export async function runRepositoryCleanup(db: DbPool) {
  for (;;) {
    try {
      if (await cleanRepositoryBatch(db)) continue;
    } catch (error) {
      console.error(
        "Repository cleanup will retry",
        error instanceof Error ? error.message : error,
      );
    }
    await delay(1000);
  }
}
