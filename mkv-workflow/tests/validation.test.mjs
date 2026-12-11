import test from "node:test";
import assert from "node:assert/strict";
import { validateTranslation } from "../lib/validation.mjs";
import { parseIdentificationJson } from "../lib/mkv-tools.mjs";

const config = {
  maximumCharactersPerLineWarning: 48,
  maximumCharactersPerSecondWarning: 25
};

test("validates Sinhala while preserving duplicate IDs, timing, and formatting", () => {
  const source = Buffer.from("7\n00:00:01,000 --> 00:00:03,000\n<i>Come here!</i>\n\n7\n00:00:04,000 --> 00:00:06,000\nWait.", "utf8");
  const translated = Buffer.from("7\n00:00:01,000 --> 00:00:03,000\n<i>මෙහාට එන්න!</i>\n\n7\n00:00:04,000 --> 00:00:06,000\nපොඩ්ඩක් ඉන්න.", "utf8");
  const report = validateTranslation(source, translated, config);
  assert.equal(report.passed, true);
  assert.equal(report.counts.sourceEntries, 2);
  assert.equal(report.counts.idMismatches, 0);
  assert.equal(report.counts.timestampMismatches, 0);
});

test("fails on timestamps, formatting, placeholders, and Markdown wrappers", () => {
  const source = Buffer.from("1\n00:00:01,000 --> 00:00:03,000\n<i>Hello</i>", "utf8");
  const translated = Buffer.from("1\n00:00:01,000 --> 00:00:04,000\n" + String.fromCharCode(96).repeat(3) + "json\nTODO\n" + String.fromCharCode(96).repeat(3), "utf8");
  const report = validateTranslation(source, translated, config);
  assert.equal(report.passed, false);
  assert.ok(report.counts.timestampMismatches > 0);
  assert.ok(report.counts.formattingMismatches > 0);
  assert.ok(report.counts.placeholders > 0);
  assert.ok(report.counts.markdownWrappers > 0);
});

test("preserves large Matroska UIDs without JavaScript number precision loss", () => {
  const parsed = parseIdentificationJson('{"tracks":[{"properties":{"uid":9007199254740993,"track_uid":18446744073709551615}}]}');
  assert.equal(parsed.tracks[0].properties.uid, "9007199254740993");
  assert.equal(parsed.tracks[0].properties.track_uid, "18446744073709551615");
});
