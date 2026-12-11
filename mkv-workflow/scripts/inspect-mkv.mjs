import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { assertValidSrt, parseSrt } from "../lib/srt-parser.mjs";
import { describeTrack, englishTextEvidence, isPredominantlySinhalaText, isSinhalaTrack, selectEnglishSubtitle, trackCodec } from "../lib/track-selector.mjs";
import { extractTrack, identifyMkv, detectMkvTools } from "../lib/mkv-tools.mjs";
import { acquireProjectLock, createProjectContext, readManifest, writeManifest } from "../lib/project.mjs";
import { initialProgress, writeJsonAtomic } from "../lib/progress-manager.mjs";
import { assertSufficientSpace, sha256File } from "../lib/file-integrity.mjs";
import { readProgress } from "../lib/progress-manager.mjs";
import { assertSupportedMacFilesystem } from "../lib/platform.mjs";
import { runWorkflowTests } from "../lib/workflow-test-runner.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to inspect.");
  const testResult = await runWorkflowTests();
  console.log("Automated tests: " + testResult.summary.passed + "/" + testResult.summary.tests + " passed.");
  if (testResult.status !== "passed") throw new Error("Automated tests failed; the supplied MKV was not inspected or modified.");
  const project = await createProjectContext(input);
  const filesystemType = await assertSupportedMacFilesystem(project.parentPath);
  const currentProgress = await readProgress(project.workspacePath).catch(() => null);
  if (currentProgress?.replacement?.status === "completed" && currentProgress?.remux?.sha256 === project.sourceSha256) {
    console.log("This MKV was already processed and verified at its original path.");
    console.log("Workspace: " + project.workspacePath);
    return;
  }
  if (["pending", "verification_failed_after_replace"].includes(currentProgress?.replacement?.status) &&
      currentProgress?.remux?.sha256 === project.sourceSha256) {
    console.log("The replacement transaction may already have committed. Run finalize to verify and recover it.");
    console.log("Workspace: " + project.workspacePath);
    return;
  }
  const freeSpace = await assertSufficientSpace(project.absolutePath, project.sizeBytes, project.workspacePath, project.defaults);
  console.log("Free-space preflight passed: " + JSON.stringify(freeSpace));
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const tools = await detectMkvTools();
    const { identification, stderr } = await identifyMkv(project.absolutePath, tools.paths.mkvmerge);
    const tracks = identification.tracks;
    const existingByMetadata = tracks.filter(isSinhalaTrack);
    const manifest = await readManifest(project.workspacePath);
    manifest.destinationFilesystem = filesystemType;
    manifest.automatedTests = {
      status: testResult.status,
      completedAt: testResult.completedAt,
      summary: testResult.summary,
      codeFingerprint: testResult.codeFingerprint
    };
    const sourceInventory = {
      sourceSha256: project.sourceSha256,
      identifiedAt: new Date().toISOString(),
      fileName: identification.file_name ?? path.basename(project.absolutePath),
      tracks,
      chapters: identification.chapters ?? [],
      attachments: identification.attachments ?? [],
      globalTags: identification.global_tags ?? [],
      container: identification.container ?? {},
      warnings: stderr ? [stderr] : []
    };
    await writeJsonAtomic(path.join(project.workspacePath, "source-tracks.json"), sourceInventory);

    const textCodecs = new Map([
      ["S_TEXT/UTF8", ".srt"],
      ["S_TEXT/ASS", ".ass"],
      ["S_TEXT/SSA", ".ssa"],
      ["S_TEXT/WEBVTT", ".vtt"]
    ]);
    const textSubs = tracks.filter((track) =>
      track.type === "subtitles" &&
      textCodecs.has(trackCodec(track)) &&
      !isSinhalaTrack(track)
    );
    const detectedByText = [];
    const dialogueEvidence = new Map();
    for (const track of textSubs) {
      const codec = trackCodec(track);
      const probePath = path.join(project.workspacePath, "tmp", "language-probe-" + track.id + textCodecs.get(codec));
      try {
        await extractTrack(project.absolutePath, track.id, probePath, tools.paths.mkvextract);
        const bytes = await readFile(probePath);
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        const parsedText = codec === "S_TEXT/UTF8" ? parseSrt(decoded) : { entries: [] };
        if (isPredominantlySinhalaText(decoded)) detectedByText.push(track);
        dialogueEvidence.set(track.id, englishTextEvidence(decoded, parsedText.entries.length));
      } finally {
        await rm(probePath, { force: true });
      }
    }
    const existingSinhala = [...existingByMetadata, ...detectedByText.filter((track) => !existingByMetadata.some((known) => known.id === track.id))];
    manifest.mkvToolVersions = tools.versions;
    manifest.tracks = {
      original: tracks.map(describeTrack),
      chapters: sourceInventory.chapters,
      attachments: sourceInventory.attachments,
      globalTags: sourceInventory.globalTags,
      container: sourceInventory.container
    };

    if (existingSinhala.length) {
      manifest.status = "skipped_existing_sinhala";
      manifest.existingSinhalaTracks = existingSinhala.map(describeTrack);
      await writeManifest(project.workspacePath, manifest);
      const progress = initialProgress({ projectId: project.projectId, sourceSha256: project.sourceSha256 });
      progress.replacement.status = "skipped_existing_sinhala";
      await writeJsonAtomic(path.join(project.workspacePath, "progress.json"), progress);
      console.log("Existing Sinhala subtitle track found; skipped without modifying the MKV.");
      console.log(JSON.stringify(manifest.existingSinhalaTracks, null, 2));
      console.log("Workspace: " + project.workspacePath);
      return;
    }

    const selection = selectEnglishSubtitle(tracks, { includeUnknown: true });
    let selectedEnglishTrack = selection.selected;
    if (selectedEnglishTrack) {
      const evidence = dialogueEvidence.get(selectedEnglishTrack.id);
      const candidate = selection.candidates.find((item) => item.track.id === selectedEnglishTrack.id);
      const minimumEnglishRatio = candidate?.englishKnown ? 0.4 : 0.55;
      if (!evidence || evidence.latinLetterRatio < minimumEnglishRatio) selectedEnglishTrack = null;
    }
    if (!selectedEnglishTrack && selection.candidates?.length) {
      const highestScore = selection.candidates[0].score;
      const contenders = selection.candidates.filter((candidate) => candidate.score === highestScore);
      const qualified = contenders
        .map((candidate) => ({ candidate, evidence: dialogueEvidence.get(candidate.track.id) }))
        .filter((item) => item.evidence && item.evidence.latinLetterRatio >= 0.55)
        .sort((a, b) => b.evidence.latinLetterRatio - a.evidence.latinLetterRatio || b.evidence.entryCount - a.evidence.entryCount);
      const best = qualified[0];
      const second = qualified[1];
      if (best && (!second ||
          best.evidence.latinLetterRatio - second.evidence.latinLetterRatio >= 0.15 ||
          (best.evidence.entryCount >= second.evidence.entryCount * 1.2 &&
            best.evidence.latinLetterRatio >= second.evidence.latinLetterRatio - 0.1))) {
        selectedEnglishTrack = best.candidate.track;
      }
    }
    if (!selectedEnglishTrack) {
      const evidence = Object.fromEntries(dialogueEvidence);
      const detail = selection.candidates?.length
        ? "English SRT candidates remain ambiguous or extracted dialogue did not confirm English."
        : "No usable full-dialogue English SubRip subtitle track was found.";
      throw new Error(detail + " Candidate evidence: " + JSON.stringify(evidence) + "; available subtitle tracks: " + JSON.stringify(selection.available));
    }
    const sourceSrtPath = path.join(project.workspacePath, "source.en.srt");
    await extractTrack(project.absolutePath, selectedEnglishTrack.id, sourceSrtPath, tools.paths.mkvextract);
    const extracted = parseSrt(await readFile(sourceSrtPath));
    assertValidSrt(extracted, "Extracted English subtitle");
    const sourceSrtSha256 = await sha256File(sourceSrtPath);

    manifest.status = "english_srt_extracted";
    manifest.selectedEnglishTrack = describeTrack(selectedEnglishTrack);
    manifest.englishTrackEvidence = dialogueEvidence.get(selectedEnglishTrack.id) ?? null;
    manifest.sourceSubtitle = {
      path: sourceSrtPath,
      sha256: sourceSrtSha256,
      entryCount: extracted.entries.length,
      hasUtf8Bom: extracted.hasBom
    };
    await writeManifest(project.workspacePath, manifest);
    const progress = initialProgress({
      projectId: project.projectId,
      sourceSha256: project.sourceSha256,
      sourceSrtSha256,
      totalEntries: extracted.entries.length,
      selectedTrack: manifest.selectedEnglishTrack
    });
    await writeJsonAtomic(path.join(project.workspacePath, "progress.json"), progress);
    console.log("MKV inspection completed.");
    console.log("Selected English track: " + JSON.stringify(manifest.selectedEnglishTrack));
    console.log("Subtitle entries: " + extracted.entries.length);
    console.log("Workspace: " + project.workspacePath);
  } finally {
    await releaseLock();
  }
});
