import { lstat, rename, stat, chmod, chown, open, access } from "node:fs/promises";
import { constants } from "node:fs";
import { sha256File } from "./file-integrity.mjs";
import path from "node:path";
import { runCommand } from "./mkv-tools.mjs";
import { findExecutable } from "./mkv-tools.mjs";

export async function preserveExtendedAttributes(sourcePath, temporaryPath) {
  const xattr = await findExecutable("xattr");
  if (!xattr) return { available: false, copied: [], warning: "xattr command unavailable; extended attributes were not copied." };
  const listed = await runCommand(xattr, [sourcePath], { timeoutMs: 15000 });
  if (listed.code !== 0) {
    throw new Error("Could not list source extended attributes: " + listed.stderr.trim());
  }
  const names = listed.stdout.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
  const copied = [];
  for (const name of names) {
    const read = await runCommand(xattr, ["-px", name, sourcePath], { timeoutMs: 15000 });
    if (read.code !== 0) throw new Error("Could not read extended attribute " + name + ": " + read.stderr.trim());
    const hex = read.stdout.split(/\r?\n/).map((line) => {
      const withoutOffset = line.replace(/^[0-9a-f]{8}\s+/i, "");
      return withoutOffset.split(/\s{2,}/)[0];
    }).join(" ").match(/[0-9a-f]{2}/ig)?.join("") ?? "";
    const written = await runCommand(xattr, ["-wx", name, hex, temporaryPath], { timeoutMs: 15000 });
    if (written.code !== 0) throw new Error("Could not copy extended attribute " + name + ": " + written.stderr.trim());
    copied.push(name);
  }
  return { available: true, copied, warning: null };
}

export async function safeAtomicReplace({ sourcePath, temporaryPath, expectedSha256, expectedTemporarySha256, expectedIdentity }) {
  if (path.resolve(sourcePath) === path.resolve(temporaryPath)) throw new Error("Source and temporary paths must be different.");
  await access(path.dirname(sourcePath), constants.W_OK);
  const sourceInfo = await lstat(sourcePath, { bigint: true });
  const temporaryInfo = await lstat(temporaryPath, { bigint: true });
  if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile() || sourceInfo.nlink !== 1n) {
    throw new Error("Source MKV is no longer a single-link regular file.");
  }
  if (temporaryInfo.isSymbolicLink() || !temporaryInfo.isFile() || temporaryInfo.nlink !== 1n) {
    throw new Error("Temporary remux is not a single-link regular file.");
  }
  if (sourceInfo.dev !== temporaryInfo.dev) throw new Error("Temporary remux is not on the same filesystem as the source.");
  if (String(sourceInfo.dev) !== expectedIdentity.dev || String(sourceInfo.ino) !== expectedIdentity.ino ||
      String(sourceInfo.size) !== expectedIdentity.size ||
      String(sourceInfo.mtimeNs ?? BigInt(Math.round(Number(sourceInfo.mtimeMs) * 1e6))) !== expectedIdentity.mtimeNs ||
      Number(sourceInfo.mode & 0o7777n) !== expectedIdentity.mode ||
      String(sourceInfo.uid) !== expectedIdentity.uid ||
      String(sourceInfo.gid) !== expectedIdentity.gid) {
    throw new Error("Source file identity changed since inspection.");
  }
  const currentSha = await sha256File(sourcePath);
  if (currentSha !== expectedSha256) throw new Error("Source MKV SHA-256 changed since inspection.");
  if (expectedTemporarySha256 && await sha256File(temporaryPath) !== expectedTemporarySha256) {
    throw new Error("Temporary remux SHA-256 changed before replacement.");
  }
  await chmod(temporaryPath, Number(sourceInfo.mode & 0o7777n));
  try {
    if (sourceInfo.uid !== temporaryInfo.uid || sourceInfo.gid !== temporaryInfo.gid) {
      await chown(temporaryPath, Number(sourceInfo.uid), Number(sourceInfo.gid));
    }
  } catch (error) {
    if (!["EPERM", "EACCES"].includes(error.code)) throw error;
  }
  const file = await open(temporaryPath, "r+");
  try { await file.sync(); } finally { await file.close(); }
  await rename(temporaryPath, sourcePath);
  const directory = await open(path.dirname(sourcePath), "r");
  try { await directory.sync(); } finally { await directory.close(); }
  const finalInfo = await stat(sourcePath, { bigint: true });
  return { finalSizeBytes: String(finalInfo.size), finalMode: Number(finalInfo.mode & 0o7777n) };
}
