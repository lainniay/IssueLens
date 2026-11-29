import { timingSafeEqual, createHash } from "node:crypto";
import { createMiddleware } from "hono/factory";
const digest = (input: string) => createHash("sha256").update(input).digest();
export function workerAuth(token: string) {
  const expected = digest("Bearer " + token);
  return createMiddleware(async (c, next) => {
    if (!timingSafeEqual(digest(c.req.header("Authorization") ?? ""), expected))
      return c.json({ code: "unauthorized", message: "需要 Worker 凭据" }, 401);
    return next();
  });
}
