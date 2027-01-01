import Papa from 'papaparse';

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const EMAIL_REGEX = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]{2,}$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/g, '').toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain || local.length > 64 || domain.length > 253) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;
  return EMAIL_REGEX.test(email);
}

export interface ParsedRecipientsResult {
  valid: string[];
  duplicates: string[];
  invalid: string[];
  totalDetected: number;
}

function classifyCandidates(candidates: string[]): ParsedRecipientsResult {
  const seen = new Set<string>();
  const valid: string[] = [];
  const duplicates: string[] = [];
  const invalid: string[] = [];

  for (const raw of candidates) {
    const cleaned = normalizeEmail(raw);
    if (!cleaned) continue;

    if (!isValidEmail(cleaned)) {
      invalid.push(raw.trim());
      continue;
    }

    if (seen.has(cleaned)) {
      duplicates.push(cleaned);
      continue;
    }

    seen.add(cleaned);
    valid.push(cleaned);
  }

  return {
    valid,
    duplicates,
    invalid,
    totalDetected: valid.length + duplicates.length + invalid.length,
  };
}

export function parseRecipientsText(text: string, isCsv: boolean): ParsedRecipientsResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return { valid: [], duplicates: [], invalid: [], totalDetected: 0 };
  }

  if (isCsv) {
    const parsed = Papa.parse<string[]>(trimmed, {
      skipEmptyLines: true,
      dynamicTyping: false,
    });

    if (parsed.errors.length > 0 && parsed.data.length === 0) {
      throw new Error(`Malformed CSV file: ${parsed.errors[0]?.message ?? 'parse error'}`);
    }

    const rows = parsed.data;
    if (rows.length === 0) {
      return { valid: [], duplicates: [], invalid: [], totalDetected: 0 };
    }

    // Check if the first row looks like a header row with an email column
    const firstRow = rows[0] ?? [];
    const headerIndex = firstRow.findIndex((cell) => {
      const normalized = cell.trim().toLowerCase();
      return (
        normalized === 'email' ||
        normalized === 'e-mail' ||
        normalized === 'email address' ||
        normalized === 'recipient' ||
        normalized.includes('email')
      );
    });

    const candidates: string[] = [];
    if (headerIndex >= 0) {
      for (let i = 1; i < rows.length; i += 1) {
        const cell = rows[i]?.[headerIndex];
        if (cell !== undefined && cell.trim() !== '') {
          candidates.push(cell);
        }
      }
    } else {
      // No email header found: extract candidate values from every row/column
      for (const row of rows) {
        if (row.length === 1) {
          if (row[0]?.trim()) candidates.push(row[0]);
        } else {
          // Pick cells that contain '@' or fall back to first column for error reporting
          const withAt = row.filter((cell) => cell.includes('@'));
          if (withAt.length > 0) {
            candidates.push(...withAt);
          } else if (row[0]?.trim()) {
            candidates.push(row[0]);
          }
        }
      }
    }

    return classifyCandidates(candidates);
  }

  // TXT file: split by newlines, commas, or semicolons
  const tokens = trimmed.split(/[\r\n,;]+/);
  return classifyCandidates(tokens);
}

export async function parseRecipientsFile(file: File): Promise<ParsedRecipientsResult> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds the 5 MB upload limit.');
  }

  const lowerName = file.name.toLowerCase();
  const isCsv = lowerName.endsWith('.csv') || file.type === 'text/csv';
  const isTxt = lowerName.endsWith('.txt') || file.type === 'text/plain';

  if (!isCsv && !isTxt) {
    throw new Error('Please upload a .csv or .txt file.');
  }

  const text = await file.text();
  return parseRecipientsText(text, isCsv);
}
