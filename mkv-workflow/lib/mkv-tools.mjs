import { spawn } from "node:child_process";
import { access, stat } from "node:fs/promises";
import path from "node:path";

const EXTRA_TOOL_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/opt/local/bin",
  "/Applications/MKVToolNix.app/Contents/MacOS"
];

export async function findExecutable(name, pathValue = process.env.PATH ?? "") {
  const directories = [...pathValue.split(path.delimiter), ...EXTRA_TOOL_DIRS].filter(Boolean);
  for (const directory of directories) {
    const candidate = path.join(directory, name);
    try {
      await access(candidate, 1);
      const info = await stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
      // Continue searching the PATH and known macOS installation locations.
    }
  }
  return null;
}

export async function runCommand(command, args, { cwd, timeoutMs = 0, maxOutputBytes = 128 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let timer;
    if (timeoutMs > 0) {
      timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
      timer.unref?.();
    }
    const append = (current, chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        child.kill("SIGTERM");
        return current;
      }
      return current + chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.once("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      if (outputBytes > maxOutputBytes) {
        reject(new Error("Command output exceeded the configured limit: " + command));
        return;
      }
      resolve({ command, args, code: code ?? -1, signal, stdout, stderr });
    });
  });
}

export async function detectMkvTools() {
  const paths = {
    mkvmerge: await findExecutable("mkvmerge"),
    mkvextract: await findExecutable("mkvextract"),
    mkvinfo: await findExecutable("mkvinfo"),
    mkvpropedit: await findExecutable("mkvpropedit")
  };
  const versions = {};
  for (const name of ["mkvmerge", "mkvextract", "mkvinfo", "mkvpropedit"]) {
    if (!paths[name]) continue;
    const result = await runCommand(paths[name], ["--version"], { timeoutMs: 15000 });
    if (result.code !== 0) throw new Error(name + " --version failed: " + result.stderr.trim());
    versions[name] = result.stdout.trim().split(/\r?\n/)[0];
  }
  return { paths, versions };
}

export async function identifyMkv(filePath, mkvmergePath) {
  const result = await runCommand(mkvmergePath, ["-J", filePath], { timeoutMs: 120000 });
  if (result.code !== 0) {
    throw new Error("mkvmerge identification failed (exit " + result.code + "): " + result.stderr.trim());
  }
  let identification;
  try {
    identification = parseIdentificationJson(result.stdout);
  } catch (error) {
    throw new Error("mkvmerge returned invalid identification JSON: " + error.message);
  }
  if (!Array.isArray(identification.tracks)) throw new Error("mkvmerge identification has no track inventory.");
  return { identification, stderr: result.stderr.trim() };
}

export function parseIdentificationJson(rawJson) {
  const losslessUids = rawJson.replace(/("(?:uid|track_uid)"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"');
  return JSON.parse(losslessUids);
}

export async function extractTrack(filePath, trackId, outputPath, mkvextractPath) {
  const result = await runCommand(mkvextractPath, [filePath, "tracks", String(trackId) + ":" + outputPath], { timeoutMs: 0 });
  if (result.code !== 0) {
    throw new Error("mkvextract failed for track " + trackId + " (exit " + result.code + "): " + result.stderr.trim());
  }
  return result;
}
