import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { assertValidSrt, parseSrt } from "../lib/srt-parser.mjs";
import { extractTrack, detectMkvTools } from "../lib/mkv-tools.mjs";
import { acquireProjectLock, createProjectContext, readManifest } from "../lib/project.mjs";
import { sha256File } from "../lib/file-integrity.mjs";

await cli(async () => {
  const input = inputArgument(parseArgs());
  if (!input) throw new Error("Provide an MKV path to extract subtitles.");
  const project = await createProjectContext(input);
  const releaseLock = await acquireProjectLock(project.workspacePath, project.projectId);
  try {
    const manifest = await readManifest(project.workspacePath);
    if (manifest.source?.sha256 !== project.sourceSha256) throw new Error("Source fingerprint does not match the inspected MKV.");
    if (!manifest.selectedEnglishTrack) throw new Error("Run inspect-mkv first; no English track is recorded.");
    const outputPath = path.join(project.workspacePath, "source.en.srt");
    const existing = await access(outputPath).then(() => true, () => false);
    if (!existing) {
      const tools = await detectMkvTools();
      await extractTrack(project.absolutePath, manifest.selectedEnglishTrack.id, outputPath, tools.paths.mkvextract);
    }
    const parsed = parseSrt(await readFile(outputPath));
    assertValidSrt(parsed, "Extracted English subtitle");
    const sha256 = await sha256File(outputPath);
    if (manifest.sourceSubtitle?.sha256 && manifest.sourceSubtitle.sha256 !== sha256) {
      throw new Error("Saved extracted SRT fingerprint changed; preserving it for investigation.");
    }
    manifest.sourceSubtitle = { path: outputPath, sha256, entryCount: parsed.entries.length, hasUtf8Bom: parsed.hasBom };
    console.log("English subtitle extraction verified: " + parsed.entries.length + " entries.");
    console.log("SHA-256: " + sha256);
  } finally {
    await releaseLock();
  }
});
