import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { createBatches } from "../lib/batches.mjs";
import { acquireProjectLock, createProjectContext } from "../lib/project.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to create translation batches.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const result = await createBatches(project.workspacePath, project.defaults);
    console.log("Batch definitions: " + result.batchIds.length + " for " + result.totalEntries + " entries.");
    console.log("Completed: " + result.completed.length + "; pending: " + result.pending.length + ".");
    console.log("Workspace: " + project.workspacePath);
  } finally {
    await releaseLock();
  }
});
