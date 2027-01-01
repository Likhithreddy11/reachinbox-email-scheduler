import { describe, expect, it } from 'vitest';
import { parseRecipientsText } from '../../src/lib/recipientsParser';

describe('recipientsParser', () => {
  it('parses CSV with header, quoted values, duplicates, and invalid rows', () => {
    const csv = `email,name,company
alice@example.com,Alice,"Acme, Inc."
"BOB@EXAMPLE.COM",Bob,Globex
alice@example.com,Alice Dup,Acme
not-an-email,Bad,None
carol@example.net,Carol,Stark`;

    const result = parseRecipientsText(csv, true);
    expect(result.valid).toEqual(['alice@example.com', 'bob@example.com', 'carol@example.net']);
    expect(result.duplicates).toEqual(['alice@example.com']);
    expect(result.invalid).toEqual(['not-an-email']);
    expect(result.totalDetected).toBe(5);
  });

  it('parses TXT with newline and comma separated addresses', () => {
    const txt = `dave@example.com
eve@example.org, frank@example.net
DAVE@EXAMPLE.COM
bad-row`;

    const result = parseRecipientsText(txt, false);
    expect(result.valid).toEqual(['dave@example.com', 'eve@example.org', 'frank@example.net']);
    expect(result.duplicates).toEqual(['dave@example.com']);
    expect(result.invalid).toEqual(['bad-row']);
  });
});
