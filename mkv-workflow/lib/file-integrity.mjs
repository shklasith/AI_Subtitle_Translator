import { createReadStream } from "node:fs";
import { access, lstat, realpath, stat, statfs } from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

export async function sha256File(filePath) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", resolve);
  });
  return hash.digest("hex");
}

export async function inspectInputFile(inputPath) {
  const absolutePath = path.resolve(inputPath);
  const linkInfo = await lstat(absolutePath);
  if (linkInfo.isSymbolicLink()) throw new Error("Source MKV is a symbolic link; refusing unsafe replacement.");
  if (!linkInfo.isFile()) throw new Error("Input is not a regular file.");
  if (linkInfo.nlink !== 1) throw new Error("Source MKV has " + linkInfo.nlink + " hard links; refusing to break link semantics.");
  if (path.extname(absolutePath).toLowerCase() !== ".mkv") throw new Error("Input path must name an .mkv file.");
  await access(absolutePath, constants.R_OK);
  const parentPath = path.dirname(absolutePath);
  await access(parentPath, constants.W_OK);
  const info = await stat(absolutePath, { bigint: true });
  const canonicalPath = await realpath(absolutePath);
  return {
    absolutePath,
    canonicalPath,
    parentPath,
    identity: {
      dev: String(info.dev),
      ino: String(info.ino),
      nlink: Number(info.nlink),
      mode: Number(info.mode & 0o7777n),
      uid: String(info.uid),
      gid: String(info.gid),
      size: String(info.size),
      mtimeNs: String(info.mtimeNs ?? BigInt(Math.round(Number(info.mtimeMs) * 1e6)))
    }
  };
}

export async function freeSpaceBytes(directoryPath) {
  const fsInfo = await statfs(directoryPath, { bigint: true });
  return fsInfo.bavail * fsInfo.bsize;
}

export async function assertSufficientSpace(sourcePath, fileSizeBytes, workspacePath, config) {
  const destinationFree = await freeSpaceBytes(path.dirname(sourcePath));
  const workspaceFree = await freeSpaceBytes(workspacePath);
  const margin = BigInt(Math.max(config.minimumFreeSpaceBytes, Math.ceil(Number(fileSizeBytes) * config.freeSpaceFileSizeRatio)));
  const required = BigInt(fileSizeBytes) + margin;
  if (destinationFree < required) {
    throw new Error("Insufficient free space beside the MKV: need " + formatBytes(required) + ", have " + formatBytes(destinationFree) + ".");
  }
  if (workspaceFree < 16n * 1024n * 1024n) {
    throw new Error("The workflow workspace filesystem has less than 16 MiB free.");
  }
  return { destinationFreeBytes: String(destinationFree), workspaceFreeBytes: String(workspaceFree), requiredBytes: String(required) };
}

export function formatBytes(value) {
  const bytes = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isFinite(bytes)) return String(value) + " bytes";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return size.toFixed(unit ? 2 : 0) + " " + units[unit];
}
