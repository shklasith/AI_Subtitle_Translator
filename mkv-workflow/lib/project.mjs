import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspectInputFile, sha256File } from "./file-integrity.mjs";
import { writeJsonAtomic } from "./progress-manager.mjs";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(MODULE_DIR, "..");
export const WORKSPACE_ROOT = path.join(PROJECT_ROOT, "workspace");
const DEFAULTS_PATH = path.join(PROJECT_ROOT, "config", "defaults.json");

export async function loadDefaults() {
  return JSON.parse(await readFile(DEFAULTS_PATH, "utf8"));
}

function safeProjectName(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  const cleaned = base.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "movie").slice(0, 48);
}

export async function createProjectContext(inputPath, { createWorkspace = true } = {}) {
  if (!inputPath) throw new Error("Provide an MKV path.");
  const inspected = await inspectInputFile(inputPath);
  const sourceSha256 = await sha256File(inspected.absolutePath);
  const pathHash = createHash("sha256").update(inspected.absolutePath).digest("hex").slice(0, 12);
  const identityHash = createHash("sha256").update(JSON.stringify(inspected.identity) + "\n" + sourceSha256).digest("hex").slice(0, 12);
  const prefix = safeProjectName(inspected.absolutePath) + "-" + pathHash + "-";
  const candidateId = prefix + identityHash;
  const existingWorkspace = await findWorkspace(prefix, inspected, sourceSha256);
  const projectId = existingWorkspace?.projectId ?? candidateId;
  const workspacePath = existingWorkspace?.path ?? path.join(WORKSPACE_ROOT, candidateId);
  const defaults = await loadDefaults();
  const size = BigInt(inspected.identity.size);

  if (createWorkspace) {
    await mkdir(workspacePath, { recursive: true });
    for (const name of ["batches", "logs", "tmp"]) await mkdir(path.join(workspacePath, name), { recursive: true });
    await access(workspacePath, constants.R_OK | constants.W_OK);
    await initializeWorkspace(workspacePath, projectId, inspected, sourceSha256);
  }

  return { ...inspected, sourceSha256, projectId, workspacePath, defaults, sizeBytes: size };
}

async function findWorkspace(prefix, inspected, sourceSha256) {
  const entries = await readdir(WORKSPACE_ROOT, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const candidatePath = path.join(WORKSPACE_ROOT, entry.name);
    let manifest;
    try { manifest = JSON.parse(await readFile(path.join(candidatePath, "manifest.json"), "utf8")); } catch { continue; }
    if (manifest.source?.absolutePath !== inspected.absolutePath) continue;
    const sameOriginal = manifest.source?.sha256 === sourceSha256 &&
      JSON.stringify(manifest.source?.filesystemIdentity) === JSON.stringify(inspected.identity);
    if (sameOriginal) return { path: candidatePath, projectId: manifest.projectId ?? entry.name };
    let progress;
    try { progress = JSON.parse(await readFile(path.join(candidatePath, "progress.json"), "utf8")); } catch { continue; }
    const currentIsRecordedRemux = progress.remux?.sha256 === sourceSha256 &&
      ["pending", "completed", "verification_failed_after_replace"].includes(progress.replacement?.status);
    if (currentIsRecordedRemux) return { path: candidatePath, projectId: manifest.projectId ?? entry.name };
  }
  return null;
}

async function initializeWorkspace(workspacePath, projectId, inspected, sourceSha256) {
  const manifestPath = path.join(workspacePath, "manifest.json");
  let previous;
  try {
    previous = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const manifest = {
      schemaVersion: 1,
      projectId,
      status: "initialized",
      source: {
        absolutePath: inspected.absolutePath,
        filename: path.basename(inspected.absolutePath),
        fileSizeBytes: inspected.identity.size,
        modificationTimeNs: inspected.identity.mtimeNs,
        filesystemIdentity: inspected.identity,
        sha256: sourceSha256
      },
      tracks: null,
      mkvToolVersions: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await writeJsonAtomic(manifestPath, manifest);
    previous = manifest;
  }
  if (previous.source?.absolutePath !== inspected.absolutePath) {
    throw new Error("Workspace path identity mismatch; refusing to mix files.");
  }
  const sameOriginalIdentity = previous.source?.sha256 === sourceSha256 &&
    JSON.stringify(previous.source?.filesystemIdentity) === JSON.stringify(inspected.identity);
  if (!sameOriginalIdentity) {
    let progress = null;
    try { progress = JSON.parse(await readFile(path.join(workspacePath, "progress.json"), "utf8")); } catch { /* no completed workflow record */ }
    const alreadyRemuxedSource = progress?.remux?.sha256 === sourceSha256 &&
      ["pending", "completed", "verification_failed_after_replace"].includes(progress?.replacement?.status);
    if (!alreadyRemuxedSource) {
      throw new Error("Workspace source identity or SHA-256 changed; refusing to mix files.");
    }
  }
  const contextPath = path.join(workspacePath, "context.md");
  try {
    await access(contextPath);
  } catch {
    await writeFile(contextPath, "# Story context\n\n## Confirmed facts\n\n## Uncertain assumptions\n\n## Open questions\n", { flag: "wx" });
  }
  const glossaryPath = path.join(workspacePath, "glossary.json");
  try {
    await access(glossaryPath);
  } catch {
    await writeJsonAtomic(glossaryPath, { schemaVersion: 1, names: {}, terminology: {}, notes: [] });
  }
}

export async function readManifest(workspacePath) {
  return JSON.parse(await readFile(path.join(workspacePath, "manifest.json"), "utf8"));
}

export async function writeManifest(workspacePath, manifest) {
  manifest.updatedAt = new Date().toISOString();
  await writeJsonAtomic(path.join(workspacePath, "manifest.json"), manifest);
  return manifest;
}

export async function acquireProjectLock(workspacePath, projectId) {
  const lockPath = path.join(workspacePath, ".processing.lock");
  await mkdir(workspacePath, { recursive: true });
  const record = {
    projectId,
    pid: process.pid,
    hostname: process.env.HOSTNAME || process.env.COMPUTERNAME || "local",
    startedAt: new Date().toISOString()
  };
  try {
    const handle = await (await import("node:fs/promises")).open(lockPath, "wx", 0o600);
    await handle.writeFile(JSON.stringify(record) + "\n", "utf8");
    await handle.sync();
    await handle.close();
    return async () => {
      const current = await readFile(lockPath, "utf8").catch(() => "");
      if (current.includes('"pid":' + process.pid)) {
        const fs = await import("node:fs/promises");
        await fs.rm(lockPath, { force: true });
      }
    };
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let existing = null;
    try { existing = JSON.parse(await readFile(lockPath, "utf8")); } catch { /* An unreadable lock is treated as active. */ }
    const sameHost = existing?.hostname === record.hostname;
    let processAlive = true;
    if (sameHost && Number.isInteger(existing?.pid)) {
      try { process.kill(existing.pid, 0); } catch (probeError) { processAlive = probeError.code === "EPERM"; }
    }
    if (sameHost && existing?.pid && !processAlive) {
      const fs = await import("node:fs/promises");
      await fs.rm(lockPath, { force: true });
      return acquireProjectLock(workspacePath, projectId);
    }
    throw new Error("Another workflow process holds the project lock: " + lockPath);
  }
}
