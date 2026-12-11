import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PROJECT_ROOT } from "./project.mjs";
import { writeJsonAtomic } from "./progress-manager.mjs";
import { workflowCodeFingerprint } from "./code-fingerprint.mjs";

export async function runWorkflowTests() {
  const startedAt = new Date().toISOString();
  const startTime = Date.now();
  const child = spawn(process.execPath, ["--test"], { cwd: PROJECT_ROOT, shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? -1));
  });
  const tests = Number(stdout.match(/tests\s+(\d+)/)?.[1]);
  const passed = Number(stdout.match(/pass\s+(\d+)/)?.[1]);
  const failed = Number(stdout.match(/fail\s+(\d+)/)?.[1]);
  const skipped = Number(stdout.match(/skipped\s+(\d+)/)?.[1] ?? 0);
  const summaryParsed = [tests, passed, failed].every(Number.isFinite);
  const codeFingerprint = await workflowCodeFingerprint();
  const record = {
    command: "node --test",
    startedAt,
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - startTime,
    exitCode,
    summaryParsed,
    summary: { tests: summaryParsed ? tests : null, passed: summaryParsed ? passed : null, failed: summaryParsed ? failed : null, skipped },
    codeFingerprint,
    status: exitCode === 0 && summaryParsed && failed === 0 ? "passed" : "failed",
    output: (stdout + (stderr ? "\n" + stderr : "")).trim()
  };
  await writeJsonAtomic(path.join(PROJECT_ROOT, "test-results.json"), record);
  return record;
}

export async function readFreshTestResults() {
  let result;
  try { result = JSON.parse(await readFile(path.join(PROJECT_ROOT, "test-results.json"), "utf8")); } catch { return null; }
  const fingerprint = await workflowCodeFingerprint();
  if (result.status !== "passed" || result.codeFingerprint !== fingerprint) return null;
  return result;
}
