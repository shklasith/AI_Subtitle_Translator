const SINHALA_SCRIPT = /[\u0D80-\u0DFF]/u;
const SINHALA_NAME = /sinhala|sinhalese|සිංහල/iu;
const COMMENTARY = /\b(commentary|director|cast|crew|interview|behind the scenes)\b/i;
const NON_DIALOGUE = /\b(forced|signs? and songs?|songs? and signs?|signs only|songs? only)\b/i;
const SDH = /\b(sdh|hi|hearing[\s-]*impaired|closed captions?)\b/i;

function properties(track) {
  return track?.properties ?? {};
}

function trackName(track) {
  return String(properties(track).track_name ?? track?.name ?? "");
}

export function trackCodec(track) {
  return String(properties(track).codec_id ?? track?.codec ?? "").toUpperCase();
}

export function isSinhalaTrack(track) {
  if (track?.type !== "subtitles") return false;
  const p = properties(track);
  const language = String(p.language_ietf ?? p.language ?? "").toLowerCase();
  return /^(sin|si)(?:[-_]|$)/.test(language) || SINHALA_NAME.test(trackName(track));
}

export function isEnglishLanguage(track) {
  const p = properties(track);
  const values = [p.language_ietf, p.language, track?.language].filter(Boolean).map((v) => String(v).toLowerCase());
  const namedEnglish = /^english(?:$|[\s(-])/i.test(trackName(track));
  return namedEnglish || values.some((language) => /^(eng|en)(?:[-_]|$)/.test(language) || language === "english");
}

export function englishSubtitleCandidates(tracks = [], { includeUnknown = false } = {}) {
  return tracks
    .filter((track) => track.type === "subtitles" && trackCodec(track) === "S_TEXT/UTF8")
    .filter((track) => {
      if (isEnglishLanguage(track)) return true;
      const p = properties(track);
      const legacyUnknown = !p.language || /^und(?:[-_]|$)/i.test(String(p.language));
      const ietfUnknown = !p.language_ietf || /^und(?:[-_]|$)/i.test(String(p.language_ietf));
      return includeUnknown && legacyUnknown && ietfUnknown;
    })
    .map((track) => {
      const p = properties(track);
      const name = trackName(track);
      const englishKnown = isEnglishLanguage(track);
      const forced = p.forced_track === true;
      const commentary = COMMENTARY.test(name);
      const nonDialogue = NON_DIALOGUE.test(name);
      const sdh = SDH.test(name) || p.hearing_impaired === true || p.flag_hearing_impaired === true;
      const reasons = [];
      let score = 0;
      if (englishKnown) score += 100;
      else score += 10;
      if (!sdh) score += 30;
      if (!forced) score += 20;
      if (!commentary) score += 10;
      if (!nonDialogue) score += 10;
      if (/full|dialogue|complete/i.test(name)) score += 5;
      if (forced) reasons.push("forced");
      if (commentary) reasons.push("commentary");
      if (nonDialogue) reasons.push("signs/songs or non-dialogue");
      return { track, score, sdh, forced, commentary, nonDialogue, englishKnown, excluded: forced || commentary || nonDialogue, reasons };
    })
    .filter((candidate) => !candidate.excluded)
    .sort((a, b) => b.score - a.score || Number(a.sdh) - Number(b.sdh) || a.track.id - b.track.id);
}

export function selectEnglishSubtitle(tracks = [], options = {}) {
  const candidates = englishSubtitleCandidates(tracks, options);
  if (!candidates.length) {
    const available = tracks.filter((track) => track.type === "subtitles").map(describeTrack);
    return { selected: null, candidates: [], available };
  }
  const top = candidates[0];
  const tied = candidates.filter((candidate) => candidate.score === top.score);
  if (tied.length > 1) {
    return { selected: null, candidates, ambiguous: tied.map((candidate) => describeTrack(candidate.track)), available: tracks.filter((track) => track.type === "subtitles").map(describeTrack) };
  }
  return { selected: top.track, candidates, available: tracks.filter((track) => track.type === "subtitles").map(describeTrack) };
}

export function describeTrack(track) {
  const p = properties(track);
  return {
    id: track.id,
    uid: p.uid === undefined ? null : String(p.uid),
    codec: trackCodec(track),
    codecName: track.codec ?? null,
    name: trackName(track),
    language: p.language ?? null,
    languageIetf: p.language_ietf ?? null,
    default: p.default_track ?? false,
    forced: p.forced_track ?? false,
    hearingImpaired: p.flag_hearing_impaired ?? p.hearing_impaired ?? false
  };
}

export function containsSinhalaText(text) {
  return SINHALA_SCRIPT.test(text);
}

export function isPredominantlySinhalaText(text) {
  const letters = [...text.matchAll(/\p{L}/gu)].map((match) => match[0]);
  if (!letters.length) return false;
  const sinhalaCount = letters.filter((letter) => SINHALA_SCRIPT.test(letter)).length;
  return sinhalaCount >= 5 && sinhalaCount / letters.length >= 0.4;
}

export function englishTextEvidence(text, entries) {
  const letters = [...text.matchAll(/\p{L}/gu)].map((match) => match[0]);
  const latinCount = letters.filter((letter) => /\p{Script=Latin}/u.test(letter)).length;
  return {
    entryCount: entries,
    latinLetterRatio: letters.length ? latinCount / letters.length : 0,
    totalLetterCount: letters.length
  };
}
