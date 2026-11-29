import type { GraphQuery, Infer } from "@issuelens/contracts";
import type { DbPool } from "../db/client.ts";
import { neighborhood } from "../modules/graph/repo.ts";
import { visibleSnapshot } from "../modules/repositories/repo.ts";

export async function graphNeighborhood(
  pool: DbPool,
  input: Infer<typeof GraphQuery>,
) {
  await visibleSnapshot(pool, input.snapshotId);
  return neighborhood(pool, input);
}
