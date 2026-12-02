import type { GraphQuery, Infer } from "@issuelens/contracts";
import type { DbPool } from "../db/client.ts";
import { neighborhood } from "../modules/graph/repo.ts";
import { visibleSnapshot } from "../modules/repositories/repo.ts";

export async function graphNeighborhood(
  pool: DbPool,
  input: Infer<typeof GraphQuery>,
  indexed = false,
) {
  await visibleSnapshot(pool, input.snapshotId, indexed);
  return neighborhood(pool, input);
}
