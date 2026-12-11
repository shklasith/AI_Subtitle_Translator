import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { validateTranslation } from "../lib/validation.mjs";
import { acquireProjectLock, createProjectContext, readManifest } from "../lib/project.mjs";
import { updateProgress } from "../lib/progress-manager.mjs";
import { sha256File } from "../lib/file-integrity.mjs";
import { readFreshTestResults } from "../lib/workflow-test-runner.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to validate its translated SRT.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const manifest = await readManifest(project.workspacePath);
    if (manifest.source.sha256 !== project.sourceSha256) throw new Error("Source fingerprint does not match the inspected MKV.");
    const sourcePath = path.join(project.workspacePath, "source.en.srt");
    const translatedPath = path.join(project.workspacePath, "translated.si.srt");
    const [sourceBytes, translatedBytes] = await Promise.all([readFile(sourcePath), readFile(translatedPath)]);
    const report = validateTranslation(sourceBytes, translatedBytes, project.defaults);
    const testResult = await readFreshTestResults();
    const progress = JSON.parse(await readFile(path.join(project.workspacePath, "progress.json"), "utf8"));
    const contextText = await readFile(path.join(project.workspacePath, "context.md"), "utf8");
    const openQuestions = contextText.split("## Open questions")[1]?.trim() || "None recorded.";
    const reportPath = path.join(project.workspacePath, "quality_report.md");
    const body = [
      "# Subtitle quality report",
      "",
      "Source MKV: " + manifest.source.absolutePath,
      "Original filename: " + manifest.source.filename,
      "Original file size (bytes): " + manifest.source.fileSizeBytes,
      "Selected English track: " + JSON.stringify(manifest.selectedEnglishTrack ?? null),
      "Selected source language: " + (manifest.selectedEnglishTrack?.languageIetf ?? manifest.selectedEnglishTrack?.language ?? "unconfirmed metadata"),
      "Source subtitle entries: " + report.counts.sourceEntries,
      "Translated subtitle entries: " + report.counts.translatedEntries,
      "Completed translation batches: " + progress.completedBatches.length + "/" + progress.totalBatches,
      "Translation accuracy review: " + progress.linguisticReview.accuracy,
      "Natural Sinhala/readability review: " + progress.linguisticReview.naturalness,
      "Structural validation: " + (report.passed ? "PASSED" : "FAILED"),
      "Automated test suite: " + (testResult ? JSON.stringify(testResult.summary) + " at " + testResult.completedAt : "NOT CURRENT OR NOT PASSED"),
      "Source SRT SHA-256: " + await sha256File(sourcePath),
      "Translated SRT SHA-256: " + await sha256File(translatedPath),
      "Linguistic accuracy review: " + (await readFile(path.join(project.workspacePath, "progress.json"), "utf8").then((text) => JSON.parse(text).linguisticReview.accuracy)),
      "",
      "## Structural counts",
      "",
      JSON.stringify(report.counts, null, 2),
      "",
      "## Failures",
      "",
      report.failures.length ? report.failures.map((item) => "- " + item).join("\n") : "- None",
      "",
      "## Warnings",
      "",
      JSON.stringify(report.warnings, null, 2),
      "",
      "## Unresolved contextual ambiguities",
      "",
      openQuestions,
      "",
      "Automated structure checks do not establish linguistic accuracy. Codex review status must be recorded separately."
    ].join("\n");
    await writeFile(reportPath, body + "\n", "utf8");
    await updateProgress(project.workspacePath, (progress) => ({
      ...progress,
      structuralValidation: { status: report.passed ? "passed" : "failed", reportPath }
    }));
    console.log("Structural validation " + (report.passed ? "passed" : "failed") + ".");
    console.log(JSON.stringify(report, null, 2));
    console.log("Report: " + reportPath);
    if (!report.passed) throw new Error("Structural validation failed; do not remux this MKV.");
  } finally {
    await releaseLock();
  }
});
