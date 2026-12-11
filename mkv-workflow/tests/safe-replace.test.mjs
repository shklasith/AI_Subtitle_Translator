import test from "node:test";
import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { sha256File, inspectInputFile, assertSufficientSpace } from "../lib/file-integrity.mjs";
import { safeAtomicReplace } from "../lib/safe-replace.mjs";
import { runCommand } from "../lib/mkv-tools.mjs";

async function temporaryDirectory() {
  return mkdtemp(path.join(tmpdir(), "sinhala-workflow-test-"));
}

test("safe atomic replacement preserves path and replaces only after source checks", async (t) => {
  const directory = await temporaryDirectory();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, "movie source.mkv");
  const temporary = path.join(directory, "remux.mkv");
  await writeFile(source, "original");
  await writeFile(temporary, "verified remux");
  const sourceInfo = await stat(source, { bigint: true });
  const expectedIdentity = {
    dev: String(sourceInfo.dev),
    ino: String(sourceInfo.ino),
    mode: Number(sourceInfo.mode & 0o7777n),
    uid: String(sourceInfo.uid),
    gid: String(sourceInfo.gid),
    size: String(sourceInfo.size),
    mtimeNs: String(sourceInfo.mtimeNs ?? BigInt(Math.round(Number(sourceInfo.mtimeMs) * 1e6)))
  };
  const result = await safeAtomicReplace({
    sourcePath: source,
    temporaryPath: temporary,
    expectedSha256: createHash("sha256").update("original").digest("hex"),
    expectedIdentity
  });
  assert.equal(await readFile(source, "utf8"), "verified remux");
  assert.equal(result.finalSizeBytes, String(Buffer.byteLength("verified remux")));
});

test("failed pre-commit fingerprint check leaves the original untouched", async (t) => {
  const directory = await temporaryDirectory();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, "movie.mkv");
  const temporary = path.join(directory, "remux.mkv");
  await writeFile(source, "original");
  await writeFile(temporary, "verified remux");
  const sourceInfo = await stat(source, { bigint: true });
  await assert.rejects(() => safeAtomicReplace({
    sourcePath: source,
    temporaryPath: temporary,
    expectedSha256: "0".repeat(64),
    expectedIdentity: {
      dev: String(sourceInfo.dev),
      ino: String(sourceInfo.ino),
      mode: Number(sourceInfo.mode & 0o7777n),
      uid: String(sourceInfo.uid),
      gid: String(sourceInfo.gid),
      size: String(sourceInfo.size),
      mtimeNs: String(sourceInfo.mtimeNs ?? BigInt(Math.round(Number(sourceInfo.mtimeMs) * 1e6)))
    }
  }), /SHA-256 changed/);
  assert.equal(await readFile(source, "utf8"), "original");
});

test("handles Unicode and spaces in input paths and hashes files by stream", async (t) => {
  const directory = await temporaryDirectory();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const movieDir = path.join(directory, "සිංහල Movies");
  await mkdir(movieDir);
  const filePath = path.join(movieDir, "My Film (2026).mkv");
  const data = Buffer.alloc(4 * 1024 * 1024, 0x61);
  await writeFile(filePath, data);
  const inspected = await inspectInputFile(filePath);
  assert.equal(inspected.absolutePath, filePath);
  const expected = createHash("sha256").update(data).digest("hex");
  assert.equal(await sha256File(filePath), expected);
});

test("rejects symbolic-link and hard-link source files", async (t) => {
  const directory = await temporaryDirectory();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, "movie.mkv");
  const symbolic = path.join(directory, "movie-symlink.mkv");
  const hardlink = path.join(directory, "movie-hardlink.mkv");
  await writeFile(source, "synthetic");
  await symlink(source, symbolic);
  await assert.rejects(() => inspectInputFile(symbolic), /symbolic link/);
  await link(source, hardlink);
  await assert.rejects(() => inspectInputFile(source), /hard links/);
});

test("rejects a request whose required remux space cannot be available", async (t) => {
  const directory = await temporaryDirectory();
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(() => assertSufficientSpace(
    path.join(directory, "movie.mkv"),
    2n ** 63n,
    directory,
    { minimumFreeSpaceBytes: 1024, freeSpaceFileSizeRatio: 0.05 }
  ), /Insufficient free space/);
});

test("passes user paths as one literal process argument without a shell", async () => {
  const literal = "/tmp/film name; touch unsafe.mkv";
  const result = await runCommand(process.execPath, ["-e", "process.stdout.write(process.argv[1])", literal]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, literal);
});
