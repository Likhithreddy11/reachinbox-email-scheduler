// Pragmatic RFC-like email validation pattern without catastrophic backtracking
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

export interface NormalizedRecipientsResult {
  valid: string[];
  duplicates: string[];
  invalid: string[];
}

export function normalizeAndDeduplicateRecipients(rawList: string[]): NormalizedRecipientsResult {
  const seen = new Set<string>();
  const valid: string[] = [];
  const duplicates: string[] = [];
  const invalid: string[] = [];

  for (const raw of rawList) {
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

  return { valid, duplicates, invalid };
}
