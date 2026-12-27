const HEADER_KEYWORDS = new Set([
  "name",
  "full name",
  "fullname",
  "student",
  "student name",
  "students",
  "nom",
  "prenom",
  "prénom",
  "nom complet",
  "first name",
  "last name",
  "firstname",
  "lastname",
  "id",
  "no",
  "num",
  "number",
  "#",
  "index",
]);

/**
 * Strips leading numbering, bullets, and collapses extra whitespace.
 * Examples:
 *  "1. Amina El Idrissi"  -> "Amina El Idrissi"
 *  "02 - Youssef  Benali" -> "Youssef Benali"
 *  "3) Salma Tazi"        -> "Salma Tazi"
 *  "• Omar Khayyam"       -> "Omar Khayyam"
 */
export function cleanStudentName(raw: string): string {
  let s = raw.replace(/\uFEFF/g, "").trim();
  if (!s) return "";

  // Iteratively strip leading bullets or numbering prefixes
  let prev = "";
  while (s !== prev) {
    prev = s;
    // Strip bullets like "• ", "- ", "* ", "– ", "— "
    s = s.replace(/^[•·▪▸►◦‣\-–—*]+\s*/u, "");
    // Strip parenthesized numbers like "(1) " or "[02] "
    s = s.replace(/^[\(\[]\s*\d+\s*[\)\]]\s*[-–—.:)]*\s*/, "");
    // Strip numeric prefixes like "1. ", "02 - ", "3) ", "4: ", "5 "
    s = s.replace(/^\d+\s*(?:[.)\-–—:]+|\s+)\s*/, "");
  }

  // Collapse internal whitespace and trim
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function detectDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 5).join("\n");
  const commas = (sample.match(/,/g) ?? []).length;
  const semis = (sample.match(/;/g) ?? []).length;
  const tabs = (sample.match(/\t/g) ?? []).length;
  if (tabs >= commas && tabs >= semis && tabs > 0) return "\t";
  if (semis > commas) return ";";
  return ",";
}

function isHeaderRow(fields: string[]): boolean {
  const nonEmpty = fields.map((f) => f.trim().toLowerCase()).filter(Boolean);
  if (nonEmpty.length === 0) return false;
  return nonEmpty.every((f) => HEADER_KEYWORDS.has(f));
}

function extractNameFromCsvFields(fields: string[]): string {
  const cleaned = fields.map((f) => f.trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  if (cleaned.length === 1) return cleaned[0];

  // Drop leading pure-numeric ID column (e.g., "1,Amina El Idrissi" or "12,Benali,Amina")
  let cols = cleaned;
  if (/^\d+$/.test(cols[0]) && cols.length >= 2) {
    cols = cols.slice(1);
  }
  // If two non-numeric columns remain (e.g., Last, First), join them
  if (cols.length >= 2 && !/\d{4,}/.test(cols[1]) && !cols[1].includes("@")) {
    return `${cols[0]} ${cols[1]}`;
  }
  return cols[0];
}

export function parseRosterText(raw: string, isCsv = false): string[] {
  const normalized = raw.replace(/\uFEFF/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  const looksCsv =
    isCsv ||
    lines.slice(0, 5).some((l) => l.includes(",") || l.includes(";") || l.includes("\t"));

  const names: string[] = [];

  if (looksCsv) {
    const delimiter = detectDelimiter(lines);
    lines.forEach((line, idx) => {
      const fields = parseCsvLine(line, delimiter);
      if (idx === 0 && isHeaderRow(fields)) return;
      const extracted = extractNameFromCsvFields(fields);
      const cleaned = cleanStudentName(extracted);
      if (cleaned) names.push(cleaned);
    });
    return names;
  }

  for (const line of lines) {
    const cleaned = cleanStudentName(line);
    if (cleaned) names.push(cleaned);
  }
  return names;
}

export function formatShortDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function countDaysInclusive(startIso: string, endIso: string): number {
  const sm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startIso);
  const em = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endIso);
  if (!sm || !em) return 1;
  const start = Date.UTC(Number(sm[1]), Number(sm[2]) - 1, Number(sm[3]));
  const end = Date.UTC(Number(em[1]), Number(em[2]) - 1, Number(em[3]));
  if (end < start) return 1;
  return Math.round((end - start) / 86_400_000) + 1;
}
