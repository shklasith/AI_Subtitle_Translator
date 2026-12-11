import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectMkvTools, extractTrack, identifyMkv, runCommand } from "../lib/mkv-tools.mjs";
import { compareRemux } from "../lib/mkv-validation.mjs";
import { loadDefaults } from "../lib/project.mjs";

test("installed MKVToolNix remuxes a synthetic subtitle and verifies Sinhala metadata", async (t) => {
  const tools = await detectMkvTools();
  if (!tools.paths.mkvmerge || !tools.paths.mkvextract) {
    t.skip("MKVToolNix CLI tools are unavailable.");
    return;
  }
  const directory = await mkdtemp(path.join(tmpdir(), "mkvtoolnix-synthetic-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sourceSrt = path.join(directory, "source subtitle.srt");
  const translatedSrt = path.join(directory, "translated සිංහල.srt");
  const sourceMkv = path.join(directory, "synthetic source.mkv");
  const remuxedMkv = path.join(directory, "synthetic remux.mkv");
  const embeddedSrt = path.join(directory, "embedded.srt");
  await writeFile(sourceSrt, "1\n00:00:01,000 --> 00:00:03,000\n<i>Hello!</i>\n\n2\n00:00:04,000 --> 00:00:06,000\nWait.", "utf8");
  await writeFile(translatedSrt, "1\n00:00:01,000 --> 00:00:03,000\n<i>ආයුබෝවන්!</i>\n\n2\n00:00:04,000 --> 00:00:06,000\nපොඩ්ඩක් ඉන්න.", "utf8");

  const created = await runCommand(tools.paths.mkvmerge, [
    "-o", sourceMkv, "--language", "0:en", "--track-name", "0:English", sourceSrt
  ]);
  assert.equal(created.code, 0, created.stderr);
  const { identification: original } = await identifyMkv(sourceMkv, tools.paths.mkvmerge);
  assert.equal(original.tracks.length, 1);

  const remux = await runCommand(tools.paths.mkvmerge, [
    "-o", remuxedMkv, sourceMkv,
    "--language", "0:si",
    "--track-name", "0:Sinhala (සිංහල)",
    "--default-track-flag", "0:no",
    "--forced-display-flag", "0:no",
    "--hearing-impaired-flag", "0:no",
    "--sub-charset", "0:UTF-8",
    translatedSrt
  ]);
  assert.equal(remux.code, 0, remux.stderr);
  const { identification: final } = await identifyMkv(remuxedMkv, tools.paths.mkvmerge);
  const added = final.tracks[original.tracks.length];
  assert.ok(added);
  await extractTrack(remuxedMkv, added.id, embeddedSrt, tools.paths.mkvextract);
  const report = await compareRemux(original, final, translatedSrt, embeddedSrt, await loadDefaults());
  assert.equal(report.passed, true, report.failures.join("; ") + " Tracks: " + JSON.stringify(final.tracks));
  assert.equal(report.originalTrackCount, 1);
  assert.equal(report.finalTrackCount, 2);
  assert.deepEqual(report.embeddedSubtitle, { passed: true, cueCount: 2 });
  assert.equal(await readFile(embeddedSrt, "utf8").then((text) => text.includes("ආයුබෝවන්")), true);
});
