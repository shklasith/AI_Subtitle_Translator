import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { mergeBatches, recordBatchTranslation } from "../lib/batches.mjs";
import { initialProgress, readProgress, writeJsonAtomic } from "../lib/progress-manager.mjs";
import { parseSrt } from "../lib/srt-parser.mjs";

async function buildWorkspace(t, results) {
  const workspace = await mkdtemp(path.join(tmpdir(), "sinhala-batches-test-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(path.join(workspace, "batches"));
  const source = "3\n00:00:01,000 --> 00:00:02,000\nHello.\n\n3\n00:00:03,000 --> 00:00:04,000\nGoodbye.";
  const sourcePath = path.join(workspace, "source.en.srt");
  await writeFile(sourcePath, source);
  const sourceSha256 = createHash("sha256").update("synthetic movie").digest("hex");
  const sourceSrtSha256 = createHash("sha256").update(source).digest("hex");
  await writeJsonAtomic(path.join(workspace, "manifest.json"), {
    projectId: "synthetic",
    source: { sha256: sourceSha256 },
    sourceSubtitle: { sha256: sourceSrtSha256 }
  });
  const progress = initialProgress({ projectId: "synthetic", sourceSha256, sourceSrtSha256, totalEntries: 2 });
  progress.totalBatches = 2;
  await writeJsonAtomic(path.join(workspace, "progress.json"), progress);
  const entries = parseSrt(source).entries;
  for (let index = 0; index < 2; index += 1) {
    const batchId = "batch-" + String(index + 1).padStart(4, "0");
    const active = [entries[index]];
    await writeJsonAtomic(path.join(workspace, "batches", batchId + ".json"), {
      batchId,
      sourceSha256,
      sourceSrtSha256,
      active
    });
    if (results[index]) await writeJsonAtomic(path.join(workspace, "batches", batchId + ".translated.json"), {
      batchId,
      sourceSha256,
      sourceSrtSha256,
      translations: results[index]
    });
  }
  return { workspace, sourceSha256, sourceSrtSha256 };
}

test("merges batches by original position and preserves duplicate source IDs", async (t) => {
  const setup = await buildWorkspace(t, [
    [{ position: 0, id: "3", text: "ආයුබෝවන්." }],
    [{ position: 1, id: "3", text: "ගිහින් එන්නම්." }]
  ]);
  const result = await mergeBatches(setup.workspace);
  const merged = parseSrt(await readFile(result.outputPath, "utf8"));
  assert.equal(merged.entries.length, 2);
  assert.deepEqual(merged.entries.map((entry) => entry.id), ["3", "3"]);
  assert.deepEqual(merged.entries.map((entry) => entry.text), ["ආයුබෝවන්.", "ගිහින් එන්නම්."]);
});

test("rejects overlap or unexpected positions instead of duplicating coverage", async (t) => {
  const setup = await buildWorkspace(t, [
    [{ position: 0, id: "3", text: "ආයුබෝවන්." }],
    [{ position: 0, id: "3", text: "අමතර පරිවර්තනය." }]
  ]);
  await assert.rejects(() => mergeBatches(setup.workspace), /unexpected position/);
});

test("refuses an incomplete batch set", async (t) => {
  const setup = await buildWorkspace(t, [
    [{ position: 0, id: "3", text: "ආයුබෝවන්." }],
    null
  ]);
  await assert.rejects(() => mergeBatches(setup.workspace));
});

test("records each finished batch and updates durable progress immediately", async (t) => {
  const setup = await buildWorkspace(t, [null, null]);
  const saved = await recordBatchTranslation(setup.workspace, "batch-0001", {
    batchId: "batch-0001",
    sourceSha256: setup.sourceSha256,
    sourceSrtSha256: setup.sourceSrtSha256,
    translations: [{ position: 0, id: "3", text: "ආයුබෝවන්." }]
  });
  const progress = await readProgress(setup.workspace);
  assert.equal(saved.completed, 1);
  assert.equal(progress.translationPercent, 50);
  assert.deepEqual(progress.pendingBatches, ["batch-0002"]);
});
