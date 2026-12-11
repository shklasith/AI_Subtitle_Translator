import { readdir, rm, rmdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { acquireProjectLock, createProjectContext, readManifest, writeManifest } from "../lib/project.mjs";
import { readProgress, updateProgress } from "../lib/progress-manager.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to clean up its completed workflow workspace.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const manifest = await readManifest(project.workspacePath);
    const progress = await readProgress(project.workspacePath);
    if (progress.cleanup?.status === "completed") {
      console.log("Task-owned temporary files were already cleaned.");
      return;
    }
    if (progress.replacement.status !== "completed" || progress.remux.sha256 !== project.sourceSha256) {
      throw new Error("Cleanup is allowed only after final replacement and verification.");
    }
    const removed = [];
    for (const name of ["source.en.srt", "translated.si.srt"]) {
      const filePath = path.join(project.workspacePath, name);
      await rm(filePath, { force: true });
      removed.push(name);
    }
    const batchesDir = path.join(project.workspacePath, "batches");
    for (const name of await readdir(batchesDir)) {
      if (!/^batch-\d{4}(?:\.translated)?\.json$/.test(name)) continue;
      await rm(path.join(batchesDir, name), { force: true });
      removed.push("batches/" + name);
    }
    const tempDir = path.join(project.workspacePath, "tmp");
    for (const name of await readdir(tempDir)) {
      if (!/^(?:language-probe-\d+\.srt|language-probe-\d+\.ass|language-probe-\d+\.ssa|language-probe-\d+\.vtt|embedded-sinhala\.srt|final-embedded-sinhala\.srt)$/.test(name)) continue;
      await rm(path.join(tempDir, name), { force: true });
      removed.push("tmp/" + name);
    }
    const temporaryDirectory = progress.remux.temporaryDirectory;
    if (temporaryDirectory && path.dirname(temporaryDirectory) === project.parentPath &&
        path.basename(temporaryDirectory).startsWith(".sinhala-mkv-remux-" + project.projectId + "-")) {
      const contents = await readdir(temporaryDirectory).catch(() => []);
      const onlyExpectedOutput = contents.length === 1 && contents[0] === path.basename(project.absolutePath);
      if (onlyExpectedOutput) {
        const outputPath = path.join(temporaryDirectory, contents[0]);
        const st = await (await import("node:fs/promises")).lstat(outputPath);
        if (st.isFile() && !st.isSymbolicLink()) await rm(outputPath);
      }
      const left = await readdir(temporaryDirectory).catch(() => ["missing"]);
      if (!left.length) {
        await rmdir(temporaryDirectory);
        removed.push(temporaryDirectory);
      }
    }
    await updateProgress(project.workspacePath, (current) => ({
      ...current,
      cleanup: { status: "completed", completedAt: new Date().toISOString(), removed }
    }));
    manifest.cleanup = { completedAt: new Date().toISOString(), removed };
    await writeManifest(project.workspacePath, manifest);
    const reportPath = path.join(project.workspacePath, "quality_report.md");
    const report = await readFile(reportPath, "utf8").catch(() => "");
    const updatedReport = report.replace("Temporary cleanup status: pending", "Temporary cleanup status: completed");
    await writeFile(reportPath, updatedReport + "\n## Temporary cleanup\n\nStatus: COMPLETED\n\nRemoved task-owned files: " + removed.join(", ") + "\n", "utf8");
    console.log("Temporary workflow files cleaned. Workspace records and quality report retained.");
    console.log("Removed: " + JSON.stringify(removed));
  } finally {
    await releaseLock();
  }
});
