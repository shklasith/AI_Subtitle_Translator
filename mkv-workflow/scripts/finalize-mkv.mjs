import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { detectMkvTools, extractTrack, identifyMkv } from "../lib/mkv-tools.mjs";
import { compareRemux } from "../lib/mkv-validation.mjs";
import { acquireProjectLock, createProjectContext, readManifest, writeManifest } from "../lib/project.mjs";
import { readProgress, updateProgress } from "../lib/progress-manager.mjs";
import { sha256File } from "../lib/file-integrity.mjs";
import { preserveExtendedAttributes, safeAtomicReplace } from "../lib/safe-replace.mjs";

async function writeCompletionReport(project, manifest, progress, verified, xattrs) {
  const qualityPath = path.join(project.workspacePath, "quality_report.md");
  const existing = await readFile(qualityPath, "utf8").catch(() => "");
  const prefix = existing.replace(/\n## Original-path replacement\n[\s\S]*$/m, "");
  const started = Date.parse(manifest.createdAt);
  const durationSeconds = Number.isFinite(started) ? Math.max(0, (Date.now() - started) / 1000) : null;
  const sourceInventory = JSON.parse(await readFile(path.join(project.workspacePath, "source-tracks.json"), "utf8"));
  const section = [
    "## Original-path replacement",
    "",
    "Status: SUCCESS",
    "Original MKV path: " + manifest.source.absolutePath,
    "Final MKV path: " + project.absolutePath,
    "Original filename preserved: " + (path.basename(project.absolutePath) === manifest.source.filename),
    "Original file size (bytes): " + manifest.source.fileSizeBytes,
    "Final file size (bytes): " + verified.finalSizeBytes,
    "Original subtitle entries translated: " + progress.totalEntries,
    "Completed translation batches: " + progress.completedBatches.length + "/" + progress.totalBatches,
    "Accuracy review: " + progress.linguisticReview.accuracy,
    "Natural Sinhala/readability review: " + progress.linguisticReview.naturalness,
    "Automated test results: " + JSON.stringify(manifest.automatedTests ?? null),
    "New Sinhala subtitle track ID: " + verified.appended.id,
    "New Sinhala track metadata: " + JSON.stringify(verified.appended),
    "Embedded subtitle extraction and text/timing comparison: passed",
    "Original track count preserved: " + sourceInventory.tracks.length,
    "Final track count: " + verified.identification.tracks.length,
    "Final track inventory: " + JSON.stringify(verified.identification.tracks),
    "Chapters/attachments/global tags preserved: passed",
    "Video/audio re-encoded: no",
    "Temporary duplicate MKV remains: no",
    "Temporary cleanup status: pending",
    "Extended-attribute preservation: " + JSON.stringify(xattrs),
    "Processing duration seconds: " + (durationSeconds === null ? "unknown" : durationSeconds.toFixed(1)),
    "Remaining warnings: " + JSON.stringify([...(sourceInventory.warnings ?? []), ...(progress.remux.warnings ?? []), ...(xattrs?.warning ? [xattrs.warning] : [])]),
    ""
  ].join("\n");
  await writeFile(qualityPath, prefix + "\n" + section, "utf8");
}

async function verifyFinal(project, manifest, progress, tools) {
  const { identification } = await identifyMkv(project.absolutePath, tools.paths.mkvmerge);
  const sourceInventory = JSON.parse(await readFile(path.join(project.workspacePath, "source-tracks.json"), "utf8"));
  const appended = identification.tracks[sourceInventory.tracks.length];
  if (!appended) throw new Error("Final MKV is missing the appended Sinhala subtitle track.");
  const embeddedSrtPath = path.join(project.workspacePath, "tmp", "final-embedded-sinhala.srt");
  await extractTrack(project.absolutePath, appended.id, embeddedSrtPath, tools.paths.mkvextract);
  const report = await compareRemux(
    {
      tracks: sourceInventory.tracks,
      chapters: sourceInventory.chapters,
      attachments: sourceInventory.attachments,
      global_tags: sourceInventory.globalTags,
      container: sourceInventory.container
    },
    identification,
    path.join(project.workspacePath, "translated.si.srt"),
    embeddedSrtPath,
    project.defaults
  );
  if (!report.passed) throw new Error("Final MKV verification failed: " + report.failures.join(" "));
  const finalSha256 = await sha256File(project.absolutePath);
  const finalStat = await stat(project.absolutePath, { bigint: true });
  return { identification, report, appended, finalSha256, finalSizeBytes: String(finalStat.size), embeddedSrtPath };
}

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to finalize.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  let renamed = false;
  try {
    let manifest = await readManifest(project.workspacePath);
    let progress = await readProgress(project.workspacePath);
    const tools = await detectMkvTools();

    if (progress.replacement.status === "completed" && project.sourceSha256 === progress.remux.sha256) {
      const verified = await verifyFinal(project, manifest, progress, tools);
      console.log("The already replaced MKV passed final verification.");
      console.log("Path: " + project.absolutePath);
      console.log("Sinhala subtitle track ID: " + verified.appended.id);
      return;
    }

    if (["pending", "verification_failed_after_replace"].includes(progress.replacement.status) &&
        project.sourceSha256 === progress.remux.sha256) {
      let recovered;
      try {
        recovered = await verifyFinal(project, manifest, progress, tools);
      } catch (error) {
        await updateProgress(project.workspacePath, (current) => ({
          ...current,
          replacement: { ...current.replacement, status: "verification_failed_after_replace", error: error.message }
        }));
        throw new Error(error.message + " The atomic replacement already occurred; no backup was created.");
      }
      progress = await updateProgress(project.workspacePath, (current) => ({
        ...current,
        replacement: { status: "completed", completedAt: new Date().toISOString(), recoveredAfterInterruptedCommit: true },
        finalSha256: recovered.finalSha256
      }));
      manifest.status = "replaced_and_verified";
      manifest.final = {
        absolutePath: project.absolutePath,
        filename: path.basename(project.absolutePath),
        sha256: recovered.finalSha256,
        sizeBytes: recovered.finalSizeBytes,
        trackInventory: recovered.identification.tracks,
        newSinhalaTrackId: recovered.appended.id
      };
      await writeManifest(project.workspacePath, manifest);
      await writeCompletionReport(project, manifest, progress, recovered, progress.replacement.extendedAttributes ?? null);
      console.log("Recovered and verified the completed atomic replacement.");
      return;
    }

    if (manifest.source.sha256 !== project.sourceSha256) throw new Error("Current source does not match the original inspected MKV.");
    if (progress.mkvValidation?.status !== "passed") throw new Error("Temporary MKV validation has not passed.");
    if (progress.remux.status !== "completed" || !progress.remux.path) throw new Error("No completed temporary remux is available.");
    if (progress.remux.sha256 !== await sha256File(progress.remux.path)) throw new Error("Temporary remux fingerprint changed.");
    if (progress.linguisticReview.accuracy !== "passed" || progress.linguisticReview.naturalness !== "passed" ||
        progress.structuralValidation.status !== "passed") {
      throw new Error("Translation review and structural validation gates are incomplete.");
    }

    const xattrs = await preserveExtendedAttributes(project.absolutePath, progress.remux.path);
    await updateProgress(project.workspacePath, (current) => ({
      ...current,
      replacement: { status: "pending", startedAt: new Date().toISOString(), extendedAttributes: xattrs }
    }));
    await safeAtomicReplace({
      sourcePath: project.absolutePath,
      temporaryPath: progress.remux.path,
      expectedSha256: manifest.source.sha256,
      expectedTemporarySha256: progress.remux.sha256,
      expectedIdentity: manifest.source.filesystemIdentity
    });
    renamed = true;

    const afterRenameContext = { ...project, sourceSha256: progress.remux.sha256 };
    let verified;
    try {
      verified = await verifyFinal(afterRenameContext, manifest, progress, tools);
    } catch (error) {
      await updateProgress(project.workspacePath, (current) => ({
        ...current,
        replacement: { ...current.replacement, status: "verification_failed_after_replace", error: error.message }
      }));
      manifest.status = "replacement_completed_final_verification_failed";
      await writeManifest(project.workspacePath, manifest);
      throw new Error(error.message + " The atomic replacement already occurred; no backup was created.");
    }

    await updateProgress(project.workspacePath, (current) => ({
      ...current,
      replacement: {
        ...current.replacement,
        status: "completed",
        completedAt: new Date().toISOString(),
        finalSha256: verified.finalSha256,
        finalSizeBytes: verified.finalSizeBytes
      }
    }));
    manifest.status = "replaced_and_verified";
    manifest.final = {
      absolutePath: project.absolutePath,
      filename: path.basename(project.absolutePath),
      sha256: verified.finalSha256,
      sizeBytes: verified.finalSizeBytes,
      trackInventory: verified.identification.tracks,
      newSinhalaTrackId: verified.appended.id,
      extendedAttributes: xattrs
    };
    await writeManifest(project.workspacePath, manifest);
    progress = await readProgress(project.workspacePath);
    await writeCompletionReport(project, manifest, progress, verified, xattrs);
    console.log("Status: SUCCESS");
    console.log("Updated MKV: " + project.absolutePath);
    console.log("Sinhala subtitle track ID: " + verified.appended.id);
    console.log("Original tracks, chapters, attachments, tags, timing, and subtitle text verified.");
    console.log("Video and audio were remuxed without re-encoding.");
  } catch (error) {
    if (renamed) console.error("The source path now contains the remuxed MKV; final verification did not complete.");
    throw error;
  } finally {
    await releaseLock();
  }
});
