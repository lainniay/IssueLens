import { setTimeout as delay } from "node:timers/promises";
import {
  Repository,
  TaskReceipt,
  TaskView,
  type TaskSpec,
} from "@issuelens/contracts";

const base = process.env.API_BASE_URL ?? "http://api:3000";
async function request(path: string, body?: object): Promise<unknown> {
  const res = await fetch(
    base + "/v1/" + path,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok)
    throw new Error(path + " HTTP " + res.status + ": " + (await res.text()));
  return res.json();
}
const repo = Repository.parse(
  await request("repositories", {
    githubUrl: "https://github.com/issuelens-demo/auth",
  }),
);
async function seed(key: string, details: Pick<TaskSpec, "type" | "params">) {
  const receipt = TaskReceipt.parse(
    await request("tasks", {
      repositoryId: repo.repositoryId,
      idempotencyKey: "demo-v1-" + key,
      ...details,
    }),
  );
  for (let wait = 0; wait < 180; wait++) {
    const task = TaskView.parse(await request("tasks/" + receipt.taskId));
    if (task.status === "succeeded") return;
    if (task.status === "failed")
      throw new Error(key + " failed: " + JSON.stringify(task.attempts));
    await delay(1000);
  }
  throw new Error(key + " timed out");
}
await seed("s1", { type: "scan", params: {} });
for (const issueNumber of [1, 4, 5]) {
  await seed("review-v2-" + issueNumber, {
    type: "review",
    params: { issueNumber },
  });
}
await seed("s2", { type: "scan", params: {} });
console.log("演示扫描与审查已就绪", repo.repositoryId);
