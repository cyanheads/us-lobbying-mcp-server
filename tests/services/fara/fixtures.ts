/** @fileoverview Synthetic FARA transport fixtures (Windows-1252 bulk XML, ISO-8859-1 live JSON), never live source data. @module tests/services/fara/fixtures */
import { Buffer } from 'node:buffer';
import { zipSync } from 'fflate';
import { vi } from 'vitest';

/** Encode actual ISO-8859-1 bytes, including the C1 range, as FARA's live JSON sends them. */
export function latin1(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'latin1'));
}
/** WHATWG windows-1252 code points of bytes 0x80–0x9F; every other byte is its Latin-1 code point. */
export const WINDOWS_1252_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
/** Encode the Windows-1252 bytes FARA's bulk XML writer emits; a character outside the code page is a fixture error. */
export function windows1252(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => {
    const high = WINDOWS_1252_HIGH.indexOf(char);
    if (high >= 0) return 0x80 + high;
    const code = char.codePointAt(0) ?? -1;
    if (code >= 0 && (code < 0x80 || (code >= 0xa0 && code <= 0xff))) return code;
    throw new Error(`No Windows-1252 byte for U+${code.toString(16)}`);
  });
}
const ARCHIVES = {
  registrants: { noun: 'Registrants', root: 'REGISTRANTS' },
  foreign_principals: { noun: 'ForeignPrincipals', root: 'FOREIGNPRINCIPALS' },
  short_forms: { noun: 'ShortForms', root: 'SHORTFORM_REGISTRANTS' },
} as const;
/** Package a selected complete XML snapshot; CSV is deliberately unusable. */
export function snapshotResponse(kind: keyof typeof ARCHIVES, rows: string): Response {
  const { noun, root } = ARCHIVES[kind];
  return xmlResponse(noun, `<${root}>${rows}</${root}>`);
}
/** Build a tiny real ZIP with the required XML member, as Windows-1252 text or exact bytes, and a misleading CSV. */
export function xmlResponse(noun: string, xml: string | Uint8Array): Response {
  return new Response(
    new Uint8Array(
      zipSync({
        [`FARA_All_${noun}.xml`]: typeof xml === 'string' ? windows1252(xml) : xml,
        [`FARA_All_${noun}.csv`]: latin1('"unclosed,broken\r\n'),
      }),
    ),
    { headers: { 'last-modified': 'Sat, 24 Oct 2026 12:00:00 GMT' } },
  );
}
/** Minimal snapshot row with caller-supplied raw extension fields. */
export function registrant(id: string, name: string, termination = '', extra = ''): string {
  return `<ROW><Registration_Number>${id}</Registration_Number><Name>${name}</Name><Registration_Date>02/29/2024</Registration_Date><Termination_Date>${termination}</Termination_Date>${extra}</ROW>`;
}
/** Principal status belongs to the principal, independently of the registrant. */
export function principal(id: string, name: string, country = 'Canada', termination = ''): string {
  return `<ROW><Registration_number>${id}</Registration_number><Foreign_principal>${name}</Foreign_principal><Registrant_name>Synthetic firm</Registrant_name><Country_location_represented>${country}</Country_location_represented><FP_registration_date>2024-02-29T00:00:00</FP_registration_date><FP_termination_date>${termination}</FP_termination_date></ROW>`;
}
/** Short-form row with the source's indentation; an omitted part is absent from the row, as in the snapshot. */
export function shortForm(
  id: string,
  parts: { first?: string; last?: string; date?: string; termination?: string } = {},
): string {
  const element = (key: string, value: string | undefined) =>
    value === undefined ? '' : `\n    <${key}>${value}</${key}>`;
  return `\n  <ROW>${element('Short_form_termination_date', parts.termination)}${element('Short_form_date', parts.date)}${element('Short_form_last_name', parts.last)}${element('Short_form_first_name', parts.first)}\n    <Registration_number>${id}</Registration_number>\n    <Registration_date>01/02/2020</Registration_date>\n    <Registrant_name>Synthetic firm ${id}</Registrant_name>\n    <Address_1>1 Synthetic Way</Address_1>\n  </ROW>`;
}
/** Observe rejection immediately, then advance only fake scheduler time. */
export async function settle<T>(pending: Promise<T>): Promise<T> {
  let settled = false;
  const observed = pending.then(
    (value) => {
      settled = true;
      return { value };
    },
    (error) => {
      settled = true;
      return { error };
    },
  );
  for (let ticks = 0; !settled && ticks < 600; ticks++) await vi.advanceTimersByTimeAsync(100);
  if (!settled) throw new Error('Synthetic operation exceeded its bounded test deadline');
  const result = await observed;
  if ('error' in result) throw result.error;
  return result.value;
}
