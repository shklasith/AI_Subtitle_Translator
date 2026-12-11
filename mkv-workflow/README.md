# Sinhala MKV Translator

This local workflow extracts the best embedded English SubRip subtitle track, prepares context-aware batches for Codex to translate into natural Sri Lankan Sinhala, validates the result, and safely adds it as a selectable soft subtitle track in the original MKV.

It does not call a translation API or require an API key. Node.js handles media inspection, extraction, batching, integrity checks, validation, remuxing, and recovery. Codex performs and reviews the actual Sinhala translation.

## Requirements

- macOS and Node.js 20 or later
- MKVToolNix command-line tools: mkvmerge and mkvextract
- Free disk space for a complete temporary remux plus a 1 GiB or 5% file-size safety margin, whichever is greater

Run commands from this directory. Quote file paths containing spaces or Unicode.

## Process one MKV

1. Inspect the environment and supplied file:

   ~~~sh
   npm run preflight -- "/Volumes/Movies/Movie Name.mkv"
   npm run inspect -- "/Volumes/Movies/Movie Name.mkv"
   ~~~

2. Inspection selects an unambiguous full-dialogue English SRT track, checks for existing Sinhala subtitles, fingerprints the source, and writes an isolated workspace under workspace/. It extracts the selected source SRT. If there is no usable English track, an existing Sinhala track, an ambiguous choice, an unsafe file, or insufficient space, it stops without changing the MKV.

3. Create translation batches:

   ~~~sh
   npm run batches:create -- "/Volumes/Movies/Movie Name.mkv"
   ~~~

   Each batch file contains active entries and read-only context before and after the batch. Translate only the active entries. Save a JSON result beside it as batch-XXXX.translated.json, keeping each original position and id and adding the Sinhala text. The result fields are:

   ~~~json
   {
     "batchId": "batch-0001",
     "sourceSha256": "copied from the batch definition",
     "sourceSrtSha256": "copied from the batch definition",
     "translations": [
       { "position": 0, "id": "1", "text": "සිංහල පරිවර්තනය" }
     ]
   }
   ~~~

   Submit each completed batch result so progress is saved immediately:

   ~~~sh
   npm run batches:record -- "/Volumes/Movies/Movie Name.mkv" --batch batch-0001 --result-json /path/to/batch-0001.translated.json
   ~~~

   Update context.md and glossary.json as facts are established. Do not invent uncertain speakers or relationships.

4. Merge completed translations and validate:

   ~~~sh
   npm run batches:merge -- "/Volumes/Movies/Movie Name.mkv"
   npm run validate:srt -- "/Volumes/Movies/Movie Name.mkv"
   ~~~

   Structural validation must pass before remuxing. Its readability and English-content findings are warnings for linguistic review, not proof of translation quality. Complete the accuracy and natural-Sinhala review passes before continuing.

5. Record the completed human/Codex review gates only after those reviews actually pass:

   ~~~sh
   npm run review -- "/Volumes/Movies/Movie Name.mkv" --accuracy passed --naturalness passed
   ~~~

   Use failed for either review if it found unresolved issues. Remuxing is blocked unless both review gates and structural validation pass.

6. Remux, inspect the temporary MKV, extract its new subtitle for comparison, then atomically replace the original only when every check passes:

   ~~~sh
   npm run remux -- "/Volumes/Movies/Movie Name.mkv"
   npm run validate:mkv -- "/Volumes/Movies/Movie Name.mkv"
   npm run finalize -- "/Volumes/Movies/Movie Name.mkv"
   npm run cleanup -- "/Volumes/Movies/Movie Name.mkv"
   ~~~

The new track is named Sinhala (සිංහල), uses language sin and IETF tag si, and is neither default nor forced. The source path and filename remain the final path. Video and audio are copied without re-encoding. The finalization command refuses to replace the source if its fingerprint changed or any validation is incomplete.

## Resume and recovery

Each movie has its own workspace, manifest, track inventory, source fingerprint, progress file, batches, logs, context, glossary, and quality report. Re-running inspection for the same file reuses its workspace only if the source identity and hash still match. Completed batch results are checked against the source before merging.

On a failure, leave the workspace intact and inspect progress.json and logs/. Correct the issue and resume the corresponding command. Do not delete lock files or temporary remux directories unless their recorded owner and project ID have been verified. After successful final verification, cleanup removes task-owned extracted SRTs and batch payloads but retains the manifest, context, glossary, progress, logs, and quality report.

## Tests

Run the synthetic, non-destructive test suite with:

~~~sh
npm test
~~~

The tests do not process or modify real movie files.
The inspect command runs and records the same suite before inspecting a supplied movie. Remuxing also checks that the recorded suite still matches the current source code.
