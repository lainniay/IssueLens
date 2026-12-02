import { ZodError } from "zod";
import type { Context } from "hono";
import type { Conflict409Payload, Infer } from "@issuelens/contracts";
const statuses = {
  ValidationError: 400,
  NotFound: 404,
  Conflict: 409,
  LeaseInvalid: 409,
  EvidenceInvalid: 422,
} as const;
export class DomainError extends Error {
  readonly code: keyof typeof statuses;
  readonly conflict: Infer<typeof Conflict409Payload> | undefined;
  constructor(
    code: keyof typeof statuses,
    message: string,
    conflict?: Infer<typeof Conflict409Payload>,
  ) {
    super(message);
    this.code = code;
    this.conflict = conflict;
  }
}
export function errorResponse(error: Error, c: Context) {
  if (error instanceof DomainError)
    return c.json(
      { code: error.code, message: error.message, conflict: error.conflict },
      statuses[error.code],
    );
  if (error instanceof ZodError)
    return c.json(
      { code: "ValidationError", message: "Invalid request fields" },
      400,
    );
  console.error(
    "API request failed",
    c.req.method,
    c.req.path,
    "code" in error ? error.code : error.name,
    "errno" in error ? error.errno : "",
  );

  return c.json(
    { code: "InternalError", message: "Service request failed" },
    500,
  );
}
