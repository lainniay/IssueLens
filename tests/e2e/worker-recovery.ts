import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

let claims=0;
let failureSent=false;
const {promise:recovered,resolve}=Promise.withResolvers<void>();
const repo=randomUUID();
const server=createServer(async(req,res)=>{
  let body="";
  for await(const chunk of req)body+=chunk;
  const send=(status:number,value:unknown)=>{
    res.writeHead(status,{"content-type":"application/json"});
    res.end(JSON.stringify(value));
  };
  if(req.url==="/v1/internal/worker/claim"){
    if(JSON.parse(body).type!=="scan")return send(200,null);
    claims++;
    if(claims===1){res.writeHead(503);res.end("service unavailable");return;}
    if(claims===2)return send(200,{taskId:randomUUID(),attemptId:randomUUID(),leaseToken:randomUUID(),snapshotId:randomUUID(),issueVersionId:null,headSha:null,hasPublishedSnapshot:false,githubUrl:"https://github.com/issuelens-demo/auth",spec:{repositoryId:repo,type:"scan",params:{},idempotencyKey:"recovery"}});
    if(failureSent)resolve();
    return send(200,null);
  }
  if(req.url==="/v1/internal/worker/fail"){failureSent=true;return send(502,{code:"upstream",message:"temporary"});}
  return send(400,{code:"ValidationError",message:"test failure"});
});
server.listen(0,"127.0.0.1");await once(server,"listening");
const address=server.address();assert.ok(address && typeof address!=="string");
const child=spawn(process.execPath,["apps/worker/src/jobs/daemon.ts"],{env:{...process.env,API_BASE_URL:"http://127.0.0.1:"+address.port,WORKER_API_TOKEN:"test-recovery-service"},stdio:"inherit"});
const exited=once(child,"exit");
const deadline=new AbortController();
try{
  await Promise.race([recovered,exited.then(()=>{throw Error("Worker 提前退出");}),delay(15000,undefined,{signal:deadline.signal}).then(()=>{throw Error("恢复超时");})]);
  assert.ok(claims>=3);assert.equal(child.exitCode,null);
  console.log("领取 HTTP 503 与失败结单 HTTP 502 后，同一 Worker 进程恢复轮询");
}finally{deadline.abort();child.kill();await exited;server.close();}
