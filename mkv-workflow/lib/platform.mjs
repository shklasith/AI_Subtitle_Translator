import { realpath } from "node:fs/promises";
import { runCommand, findExecutable } from "./mkv-tools.mjs";

export async function assertSupportedMacFilesystem(directoryPath) {
  if (process.platform !== "darwin") throw new Error("This workflow is configured for macOS only.");
  const mountPath = (await findExecutable("mount")) ?? "/sbin/mount";
  const result = await runCommand(mountPath, [], { timeoutMs: 10000 });
  if (result.code !== 0) throw new Error("Could not inspect mounted filesystems: " + result.stderr.trim());
  const resolvedPath = await realpath(directoryPath);
  const mounts = result.stdout.split(/\r?\n/).map((line) => {
    const onIndex = line.indexOf(" on ");
    const optionsStart = line.lastIndexOf(" (");
    if (onIndex < 0 || optionsStart < onIndex) return null;
    const mountPoint = line.slice(onIndex + 4, optionsStart).replace(/\\040/g, " ");
    const options = line.slice(optionsStart + 2, line.lastIndexOf(")"));
    return { mountPoint, type: options.split(",")[0].trim() };
  }).filter(Boolean);
  const match = mounts
    .filter((entry) => resolvedPath === entry.mountPoint || entry.mountPoint === "/" || resolvedPath.startsWith(entry.mountPoint.replace(/\/$/, "") + "/"))
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0];
  if (!match) throw new Error("Could not match the destination path to a mounted filesystem.");
  const type = match.type;
  if (/^(smbfs|nfs|webdav|afpfs|ftp|fuse|fusefs|autofs)$/i.test(type)) {
    throw new Error("Atomic replacement is not supported on the detected network or virtual filesystem: " + type);
  }
  return type;
}
