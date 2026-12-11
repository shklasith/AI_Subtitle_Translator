import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { PROJECT_ROOT } from "./project.mjs";

async function filesUnder(directory, base) {
  const results = [];
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "workspace") continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) results.push(...await filesUnder(fullPath, base));
    else if (entry.isFile() && /\.(mjs|json)$/.test(entry.name) && entry.name !== "test-results.json") {
      results.push({ fullPath, relativePath: path.relative(base, fullPath) });
    }
  }
  return results;
}

export async function workflowCodeFingerprint() {
  const candidates = [
    ...await filesUnder(path.join(PROJECT_ROOT, "lib"), PROJECT_ROOT),
    ...await filesUnder(path.join(PROJECT_ROOT, "scripts"), PROJECT_ROOT),
    ...await filesUnder(path.join(PROJECT_ROOT, "tests"), PROJECT_ROOT),
    { fullPath: path.join(PROJECT_ROOT, "package.json"), relativePath: "package.json" },
    { fullPath: path.join(PROJECT_ROOT, "config", "defaults.json"), relativePath: "config/defaults.json" }
  ].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const hash = createHash("sha256");
  for (const file of candidates) {
    hash.update(file.relativePath + "\0");
    hash.update(await readFile(file.fullPath));
  }
  return hash.digest("hex");
}
