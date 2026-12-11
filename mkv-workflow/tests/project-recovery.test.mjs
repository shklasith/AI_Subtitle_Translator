import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createProjectContext, readManifest } from "../lib/project.mjs";
import { initialProgress, writeJsonAtomic } from "../lib/progress-manager.mjs";

test("reuses a workspace after a recorded atomic replacement and isolates changed source content", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "sinhala-project-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const moviePath = path.join(directory, "movie with spaces.mkv");
  await writeFile(moviePath, "original synthetic bytes");
  const original = await createProjectContext(moviePath);
  t.after(async () => {
    const manifest = await readManifest(original.workspacePath).catch(() => null);
    if (manifest?.source?.absolutePath === moviePath) await rm(original.workspacePath, { recursive: true, force: true });
  });

  const remuxBytes = "synthetic remux bytes";
  const remuxSha256 = createHash("sha256").update(remuxBytes).digest("hex");
  const progress = initialProgress({
    projectId: original.projectId,
    sourceSha256: original.sourceSha256
  });
  progress.remux.sha256 = remuxSha256;
  progress.replacement.status = "pending";
  await writeJsonAtomic(path.join(original.workspacePath, "progress.json"), progress);
  const replacement = path.join(directory, "replacement.tmp");
  await writeFile(replacement, remuxBytes);
  await rename(replacement, moviePath);

  const recovered = await createProjectContext(moviePath);
  assert.equal(recovered.workspacePath, original.workspacePath);
  assert.equal(recovered.projectId, original.projectId);
  assert.equal(recovered.sourceSha256, remuxSha256);

  await writeFile(moviePath, "different synthetic movie");
  const newSource = await createProjectContext(moviePath);
  assert.notEqual(newSource.workspacePath, original.workspacePath);
  t.after(async () => {
    const manifest = await readManifest(newSource.workspacePath).catch(() => null);
    if (manifest?.source?.absolutePath === moviePath) await rm(newSource.workspacePath, { recursive: true, force: true });
  });
});
