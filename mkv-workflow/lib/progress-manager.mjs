import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

export function initialProgress({ projectId, sourceSha256, sourceSrtSha256 = null, totalEntries = 0, selectedTrack = null }) {
  return {
    schemaVersion: 1,
    projectId,
    sourceSha256,
    sourceSrtSha256,
    selectedEnglishTrack: selectedTrack,
    totalEntries,
    totalBatches: 0,
    completedBatches: [],
    pendingBatches: [],
    failedBatches: [],
    translationPercent: 0,
    linguisticReview: { accuracy: "pending", naturalness: "pending", reviewerNotes: [] },
    structuralValidation: { status: "pending", reportPath: null },
    remux: { status: "not_started", path: null, exitCode: null, warnings: [] },
    replacement: { status: "not_started", completedAt: null },
    updatedAt: new Date().toISOString()
  };
}

export async function readProgress(workspacePath) {
  return JSON.parse(await readFile(path.join(workspacePath, "progress.json"), "utf8"));
}

export async function writeJsonAtomic(filePath, value) {
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, "." + path.basename(filePath) + "." + randomUUID() + ".tmp");
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + "\n", "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, filePath);
    const directoryHandle = await open(directory, "r");
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function updateProgress(workspacePath, update) {
  const progress = await readProgress(workspacePath);
  const next = typeof update === "function" ? update(progress) ?? progress : { ...progress, ...update };
  next.updatedAt = new Date().toISOString();
  await writeJsonAtomic(path.join(workspacePath, "progress.json"), next);
  return next;
}
