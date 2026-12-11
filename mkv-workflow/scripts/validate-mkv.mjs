import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { detectMkvTools, extractTrack, identifyMkv } from "../lib/mkv-tools.mjs";
import { compareRemux } from "../lib/mkv-validation.mjs";
import { acquireProjectLock, createProjectContext, readManifest, writeManifest } from "../lib/project.mjs";
import { readProgress, updateProgress, writeJsonAtomic } from "../lib/progress-manager.mjs";
import { sha256File } from "../lib/file-integrity.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to validate.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const manifest = await readManifest(project.workspacePath);
    const progress = await readProgress(project.workspacePath);
    if (progress.remux.status !== "completed" || !progress.remux.path) throw new Error("No warning-free temporary remux is available.");
    if (progress.remux.sha256 !== await sha256File(progress.remux.path)) throw new Error("Temporary remux fingerprint changed.");
    const sourceInventory = JSON.parse(await readFile(path.join(project.workspacePath, "source-tracks.json"), "utf8"));
    const sourceIdentification = {
      tracks: sourceInventory.tracks,
      chapters: sourceInventory.chapters,
      attachments: sourceInventory.attachments,
      global_tags: sourceInventory.globalTags,
      container: sourceInventory.container
    };
    const tools = await detectMkvTools();
    const { identification: remuxed } = await identifyMkv(progress.remux.path, tools.paths.mkvmerge);
    const appendedTrack = remuxed.tracks[sourceInventory.tracks.length];
    if (!appendedTrack) throw new Error("No appended subtitle track was found.");
    await mkdir(path.join(project.workspacePath, "tmp"), { recursive: true });
    const embeddedSrtPath = path.join(project.workspacePath, "tmp", "embedded-sinhala.srt");
    await extractTrack(progress.remux.path, appendedTrack.id, embeddedSrtPath, tools.paths.mkvextract);
    const translatedSrtPath = path.join(project.workspacePath, "translated.si.srt");
    const report = await compareRemux(sourceIdentification, remuxed, translatedSrtPath, embeddedSrtPath, project.defaults);
    const reportPath = path.join(project.workspacePath, "mkv-validation.json");
    await writeJsonAtomic(reportPath, {
      checkedAt: new Date().toISOString(),
      temporaryMkvPath: progress.remux.path,
      temporaryMkvSha256: progress.remux.sha256,
      report
    });
    await updateProgress(project.workspacePath, (current) => ({
      ...current,
      mkvValidation: {
        status: report.passed ? "passed" : "failed",
        reportPath,
        newSinhalaTrackId: appendedTrack.id,
        embeddedSrtPath
      }
    }));
    manifest.temporaryTrackInventory = remuxed.tracks.map((track) => ({
      id: track.id,
      type: track.type,
      codec: track.codec,
      properties: track.properties ?? {}
    }));
    manifest.temporaryChapters = remuxed.chapters ?? [];
    manifest.temporaryAttachments = remuxed.attachments ?? [];
    await writeManifest(project.workspacePath, manifest);
    const qualityPath = path.join(project.workspacePath, "quality_report.md");
    const previous = await readFile(qualityPath, "utf8").catch(() => "");
    const prefix = previous.replace(/\n## MKV remux validation\n[\s\S]*$/m, "");
    const temporarySize = await stat(progress.remux.path, { bigint: true });
    const section = [
      "## MKV remux validation",
      "",
      "Remux exit status: " + progress.remux.exitCode,
      "Temporary/final file size (bytes): " + String(temporarySize.size),
      "New Sinhala track ID: " + appendedTrack.id,
      "Original tracks preserved: " + report.originalTrackCount + "/" + report.originalTrackCount,
      "Chapter inventory preserved: " + report.chaptersPreserved,
      "Attachment inventory preserved: " + report.attachmentsPreserved,
      "Global tags preserved: " + report.globalTagsPreserved,
      "Video/audio codec, dimensions, channel configuration, track order, names, language, UIDs, and playback flags: compared against original inventory",
      "Embedded subtitle comparison: " + JSON.stringify(report.embeddedSubtitle),
      "Result: " + (report.passed ? "PASSED" : "FAILED"),
      "",
      "### Original track inventory",
      "",
      "~~~json",
      JSON.stringify(sourceInventory.tracks, null, 2),
      "~~~",
      "",
      "### Remuxed track inventory",
      "",
      "~~~json",
      JSON.stringify(remuxed.tracks, null, 2),
      "~~~",
      "",
      "### Chapters and attachments",
      "",
      "Chapters: " + JSON.stringify(remuxed.chapters ?? []),
      "",
      "Attachments: " + JSON.stringify(remuxed.attachments ?? []),
      "",
      "### Failures",
      "",
      report.failures.length ? report.failures.map((failure) => "- " + failure).join("\n") : "- None"
    ].join("\n");
    await writeFile(qualityPath, prefix + "\n" + section + "\n", "utf8");
    console.log("Temporary MKV validation " + (report.passed ? "passed" : "failed") + ".");
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) throw new Error("Temporary MKV did not pass validation; the original remains unchanged.");
  } finally {
    await releaseLock();
  }
});
