import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";

const portServer = createServer();
await new Promise<void>((resolve) =>
  portServer.listen(0, "127.0.0.1", resolve),
);
const address = portServer.address();
assert.ok(address && typeof address !== "string");
const port = address.port;
await new Promise<void>((resolve, reject) =>
  portServer.close((e) => (e ? reject(e) : resolve())),
);
const driver = spawn(
  process.env.CHROMEDRIVER ?? "chromedriver",
  ["--port=" + port],
  { stdio: "inherit" },
);
let session = "";
async function wd(path: string, body?: object) {
  const response = await fetch(
    "http://127.0.0.1:" + port + path,
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const value = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(value));
  return value.value as unknown;
}
async function script(code: string) {
  return wd("/session/" + session + "/execute/sync", {
    script: code,
    args: [],
  });
}
async function until(predicate: string) {
  for (let i = 0; i < 150; i++) {
    if (await script("return Boolean(" + predicate + ")")) return;
    await delay(300);
  }
  throw new Error(
    predicate +
      " 等待超时。页面 " +
      String(await script("return document.body.innerText")).slice(-1800),
  );
}
async function click(selector: string, text: string) {
  const el = `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(x=>x.textContent.includes(${JSON.stringify(text)}) && !x.disabled)`;
  await until(el);
  await script(el + ".click()");
}
try {
  for (let i = 0; i < 100; i++) {
    if (driver.exitCode !== null) throw new Error("浏览器驱动已退出");
    try {
      await wd("/status");
      break;
    } catch (e) {
      if (i === 99) throw e;
      await delay(100);
    }
  }
  const result = await wd("/session", {
    capabilities: {
      alwaysMatch: {
        browserName: "chrome",
        "goog:chromeOptions": {
          ...(process.env.CHROME_BIN ? { binary: process.env.CHROME_BIN } : {}),
          args: [
            "--headless=new",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
          ],
        },
      },
    },
  });
  assert.ok(
    result &&
      typeof result === "object" &&
      "sessionId" in result &&
      typeof result.sessionId === "string",
  );
  session = result.sessionId;
  await wd("/session/" + session + "/url", {
    url: process.env.API_BASE_URL ?? "http://127.0.0.1:8080",
  });
  await until(
    "document.querySelector('.metrics strong')?.innerText.includes('4.3')",
  );
  await delay(3500);
  await click("button", "issuelens-demo/auth");
  await until("document.querySelector('select')?.options.length >= 2");
  assert.equal(await script("return document.querySelector('section[aria-live]')===null"),true);
  const filter=(value:string)=>script("const el=document.querySelector('input[aria-label=关键词]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"+JSON.stringify(value)+");el.dispatchEvent(new Event('input',{bubbles:true}));");
  await filter("Unexpected webhook");
  await until("document.querySelector('.issue[aria-pressed=true]')?.textContent.startsWith('#3')");
  await filter("");
  await click("button", "#1　");
  await until(
    "document.body.innerText.includes('HNSW') || document.body.innerText.includes('精确检索')",
  );
  await click("button", "src/session.ts");
  const lastTask = await script(
    "return document.querySelector('section[aria-live] code')?.textContent",
  );
  await click("button", "运行 Pi 审查");
  await until(
    "document.querySelector('section[aria-live] code') && document.querySelector('section[aria-live] code').textContent!==" +
      JSON.stringify(lastTask),
  );
  await until(
    "document.body.innerText.includes('succeeded') && document.querySelectorAll('button.secondary').length > 1",
  );
  await click("button", "查看报告");
  await click("summary", "source_span");
  await until(
    "document.querySelector('details[open] pre')?.textContent.includes('rotateSession')",
  );
  await until("document.body.innerText.includes('本次审查用量') && document.body.innerText.includes('引用行 1–3')");
  await click("button", "接受");
  await until("document.body.innerText.includes('最新裁决')");
  const pinnedEvidence = await script("return document.querySelector('details[open] pre')?.textContent");
  await script(
    "const el=document.querySelector('select');el.selectedIndex=el.options.length-1;el.dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await until("document.body.innerText.includes('仓库已有更新')");
  assert.equal(await script("return document.querySelector('details[open] pre')?.textContent"), pinnedEvidence);
  await until("document.body.innerText.includes('最新裁决')");
  console.log(
    "浏览器完成已入库仓库浏览、首条议题选择、检索与图谱、Pi 审查、证据展开与裁决、历史快照回放",
  );
} finally {
  if (session)
    await fetch("http://127.0.0.1:" + port + "/session/" + session, {
      method: "DELETE",
    });
  driver.kill();
}
