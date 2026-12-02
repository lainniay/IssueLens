import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { runReview } from "./loop.ts";

function setup() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return {
    faux,
    model: faux.getModel(),
    streamFn: models.streamSimple.bind(models),
  };
}

const fixtureTool = {
  name: "read_fixture",
  label: "读取测试证据",
  description: "返回固定测试证据",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  execute: async () => ({
    content: [{ type: "text" as const, text: "fixture:42" }],
    details: {},
  }),
};

const requestTool = () =>
  fauxAssistantMessage(fauxToolCall("read_fixture", {}), {
    stopReason: "toolUse",
  });

test("无需工具即可完成一轮审查", async () => {
  const options = setup();
  options.faux.setResponses([fauxAssistantMessage("缺少代码证据")]);
  assert.equal(await runReview("刷新失败", options), "缺少代码证据");
});

test("Pi 执行注册工具，并将结果送入下一次模型请求", async () => {
  const options = setup();
  options.faux.setResponses([
    requestTool(),
    (context) => {
      const result = context.messages.at(-1);
      assert.equal(result?.role, "toolResult");
      assert.equal(result.toolName, "read_fixture");
      assert.deepEqual(result.content, [{ type: "text", text: "fixture:42" }]);
      return fauxAssistantMessage("证据已读取");
    },
  ]);
  assert.equal(
    await runReview("查找证据", { ...options, tools: [fixtureTool] }),
    "证据已读取",
  );
  assert.equal(options.faux.state.callCount, 2);
});

test("达到轮数上限时不会继续请求或返回不完整报告", async () => {
  const options = setup();
  options.faux.setResponses([requestTool()]);
  await assert.rejects(
    runReview("查找证据", { ...options, tools: [fixtureTool], maxTurns: 1 }),
    /turn limit/,
  );
  assert.equal(options.faux.state.callCount, 1);
});

test("模型失败时将错误传给调用方", async () => {
  const options = setup();
  options.faux.setResponses([
    fauxAssistantMessage("", {
      stopReason: "error",
      errorMessage: "provider unavailable",
    }),
  ]);
  await assert.rejects(runReview("审查", options), /provider unavailable/);
});

test("已取消的任务不会发起模型请求", async () => {
  const options = setup();
  await assert.rejects(
    runReview("审查", { ...options, signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  assert.equal(options.faux.state.callCount, 0);
});

test("软上限停止扩展取证，并允许模型提交 unknown 报告", async () => {
  const options = setup();
  options.faux.setResponses([
    requestTool(),
    context => {
      assert.ok(context.messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("The read budget has ended")));
      return fauxAssistantMessage('{"conclusionStatus":"unknown"}');
    }
  ]);
  const result = await runReview("缺少实现路径", {
    ...options, tools: [fixtureTool], maxTurns: 2, summarizeLastTurn: true,
  });
  assert.equal(result, '{"conclusionStatus":"unknown"}');
});
