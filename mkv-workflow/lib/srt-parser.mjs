const TIMING = /^\s*\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[,.]\d{3}(?:\s+.*)?\s*$/;

export function decodeSrt(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), hasBom };
  } catch {
    throw new Error("Subtitle file is not valid UTF-8.");
  }
}

export function parseSrt(input) {
  const decoded = typeof input === "string" ? { text: input, hasBom: input.charCodeAt(0) === 0xfeff } : decodeSrt(input);
  const normalized = decoded.text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n[ \t]*\n+/);
  const entries = [];
  const issues = [];

  blocks.forEach((block, blockIndex) => {
    if (!block.trim()) return;
    const lines = block.split("\n");
    while (lines.length && lines.at(-1) === "") lines.pop();
    const id = lines[0] ?? "";
    const timestamp = lines[1] ?? "";
    const text = lines.slice(2).join("\n");
    const position = entries.length;
    if (!/^\s*\d+\s*$/.test(id)) issues.push({ block: blockIndex + 1, message: "Subtitle ID is not numeric." });
    if (!TIMING.test(timestamp)) issues.push({ block: blockIndex + 1, message: "Malformed or missing timestamp line." });
    if (!text.trim()) issues.push({ block: blockIndex + 1, message: "Subtitle text is empty." });
    entries.push({ position, id, timestamp, text });
  });

  if (!entries.length) issues.push({ block: 0, message: "No subtitle entries were found." });
  return { entries, issues, hasBom: decoded.hasBom };
}

export function serializeSrt(entries, { trailingNewline = true } = {}) {
  const output = entries.map((entry) => [entry.id, entry.timestamp, entry.text].join("\n")).join("\n\n");
  return trailingNewline && output ? output + "\n" : output;
}

export function assertValidSrt(parsed, label = "SRT") {
  if (parsed.issues.length) {
    const detail = parsed.issues.map((issue) => "block " + issue.block + ": " + issue.message).join("; ");
    throw new Error(label + " contains malformed entries: " + detail);
  }
  return parsed.entries;
}
