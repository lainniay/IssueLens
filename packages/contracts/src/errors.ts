import { z } from "zod";
import { TaskId, count } from "./ids.ts";
import { Decision } from "./reviews.ts";
export const Conflict409Payload = z.union([
  z.object({ currentVersion: count, latestDecision: Decision.nullable() }),
  z.object({ activeTaskId: TaskId }),
  z.object({ idempotencyKey: z.string() }),
]);
export const ApiError = z.object({
  code: z.string(),
  message: z.string(),
  conflict: Conflict409Payload.optional(),
});
