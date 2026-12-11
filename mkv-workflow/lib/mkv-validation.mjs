import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { parseSrt, assertValidSrt } from "./srt-parser.mjs";
import { isSinhalaTrack, trackCodec } from "./track-selector.mjs";

function props(track) {
  return track?.properties ?? {};
}

function comparableTrack(track) {
  const p = props(track);
  const keep = [
    "uid", "track_name", "language", "language_ietf", "default_track", "forced_track",
    "enabled_track", "hearing_impaired", "visual_impaired", "text_descriptions",
    "original", "commentary", "secondary_audio", "codec_id", "pixel_dimensions",
    "display_dimensions", "display_unit", "cropping", "audio_channels",
    "audio_channel_positions", "audio_sampling_frequency", "codec_private_length",
    "flag_hearing_impaired", "flag_visual_impaired", "flag_text_descriptions",
    "flag_original", "flag_commentary", "flag_secondary_audio"
  ];
  const result = { type: track.type ?? null, codec: track.codec ?? null };
  for (const key of keep) if (p[key] !== undefined) result[key] = p[key];
  return result;
}

function comparableAttachment(attachment) {
  const p = attachment.properties ?? {};
  return {
    id: attachment.id ?? null,
    fileName: attachment.file_name ?? null,
    contentType: attachment.content_type ?? p.content_type ?? null,
    size: attachment.size ?? p.size ?? null,
    description: attachment.description ?? p.description ?? null
  };
}

function timesAndText(bytes) {
  const parsed = parseSrt(bytes);
  assertValidSrt(parsed, "Extracted embedded Sinhala subtitle");
  return parsed.entries.map((entry) => ({ timestamp: entry.timestamp, text: entry.text }));
}

export async function compareRemux(original, remuxed, translatedSrtPath, embeddedSrtPath, config) {
  const failures = [];
  const originalTracks = original.tracks ?? [];
  const remuxTracks = remuxed.tracks ?? [];
  if (remuxTracks.length !== originalTracks.length + 1) {
    failures.push("Remux track count is not exactly one greater than the source.");
  }
  const count = Math.min(originalTracks.length, remuxTracks.length);
  for (let index = 0; index < count; index += 1) {
    if (!isDeepStrictEqual(comparableTrack(originalTracks[index]), comparableTrack(remuxTracks[index]))) {
      failures.push("Original track at position " + index + " changed or moved.");
    }
  }
  const addedTracks = remuxTracks.slice(originalTracks.length);
  if (addedTracks.length !== 1 || addedTracks[0]?.type !== "subtitles" || trackCodec(addedTracks[0]) !== "S_TEXT/UTF8") {
    failures.push("Exactly one new SubRip subtitle track was not appended.");
  } else {
    const added = addedTracks[0];
    const p = props(added);
    if (!isSinhalaTrack(added)) failures.push("New subtitle track is not identified as Sinhala.");
    if (p.default_track === true) failures.push("New Sinhala track is unexpectedly marked as default.");
    if (p.forced_track === true) failures.push("New Sinhala track is unexpectedly marked as forced.");
    if (p.hearing_impaired === true || p.flag_hearing_impaired === true) failures.push("New Sinhala track has an unintended hearing-impaired flag.");
    if ((p.track_name ?? added.name) !== "Sinhala (සිංහල)") failures.push("New Sinhala track name is incorrect.");
    if (!["si", "sin"].includes(String(p.language_ietf ?? "").toLowerCase())) failures.push("New Sinhala track IETF language tag is not si.");
    if (!["sin", "si"].includes(String(p.language ?? "").toLowerCase())) failures.push("New Sinhala track legacy language code is not Sinhala.");
  }

  if (!isDeepStrictEqual(original.chapters ?? [], remuxed.chapters ?? [])) failures.push("Chapter inventory changed during remux.");
  const sourceAttachments = (original.attachments ?? []).map(comparableAttachment);
  const finalAttachments = (remuxed.attachments ?? []).map(comparableAttachment);
  if (!isDeepStrictEqual(sourceAttachments, finalAttachments)) failures.push("Attachment inventory changed during remux.");
  if (!isDeepStrictEqual(original.global_tags ?? [], remuxed.global_tags ?? [])) failures.push("Global tags changed during remux.");

  const sourceDuration = Number(original.container?.properties?.duration);
  const finalDuration = Number(remuxed.container?.properties?.duration);
  if (Number.isFinite(sourceDuration) && Number.isFinite(finalDuration)) {
    const differenceSeconds = Math.abs(sourceDuration - finalDuration) / 1e9;
    if (differenceSeconds > config.allowedContainerDurationDifferenceSeconds) {
      failures.push("Container duration differs by " + differenceSeconds.toFixed(3) + " seconds.");
    }
  }

  let subtitleComparison = { passed: false, cueCount: 0 };
  try {
    const expected = timesAndText(await readFile(translatedSrtPath));
    const embedded = timesAndText(await readFile(embeddedSrtPath));
    if (expected.length !== embedded.length) {
      failures.push("Embedded Sinhala cue count differs from the validated SRT.");
    } else {
      for (let index = 0; index < expected.length; index += 1) {
        if (expected[index].timestamp !== embedded[index].timestamp) failures.push("Embedded subtitle timing differs at cue " + index + ".");
        if (expected[index].text !== embedded[index].text) failures.push("Embedded Sinhala text differs at cue " + index + ".");
      }
    }
    subtitleComparison = { passed: expected.length === embedded.length && failures.length === 0, cueCount: embedded.length };
  } catch (error) {
    failures.push("Embedded subtitle extraction could not be compared: " + error.message);
  }

  return {
    passed: failures.length === 0,
    failures,
    originalTrackCount: originalTracks.length,
    finalTrackCount: remuxTracks.length,
    newSinhalaTrack: addedTracks.length === 1 ? comparableTrack(addedTracks[0]) : null,
    chaptersPreserved: isDeepStrictEqual(original.chapters ?? [], remuxed.chapters ?? []),
    attachmentsPreserved: isDeepStrictEqual(sourceAttachments, finalAttachments),
    globalTagsPreserved: isDeepStrictEqual(original.global_tags ?? [], remuxed.global_tags ?? []),
    embeddedSubtitle: subtitleComparison
  };
}
