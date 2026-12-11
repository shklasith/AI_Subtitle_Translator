import test from "node:test";
import assert from "node:assert/strict";
import { PROJECT_ROOT } from "../lib/project.mjs";
import { assertSupportedMacFilesystem } from "../lib/platform.mjs";

test("identifies the mounted filesystem containing the workflow", async (t) => {
  if (process.platform !== "darwin") {
    t.skip("This workflow is configured for macOS.");
    return;
  }
  const type = await assertSupportedMacFilesystem(PROJECT_ROOT);
  assert.ok(type.length > 1);
  assert.notEqual(type, "/");
});
