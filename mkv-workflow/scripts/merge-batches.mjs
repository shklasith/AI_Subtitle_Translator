import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { mergeBatches } from "../lib/batches.mjs";
import { acquireProjectLock, createProjectContext } from "../lib/project.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to merge translation batches.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const result = await mergeBatches(project.workspacePath);
    console.log("Merged " + result.entries + " translated entries.");
    console.log("Translated SRT is kept inside the project workspace: " + result.outputPath);
  } finally {
    await releaseLock();
  }
});
