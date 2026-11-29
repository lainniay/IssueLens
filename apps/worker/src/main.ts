import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { runReview } from "./review/loop.ts";

async function main() {
  const issue = process.argv.slice(2).join(" ").trim();
  const { PI_PROVIDER, PI_MODEL, PI_API_KEY } = process.env;
  if (!issue || !PI_PROVIDER || !PI_MODEL) {
    throw new Error(
      '请设置 PI_PROVIDER、PI_MODEL，并运行 pnpm --filter @issuelens/worker review "Issue 内容"',
    );
  }

  const models = builtinModels();
  const model = models.getModel(PI_PROVIDER, PI_MODEL);
  if (!model) throw new Error(`Pi 未找到模型 ${PI_PROVIDER}/${PI_MODEL}`);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  try {
    console.log(
      await runReview(issue, {
        model,
        streamFn: (model, context, options) =>
          models.streamSimple(
            model,
            context,
            PI_API_KEY === undefined
              ? options
              : { ...options, apiKey: PI_API_KEY },
          ),
        signal: controller.signal,
      }),
    );
  } finally {
    process.off("SIGINT", cancel);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
