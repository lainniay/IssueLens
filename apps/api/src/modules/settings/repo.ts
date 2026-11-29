import { z } from "zod";
import { queryRows, type DbExecutor } from "../../db/client.ts";
export async function settings(db: DbExecutor) {
  const [row] = await queryRows(
    db,
    "SELECT config_version AS version FROM settings ORDER BY config_version DESC LIMIT 1",
    [],
    z.object({ version: z.number() }),
  );
  return { version: row?.version ?? 0, maxAttempts: 3 };
}
