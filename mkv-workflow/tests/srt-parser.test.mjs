import test from "node:test";
import assert from "node:assert/strict";
import { assertValidSrt, decodeSrt, parseSrt, serializeSrt } from "../lib/srt-parser.mjs";

test("parses BOM, CRLF, multiline content, and duplicate non-sequential IDs", () => {
  const input = "\uFEFF10\r\n00:00:01,000 --> 00:00:02,400\r\n<i>Hello</i>\r\nsecond line\r\n\r\n10\r\n00:00:03,100 --> 00:00:04,000\r\nසිංහල";
  const parsed = parseSrt(input);
  assert.deepEqual(parsed.issues, []);
  assert.equal(parsed.hasBom, true);
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0].id, "10");
  assert.equal(parsed.entries[0].timestamp, "00:00:01,000 --> 00:00:02,400");
  assert.equal(parsed.entries[0].text, "<i>Hello</i>\nsecond line");
  assert.equal(parsed.entries[1].id, "10");
  assert.equal(parsed.entries[1].position, 1);
  const roundTrip = parseSrt(serializeSrt(parsed.entries));
  assert.deepEqual(roundTrip.entries, parsed.entries);
});

test("reports malformed entries rather than silently dropping them", () => {
  const parsed = parseSrt("A\nnot a timestamp\n");
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.issues.length, 3);
  assert.throws(() => assertValidSrt(parsed), /malformed entries/);
});

test("rejects invalid UTF-8 bytes", () => {
  assert.throws(() => decodeSrt(Buffer.from([0xc3, 0x28])), /not valid UTF-8/);
});
