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
async function until(predicate: string, attempts = 180) {
  for (let i = 0; i < attempts; i++) {
    if (await script("return Boolean(" + predicate + ")")) return;
    await delay(300);
  }
  throw new Error(
    predicate +
      " timed out. Page text: " +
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
    if (driver.exitCode !== null) throw new Error("ChromeDriver exited");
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
            "--window-size=1440,1024",
            "--no-first-run",
            "--disable-extensions",
            "--disable-component-update",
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
  // This Chromium distribution reloads its initial tab once during startup.
  await delay(5000);
  await until(
    "document.querySelector('input[aria-label=\"GitHub repository URL\"]')",
  );
  await script(
    "const e=document.querySelector('input[type=url]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'https://github.com/issuelens-demo/auth');e.dispatchEvent(new Event('input',{bubbles:true}));",
  );
  await click(".gh-topbar form button", "Analyze");
  await until(
    "document.querySelector('.topbar-controls > details:first-child > summary')?.textContent.includes('issuelens-demo/auth')",
  );
  await until(
    "document.querySelector('.analysis-panel ol') || document.querySelector('.gh-sidebar .view-tabs')",
  );
  if (
    !(await script(
      "return Boolean(document.querySelector('.analysis-panel ol'))",
    ))
  ) {
    await until(
      "document.querySelector('.activity')?.textContent.includes('Opened the latest snapshot')",
    );
    await click(".gh-topbar button", "Analyze again");
    await script("document.querySelector('.system').open=false");
  }
  await until("document.querySelectorAll('.analysis-panel li').length===4");
  assert.match(
    String(
      await script(
        "return document.querySelector('.analysis-panel').innerText",
      ),
    ),
    /Reviewing open issues with codebase evidence/,
  );
  assert.equal(
    await script("return document.querySelectorAll('button.issue').length"),
    0,
  );
  await until(
    "document.querySelector('.gh-sidebar .view-tabs') && document.querySelector('button.issue')",
    2400,
  );
  // The drawer may have remained open after requesting a rescan.
  await script("document.querySelector('.system').open=false");
  assert.equal(
    await script("return document.querySelector('.gh-sidebar').offsetWidth"),
    220,
  );
  assert.equal(
    await script(
      "return document.querySelectorAll('.gh-sidebar .issue').length",
    ),
    0,
  );
  await click(".view-tabs button", "Duplicate Clusters");
  await until(
    "document.querySelectorAll('button.issue').length===2 && document.querySelector('button.issue').innerText.includes('merged')",
  );
  await click(".view-tabs button", "Low Signal");
  await until(
    "document.querySelectorAll('button.issue').length===2 && document.querySelector('button.issue').innerText.includes('#23')",
  );
  await click(".module-nav button", "Pagination");
  await until(
    "document.querySelector('.list-heading').innerText.includes('source files linked to tests')",
  );
  await click(".view-tabs button", "All Open");
  await until("document.querySelectorAll('button.issue').length===24");
  const setSearch = (value: string) =>
    script(
      `const e=document.querySelector('.list-filters input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));`,
    );
  const setLabel = (value: string) =>
    script(
      `const e=document.querySelector('select[aria-label=Label]');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));`,
    );
  await setSearch("Missing pagination cursor");
  await until("document.querySelectorAll('button.issue').length===6");
  await setSearch("");
  await setLabel("useless");
  await until(
    "document.querySelectorAll('button.issue').length===2 && document.querySelector('button.issue').innerText.includes('#23')",
  );
  await setLabel("");
  await until("document.querySelectorAll('button.issue').length===24");
  await script(
    "const el=document.querySelector('select[aria-label=Status]');el.value='unreviewed';el.dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await until(
    "document.querySelector('.empty-state')?.textContent.includes('No matching open issues')",
  );
  await script(
    "const el=document.querySelector('select[aria-label=Status]');el.value='verified';el.dispatchEvent(new Event('change',{bubbles:true}))",
  );
  await until(
    "document.querySelectorAll('button.issue').length>0 && Array.from(document.querySelectorAll('.issue-meta .badge')).every(x=>x.textContent==='Verified')",
  );
  await click("button.issue", "#1");
  await until(
    "document.querySelector('.decision') && document.querySelector('.file-row')",
  );
  assert.equal(
    await script("return Boolean(document.querySelector('.gh-sidebar'))"),
    false,
  );
  assert.equal(
    await script("return Boolean(document.querySelector('article .file-row'))"),
    true,
  );
  assert.equal(
    await script("return document.querySelectorAll('.decision input').length"),
    0,
  );
  await until("document.querySelector('.detail-sidebar a[href]')");
  await click(".accordion summary", "Knowledge Graph");
  await until("document.querySelector('.nodes')");
  await click(".nodes button", "src/session.ts");
  await until(
    "document.querySelector('.accordion pre')?.textContent.includes('rotateSession')",
  );
  const graphIssue = await script(
    "const a=document.querySelector('.nodes a');a.click();return a.hash.split('/').pop()",
  );
  await until(
    "document.querySelector('.detail-heading h2')?.innerText.startsWith('#" +
      graphIssue +
      " ')",
  );
  await script("history.back()");
  await until(
    "document.querySelector('.detail-heading h2')?.innerText.startsWith('#1 ') && document.querySelector('.tag-toolbar select')",
  );
  const added = String(
    await script("return document.querySelector('.tag-toolbar select').value"),
  );
  await click(".tag-toolbar button", "+ Add label");
  await until(
    "Array.from(document.querySelectorAll('.tag-pill-wrap > span')).some(el => el.textContent === " +
      JSON.stringify(added) +
      ") && !Array.from(document.querySelector('.tag-toolbar select').options).some(o => o.value === " +
      JSON.stringify(added) +
      ")",
  );
  await click(".evidence-item summary", "src/session.ts (L1–L3)");
  await until(
    "document.querySelector('.evidence-item[open] .code-line[data-cited=true]') && document.querySelector('.evidence-item[open] .evidence-body').textContent.includes('rotateSession')",
  );
  await click(".file-row summary", "src/session.ts");
  await click(".file-row button", "Preview source");
  await until(
    "document.querySelector('.file-row pre')?.textContent.includes('rotateSession')",
  );
  // Submit in a second client after the form loaded, then exercise the real 409 recovery path.
  await script(`window.otherDecision=(async()=>{
    const repos=await(await fetch('/v1/repositories')).json();
    const r=repos.find(r=>r.githubUrl.endsWith('/issuelens-demo/auth'));
    const d=await(await fetch('/v1/repositories/'+r.repositoryId+'/issues/1?snapshotId='+r.snapshotId)).json();
    const report=d.reports[0];
    const response=await fetch('/v1/reviews/'+report.reportId+'/decisions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      expectedVersion:report.decisionVersion,action:'accept',labels:[],rationale:'Second maintainer'
    })});window.secondStatus=response.status;
  })()`);
  await until("window.secondStatus===200");
  await script(
    "const e=document.querySelector('.decision textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Keep this draft');e.dispatchEvent(new Event('input',{bubbles:true}));",
  );
  await click(".decision button", "Accept");
  await until(
    "document.querySelector('.decision [role=alert]')?.textContent.includes('Version conflict') && document.querySelector('.decision textarea').value==='Keep this draft'",
  );
  await click(".decision button", "Accept");
  await until(
    "document.querySelector('.latest-decision')?.innerText.includes('Keep this draft') && !document.querySelector('.decision [role=alert]')",
  );
  await click("button", "Re-run Review");
  await until(
    "document.querySelector('.detail-heading button:disabled')?.textContent.includes('Reviewing')",
  );
  await until(
    "document.querySelector('.activity')?.innerText.includes('succeeded') && document.querySelector('select[aria-label=\"Review history\"]')",
  );
  await click(".cluster-members button", "#5");
  await until(
    "document.querySelector('.detail-heading h2')?.innerText.startsWith('#5 ') && document.querySelector('.decision')",
  );
  await click("button", "← Back to Issues");
  await until(
    "document.querySelector('button.issue') && !document.querySelector('.detail-columns')",
  );
  await click("summary", "System Status");
  await until(
    "document.querySelector('.metrics strong')?.innerText.includes('4.3.5.6') && document.querySelector('.system select')?.options.length>=1",
  );
  await until(
    "document.querySelector('.system .gh-box-body')?.textContent.includes('review tasks')",
  );
  // Published snapshots already have reports. Simulate a legacy detail without one,
  // then let the real enqueue, polling and report reload run against the demo.
  await wd("/session/" + session + "/goog/cdp/execute", {
    cmd: "Page.addScriptToEvaluateOnNewDocument",
    params: {
      source: `
      const originalFetch = window.fetch.bind(window);
      let hideReport = true;
      window.fetch = async (input, init) => {
        const path = new URL(input, location.href).pathname;
        const response = await originalFetch(input, init);
        if (path === "/v1/tasks" && init?.method === "POST" && response.ok) hideReport = false;
        if (hideReport && path.endsWith("/issues/1") && response.ok) {
          const detail = await response.json();
          return Response.json({...detail, reports: []});
        }
        return response;
      };`,
    },
  });
  await click("button.issue", "#1");
  await wd("/session/" + session + "/refresh", {});
  await until(
    "document.querySelector('article')?.innerText.includes('No review has been published')",
  );
  await click("article button", "Run Review");
  await until(
    "document.querySelector('article button:disabled')?.textContent.includes('Reviewing')",
  );
  await until(
    "document.querySelector('.decision') && document.querySelector('.detail-heading button')?.textContent.includes('Re-run Review')",
  );
  const target = await script(
    "const link=document.querySelector('.detail-sidebar a[href]');link.click();return link.hash.split('/').pop()",
  );
  await until(
    "document.querySelector('.detail-heading h2')?.innerText.startsWith('#" +
      target +
      " ')",
  );
  console.log(
    "Browser E2E passed: four analysis stages, automatic entry, navigation, filters, inline evidence, pinned preview, review rerun, conflict draft and return to list.",
  );
} finally {
  if (session)
    await fetch("http://127.0.0.1:" + port + "/session/" + session, {
      method: "DELETE",
    });
  driver.kill();
}
