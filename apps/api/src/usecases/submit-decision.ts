import type { DecisionInput, Infer, ReportId } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { decide } from "../modules/reviews/repo.ts";

export function submitDecision(
  pool: DbPool,
  id: ReportId,
  input: Infer<typeof DecisionInput>,
) {
  return withTransaction(pool, (tx) =>
    decide(tx, id, input, "local-maintainer"),
  );
}
