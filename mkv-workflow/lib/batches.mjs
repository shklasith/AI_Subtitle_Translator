import { readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { parseSrt, assertValidSrt, serializeSrt } from "./srt-parser.mjs";
import { readProgress, updateProgress, writeJsonAtomic } from "./progress-manager.mjs";
import { sha256File } from "./file-integrity.mjs";
import { readManifest } from "./project.mjs";

export async function createBatches(workspacePath, defaults) {
  const manifest = await readManifest(workspacePath);
  const progress = await readProgress(workspacePath);
  if (manifest.source.sha256 !== progress.sourceSha256) throw new Error("Workspace progress does not match the source MKV.");
  const sourcePath = path.join(workspacePath, "source.en.srt");
  const currentSrtHash = await sha256File(sourcePath);
  if (currentSrtHash !== manifest.sourceSubtitle?.sha256 || currentSrtHash !== progress.sourceSrtSha256) {
    throw new Error("Extracted source SRT fingerprint changed; refusing to create or resume batches.");
  }
  const parsed = parseSrt(await readFile(sourcePath));
  const entries = assertValidSrt(parsed, "Source subtitle");
  const storyContext = await readFile(path.join(workspacePath, "context.md"), "utf8");
  const glossary = JSON.parse(await readFile(path.join(workspacePath, "glossary.json"), "utf8"));
  const outputDir = path.join(workspacePath, "batches");
  const batchCount = Math.ceil(entries.length / defaults.batchSize);
  const batchIds = [];
  for (let index = 0; index < batchCount; index += 1) {
    const start = index * defaults.batchSize;
    const end = Math.min(start + defaults.batchSize, entries.length);
    const batchId = "batch-" + String(index + 1).padStart(4, "0");
    const definitionPath = path.join(outputDir, batchId + ".json");
    const batch = {
      schemaVersion: 1,
      batchId,
      sourceSha256: manifest.source.sha256,
      sourceSrtSha256: currentSrtHash,
      activeRange: { startPosition: start, endPositionExclusive: end },
      contextBefore: entries.slice(Math.max(0, start - defaults.contextBefore), start),
      active: entries.slice(start, end),
      contextAfter: entries.slice(end, Math.min(entries.length, end + defaults.contextAfter)),
      storyContext,
      glossary
    };
    const resultPath = path.join(outputDir, batchId + ".translated.json");
    const resultExists = await access(resultPath).then(() => true, () => false);
    if (await access(definitionPath).then(() => true, () => false)) {
      const saved = JSON.parse(await readFile(definitionPath, "utf8"));
      const coreKeys = ["schemaVersion", "batchId", "sourceSha256", "sourceSrtSha256", "activeRange", "contextBefore", "active", "contextAfter"];
      const savedCore = Object.fromEntries(coreKeys.map((key) => [key, saved[key]]));
      const newCore = Object.fromEntries(coreKeys.map((key) => [key, batch[key]]));
      if (JSON.stringify(savedCore) !== JSON.stringify(newCore)) {
        throw new Error("Existing " + batchId + " entries differ from the verified source; preserving saved work.");
      }
      if (!resultExists && (saved.storyContext !== storyContext || JSON.stringify(saved.glossary) !== JSON.stringify(glossary))) {
        await writeJsonAtomic(definitionPath, batch);
      }
    } else {
      await writeJsonAtomic(definitionPath, batch);
    }
    if (resultExists) {
      const saved = JSON.parse(await readFile(definitionPath, "utf8"));
      const result = JSON.parse(await readFile(resultPath, "utf8"));
      if (result.batchId !== batchId || result.sourceSha256 !== manifest.source.sha256 ||
          result.sourceSrtSha256 !== currentSrtHash || !Array.isArray(result.translations) ||
          result.translations.length !== saved.active.length) {
        throw new Error("Existing " + batchId + " translation result is invalid; preserving it for inspection.");
      }
      const positions = new Set();
      for (const translation of result.translations) {
        const expected = saved.active.find((entry) => entry.position === translation.position);
        if (!expected || expected.id !== translation.id || typeof translation.text !== "string" ||
            !translation.text.trim() || positions.has(translation.position)) {
          throw new Error("Existing " + batchId + " has missing, duplicate, or mismatched translations.");
        }
        positions.add(translation.position);
      }
    }
    batchIds.push(batchId);
  }
  const resultPaths = await Promise.all(batchIds.map(async (id) =>
    [id, await access(path.join(outputDir, id + ".translated.json")).then(() => true, () => false)]
  ));
  const completed = resultPaths.filter(([, exists]) => exists).map(([id]) => id);
  const pending = batchIds.filter((id) => !completed.includes(id));
  await updateProgress(workspacePath, (current) => ({
    ...current,
    totalEntries: entries.length,
    totalBatches: batchCount,
    completedBatches: completed,
    pendingBatches: pending,
    translationPercent: Math.round((completed.length / Math.max(1, batchCount)) * 100)
  }));
  return { batchIds, completed, pending, totalEntries: entries.length };
}

export async function mergeBatches(workspacePath) {
  const manifest = await readManifest(workspacePath);
  const progress = await readProgress(workspacePath);
  if (manifest.source.sha256 !== progress.sourceSha256) throw new Error("Workspace progress does not match the source MKV.");
  const sourcePath = path.join(workspacePath, "source.en.srt");
  const sourceHash = await sha256File(sourcePath);
  if (sourceHash !== manifest.sourceSubtitle?.sha256 || sourceHash !== progress.sourceSrtSha256) {
    throw new Error("Extracted source SRT fingerprint changed; refusing to merge.");
  }
  const source = assertValidSrt(parseSrt(await readFile(sourcePath)), "Source subtitle");
  const translationByPosition = new Map();
  const completed = [];
  for (let index = 0; index < progress.totalBatches; index += 1) {
    const batchId = "batch-" + String(index + 1).padStart(4, "0");
    const batchPath = path.join(workspacePath, "batches", batchId + ".json");
    const resultPath = path.join(workspacePath, "batches", batchId + ".translated.json");
    const batch = JSON.parse(await readFile(batchPath, "utf8"));
    const result = JSON.parse(await readFile(resultPath, "utf8"));
    if (batch.sourceSha256 !== manifest.source.sha256 || batch.sourceSrtSha256 !== sourceHash) {
      throw new Error(batchId + " context does not match this movie.");
    }
    if (result.batchId !== batchId || result.sourceSha256 !== manifest.source.sha256 || result.sourceSrtSha256 !== sourceHash) {
      throw new Error(batchId + " translation result has incorrect identity metadata.");
    }
    if (!Array.isArray(result.translations) || result.translations.length !== batch.active.length) {
      throw new Error(batchId + " must contain exactly " + batch.active.length + " translations.");
    }
    const expectedPositions = new Set(batch.active.map((entry) => entry.position));
    for (const translation of result.translations) {
      if (!expectedPositions.has(translation.position) || translation.id !== batch.active.find((entry) => entry.position === translation.position)?.id) {
        throw new Error(batchId + " contains an unexpected position or changed source subtitle ID.");
      }
      if (typeof translation.text !== "string" || !translation.text.trim()) {
        throw new Error(batchId + " has an empty Sinhala translation at position " + translation.position + ".");
      }
      if (translationByPosition.has(translation.position)) throw new Error("Duplicate translation for source position " + translation.position + ".");
      translationByPosition.set(translation.position, translation);
    }
    completed.push(batchId);
  }
  if (translationByPosition.size !== source.length) {
    throw new Error("Translation coverage is incomplete: " + translationByPosition.size + " of " + source.length + " entries.");
  }
  const translated = source.map((entry) => ({ ...entry, text: translationByPosition.get(entry.position).text }));
  const outputPath = path.join(workspacePath, "translated.si.srt");
  await writeTextAtomic(outputPath, serializeSrt(translated));
  await updateProgress(workspacePath, (current) => ({
    ...current,
    completedBatches: completed,
    pendingBatches: [],
    failedBatches: [],
    translationPercent: 100
  }));
  return { outputPath, entries: translated.length };
}

export async function recordBatchTranslation(workspacePath, batchId, result) {
  if (!/^batch-\d{4}$/.test(batchId)) throw new Error("Batch ID must look like batch-0001.");
  const manifest = await readManifest(workspacePath);
  const definitionPath = path.join(workspacePath, "batches", batchId + ".json");
  const batch = JSON.parse(await readFile(definitionPath, "utf8"));
  const sourceHash = await sha256File(path.join(workspacePath, "source.en.srt"));
  if (batch.sourceSha256 !== manifest.source.sha256 || batch.sourceSrtSha256 !== sourceHash) {
    throw new Error("Batch definition does not match this movie.");
  }
  if (result.batchId !== batchId || result.sourceSha256 !== manifest.source.sha256 || result.sourceSrtSha256 !== sourceHash) {
    throw new Error("Translation result identity does not match the requested batch.");
  }
  if (!Array.isArray(result.translations) || result.translations.length !== batch.active.length) {
    throw new Error("Translation result must cover every active entry exactly once.");
  }
  const positions = new Set();
  for (const translation of result.translations) {
    const original = batch.active.find((entry) => entry.position === translation.position);
    if (!original || original.id !== translation.id || positions.has(translation.position) ||
        typeof translation.text !== "string" || !translation.text.trim()) {
      throw new Error("Translation contains a duplicate, missing, empty, or mismatched entry.");
    }
    positions.add(translation.position);
  }
  const resultPath = path.join(workspacePath, "batches", batchId + ".translated.json");
  await writeJsonAtomic(resultPath, result);
  const progress = await readProgress(workspacePath);
  const completed = new Set(progress.completedBatches ?? []);
  completed.add(batchId);
  const allIds = Array.from({ length: progress.totalBatches }, (_, index) => "batch-" + String(index + 1).padStart(4, "0"));
  const completedList = allIds.filter((id) => completed.has(id));
  await updateProgress(workspacePath, (current) => ({
    ...current,
    completedBatches: completedList,
    pendingBatches: allIds.filter((id) => !completedList.includes(id)),
    failedBatches: (current.failedBatches ?? []).filter((id) => id !== batchId),
    translationPercent: Math.round((completedList.length / Math.max(1, allIds.length)) * 100)
  }));
  return { resultPath, completed: completedList.length, total: allIds.length };
}

async function writeTextAtomic(filePath, text) {
  const temporary = filePath + ".tmp-" + process.pid + "-" + Date.now();
  await writeFile(temporary, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
  const fs = await import("node:fs/promises");
  await fs.rename(temporary, filePath);
}
