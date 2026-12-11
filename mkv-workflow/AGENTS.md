# Sinhala MKV workflow rules

- This subproject is a local macOS Node.js ES-module workflow. Use .mjs files and native Node.js modules; never use Python.
- Use installed MKVToolNix commands through spawn() or execFile() argument arrays with shell execution disabled. Never interpolate a movie path into a shell command.
- Translation is performed by Codex in reviewable batches. Do not add external translation APIs, credentials, or a misleading npm translation command.
- Never modify the source MKV until a complete translated subtitle has passed structural validation, remux verification, and embedded subtitle extraction comparison.
- Do not overwrite an MKV with an existing Sinhala track. Never re-encode, burn subtitles, remove original tracks, or write a separate final MKV beside the source.
- Keep per-movie work under this subproject's workspace directory. Bind every manifest and progress file to the source absolute path, file identity, and streaming SHA-256.
- Reject source symlinks and multiply linked files. Use a same-filesystem temporary remux and atomic rename only after all pre-commit checks pass.
- Preserve original media tracks, chapters, attachments, tags, track order, names, language metadata, and playback flags. Stop on unresolved MKVToolNix warnings or a failed comparison.
- Never recursively remove an unverified path. Cleanup may remove only known workflow-owned temporary files and directories.
- Keep unrelated browser-app files, dirty files, and user data unchanged.
- Before committing, inspect the diff and run the native Node.js test suite. Do not commit generated movie or subtitle data.
