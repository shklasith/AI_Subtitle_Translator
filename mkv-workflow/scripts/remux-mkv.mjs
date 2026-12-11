import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { validateTranslation } from "../lib/validation.mjs";
import { detectMkvTools, runCommand } from "../lib/mkv-tools.mjs";
import { acquireProjectLock, createProjectContext, readManifest } from "../lib/project.mjs";
import { readProgress, updateProgress } from "../lib/progress-manager.mjs";
import { sha256File } from "../lib/file-integrity.mjs";
import { readFreshTestResults } from "../lib/workflow-test-runner.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to remux.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const manifest = await readManifest(project.workspacePath);
    const progress = await readProgress(project.workspacePath);
    const testResult = await readFreshTestResults();
    if (!testResult) throw new Error("The current Node.js test suite has not passed; run npm test before remuxing.");
    if (manifest.source.sha256 !== project.sourceSha256) throw new Error("Source fingerprint does not match the inspected MKV.");
    if (progress.structuralValidation.status !== "passed") throw new Error("SRT structural validation has not passed.");
    if (progress.linguisticReview.accuracy !== "passed" || progress.linguisticReview.naturalness !== "passed") {
      throw new Error("Both linguistic accuracy and natural-Sinhala review gates must pass before remuxing.");
    }
    if (progress.remux.status === "completed" || progress.mkvValidation?.status === "passed") {
      throw new Error("A remux is already recorded. Validate or finalize the existing temporary MKV instead of creating another.");
    }
    const sourceSrtPath = path.join(project.workspacePath, "source.en.srt");
    const translatedSrtPath = path.join(project.workspacePath, "translated.si.srt");
    if (await sha256File(sourceSrtPath) !== manifest.sourceSubtitle?.sha256) throw new Error("Source SRT fingerprint changed.");
    const srtValidation = validateTranslation(await readFile(sourceSrtPath), await readFile(translatedSrtPath), project.defaults);
    if (!srtValidation.passed) throw new Error("Current SRT fails structural validation; rerun validate:srt.");

    const tools = await detectMkvTools();
    const temporaryDirectory = await mkdtemp(path.join(project.parentPath, ".sinhala-mkv-remux-" + project.projectId + "-"));
    const temporaryMkvPath = path.join(temporaryDirectory, path.basename(project.absolutePath));
    const args = [
      "-o", temporaryMkvPath,
      project.absolutePath,
      "--language", "0:si",
      "--track-name", "0:Sinhala (සිංහල)",
      "--default-track-flag", "0:no",
      "--forced-display-flag", "0:no",
      "--hearing-impaired-flag", "0:no",
      "--sub-charset", "0:UTF-8",
      translatedSrtPath
    ];
    const result = await runCommand(tools.paths.mkvmerge, args, { timeoutMs: 0 });
    const logPath = path.join(project.workspacePath, "logs", "remux-" + Date.now() + ".log");
    await writeFile(logPath, [
      "Command: " + tools.paths.mkvmerge + " " + JSON.stringify(args),
      "Exit status: " + result.code,
      "",
      "stdout:",
      result.stdout,
      "",
      "stderr:",
      result.stderr
    ].join("\n"), "utf8");
    await updateProgress(project.workspacePath, (current) => ({
      ...current,
      remux: {
        status: result.code === 0 ? "completed" : result.code === 1 ? "warning" : "failed",
        path: temporaryMkvPath,
        temporaryDirectory,
        exitCode: result.code,
        warnings: result.code === 1 ? [result.stderr.trim() || result.stdout.trim()] : [],
        logPath,
        sha256: null
      }
    }));
    if (result.code !== 0) {
      throw new Error("mkvmerge returned exit status " + result.code + (result.code === 1 ? " (warning). The original has not been modified." : ". The original has not been modified."));
    }
    const tempInfo = await stat(temporaryMkvPath, { bigint: true });
    const sourceInfo = await stat(project.absolutePath, { bigint: true });
    if (!tempInfo.isFile() || tempInfo.size === 0n || tempInfo.dev !== sourceInfo.dev) {
      throw new Error("Temporary remux is incomplete or is not on the source filesystem.");
    }
    const remuxSha256 = await sha256File(temporaryMkvPath);
    await updateProgress(project.workspacePath, (current) => ({
      ...current,
      remux: { ...current.remux, sha256: remuxSha256 }
    }));
    console.log("Temporary remux completed without warning exit status.");
    console.log("Temporary MKV: " + temporaryMkvPath);
    console.log("SHA-256: " + remuxSha256);
    console.log("The original MKV is unchanged. Run validate:mkv before finalization.");
  } finally {
    await releaseLock();
  }
});
