import type { Heartbeat, Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { assertActiveLeaseTx, renew } from "../modules/tasks/repo.ts";

export function heartbeat(pool: DbPool, input: Infer<typeof Heartbeat>) {
  return withTransaction(pool, async (tx) => {
    await assertActiveLeaseTx(tx, input);
    await renew(tx, input.attemptId, input.usage);
  });
}
