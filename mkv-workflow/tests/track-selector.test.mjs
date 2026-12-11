import test from "node:test";
import assert from "node:assert/strict";
import { containsSinhalaText, englishSubtitleCandidates, isSinhalaTrack, selectEnglishSubtitle } from "../lib/track-selector.mjs";

const english = (id, name, extra = {}) => ({
  id,
  type: "subtitles",
  codec: "S_TEXT/UTF8",
  properties: { language: "eng", track_name: name, ...extra }
});

test("prefers full-dialogue non-SDH English SRT and excludes forced/commentary tracks", () => {
  const tracks = [
    english(0, "English forced", { forced_track: true }),
    english(1, "English SDH", { hearing_impaired: true }),
    english(2, "English"),
    english(3, "Director commentary"),
    { id: 4, type: "subtitles", codec: "S_TEXT/ASS", properties: { language: "eng", track_name: "English" } }
  ];
  const selected = selectEnglishSubtitle(tracks);
  assert.equal(selected.selected.id, 2);
  assert.deepEqual(englishSubtitleCandidates(tracks).map((candidate) => candidate.track.id), [2, 1]);
});

test("reports ties rather than choosing an ambiguous English track", () => {
  const selected = selectEnglishSubtitle([english(1, ""), english(2, "")]);
  assert.equal(selected.selected, null);
  assert.deepEqual(selected.ambiguous.map((item) => item.id), [1, 2]);
});

test("uses MKVToolNix codec_id and exposes tracks with an unknown language for text inspection", () => {
  const track = {
    id: 5,
    type: "subtitles",
    codec: "SubRip/SRT",
    properties: { codec_id: "S_TEXT/UTF8", language: "und" }
  };
  const selected = selectEnglishSubtitle([track], { includeUnknown: true });
  assert.equal(selected.selected.id, 5);
});

test("detects Sinhala metadata, names, and Unicode text", () => {
  assert.equal(isSinhalaTrack(english(1, "Sinhala")), true);
  assert.equal(isSinhalaTrack({ type: "subtitles", properties: { language_ietf: "si-LK" } }), true);
  assert.equal(isSinhalaTrack({ type: "subtitles", properties: { language: "sin" } }), true);
  assert.equal(containsSinhalaText("ආයුබෝවන්"), true);
  assert.equal(containsSinhalaText("Hello"), false);
});
