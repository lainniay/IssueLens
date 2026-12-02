import { type TriageRequest, type Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { assertActiveLeaseTx } from "../modules/tasks/repo.ts";
import { draft } from "../modules/repositories/repo.ts";
import { openIssues, saveTriage } from "../modules/triage/repo.ts";
import { candidatePairs } from "../modules/retrieval/repo.ts";
import { DomainError } from "../http/errors.ts";
export function triage(db: DbPool, input: Infer<typeof TriageRequest>) {
  return withTransaction(db, async (tx) => {
    const task = await assertActiveLeaseTx(tx, input);
    const { id } = await draft(tx, input.attemptId);
    const issues = await openIssues(tx, id);
    const pairs =
      input.action === "save"
        ? (input.pairs ?? [])
        : await candidatePairs(tx, task.spec.repositoryId, issues);
    if (input.action === "save") {
      const allowed = new Set(issues.map((i) => i.issueNumber));
      const members = input.result.clusters.flatMap((c) => [
        c.canonical,
        ...c.duplicates.map((d) => d.issueNumber),
      ]);
      if (
        new Set(members).size !== members.length ||
        [...members, ...input.result.tags.map((t) => t.issueNumber)].some(
          (n) => !allowed.has(n),
        )
      )
        throw new DomainError(
          "ValidationError",
          "Invalid or duplicate triage member",
        );
      await saveTriage(
        tx,
        task.spec.repositoryId,
        id,
        input.modelVersion,
        input.result,
        new Map(pairs.map((p) => [p.first + "/" + p.second, p.similarity])),
      );
    }
    return { issues, pairs };
  });
}
