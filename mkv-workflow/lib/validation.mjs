import { decodeSrt, parseSrt } from "./srt-parser.mjs";

const TAGS = /<\/?[A-Za-z][^>]*>|\{\\[^}]*\}/g;
const LATIN_WORD = /\b[A-Za-z]{3,}\b/g;
const PLACEHOLDER = /\b(TODO|TBD|PLACEHOLDER|TRANSLATE ME|INSERT TRANSLATION)\b|\[(?:translation|sinhala|todo)[^\]]*\]/i;
const MARKDOWN_WRAPPER = /(^|\n)\s*\x60{3}|(^|\n)\s*~~~|^\s*\x60{3}json\b/m;
const SINHALA = /[\u0D80-\u0DFF]/u;

function graphemeCount(text) {
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("si", { granularity: "grapheme" });
    return [...segmenter.segment(text)].length;
  }
  return [...text].length;
}

function stripFormatting(text) {
  return text.replace(TAGS, "").replace(/<[^>]*>/g, "");
}

function timestampSeconds(timestamp) {
  const match = timestamp.match(/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/g);
  if (!match || match.length < 2) return null;
  const toSeconds = (value) => {
    const parts = value.match(/(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/);
    return Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) + Number(parts[4]) / 1000;
  };
  return Math.max(0, toSeconds(match[1]) - toSeconds(match[0]));
}

export function validateTranslation(sourceBytes, translatedBytes, config) {
  const sourceDecoded = decodeSrt(sourceBytes);
  const translatedDecoded = decodeSrt(translatedBytes);
  const source = parseSrt(sourceDecoded.text);
  const translated = parseSrt(translatedDecoded.text);
  const failures = [];
  const warnings = {
    untranslatedEnglish: [],
    longLines: [],
    fastReadingSpeed: [],
    moreThanTwoLines: [],
    repeatedTranslations: [],
    sourceIssues: source.issues,
    uncertainAmbiguities: []
  };

  if (source.issues.length) failures.push("Source SRT has malformed entries.");
  if (translated.issues.length) failures.push("Translated SRT has malformed entries.");
  if (source.entries.length !== translated.entries.length) failures.push("Source and translated entry counts differ.");
  const count = Math.min(source.entries.length, translated.entries.length);
  const seenText = new Map();
  let idMismatches = 0;
  let timestampMismatches = 0;
  let emptyTranslations = 0;
  let replacementCharacters = 0;
  let placeholders = 0;
  let wrappers = 0;
  let formattingMismatches = 0;

  for (let index = 0; index < count; index += 1) {
    const original = source.entries[index];
    const translatedEntry = translated.entries[index];
    if (original.id !== translatedEntry.id) idMismatches += 1;
    if (original.timestamp !== translatedEntry.timestamp) timestampMismatches += 1;
    if (!translatedEntry.text.trim()) emptyTranslations += 1;
    if (translatedEntry.text.includes("\uFFFD")) replacementCharacters += 1;
    if (PLACEHOLDER.test(translatedEntry.text)) placeholders += 1;
    if (MARKDOWN_WRAPPER.test(translatedEntry.text)) wrappers += 1;
    const sourceTags = original.text.match(TAGS) ?? [];
    const translatedTags = translatedEntry.text.match(TAGS) ?? [];
    if (JSON.stringify(sourceTags) !== JSON.stringify(translatedTags)) formattingMismatches += 1;

    const normalizedText = stripFormatting(translatedEntry.text).trim();
    if (normalizedText) {
      if (seenText.has(normalizedText)) warnings.repeatedTranslations.push({ position: index, firstPosition: seenText.get(normalizedText) });
      else seenText.set(normalizedText, index);
    }
    const lines = translatedEntry.text.split("\n");
    if (lines.length > 2) warnings.moreThanTwoLines.push(index);
    for (const line of lines) {
      const countChars = graphemeCount(stripFormatting(line).trim());
      if (countChars > config.maximumCharactersPerLineWarning) warnings.longLines.push({ position: index, graphemes: countChars });
    }
    const duration = timestampSeconds(translatedEntry.timestamp);
    if (duration && graphemeCount(stripFormatting(translatedEntry.text)) / duration > config.maximumCharactersPerSecondWarning) {
      warnings.fastReadingSpeed.push({ position: index, durationSeconds: duration });
    }
    const englishWords = normalizedText.match(LATIN_WORD) ?? [];
    if (englishWords.length && !SINHALA.test(normalizedText)) {
      warnings.untranslatedEnglish.push({ position: index, words: englishWords.slice(0, 8) });
    }
  }
  if (idMismatches) failures.push(idMismatches + " subtitle ID mismatch(es).");
  if (timestampMismatches) failures.push(timestampMismatches + " timestamp mismatch(es).");
  if (emptyTranslations) failures.push(emptyTranslations + " translated cue(s) are empty.");
  if (replacementCharacters) failures.push(replacementCharacters + " cue(s) contain Unicode replacement characters.");
  if (placeholders) failures.push(placeholders + " cue(s) contain placeholder text.");
  if (wrappers) failures.push(wrappers + " cue(s) contain Markdown or wrapper text.");
  if (formattingMismatches) failures.push(formattingMismatches + " cue(s) changed or lost formatting tags.");
  if (translated.entries.some((entry, index) => index > 0 && entry.position !== translated.entries[index - 1].position + 1)) {
    failures.push("Translated entries are not contiguous and ordered.");
  }
  if (source.entries.some((entry, index) => entry.position !== index)) failures.push("Source entry positions are inconsistent.");

  return {
    passed: failures.length === 0,
    failures,
    warnings,
    counts: {
      sourceEntries: source.entries.length,
      translatedEntries: translated.entries.length,
      missingEntries: Math.max(0, source.entries.length - translated.entries.length),
      idMismatches,
      timestampMismatches,
      emptyTranslations,
      replacementCharacters,
      placeholders,
      markdownWrappers: wrappers,
      formattingMismatches,
      unexpectedDuplicateTranslations: warnings.repeatedTranslations.length
    },
    unicode: { sourceUtf8Valid: true, translatedUtf8Valid: true, sourceHasBom: sourceDecoded.hasBom, translatedHasBom: translatedDecoded.hasBom }
  };
}

export function assertValidTranslation(sourceBytes, translatedBytes, config) {
  const report = validateTranslation(sourceBytes, translatedBytes, config);
  if (!report.passed) throw new Error(report.failures.join(" "));
  return report;
}
