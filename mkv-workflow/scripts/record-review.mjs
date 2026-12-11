import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { acquireProjectLock, createProjectContext } from "../lib/project.mjs";
import { updateProgress } from "../lib/progress-manager.mjs";

await cli(async () => {
  const parsed = parseArgs();
  const input = inputArgument(parsed);
  const accuracy = parsed.options.accuracy;
  const naturalness = parsed.options.naturalness;
  if (!input) throw new Error("Provide an MKV path to record its linguistic review.");
  if (!["passed", "failed"].includes(accuracy) || !["passed", "failed"].includes(naturalness)) {
    throw new Error("Specify --accuracy passed|failed and --naturalness passed|failed after completing those reviews.");
  }
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const progress = await updateProgress(project.workspacePath, (current) => ({
      ...current,
      linguisticReview: {
        ...current.linguisticReview,
        accuracy,
        naturalness,
        reviewerNotes: parsed.options.notes ? [String(parsed.options.notes)] : current.linguisticReview.reviewerNotes
      }
    }));
    const reportPath = path.join(project.workspacePath, "quality_report.md");
    const existing = await readFile(reportPath, "utf8").catch(() => "");
    const section = "\n## Linguistic review sign-off\n\nAccuracy: " + progress.linguisticReview.accuracy +
      "\n\nNatural Sinhala and readability: " + progress.linguisticReview.naturalness +
      (parsed.options.notes ? "\n\nNotes: " + String(parsed.options.notes).replace(/\n/g, " ") : "") + "\n";
    const before = existing.replace(/\n## Linguistic review sign-off\n[\s\S]*$/m, "");
    await writeFile(reportPath, before + section, "utf8");
    console.log("Recorded accuracy review: " + accuracy + "; natural Sinhala/readability review: " + naturalness + ".");
  } finally {
    await releaseLock();
  }
});
