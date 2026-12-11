import { cli, inputArgument, parseArgs } from "../lib/cli.mjs";
import { assertSufficientSpace, inspectInputFile } from "../lib/file-integrity.mjs";
import { detectMkvTools } from "../lib/mkv-tools.mjs";
import { createProjectContext } from "../lib/project.mjs";
import { assertSupportedMacFilesystem } from "../lib/platform.mjs";

await cli(async () => {
  const parsed = parseArgs();
  if (Number(process.versions.node.split(".")[0]) < 20) throw new Error("Node.js 20 or later is required.");
  if (process.platform !== "darwin") throw new Error("This workflow requires macOS.");
  const tools = await detectMkvTools();
  for (const required of ["mkvmerge", "mkvextract"]) {
    if (!tools.paths[required]) throw new Error("Required MKVToolNix executable not found: " + required);
  }
  console.log("Node.js " + process.version);
  console.log("MKVToolNix: " + JSON.stringify(tools.versions));
  console.log("Executable paths: " + JSON.stringify(tools.paths));

  const input = inputArgument(parsed);
  if (input) {
    const project = await createProjectContext(input);
    const filesystemType = await assertSupportedMacFilesystem(project.parentPath);
    const space = await assertSufficientSpace(project.absolutePath, project.sizeBytes, project.workspacePath, project.defaults);
    console.log("Readable regular MKV: " + project.absolutePath);
    console.log("Workspace writable: " + project.workspacePath);
    console.log("SHA-256: " + project.sourceSha256);
    console.log("Destination filesystem: " + filesystemType);
    console.log("Free-space preflight: " + JSON.stringify(space));
  } else {
    console.log("No MKV path supplied; file-specific checks were skipped.");
  }
});
