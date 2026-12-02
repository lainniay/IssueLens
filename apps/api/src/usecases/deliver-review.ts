import { completeAnalysis } from "./complete-analysis.ts";
import { linkModules, linkFiles, moduleKeys } from "../modules/graph/repo.ts";
import { writeSuggestions } from "../modules/triage/repo.ts";

import type { Deliver, Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { original, saveReport, citedPaths } from "../modules/reviews/repo.ts";
import {
  verifySuccessfulLease,
  assertActiveLeaseTx,
  renew,
  finish,
} from "../modules/tasks/repo.ts";
import { DomainError } from "../http/errors.ts";
export function deliver(pool: DbPool, i: Infer<typeof Deliver>) {
  return withTransaction(pool, async (tx) => {
    const existing = await original(tx, i.taskId, i.attemptId);
    if (existing) {
      await verifySuccessfulLease(tx, i);
      return existing;
    }
    const t = await assertActiveLeaseTx(tx, i);
    if (
      t.spec.type !== "review" ||
      !t.spec.params.snapshotId ||
      !t.frozen_issue_version_id
    )
      throw new DomainError("Conflict", "Incorrect task type");
    if (
      i.report.conclusionStatus === "verified" &&
      i.report.citations.length === 0
    )
      throw new DomainError(
        "EvidenceInvalid",
        "A verified report requires at least one valid citation",
      );
    const id = await saveReport(
      tx,
      t.spec.params.snapshotId,
      t.frozen_issue_version_id,
      i,
    );
    await linkFiles(
      tx,
      t.spec.params.snapshotId,
      t.spec.params.issueNumber,
      await citedPaths(tx, id),
    );
    const known = new Set<string>(
      await moduleKeys(tx, t.spec.params.snapshotId),
    );
    const labels = (i.report.suggestedLabels ?? []).filter(
      (l) => l.category !== "module" || known.has(l.tagKey),
    );
    for (const m of i.report.modules) {
      const key = m.startsWith("module:") ? m : "module:" + m;
      if (known.has(key) && !labels.some((l) => l.tagKey === key))
        labels.push({
          tagKey: key,
          category: "module",
          reason: i.report.summary,
        });
    }
    await writeSuggestions(
      tx,
      t.spec.params.snapshotId,
      t.spec.params.issueNumber,
      labels,
    );
    await linkModules(
      tx,
      t.spec.params.snapshotId,
      t.spec.params.issueNumber,
      labels.filter((l) => l.category === "module").map((l) => l.tagKey),
    );
    await renew(tx, i.attemptId, i.usage);
    await finish(tx, i.taskId, i.attemptId, "succeeded");
    await completeAnalysis(tx, t.analysis_parent, t.spec.params.snapshotId);
    return id;
  });
}
