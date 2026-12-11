import { runWorkflowTests } from "../lib/workflow-test-runner.mjs";

const result = await runWorkflowTests();
process.stdout.write(result.output + "\n");
console.log("Recorded test status: " + result.status + " (" +
  result.summary.passed + "/" + result.summary.tests + " passed).");
if (result.status !== "passed") process.exitCode = 1;
