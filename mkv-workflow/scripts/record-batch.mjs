import { readFile } from "node:fs/promises";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { recordBatchTranslation } from "../lib/batches.mjs";
import { acquireProjectLock, createProjectContext } from "../lib/project.mjs";

await cli(async () => {
  const parsed = parseArgs();
  const input = inputArgument(parsed);
  const batchId = parsed.options.batch;
  const resultPath = parsed.options["result-json"];
  if (!input || !batchId || !resultPath) {
    throw new Error("Provide the MKV path, --batch batch-0001, and --result-json path.");
  }
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const result = JSON.parse(await readFile(resultPath, "utf8"));
    const saved = await recordBatchTranslation(project.workspacePath, batchId, result);
    console.log("Saved " + batchId + " with " + saved.completed + "/" + saved.total + " batches complete.");
    console.log("Result: " + saved.resultPath);
  } finally {
    await releaseLock();
  }
});
