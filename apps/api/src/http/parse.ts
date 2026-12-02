import type { Context } from "hono";
import { DomainError } from "./errors.ts";
export async function parseBody<T>(
  c: Context,
  schema: { parse(value: unknown): T },
) {
  let data: unknown;
  try {
    data = await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new DomainError("ValidationError", "Invalid JSON");
    throw error;
  }
  return schema.parse(data);
}
