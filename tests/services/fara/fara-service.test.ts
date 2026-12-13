/** @fileoverview Real FARA parsing, transport, cache and cancellation contracts at the fetch seam. @module tests/services/fara/fara-service */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOL_DEADLINE_MS } from '../../../src/domain/contracts.js';
import { FaraRecordSchema } from '../../../src/domain/fara.js';
import {
  latin1,
  principal,
  registrant,
  settle,
  shortForm,
  snapshotResponse,
  WINDOWS_1252_HIGH,
  windows1252,
  xmlResponse,
} from './fixtures.js';

let module: typeof import('../../../src/services/fara/fara-service.js');
const signal = () => new AbortController().signal;
/** A call deadline fixed now, as `withToolDeadline` fixes it at handler entry. */
const deadline = () => Date.now() + TOOL_DEADLINE_MS;
const ACTIVE = 'https://efile.fara.gov/api/v1/Registrants/html/Active';
const TERMINATED = 'https://efile.fara.gov/api/v1/Registrants/html/Terminated';
const REGISTRANTS_ZIP = '/bulk/zip/FARA_All_Registrants.xml.zip';
const unknown = (count: number, total: number, why: string) =>
  `Registrant status is unknown for ${count} of ${total} records: ${why}. Those records omit registrant_status and carry the default Active registrant listing_url, which does not state their registrant's status.`;
const UNREAD = 'the daily registrant snapshot could not be read';
const ABSENT = 'their registration is absent from the daily registrant snapshot';
const CONFLICTING = "their registration's rows in the daily registrant snapshot disagree on status";
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-25T00:00:00Z'));
  module = await import('../../../src/services/fara/fara-service.js');
});
afterEach(() => {
  module.disposeFaraPacer();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function boundary(respond: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: URL; init?: RequestInit; at: number }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://efile.fara.gov') throw new Error('Unexpected FARA origin');
    calls.push({ url, ...(init && { init }), at: Date.now() });
    return respond(url, init);
  };
  return { service: new module.FaraService(fetcher), calls, fetcher };
}

describe('complete XML snapshots', () => {
  it('preserves every row, Windows-1252 bytes, entities, multiline fields, raw unknowns and leading zeroes', async () => {
    const { service, calls } = boundary(() =>
      snapshotResponse(
        'registrants',
        registrant(
          '000123',
          'Caf\u00e9 \u20ac Land O\u2019 Lakes &amp; &quot;firm&quot;\nsecond line',
          '',
          '<ZIP>00120-0001</ZIP><future><value>raw</value></future>',
        ) + registrant('9', 'Terminated', '04/01/2024'),
      ),
    );
    const result = await settle(service.search({ status: 'all' }, signal(), deadline()));
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      registration_number: '000123',
      name: 'Caf\u00e9 \u20ac Land O\u2019 Lakes & "firm"\nsecond line',
      status: 'active',
      registration_date: '2024-02-29',
      registration_date_raw: '02/29/2024',
      raw: { ZIP: '00120-0001', future: { value: 'raw' } },
    });
    expect(result.records[1]).toMatchObject({
      status: 'terminated',
      termination_date: '2024-04-01',
    });
    expect(result.snapshot_last_modified).toBe('Sat, 24 Oct 2026 12:00:00 GMT');
    expect(result.records.every((record) => FaraRecordSchema.safeParse(record).success)).toBe(true);
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/bulk/zip/FARA_All_Registrants.xml.zip',
    ]);
    expect(calls[0]?.init).toMatchObject({
      redirect: 'manual',
      headers: { Accept: 'application/zip' },
    });
  });
  it('decodes every snapshot byte 0x80-0x9F as Windows-1252, the five undefined bytes as their C1 code points', async () => {
    const [head = '', tail = ''] = `<REGISTRANTS>${registrant('1', 'NAME')}</REGISTRANTS>`.split(
      'NAME',
    );
    const high = Uint8Array.from({ length: 32 }, (_, offset) => 0x80 + offset);
    const { service } = boundary(() =>
      xmlResponse(
        'Registrants',
        Uint8Array.from([...windows1252(`${head}Café `), ...high, ...windows1252(tail)]),
      ),
    );
    const [record] = (await settle(service.search({}, signal(), deadline()))).records;
    expect(record?.name).toBe(`Café ${WINDOWS_1252_HIGH}`);
    expect([...(record?.name ?? '')]).toHaveLength(5 + 32);
    expect(record?.name).not.toContain('�');
    expect(
      [0x81, 0x8d, 0x8f, 0x90, 0x9d].map((byte) => record?.name.codePointAt(byte - 0x7b)),
    ).toEqual([0x81, 0x8d, 0x8f, 0x90, 0x9d]);
  });
  it('matches a curly apostrophe literally and agrees with live detail on an en dash name', async () => {
    const apex = 'AGÊNCIA DE PROMOÇÃO DE EXPORTAÇÕES DO BRASIL – APEX-BRASIL';
    const { service } = boundary((url) =>
      url.pathname.startsWith('/api/')
        ? // Live JSON escapes characters above U+00FF, as FARA sends 7766's dash.
          new Response(
            latin1(
              JSON.stringify({ ROWSET: { ROW: { REG_NUMBER: 7766, FP_NAME: apex } } }).replace(
                '–',
                '\\u2013',
              ),
            ),
          )
        : archive(url) === 'foreign_principals'
          ? snapshotResponse(
              'foreign_principals',
              principal('7791', 'Prosecutor General’s Office of the Republic of Kazakhstan') +
                principal('7766', apex),
            )
          : snapshotResponse(
              'registrants',
              registrant('7791', 'Firm') + registrant('7766', 'Firm'),
            ),
    );
    const search = (name_contains: string) =>
      settle(
        service.search(
          { entity: 'foreign_principals', name_contains, status: 'all' },
          signal(),
          deadline(),
        ),
      );
    expect((await search('prosecutor general’s')).records).toMatchObject([
      {
        registration_number: '7791',
        name: 'Prosecutor General’s Office of the Republic of Kazakhstan',
      },
    ]);
    const [hit] = (await search('APEX-BRASIL')).records;
    const [live] = (
      await settle(service.detail({ registration_number: '7766' }, signal(), deadline()))
    ).records;
    expect(hit?.name).toBe(apex);
    expect(live?.name).toBe(hit?.name);
  });
  it('keeps decoding live detail JSON as ISO-8859-1, raw C1 bytes included', async () => {
    const name = `Café ${String.fromCharCode(...Array.from({ length: 32 }, (_, offset) => 0x80 + offset))}`;
    const { service } = boundary((url) =>
      url.pathname.startsWith('/api/')
        ? new Response(
            latin1(JSON.stringify({ ROWSET: { ROW: { REG_NUMBER: 1, FP_NAME: name } } })),
          )
        : new Response('missing', { status: 404 }),
    );
    const [record] = (
      await settle(service.detail({ registration_number: '1' }, signal(), deadline()))
    ).records;
    expect(record?.name).toBe(name);
  });
  it('lists each registrant search record under its own status, without a separate registrant_status', async () => {
    const { service } = boundary(() =>
      snapshotResponse(
        'registrants',
        registrant('1', 'Active firm') + registrant('2', 'Terminated firm', '01/01/2025'),
      ),
    );
    const { records } = await settle(service.search({ status: 'all' }, signal(), deadline()));
    expect(records.map((row) => [row.status, row.listing_url])).toEqual([
      ['active', ACTIVE],
      ['terminated', TERMINATED],
    ]);
    expect(records.some((row) => 'registrant_status' in row)).toBe(false);
  });
  it('filters the complete principal snapshot and joins independent registrant status', async () => {
    const { service, calls } = boundary((url) =>
      url.pathname.includes('ForeignPrincipals')
        ? snapshotResponse(
            'foreign_principals',
            principal('01', 'Other') +
              principal('02', 'Caf\u00e9 Long Name', 'Canada') +
              principal('03', 'Long Caf\u00e9', 'France', '01/01/2025'),
          )
        : snapshotResponse(
            'registrants',
            registrant('02', 'Terminated firm', '01/01/2025') + registrant('03', 'Active firm'),
          ),
    );
    const result = await settle(
      service.search(
        {
          entity: 'foreign_principals',
          country: ' cAnAdA ',
          name_contains: ' LONG   CAF\u00c9 ',
          status: 'active',
        },
        signal(),
        deadline(),
      ),
    );
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      registration_number: '02',
      status: 'active',
      registrant_status: 'terminated',
      listing_url: 'https://efile.fara.gov/api/v1/Registrants/html/Terminated',
    });
    expect(calls).toHaveLength(2);
    await expect(
      settle(service.search({ entity: 'foreign_principals', country: 'CA' }, signal(), deadline())),
    ).rejects.toMatchObject({ data: { reason: 'invalid_filter' } });
    expect((await settle(service.countries(signal(), deadline()))).countries).toEqual([
      'Canada',
      'France',
    ]);
    expect(
      (
        await settle(
          service.search(
            { entity: 'foreign_principals', status: 'terminated' },
            signal(),
            deadline(),
          ),
        )
      ).records.map((record) => record.registration_number),
    ).toEqual(['03']);
    expect(calls).toHaveLength(2);
  });
  it.each([
    '<!DOCTYPE REGISTRANTS [<!ENTITY x "boom">]><REGISTRANTS/>',
    '<REGISTRANTS><ROW></REGISTRANTS>',
    '<REGISTRANTS><ROW><__proto__>x</__proto__></ROW></REGISTRANTS>',
    '<html>unavailable</html>',
  ])('rejects unsafe or malformed XML without retry: %s', async (xml) => {
    const { service, calls } = boundary(() => xmlResponse('Registrants', xml));
    await expect(settle(service.search({}, signal(), deadline()))).rejects.toMatchObject({
      data: { reason: 'source_schema_changed' },
    });
    expect(calls).toHaveLength(1);
  });
  it.each(['constructor', 'toString', 'hasOwnProperty'])(
    'never silently renames unknown XML key %s',
    async (key) => {
      const { service } = boundary(() =>
        snapshotResponse(
          'registrants',
          registrant('1', 'Synthetic', '', `<${key}>retained</${key}>`),
        ),
      );
      const outcome = await settle(
        service.search({}, signal(), deadline()).then(
          (value) => ({ value }),
          (error) => ({ error }),
        ),
      );
      if ('error' in outcome)
        expect(outcome.error).toMatchObject({ data: { reason: 'source_schema_changed' } });
      else
        expect(Object.getOwnPropertyDescriptor(outcome.value.records[0]?.raw, key)?.value).toBe(
          'retained',
        );
    },
  );
  it('normalizes every principal snapshot field and discloses an unjoined registrant status as unknown', async () => {
    const { service, calls } = boundary((url) =>
      url.pathname.includes('ForeignPrincipals')
        ? snapshotResponse(
            'foreign_principals',
            principal('04', 'Synthetic principal', 'France', '01/01/2025'),
          )
        : snapshotResponse('registrants', registrant('05', 'Unrelated firm')),
    );
    const result = await settle(
      service.search({ entity: 'foreign_principals', status: 'all' }, signal(), deadline()),
    );
    expect(result.records).toEqual([
      {
        registration_number: '04',
        name: 'Synthetic principal',
        entity: 'foreign_principals',
        status: 'terminated',
        registration_date_raw: '2024-02-29T00:00:00',
        termination_date_raw: '01/01/2025',
        registration_date: '2024-02-29',
        termination_date: '2025-01-01',
        registrant_name: 'Synthetic firm',
        country: 'France',
        listing_url: ACTIVE,
        raw: {
          Registration_number: '04',
          Foreign_principal: 'Synthetic principal',
          Registrant_name: 'Synthetic firm',
          Country_location_represented: 'France',
          FP_registration_date: '2024-02-29T00:00:00',
          FP_termination_date: '01/01/2025',
        },
      },
    ]);
    expect(result.source_urls).toEqual([
      'https://efile.fara.gov/bulk/zip/FARA_All_ForeignPrincipals.xml.zip',
      'https://efile.fara.gov/bulk/zip/FARA_All_Registrants.xml.zip',
    ]);
    expect(result.notices).toContain(unknown(1, 1, ABSENT));
    expect(calls).toHaveLength(2);
  });
  it.each([
    [
      'registrants',
      '<ROW><Registration_Number>1</Registration_Number><Termination_Date></Termination_Date></ROW>',
    ],
    [
      'foreign_principals',
      '<ROW><Registration_number>1</Registration_number><FP_termination_date></FP_termination_date></ROW>',
    ],
  ] as const)('fails closed on a nameless %s row', async (entity, row) => {
    const { service, calls } = boundary(() => snapshotResponse(entity, row));
    await expect(settle(service.search({ entity }, signal(), deadline()))).rejects.toMatchObject({
      data: { reason: 'source_schema_changed' },
    });
    expect(calls).toHaveLength(1);
  });
  it('does not fabricate normalized dates for invalid calendar days', async () => {
    const { service } = boundary(() =>
      snapshotResponse('registrants', registrant('1', 'Synthetic', '02/30/2024')),
    );
    const result = await settle(service.search({ status: 'all' }, signal(), deadline()));
    expect(result.records[0]?.termination_date_raw).toBe('02/30/2024');
    expect(result.records[0]).not.toHaveProperty('termination_date');
  });
});

type Archive = 'registrants' | 'foreign_principals' | 'short_forms';
const ZIP = (noun: string) => `https://efile.fara.gov/bulk/zip/FARA_All_${noun}.xml.zip`;
function archive(url: URL): Archive {
  return url.pathname.includes('ShortForms')
    ? 'short_forms'
    : url.pathname.includes('ForeignPrincipals')
      ? 'foreign_principals'
      : 'registrants';
}
/** Serve only the named snapshots; any other download is a test failure. */
function snapshots(rows: Partial<Record<Archive, string>>) {
  return boundary((url) => {
    const kind = archive(url);
    const selected = rows[kind];
    if (selected === undefined) throw new Error(`Unexpected snapshot ${url.pathname}`);
    return snapshotResponse(kind, selected);
  });
}
const people =
  shortForm('7108', {
    first: 'Avery T',
    last: 'Synthetica',
    date: '04/15/2022',
    termination: '05/11/2022',
  }) +
  shortForm('6103', {
    first: 'Blair M.',
    last: 'Synthetica',
    date: '05/15/2012',
    termination: '12/01/2014',
  }) +
  shortForm('5926', {
    first: 'Avery T.',
    last: 'Synthetica',
    date: '04/01/2009',
    termination: '12/31/2017',
  }) +
  shortForm('7795', { first: 'Casey', last: 'Othername', date: '11/12/2026' });
const firms =
  registrant('7108', 'Firm A', '05/11/2022') +
  registrant('6103', 'Firm B', '12/01/2014') +
  registrant('5926', 'Firm C', '12/31/2017') +
  registrant('7795', 'Firm D');

describe('short-form snapshot search', () => {
  it('matches first and last names token-AND under the selected short-form status', async () => {
    const { service, calls } = snapshots({ short_forms: people, registrants: firms });
    const all = await settle(
      service.search(
        { entity: 'short_forms', name_contains: 'synthetica', status: 'all' },
        signal(),
        deadline(),
      ),
    );
    expect(all.records.map((row) => row.registration_number)).toEqual(['7108', '6103', '5926']);
    expect(all.records[0]).toEqual({
      registration_number: '7108',
      name: 'Avery T Synthetica',
      first_name: 'Avery T',
      last_name: 'Synthetica',
      entity: 'short_forms',
      status: 'terminated',
      registration_date_raw: '04/15/2022',
      termination_date_raw: '05/11/2022',
      registration_date: '2022-04-15',
      termination_date: '2022-05-11',
      registrant_name: 'Synthetic firm 7108',
      registrant_status: 'terminated',
      listing_url: 'https://efile.fara.gov/api/v1/Registrants/html/Terminated',
      raw: {
        Short_form_termination_date: '05/11/2022',
        Short_form_date: '04/15/2022',
        Short_form_last_name: 'Synthetica',
        Short_form_first_name: 'Avery T',
        Registration_number: '7108',
        Registration_date: '01/02/2020',
        Registrant_name: 'Synthetic firm 7108',
        Address_1: '1 Synthetic Way',
      },
    });
    expect(all.records.every((row) => FaraRecordSchema.safeParse(row).success)).toBe(true);
    expect(all.status).toBe('all');
    expect(all.source_urls).toEqual([ZIP('ShortForms'), ZIP('Registrants')]);
    expect(all.snapshot_source_urls).toEqual([ZIP('ShortForms'), ZIP('Registrants')]);
    expect(all.notices).toEqual([
      'FARA search uses complete daily snapshots; short-form status is independent of registrant status. Short-form matches are name matches and establish no identity across registrations or with LDA lobbyists.',
    ]);
    const active = await settle(
      service.search({ entity: 'short_forms', name_contains: 'synthetica' }, signal(), deadline()),
    );
    expect(active.status).toBe('active');
    expect(active.records).toEqual([]);
    for (const [query, expected] of [
      ['avery synthetica', ['7108', '5926']],
      ['  SYNTHETICA   Avery ', ['7108', '5926']],
      ['bob synthetica', []],
    ] as const)
      expect(
        (
          await settle(
            service.search(
              { entity: 'short_forms', name_contains: query, status: 'all' },
              signal(),
              deadline(),
            ),
          )
        ).records.map((row) => row.registration_number),
      ).toEqual(expected);
    expect(calls.map((call) => call.url.href)).toEqual([ZIP('ShortForms'), ZIP('Registrants')]);
  });
  it('never downloads the short-form snapshot for registrant or principal searches', async () => {
    const { service, calls } = snapshots({
      registrants: firms,
      foreign_principals: principal('7108', 'Synthetic principal'),
    });
    await settle(service.search({ status: 'all' }, signal(), deadline()));
    await settle(
      service.search({ entity: 'foreign_principals', status: 'all' }, signal(), deadline()),
    );
    expect(calls.map((call) => call.url.href)).toEqual([
      ZIP('Registrants'),
      ZIP('ForeignPrincipals'),
    ]);
  });
  it('keeps nameless, partially named and duplicate rows as separate source rows', async () => {
    const twin = shortForm('7267', { first: 'Dup', last: 'Twin', date: '05/05/2023' });
    const { service } = snapshots({
      short_forms:
        shortForm('7426') +
        shortForm('1676', { first: 'G.Example', date: '02/08/1967', termination: '12/31/1966' }) +
        twin +
        twin,
      registrants: registrant('7426', 'Firm') + registrant('1676', 'Old firm', '01/01/1990'),
    });
    const all = await settle(
      service.search({ entity: 'short_forms', status: 'all' }, signal(), deadline()),
    );
    expect(all.records.map((row) => row.registration_number)).toEqual([
      '7426',
      '1676',
      '7267',
      '7267',
    ]);
    const [nameless, partial, first, second] = all.records;
    expect(nameless).toMatchObject({ name: '', status: 'active', registrant_status: 'active' });
    expect(nameless).not.toHaveProperty('first_name');
    expect(nameless).not.toHaveProperty('last_name');
    expect(nameless).not.toHaveProperty('registration_date');
    expect(partial).toMatchObject({
      name: 'G.Example',
      first_name: 'G.Example',
      status: 'terminated',
      registration_date: '1967-02-08',
      termination_date: '1966-12-31',
    });
    expect(partial).not.toHaveProperty('last_name');
    expect(second).toEqual(first);
    for (const [query, expected] of [
      ['twin', ['7267', '7267']],
      ['example', ['1676']],
    ] as const)
      expect(
        (
          await settle(
            service.search(
              { entity: 'short_forms', name_contains: query, status: 'all' },
              signal(),
              deadline(),
            ),
          )
        ).records.map((row) => row.registration_number),
      ).toEqual(expected);
  });
  it('joins registrant status independently and omits it for an unjoined registration', async () => {
    const { service } = snapshots({
      short_forms:
        shortForm('100', { first: 'Active', last: 'Person', date: '01/01/2020' }) +
        shortForm('200', { first: 'Unjoined', last: 'Person', date: '01/01/2020' }),
      registrants: registrant('100', 'Terminated firm', '01/01/2025'),
    });
    const result = await settle(
      service.search({ entity: 'short_forms', name_contains: 'person' }, signal(), deadline()),
    );
    const [joined, unjoined] = result.records;
    expect(joined).toMatchObject({
      status: 'active',
      registrant_status: 'terminated',
      listing_url: 'https://efile.fara.gov/api/v1/Registrants/html/Terminated',
    });
    expect(unjoined).toMatchObject({
      status: 'active',
      listing_url: 'https://efile.fara.gov/api/v1/Registrants/html/Active',
    });
    expect(unjoined).not.toHaveProperty('registrant_status');
    expect(result.notices).toContain(unknown(1, 2, ABSENT));
  });
  it('treats registrations whose snapshot rows disagree as unknown, and agreeing duplicates as known', async () => {
    const { service } = snapshots({
      short_forms:
        shortForm('100', { first: 'Split', last: 'Person' }) +
        shortForm('200', { first: 'Twin', last: 'Person' }) +
        shortForm('300', { first: 'Absent', last: 'Person' }),
      registrants:
        registrant('100', 'Firm', '01/01/2025') +
        registrant('100', 'Firm') +
        registrant('200', 'Firm', '08/01/2008') +
        registrant('200', 'Firm', '09/19/2006'),
    });
    const result = await settle(
      service.search({ entity: 'short_forms', name_contains: 'person' }, signal(), deadline()),
    );
    const [split, twin, absent] = result.records;
    expect(split).not.toHaveProperty('registrant_status');
    expect(split?.listing_url).toBe(ACTIVE);
    expect(twin).toMatchObject({ registrant_status: 'terminated', listing_url: TERMINATED });
    expect(absent).not.toHaveProperty('registrant_status');
    expect(absent?.listing_url).toBe(ACTIVE);
    expect(result.notices).toEqual([
      'FARA search uses complete daily snapshots; short-form status is independent of registrant status. Short-form matches are name matches and establish no identity across registrations or with LDA lobbyists.',
      unknown(1, 3, ABSENT),
      unknown(1, 3, CONFLICTING),
    ]);
  });
  it('rejects a country filter on short forms before any download', async () => {
    const { service, calls } = snapshots({});
    await expect(
      service.search({ entity: 'short_forms', country: 'Canada' }, signal(), deadline()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_filter' } });
    expect(calls).toEqual([]);
  });
  it('agrees with detail mode on the normalized short-form fields', async () => {
    const live: Record<string, { arm: string; row: Record<string, unknown> }> = {
      '7108': {
        arm: 'Terminated',
        row: {
          REG_NUMBER: 7108,
          SF_FIRST_NAME: 'Avery T',
          SF_LAST_NAME: 'Synthetica',
          SHORTFORM_DATE: '2022-04-15T00:00:00',
          SF_TERM_DATE: '2022-05-11T00:00:00',
          REGISTRANT_NAME: 'Synthetic firm 7108',
          ZIP: 20008,
        },
      },
      '1676': {
        arm: 'Terminated',
        row: {
          REG_NUMBER: 1676,
          SF_FIRST_NAME: 'G.Example',
          SF_LAST_NAME: '',
          SHORTFORM_DATE: '1967-02-08T00:00:00',
          SF_TERM_DATE: '1966-12-31T00:00:00',
        },
      },
      '7426': {
        arm: 'Active',
        row: { REG_NUMBER: 7426, SF_FIRST_NAME: '', SF_LAST_NAME: '', SHORTFORM_DATE: '' },
      },
    };
    const { service } = boundary((url) => {
      if (url.pathname.startsWith('/bulk/'))
        return archive(url) === 'short_forms'
          ? snapshotResponse(
              'short_forms',
              shortForm('7108', {
                first: 'Avery T',
                last: 'Synthetica',
                date: '04/15/2022',
                termination: '05/11/2022',
              }) +
                shortForm('1676', {
                  first: 'G.Example',
                  date: '02/08/1967',
                  termination: '12/31/1966',
                }) +
                shortForm('7426'),
            )
          : snapshotResponse('registrants', registrant('7108', 'Firm', '05/11/2022'));
      const [, , , , , arm, id] = url.pathname.split('/');
      const entry = live[id ?? ''];
      return Response.json({ ROWSET: entry && entry.arm === arm ? { ROW: entry.row } : '' });
    });
    const fields = [
      'registration_number',
      'name',
      'first_name',
      'last_name',
      'status',
      'registration_date',
      'termination_date',
    ] as const;
    const pick = (row: Record<string, unknown> | undefined) =>
      Object.fromEntries(fields.flatMap((key) => (row && key in row ? [[key, row[key]]] : [])));
    const hits = (
      await settle(service.search({ entity: 'short_forms', status: 'all' }, signal(), deadline()))
    ).records;
    for (const hit of hits) {
      const detail = await settle(
        service.detail(
          { detail: 'short_forms', registration_number: hit.registration_number, status: 'all' },
          signal(),
          deadline(),
        ),
      );
      expect(detail.records).toHaveLength(1);
      expect(pick(detail.records[0])).toEqual(pick(hit));
      expect(detail.records[0]?.raw).toEqual(live[hit.registration_number]?.row);
    }
    expect(pick(hits[0])).toEqual({
      registration_number: '7108',
      name: 'Avery T Synthetica',
      first_name: 'Avery T',
      last_name: 'Synthetica',
      status: 'terminated',
      registration_date: '2022-04-15',
      termination_date: '2022-05-11',
    });
  });
});

describe('live detail shapes', () => {
  const target =
    'https://efile.fara.gov/CallAPI/GetJSON?a=f?p=API:REGISTRANTDOCS-F_XML:::::F_XML_REG_NUM,F_XML_CC,F_XML_DOC_TYPE:5931,,';
  it('follows one paced registrant-documents redirect and retains both source URLs', async () => {
    const raw = {
      REGISTRATION_NUMBER: '5931',
      DOCUMENT_TYPE: 'Supplement',
      URL: 'https://efile.fara.gov/docs/source.pdf',
      future: { retained: [null, false, 0] },
    };
    const { service, calls } = boundary((url) =>
      url.pathname.startsWith('/api/')
        ? new Response(null, { status: 302, headers: { Location: target } })
        : Response.json({ ROWSET: { ROW: raw } }),
    );
    const result = await settle(
      service.detail({ detail: 'documents', registration_number: '5931' }, signal(), deadline()),
    );
    expect(result.records[0]?.raw).toEqual(raw);
    expect(result.source_urls).toEqual(['https://efile.fara.gov/api/v1/RegDocs/json/5931', target]);
    // The registrant status read follows the collection; this fake answers it with JSON, so it degrades.
    expect(calls.map((call) => call.url.href)).toEqual([...result.source_urls, ZIP('Registrants')]);
    expect(calls.map((call) => call.at - calls[0]!.at)).toEqual([0, 4100, 8200]);
    expect(calls.every((call) => call.init?.redirect === 'manual')).toBe(true);
  });
  it.each([
    target.replace('efile.fara.gov', 'outside.example'),
    target.replace('https:', 'http:'),
    target.replace('efile.fara.gov', 'user@efile.fara.gov'),
    `${target}#fragment`,
    `${target}#`,
    `${target}&extra=1`,
    `${target}&a=duplicate`,
    target.replace('5931,,', '5932,,'),
    target.replace('/CallAPI/GetJSON', '/other'),
    '',
  ])('rejects unsupported document redirect without contacting target: %s', async (location) => {
    const { service, calls } = boundary(
      () => new Response(null, { status: 302, headers: { Location: location } }),
    );
    await expect(
      settle(
        service.detail({ detail: 'documents', registration_number: '5931' }, signal(), deadline()),
      ),
    ).rejects.toMatchObject({ data: { reason: 'source_schema_changed', retryable: false } });
    expect(calls).toHaveLength(1);
  });
  it('rejects a second redirect without retrying the chain', async () => {
    const { service, calls } = boundary(
      () => new Response(null, { status: 302, headers: { Location: target } }),
    );
    await expect(
      settle(
        service.detail({ detail: 'documents', registration_number: '5931' }, signal(), deadline()),
      ),
    ).rejects.toMatchObject({ data: { reason: 'source_schema_changed', retryable: false } });
    expect(calls).toHaveLength(2);
  });
  it('retains the empty-collection caveat after a redirect for a lossless fabricated ID', async () => {
    const id = '987654321987654321';
    const location = target.replace('5931,,', `${id},,`);
    const { service, calls } = boundary((url) =>
      url.pathname.startsWith('/api/')
        ? new Response(null, { status: 302, headers: { Location: location } })
        : Response.json({ ROWSET: '' }),
    );
    const result = await settle(
      service.detail({ detail: 'documents', registration_number: id }, signal(), deadline()),
    );
    expect(result.records).toEqual([]);
    expect(result.notices.join(' ')).toContain('does not establish');
    expect(result.source_urls).toEqual([
      `https://efile.fara.gov/api/v1/RegDocs/json/${id}`,
      location,
    ]);
    expect(calls).toHaveLength(2);
  });
  it.each([429, 500, 502, 503, 504])(
    'retries a redirected HTTP %s once, pacing every exchange',
    async (status) => {
      let targets = 0;
      const { service, calls } = boundary((url) => {
        if (url.pathname.startsWith('/api/'))
          return new Response(null, { status: 302, headers: { Location: target } });
        targets++;
        return targets === 1
          ? new Response('temporary', { status })
          : Response.json({ ROWSET: '' });
      });
      expect(
        (
          await settle(
            service.detail(
              { detail: 'documents', registration_number: '5931' },
              signal(),
              deadline(),
            ),
          )
        ).records,
      ).toEqual([]);
      expect(calls.map((call) => call.url.pathname)).toEqual([
        '/api/v1/RegDocs/json/5931',
        '/CallAPI/GetJSON',
        '/api/v1/RegDocs/json/5931',
        '/CallAPI/GetJSON',
      ]);
      expect(calls.slice(1).every((call, index) => call.at - calls[index]!.at >= 4100)).toBe(true);
    },
  );
  it('does not retry a fully read incompatible response after the supported redirect', async () => {
    const { service, calls } = boundary((url) =>
      url.pathname.startsWith('/api/')
        ? new Response(null, { status: 302, headers: { Location: target } })
        : Response.json({ unsupported: [] }),
    );
    await expect(
      settle(
        service.detail({ detail: 'documents', registration_number: '5931' }, signal(), deadline()),
      ),
    ).rejects.toMatchObject({ data: { reason: 'source_schema_changed', retryable: false } });
    expect(calls).toHaveLength(2);
  });
  it('retries a failed redirected body read with the complete two-exchange request', async () => {
    let targets = 0;
    const { service, calls } = boundary((url) => {
      if (url.pathname.startsWith('/api/'))
        return new Response(null, { status: 302, headers: { Location: target } });
      if (++targets > 1) return Response.json({ ROWSET: '' });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('Synthetic body read failure'));
          },
        }),
      );
    });
    expect(
      (
        await settle(
          service.detail(
            { detail: 'documents', registration_number: '5931' },
            signal(),
            deadline(),
          ),
        )
      ).records,
    ).toEqual([]);
    expect(calls).toHaveLength(4);
  });
  it('keeps the original deadline while waiting for the second exchange', async () => {
    const { service, calls } = boundary(
      () => new Response(null, { status: 302, headers: { Location: target } }),
    );
    await expect(
      settle(
        service.detail(
          { detail: 'documents', registration_number: '5931' },
          signal(),
          Date.now() + 1000,
        ),
      ),
    ).rejects.toBeDefined();
    expect(calls).toHaveLength(1);
  });
  it.each(['foreign_principals', 'short_forms'] as const)(
    'never follows a %s redirect',
    async (detail) => {
      const { service, calls } = boundary(
        () => new Response(null, { status: 302, headers: { Location: target } }),
      );
      await expect(
        settle(service.detail({ detail, registration_number: '5931' }, signal(), deadline())),
      ).rejects.toMatchObject({ data: { reason: 'source_schema_changed', retryable: false } });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.init?.redirect).toBe('manual');
    },
  );
  it('preserves cancellation while the redirect waits for its own pacer slot', async () => {
    const controller = new AbortController();
    const { service, calls } = boundary(
      () => new Response(null, { status: 302, headers: { Location: target } }),
    );
    const pending = service
      .detail({ detail: 'documents', registration_number: '5931' }, controller.signal, deadline())
      .catch((error) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
    expect(await settle(pending)).toBe(controller.signal.reason);
    expect(calls).toHaveLength(1);
  });
  it.each(['foreign_principals', 'short_forms', 'documents'] as const)(
    'accepts sparse singleton and array %s rows, with numeric and lossless string IDs',
    async (detail) => {
      const makeRow = (id: number | string) =>
        detail === 'foreign_principals'
          ? {
              REG_NUMBER: id,
              FP_NAME: 'Caf\u00e9 \u0081',
              ZIP: '00102',
              extra: { nested: [null, false, 0] },
            }
          : detail === 'short_forms'
            ? { REG_NUMBER: id, SF_LAST_NAME: 'Only surname', ZIP: 123 }
            : {
                REGISTRATION_NUMBER: id,
                DOCUMENT_TYPE: 'Supplement',
                URL: 'https://efile.fara.gov/docs/authoritative.pdf',
                DATE_STAMPED: '02/29/2024',
              };
      let array = false;
      const { service, calls } = boundary(
        () =>
          new Response(
            latin1(
              JSON.stringify({
                ROWSET: { ROW: array ? [makeRow(12), makeRow('00012')] : makeRow('00012') },
              }),
            ),
          ),
      );
      const singleton = await settle(
        service.detail({ detail, registration_number: '00012' }, signal(), deadline()),
      );
      expect(singleton.records[0]?.registration_number).toBe('00012');
      expect(singleton.records[0]?.raw).toEqual(makeRow('00012'));
      expect(singleton.records[0]).not.toHaveProperty('raw.ADDRESS_1');
      if (detail === 'documents') {
        expect(singleton.status).toBe('all');
        expect(singleton.records[0]).not.toHaveProperty('status');
        expect(singleton.records[0]?.date_stamped).toBe('2024-02-29');
      }
      array = true;
      const rows = await settle(
        service.detail({ detail, registration_number: '00012' }, signal(), deadline()),
      );
      expect(rows.records.map((row) => row.registration_number)).toEqual(['12', '00012']);
      expect(rows.records.every((row) => FaraRecordSchema.safeParse(row).success)).toBe(true);
      expect(
        calls.every(
          (call) => call.url.pathname.endsWith('/00012') || call.url.pathname === REGISTRANTS_ZIP,
        ),
      ).toBe(true);
    },
  );
  it.each(['foreign_principals', 'short_forms', 'documents'] as const)(
    'reads %s text fields FARA sends as JSON numbers as their digits, keeping the numbers in raw',
    async (detail) => {
      // FARA's JSON writes an all-digit value as a number; registration 5926's documents carry REGISTRANT_NAME 5926.
      const row =
        detail === 'foreign_principals'
          ? { REG_NUMBER: 5926, FP_NAME: 1234, REGISTRANT_NAME: 5926, COUNTRY_NAME: 7 }
          : detail === 'short_forms'
            ? { REG_NUMBER: 5926, SF_FIRST_NAME: 12, SF_LAST_NAME: 34, REGISTRANT_NAME: 5926 }
            : {
                REGISTRATION_NUMBER: 5926,
                DOCUMENT_TYPE: 'Short-Form',
                URL: 'https://efile.fara.gov/docs/numeric.pdf',
                REGISTRANT_NAME: 5926,
                SHORT_FORM_NAME: 56,
              };
      const { service } = boundary(() => Response.json({ ROWSET: { ROW: row } }));
      const result = await settle(
        service.detail({ detail, registration_number: '5926' }, signal(), deadline()),
      );
      const [record] = result.records;
      expect(record?.registrant_name).toBe('5926');
      expect(record?.raw).toEqual(row);
      expect(FaraRecordSchema.safeParse(record).success).toBe(true);
      if (detail === 'foreign_principals')
        expect(record).toMatchObject({ name: '1234', country: '7' });
      if (detail === 'short_forms')
        expect(record).toMatchObject({ first_name: '12', last_name: '34' });
      if (detail === 'documents') expect(record?.short_form_name).toBe('56');
    },
  );
  it.each(['foreign_principals', 'short_forms'] as const)(
    'fetches both status arms for %s and records each arm accurately',
    async (detail) => {
      const { service, calls } = boundary(() =>
        Response.json({
          ROWSET: {
            ROW:
              detail === 'short_forms'
                ? { REG_NUMBER: 1, SF_LAST_NAME: 'Synthetic' }
                : { REG_NUMBER: 1, FP_NAME: 'Synthetic' },
          },
        }),
      );
      const result = await settle(
        service.detail({ detail, registration_number: '1', status: 'all' }, signal(), deadline()),
      );
      expect(result.records.map((row) => row.status)).toEqual(['active', 'terminated']);
      const noun = detail === 'short_forms' ? 'ShortFormRegistrants' : 'ForeignPrincipals';
      expect(calls.map((call) => call.url.pathname)).toEqual([
        `/api/v1/${noun}/json/Active/1`,
        `/api/v1/${noun}/json/Terminated/1`,
        REGISTRANTS_ZIP,
      ]);
    },
  );
  it('normalizes a principal arm termination date only where the arm carries one', async () => {
    const terminated = {
      REG_NUMBER: 7108,
      FP_NAME: 'Synthetic principal',
      FP_REG_DATE: '2022-04-15T00:00:00',
      TERMINATION_DATE: '2022-05-11T00:00:00',
      COUNTRY_NAME: 'SYNTHETICA',
    };
    const active = { REG_NUMBER: 7108, FP_NAME: 'Synthetic active principal' };
    const { service } = boundary((url) =>
      Response.json({
        ROWSET: { ROW: url.pathname.includes('/Terminated/') ? terminated : active },
      }),
    );
    const result = await settle(
      service.detail({ registration_number: '7108', status: 'all' }, signal(), deadline()),
    );
    expect(result.records[1]).toMatchObject({
      status: 'terminated',
      registration_date: '2022-04-15',
      termination_date: '2022-05-11',
      termination_date_raw: '2022-05-11T00:00:00',
      raw: terminated,
    });
    expect(result.records[0]?.status).toBe('active');
    expect(result.records[0]).not.toHaveProperty('termination_date');
    expect(result.records[0]).not.toHaveProperty('termination_date_raw');
  });
  it('normalizes short-form SF_TERM_DATE and treats blank detail names as undisclosed', async () => {
    const rows = [
      {
        REG_NUMBER: 7108,
        SF_FIRST_NAME: 'Avery T',
        SF_LAST_NAME: 'Synthetica',
        SHORTFORM_DATE: '2022-04-15T00:00:00',
        SF_TERM_DATE: '2022-05-11T00:00:00',
      },
      { REG_NUMBER: 7108, SF_FIRST_NAME: 'Mononym', SF_LAST_NAME: '', SHORTFORM_DATE: '' },
      { REG_NUMBER: 7108, SF_FIRST_NAME: '', SF_LAST_NAME: '', SHORTFORM_DATE: '' },
    ];
    const { service } = boundary(() => Response.json({ ROWSET: { ROW: rows } }));
    const result = await settle(
      service.detail(
        { detail: 'short_forms', registration_number: '7108', status: 'terminated' },
        signal(),
        deadline(),
      ),
    );
    expect(result.records[0]).toMatchObject({
      name: 'Avery T Synthetica',
      first_name: 'Avery T',
      last_name: 'Synthetica',
      registration_date: '2022-04-15',
      termination_date: '2022-05-11',
      termination_date_raw: '2022-05-11T00:00:00',
    });
    expect(result.records[1]).toMatchObject({ name: 'Mononym', first_name: 'Mononym' });
    expect(result.records[1]).not.toHaveProperty('last_name');
    expect(result.records[2]).toMatchObject({ name: '', raw: rows[2] });
    expect(result.records[2]).not.toHaveProperty('first_name');
    expect(result.records[2]).not.toHaveProperty('last_name');
    expect(result.records[2]).not.toHaveProperty('registration_date');
    expect(result.records.every((row) => FaraRecordSchema.safeParse(row).success)).toBe(true);
  });
  it.each(['foreign_principals', 'short_forms', 'documents'] as const)(
    'accepts ROWSET-empty %s without asserting registration absence',
    async (detail) => {
      const { service } = boundary(() => Response.json({ ROWSET: '' }));
      const result = await settle(
        service.detail({ detail, registration_number: '1' }, signal(), deadline()),
      );
      expect(result.records).toEqual([]);
      expect(result.notices.join(' ')).toContain('does not establish');
    },
  );
  it.each(['active', 'terminated'] as const)(
    'rejects document status %s before I/O',
    async (status) => {
      const { service, calls } = boundary(() => Response.json({ ROWSET: '' }));
      await expect(
        service.detail(
          { detail: 'documents', registration_number: '1', status },
          signal(),
          deadline(),
        ),
      ).rejects.toMatchObject({ data: { reason: 'invalid_filter' } });
      expect(calls).toEqual([]);
    },
  );
  it.each([
    '{}',
    'not json',
    '{"ROWSET":{"ROW":{"REG_NUMBER":9007199254740992,"FP_NAME":"bad"}}}',
    '{"ROWSET":{"ROW":{"REG_NUMBER":1,"FP_NAME":"bad","__proto__":{"polluted":true}}}}',
  ])('rejects fully-read malformed detail without retry: %s', async (body) => {
    const { service, calls } = boundary(() => new Response(body));
    await expect(
      settle(service.detail({ registration_number: '1' }, signal(), deadline())),
    ).rejects.toMatchObject({ data: { reason: 'source_schema_changed' } });
    expect(calls).toHaveLength(1);
  });
});

type Collection = 'foreign_principals' | 'short_forms' | 'documents';
/** The single-arm request path of each collection for registration `id`. */
const PRIMARY: Record<Collection, (id: string) => string> = {
  foreign_principals: (id) => `/api/v1/ForeignPrincipals/json/Active/${id}`,
  short_forms: (id) => `/api/v1/ShortFormRegistrants/json/Active/${id}`,
  documents: (id) => `/api/v1/RegDocs/json/${id}`,
};
function liveRow(detail: Collection, id: string): Record<string, unknown> {
  return detail === 'foreign_principals'
    ? { REG_NUMBER: Number(id), FP_NAME: 'Synthetic principal' }
    : detail === 'short_forms'
      ? { REG_NUMBER: Number(id), SF_FIRST_NAME: 'Avery T', SF_LAST_NAME: 'Synthetica' }
      : {
          REGISTRATION_NUMBER: Number(id),
          DOCUMENT_TYPE: 'Supplement',
          URL: `https://efile.fara.gov/docs/${id}.pdf`,
        };
}
/** Serve one live row per collection request and answer the registrant snapshot with `snapshot`. */
function detailBoundary(
  detail: Collection,
  id: string,
  snapshot: (init?: RequestInit) => Response | Promise<Response>,
) {
  return boundary((url, init) =>
    url.pathname.startsWith('/bulk/')
      ? snapshot(init)
      : Response.json({ ROWSET: { ROW: liveRow(detail, id) } }),
  );
}
/** A response whose body never arrives and errors only when its exchange aborts. */
function stalledBody(init?: RequestInit): Response {
  const exchange = init?.signal;
  return new Response(
    new ReadableStream({
      start(controller) {
        exchange?.addEventListener('abort', () => controller.error(exchange.reason), {
          once: true,
        });
      },
    }),
  );
}
/** Flush promise turns without advancing fake time. */
async function turns(until: () => boolean) {
  for (let turn = 0; turn < 50 && !until(); turn++) await vi.advanceTimersByTimeAsync(0);
}

describe('detail registrant status', () => {
  it.each([
    ['foreign_principals', '7108', 'terminated', TERMINATED],
    ['short_forms', '7108', 'terminated', TERMINATED],
    ['documents', '7108', 'terminated', TERMINATED],
    ['foreign_principals', '7795', 'active', ACTIVE],
    ['short_forms', '7795', 'active', ACTIVE],
    ['documents', '7795', 'active', ACTIVE],
  ] as const)(
    'joins %s detail of registration %s with registrant status %s, read after the collection',
    async (detail, id, status, listing) => {
      const { service, calls } = detailBoundary(detail, id, () =>
        snapshotResponse('registrants', firms),
      );
      const result = await settle(
        service.detail({ detail, registration_number: id }, signal(), deadline()),
      );
      expect(result.records).toHaveLength(1);
      expect(result.records[0]).toMatchObject({
        registration_number: id,
        registrant_status: status,
        listing_url: listing,
      });
      expect(FaraRecordSchema.safeParse(result.records[0]).success).toBe(true);
      expect(calls.map((call) => call.url.pathname)).toEqual([
        PRIMARY[detail](id),
        REGISTRANTS_ZIP,
      ]);
      expect(calls.map((call) => call.at - calls[0]!.at)).toEqual([0, 4100]);
      expect(result).toMatchObject({
        source_urls: [`https://efile.fara.gov${PRIMARY[detail](id)}`, ZIP('Registrants')],
        snapshot_source_urls: [ZIP('Registrants')],
        snapshot_retrieved_at: '2026-10-25T00:00:04.100Z',
        snapshot_last_modified: 'Sat, 24 Oct 2026 12:00:00 GMT',
      });
      expect(result.notices.join(' ')).not.toContain('Registrant status is unknown');
    },
  );
  it('reads a warm registrant snapshot without a request', async () => {
    const { service, calls } = detailBoundary('short_forms', '7108', () =>
      snapshotResponse('registrants', firms),
    );
    const warmed = await settle(service.search({ status: 'all' }, signal(), deadline()));
    const result = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(result.records[0]).toMatchObject({
      registrant_status: 'terminated',
      listing_url: TERMINATED,
    });
    expect(calls.map((call) => call.url.pathname)).toEqual([
      REGISTRANTS_ZIP,
      PRIMARY.short_forms('7108'),
    ]);
    expect(result.snapshot_retrieved_at).toBe(warmed.snapshot_retrieved_at);
  });
  it.each([
    ['HTTP 404', () => new Response('missing', { status: 404 }), 1],
    [
      'HTTP 429',
      () =>
        new Response('Request rate too high', { status: 429, headers: { 'Retry-After': '60' } }),
      1,
    ],
    [
      'HTTP 503',
      () => new Response('unavailable', { status: 503, headers: { 'Retry-After': '60' } }),
      1,
    ],
    [
      'a network error, retried once',
      () => {
        throw new TypeError('Synthetic fetch failure');
      },
      2,
    ],
    ['a malformed archive', () => new Response('not zip bytes'), 1],
  ] as const)(
    'keeps the collection with unknown registrant status after %s on the status read',
    async (_label, failure, attempts) => {
      // Lowest retry jitter: the one retry starts before the read's 15-second bound.
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const { service, calls } = detailBoundary('short_forms', '7108', failure);
      const result = await settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      );
      expect(result.records).toHaveLength(1);
      expect(result.records[0]).not.toHaveProperty('registrant_status');
      expect(result.records[0]?.listing_url).toBe(ACTIVE);
      expect(result.notices).toContain(unknown(1, 1, UNREAD));
      expect(result.source_urls).toEqual([`https://efile.fara.gov${PRIMARY.short_forms('7108')}`]);
      expect(result).not.toHaveProperty('snapshot_source_urls');
      expect(result).not.toHaveProperty('snapshot_retrieved_at');
      expect(calls.map((call) => call.url.pathname)).toEqual([
        PRIMARY.short_forms('7108'),
        ...Array<string>(attempts).fill(REGISTRANTS_ZIP),
      ]);
    },
  );
  it.each([
    ['absent from the snapshot', registrant('9999', 'Other firm'), ABSENT],
    [
      'with disagreeing snapshot rows',
      registrant('7108', 'Firm A', '05/11/2022') + registrant('7108', 'Firm A'),
      CONFLICTING,
    ],
  ])('treats a registration %s as unknown registrant status', async (_label, rows, why) => {
    const { service } = detailBoundary('short_forms', '7108', () =>
      snapshotResponse('registrants', rows),
    );
    const result = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(result.records[0]).not.toHaveProperty('registrant_status');
    expect(result.records[0]?.listing_url).toBe(ACTIVE);
    expect(result.notices).toContain(unknown(1, 1, why));
    expect(result.snapshot_source_urls).toEqual([ZIP('Registrants')]);
  });
  it('joins duplicate snapshot rows that agree on status', async () => {
    const { service } = detailBoundary('foreign_principals', '5769', () =>
      snapshotResponse(
        'registrants',
        registrant('5769', 'Firm', '08/01/2008') + registrant('5769', 'Firm', '09/19/2006'),
      ),
    );
    const result = await settle(
      service.detail({ registration_number: '5769' }, signal(), deadline()),
    );
    expect(result.records[0]).toMatchObject({
      registrant_status: 'terminated',
      listing_url: TERMINATED,
    });
  });
  it.each([
    ['a full 45-second call deadline', TOOL_DEADLINE_MS, 15_000],
    ['a call deadline 10 seconds out', 10_000, 9_000],
  ] as const)(
    'ends a stalled status read at its own bound under %s, before the call deadline',
    async (_label, deadlineMs, boundMs) => {
      let exchange: AbortSignal | undefined;
      const { service, calls } = detailBoundary('short_forms', '7108', (init) => {
        exchange = init?.signal ?? undefined;
        return stalledBody(init);
      });
      const startedAt = Date.now();
      let settled = false;
      const pending = service
        .detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          startedAt + deadlineMs,
        )
        .finally(() => {
          settled = true;
        });
      await vi.advanceTimersByTimeAsync(boundMs - 1);
      expect(calls.map((call) => call.url.pathname)).toEqual([
        PRIMARY.short_forms('7108'),
        REGISTRANTS_ZIP,
      ]);
      expect(exchange?.aborted).toBe(false);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await turns(() => settled);
      expect(settled).toBe(true);
      expect(Date.now() - startedAt).toBe(boundMs);
      // The bound left the read's only waiter, so the shared load itself was aborted, not left running.
      expect(exchange?.aborted).toBe(true);
      const result = await pending;
      expect(result.records[0]).not.toHaveProperty('registrant_status');
      expect(result.records[0]?.listing_url).toBe(ACTIVE);
      expect(result.notices).toContain(unknown(1, 1, UNREAD));
    },
  );
  it.each([
    ['cold', false],
    ['warm', true],
  ] as const)(
    'sends no status read once the collection leaves no time before the reserve (%s snapshot)',
    async (_label, warm) => {
      // The collection answers 5 s after it starts, past the pacer gap, so a read would be seated at once.
      const { service, calls } = boundary((url) =>
        url.pathname.startsWith('/bulk/')
          ? snapshotResponse('registrants', firms)
          : new Promise<Response>((resolve) =>
              setTimeout(
                () => resolve(Response.json({ ROWSET: { ROW: liveRow('short_forms', '7108') } })),
                5_000,
              ),
            ),
      );
      if (warm) {
        await settle(service.search({ status: 'all' }, signal(), deadline()));
        await vi.advanceTimersByTimeAsync(10_000);
      }
      const before = calls.length;
      const startedAt = Date.now();
      // The collection lands at 5 s; the reserve takes the last second of a 6-second deadline.
      const result = await settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          startedAt + 6_000,
        ),
      );
      expect(calls.slice(before).map((call) => call.url.pathname)).toEqual([
        PRIMARY.short_forms('7108'),
      ]);
      expect(result.records).toHaveLength(1);
      if (warm) {
        expect(result.records[0]).toMatchObject({
          registrant_status: 'terminated',
          listing_url: TERMINATED,
        });
        expect(result.snapshot_source_urls).toEqual([ZIP('Registrants')]);
      } else {
        expect(result.records[0]).not.toHaveProperty('registrant_status');
        expect(result.records[0]?.listing_url).toBe(ACTIVE);
        expect(result.notices).toContain(unknown(1, 1, UNREAD));
        expect(result).not.toHaveProperty('snapshot_source_urls');
      }
    },
  );
  it('degrades only the waiter whose bound fires, leaving the shared load to a concurrent search', async () => {
    let release!: (response: Response) => void;
    let exchange: AbortSignal | undefined;
    const { service, calls } = detailBoundary('short_forms', '7108', (init) => {
      exchange = init?.signal ?? undefined;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    let settled = false;
    const detail = service
      .detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline())
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(1000);
    const search = service.search({ status: 'all' }, signal(), deadline());
    await vi.advanceTimersByTimeAsync(14_000);
    await turns(() => settled);
    const degraded = await detail;
    expect(degraded.notices).toContain(unknown(1, 1, UNREAD));
    expect(exchange?.aborted).toBe(false);
    release(snapshotResponse('registrants', firms));
    expect((await settle(search)).records).toHaveLength(4);
    expect(calls.map((call) => call.url.pathname)).toEqual([
      PRIMARY.short_forms('7108'),
      REGISTRANTS_ZIP,
    ]);
  });
  it.each([
    ['cancellation', new DOMException('Synthetic cancelled', 'AbortError')],
    ['its call deadline', new DOMException('Synthetic call deadline', 'TimeoutError')],
  ])(
    'fails, never degrades, when the caller signal aborts with %s during the status read',
    async (_label, reason) => {
      const controller = new AbortController();
      let exchange: AbortSignal | undefined;
      const { service, calls } = detailBoundary('short_forms', '7108', (init) => {
        exchange = init?.signal ?? undefined;
        controller.abort(reason);
        return new Promise((_resolve, reject) =>
          exchange?.addEventListener('abort', () => reject(exchange?.reason), { once: true }),
        );
      });
      await expect(
        settle(
          service.detail(
            { detail: 'short_forms', registration_number: '7108' },
            controller.signal,
            deadline(),
          ),
        ),
      ).rejects.toBe(reason);
      expect(exchange?.aborted).toBe(true);
      expect(calls).toHaveLength(2);
    },
  );
  it('fails on a programmer error from the status read instead of degrading', async () => {
    const error = new Error('Synthetic snapshot programmer failure');
    const { service } = detailBoundary('short_forms', '7108', () => {
      throw error;
    });
    await expect(
      settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      ),
    ).rejects.toBe(error);
  });
  it.each([
    ['foreign_principals', 'foreign-principal'],
    ['short_forms', 'short-form'],
  ] as const)(
    'points an empty active %s collection to status all, naming a terminated registration',
    async (detail, noun) => {
      const { service, calls } = boundary((url) =>
        url.pathname.startsWith('/bulk/')
          ? snapshotResponse('registrants', firms)
          : Response.json({ ROWSET: '' }),
      );
      const terminated = await settle(
        service.detail({ detail, registration_number: '5926' }, signal(), deadline()),
      );
      expect(terminated.records).toEqual([]);
      expect(terminated.notices).toEqual([
        'An empty FARA detail collection does not establish that the registration never existed.',
        `Registration 5926 has no active ${noun} records; status all also returns terminated ones. The registration is terminated in the daily registrant snapshot.`,
      ]);
      const active = await settle(
        service.detail({ detail, registration_number: '7795' }, signal(), deadline()),
      );
      expect(active.notices).toEqual([
        'An empty FARA detail collection does not establish that the registration never existed.',
        `Registration 7795 has no active ${noun} records; status all also returns terminated ones.`,
      ]);
      expect(calls.map((call) => call.url.pathname)).toEqual([
        PRIMARY[detail]('5926'),
        REGISTRANTS_ZIP,
        PRIMARY[detail]('7795'),
      ]);
    },
  );
  it.each([
    ['an unread snapshot', () => new Response('missing', { status: 404 }), UNREAD],
    [
      'a registration absent from the snapshot',
      () => snapshotResponse('registrants', registrant('1', 'Other firm')),
      'it is absent from the daily registrant snapshot',
    ],
    [
      'disagreeing snapshot rows',
      () =>
        snapshotResponse(
          'registrants',
          registrant('5926', 'Firm C', '12/31/2017') + registrant('5926', 'Firm C'),
        ),
      'its rows in the daily registrant snapshot disagree on status',
    ],
  ] as const)(
    'joins the unknown registrant status into the empty active note after %s',
    async (_label, snapshot, why) => {
      const { service } = boundary((url) =>
        url.pathname.startsWith('/bulk/') ? snapshot() : Response.json({ ROWSET: '' }),
      );
      const result = await settle(
        service.detail({ registration_number: '5926' }, signal(), deadline()),
      );
      expect(result.notices).toEqual([
        'An empty FARA detail collection does not establish that the registration never existed.',
        `Registration 5926 has no active foreign-principal records; status all also returns terminated ones. Its registrant status is unknown: ${why}.`,
      ]);
    },
  );
  it.each([
    ['foreign_principals', 'terminated'],
    ['short_forms', 'all'],
    ['documents', undefined],
  ] as const)(
    'spends no status read on an empty %s collection under status %s',
    async (detail, status) => {
      const { service, calls } = boundary(() => Response.json({ ROWSET: '' }));
      const result = await settle(
        service.detail(
          { detail, registration_number: '5926', ...(status && { status }) },
          signal(),
          deadline(),
        ),
      );
      expect(result.notices).toEqual([
        'An empty FARA detail collection does not establish that the registration never existed.',
      ]);
      expect(calls.every((call) => call.url.pathname.startsWith('/api/'))).toBe(true);
      expect(result).not.toHaveProperty('snapshot_source_urls');
    },
  );
});

describe('detail document filtering (#33)', () => {
  /** Representative live RegDocs rows captured from registrations 6170, 3712, and 7108 plus open corpus labels. */
  const captured6170Rows = [
    {
      DATE_STAMPED: '2026-12-08T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: '',
      DOCUMENT_TYPE: 'Amendment',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Amendment-20261208-18.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
    },
    {
      DATE_STAMPED: '2026-10-06T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: 'CONGO, DEMOCRATIC REPUBLIC OF THE',
      DOCUMENT_TYPE: 'Exhibit AB',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Exhibit-AB-20261006-6.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: 'Gecamines SA',
    },
    {
      DATE_STAMPED: '2026-05-13T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: 'KOREA, SOUTH',
      DOCUMENT_TYPE: 'Exhibit AB',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Exhibit-AB-20260513-5.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: 'Embassy of the Republic of Korea in the USA',
    },
    {
      DATE_STAMPED: '2025-12-23T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: 'QATAR',
      DOCUMENT_TYPE: 'Exhibit AB',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Exhibit-AB-20251223-142.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: 'Embassy of the State of Qatar',
    },
    {
      DATE_STAMPED: '2023-03-01T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: 'QATAR',
      DOCUMENT_TYPE: 'Exhibit AB',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Exhibit-AB-20230301-120.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: 'Embassy of the State of Qatar',
    },
    {
      DATE_STAMPED: '2018-07-13T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: 'QATAR',
      DOCUMENT_TYPE: 'Informational Materials',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Informational-Materials-20180713-21.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: 'Embassy of the State of Qatar',
    },
    {
      DATE_STAMPED: '2017-12-20T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: 'QATAR',
      DOCUMENT_TYPE: 'Informational Materials',
      REGISTRANT_NAME: 6170,
      URL: 'https://efile.fara.gov/docs/6170-Informational-Materials-20171220-631.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: 'Embassy of the State of Qatar',
    },
    {
      DATE_STAMPED: '2016-01-01T00:00:00',
      REGISTRATION_NUMBER: 6170,
      DOCUMENT_TYPE: 'Exhibit D',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Exhibit-D-20160101-1.pdf',
    },
    {
      DATE_STAMPED: '2015-01-01T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: null,
      DOCUMENT_TYPE: 'Supplemental Statement',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Supplemental-Statement-20150101-1.pdf',
    },
  ];
  const captured3712Rows = [
    {
      DATE_STAMPED: '1995-07-20T00:00:00',
      REGISTRATION_NUMBER: 3712,
      FOREIGN_PRINCIPAL_COUNTRY: '',
      DOCUMENT_TYPE: 'Dissemination Report',
      REGISTRANT_NAME: 'VERNER, LIIPFERT, BERNHARD, MCPHERSON & HAND, CHARTERED',
      URL: 'https://efile.fara.gov/docs/3712-Dissemination-Report-19950720-E89WKJ03.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
    },
    {
      DATE_STAMPED: '1995-06-16T00:00:00',
      REGISTRATION_NUMBER: 3712,
      FOREIGN_PRINCIPAL_COUNTRY: '',
      DOCUMENT_TYPE: 'Dissemination Report',
      REGISTRANT_NAME: 'VERNER, LIIPFERT, BERNHARD, MCPHERSON & HAND, CHARTERED',
      URL: 'https://efile.fara.gov/docs/3712-Dissemination-Report-19950616-E89WBW03.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
    },
    {
      DATE_STAMPED: '1985-12-01T00:00:00',
      REGISTRATION_NUMBER: 3712,
      FOREIGN_PRINCIPAL_COUNTRY: '',
      DOCUMENT_TYPE: 'Exhibit C',
      REGISTRANT_NAME: 'VERNER, LIIPFERT, BERNHARD, MCPHERSON & HAND, CHARTERED',
      URL: 'https://efile.fara.gov/docs/3712-Exhibit-C-19851201-D12MA001.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
    },
    {
      DATE_STAMPED: '1985-01-01T00:00:00',
      REGISTRATION_NUMBER: 3712,
      FOREIGN_PRINCIPAL_COUNTRY: '',
      DOCUMENT_TYPE: 'Conflict Provision',
      REGISTRANT_NAME: 'VERNER, LIIPFERT, BERNHARD, MCPHERSON & HAND, CHARTERED',
      URL: 'https://efile.fara.gov/docs/3712-Conflict-Provision-19850101-1.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
    },
  ];
  const docsBoundary = (
    rows: Record<string, unknown>[],
    registrantRows = registrant('6170', 'Mercury Public Affairs, LLC') +
      registrant('3712', 'Verner Liipfert', '01/01/2003'),
  ) =>
    boundary((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? snapshotResponse('registrants', registrantRows)
        : url.pathname.includes('ForeignPrincipals')
          ? (() => {
              throw new Error('Unexpected foreign_principals snapshot fetch');
            })()
          : Response.json({ ROWSET: { ROW: rows } }),
    );

  it('characterization: preserves bulk-snapshot country trimming and validation in foreign_principals search', async () => {
    const { service } = boundary((url) =>
      url.pathname.includes('ForeignPrincipals')
        ? snapshotResponse(
            'foreign_principals',
            principal('6170', 'Embassy of Korea', 'KOREA SOUTH'),
          )
        : snapshotResponse('registrants', registrant('6170', 'Mercury Public Affairs, LLC')),
    );
    const matched = await settle(
      service.search(
        { entity: 'foreign_principals', country: '  korea south  ' },
        signal(),
        deadline(),
      ),
    );
    expect(matched.records).toHaveLength(1);
    expect(matched.records[0]?.country).toBe('KOREA SOUTH');
    await expect(
      settle(
        service.search(
          { entity: 'foreign_principals', country: 'KOREA, SOUTH' },
          signal(),
          deadline(),
        ),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_filter' } });
  });

  it('filters detail documents by country and document_type conjunctively and individually without bulk principal fetch', async () => {
    const { service, calls } = docsBoundary(captured6170Rows);
    const combined = await settle(
      service.detail(
        {
          detail: 'documents',
          registration_number: '6170',
          country: '  qatar  ',
          document_type: '  exhibit ab  ',
        },
        signal(),
        deadline(),
      ),
    );
    expect(combined.records.map((row) => row.document_url)).toEqual([
      'https://efile.fara.gov/docs/6170-Exhibit-AB-20251223-142.pdf',
      'https://efile.fara.gov/docs/6170-Exhibit-AB-20230301-120.pdf',
    ]);
    expect(combined.records.every((row) => row.registrant_status === 'active')).toBe(true);
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/api/v1/RegDocs/json/6170',
      REGISTRANTS_ZIP,
    ]);

    const qatarAll = await settle(
      service.detail(
        { detail: 'documents', registration_number: '6170', country: 'QATAR' },
        signal(),
        deadline(),
      ),
    );
    expect(qatarAll.records.map((row) => row.document_type)).toEqual([
      'Exhibit AB',
      'Exhibit AB',
      'Informational Materials',
      'Informational Materials',
    ]);

    const koreaPunctuated = await settle(
      service.detail(
        { detail: 'documents', registration_number: '6170', country: 'korea, south' },
        signal(),
        deadline(),
      ),
    );
    expect(koreaPunctuated.records).toHaveLength(1);
    expect(koreaPunctuated.records[0]?.country).toBe('KOREA, SOUTH');

    const congoPunctuated = await settle(
      service.detail(
        {
          detail: 'documents',
          registration_number: '6170',
          country: 'CONGO, DEMOCRATIC REPUBLIC OF THE',
        },
        signal(),
        deadline(),
      ),
    );
    expect(congoPunctuated.records).toHaveLength(1);
    expect(congoPunctuated.records[0]?.country).toBe('CONGO, DEMOCRATIC REPUBLIC OF THE');
  });

  it.each([
    ['Dissemination Report', 2],
    ['  exhibit c  ', 1],
    ['CONFLICT PROVISION', 1],
  ] as const)(
    'supports open upstream document_type labels (%s) and requires exact match',
    async (docType, expectedCount) => {
      const { service } = docsBoundary(captured3712Rows);
      const matched = await settle(
        service.detail(
          { detail: 'documents', registration_number: '3712', document_type: docType },
          signal(),
          deadline(),
        ),
      );
      expect(matched.records).toHaveLength(expectedCount);
      expect(matched.records.every((row) => row.registrant_status === 'terminated')).toBe(true);
      const partial = await settle(
        service.detail(
          { detail: 'documents', registration_number: '3712', document_type: 'Exhibit' },
          signal(),
          deadline(),
        ),
      );
      expect(partial.records).toEqual([]);
    },
  );

  it('normalizes blank country and document_type to omitted in detail mode', async () => {
    const { service } = docsBoundary(captured6170Rows);
    const all = await settle(
      service.detail(
        { detail: 'documents', registration_number: '6170', country: '   ', document_type: '' },
        signal(),
        deadline(),
      ),
    );
    expect(all.records).toHaveLength(captured6170Rows.length);
  });

  it.each([
    ['foreign_principals', { country: 'QATAR' }],
    ['foreign_principals', { document_type: 'Exhibit AB' }],
    ['short_forms', { country: 'QATAR' }],
    ['short_forms', { document_type: 'Short-Form' }],
  ] as const)('rejects %s detail with %j before I/O', async (detail, extra) => {
    const { service, calls } = boundary(() => {
      throw new Error('Unexpected I/O');
    });
    await expect(
      service.detail({ detail, registration_number: '6170', ...extra }, signal(), deadline()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_filter' } });
    expect(calls).toEqual([]);
  });

  it('emits a factual filtered-empty notice and spends 0 snapshot requests when filters eliminate all fetched documents', async () => {
    const { service, calls } = docsBoundary(captured6170Rows);
    const withCountry = await settle(
      service.detail(
        {
          detail: 'documents',
          registration_number: '6170',
          document_type: 'Amendment',
          country: 'QATAR',
        },
        signal(),
        deadline(),
      ),
    );
    expect(withCountry.records).toEqual([]);
    expect(withCountry.notices).toHaveLength(1);
    expect(withCountry.notices[0]).toContain('Registration 6170');
    expect(withCountry.notices[0]).toContain(`${captured6170Rows.length} documents`);
    expect(withCountry.notices[0]).toContain('Exhibit AB');
    expect(withCountry.notices[0]).toContain('KOREA, SOUTH');
    expect(withCountry.notices.join(' ')).not.toContain('never existed');
    expect(withCountry).not.toHaveProperty('snapshot_source_urls');

    const docTypeOnly = await settle(
      service.detail(
        { detail: 'documents', registration_number: '6170', document_type: 'Nonexistent Label' },
        signal(),
        deadline(),
      ),
    );
    expect(docTypeOnly.records).toEqual([]);
    expect(docTypeOnly.notices).toHaveLength(1);
    expect(docTypeOnly.notices[0]).toContain('Registration 6170');
    expect(docTypeOnly.notices[0]).toContain(`${captured6170Rows.length} documents`);
    expect(docTypeOnly.notices[0]).not.toContain('principal-scoped');
    expect(docTypeOnly.notices.join(' ')).not.toContain('never existed');
    expect(calls.every((call) => call.url.pathname === '/api/v1/RegDocs/json/6170')).toBe(true);

    // Singular count ("1 document") when upstream has exactly one row.
    const singleDoc = docsBoundary([captured6170Rows[0]!]);
    const singleFiltered = await settle(
      singleDoc.service.detail(
        { detail: 'documents', registration_number: '6170', document_type: 'Exhibit AB' },
        signal(),
        deadline(),
      ),
    );
    expect(singleFiltered.notices).toEqual([
      'Registration 6170 has 1 document, none matching document_type "Exhibit AB"; omit the filter to inspect the full document list.',
    ]);
    expect(singleDoc.calls.map((call) => call.url.pathname)).toEqual(['/api/v1/RegDocs/json/6170']);
  });

  it('preserves the truly-empty notice when upstream ROWSET is empty even with filters set', async () => {
    const { service, calls } = boundary(() => Response.json({ ROWSET: '' }));
    const result = await settle(
      service.detail(
        {
          detail: 'documents',
          registration_number: '9999',
          country: 'QATAR',
          document_type: 'Exhibit AB',
        },
        signal(),
        deadline(),
      ),
    );
    expect(result.records).toEqual([]);
    expect(result.notices).toEqual([
      'An empty FARA detail collection does not establish that the registration never existed.',
    ]);
    expect(calls.map((call) => call.url.pathname)).toEqual(['/api/v1/RegDocs/json/9999']);
  });
});

describe('detail registrant status cooldown (#30)', () => {
  const zipCalls = (calls: { url: URL }[]) =>
    calls.filter((call) => call.url.pathname === REGISTRANTS_ZIP).length;
  it.each([
    ['HTTP 404', () => new Response('missing', { status: 404 }), 1],
    ['HTTP 503', () => new Response('unavailable', { status: 503 }), 2],
    ['HTTP 429', () => new Response('rate limited', { status: 429 }), 2],
    [
      'network error',
      () => {
        throw new TypeError('Synthetic fetch failure');
      },
      2,
    ],
    ['malformed ZIP', () => new Response('not zip bytes'), 1],
    ['malformed XML', () => xmlResponse('Registrants', '<REGISTRANTS><BROKEN></REGISTRANTS>'), 1],
  ] as const)(
    'skips registrant snapshot for 60 s after %s and recovers on expiry',
    async (_label, failure, firstZipAttempts) => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      let failing = true;
      const { service, calls } = detailBoundary('short_forms', '7108', () =>
        failing ? failure() : snapshotResponse('registrants', firms),
      );
      const first = await settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      );
      const failedAt = Date.now();
      expect(first.notices).toContain(unknown(1, 1, UNREAD));
      expect(zipCalls(calls)).toBe(firstZipAttempts);

      // Just before 60 s expiry: 0 ZIP requests, 0 extra pacer slots.
      failing = false;
      vi.setSystemTime(failedAt + 59_999);
      const beforeZipCount = zipCalls(calls);
      const second = await settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      );
      expect(second.notices).toContain(unknown(1, 1, UNREAD));
      expect(second.records[0]).not.toHaveProperty('registrant_status');
      expect(zipCalls(calls)).toBe(beforeZipCount);

      // At 60 s expiry: retries ZIP, caches snapshot, attaches registrant_status.
      vi.setSystemTime(failedAt + 60_000);
      const third = await settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      );
      expect(third.records[0]).toMatchObject({
        registrant_status: 'terminated',
        listing_url: TERMINATED,
      });
      expect(zipCalls(calls)).toBe(beforeZipCount + 1);
    },
  );

  it('arms a fresh 60 s cooldown when the post-expiry retry also fails', async () => {
    const { service, calls } = detailBoundary(
      'short_forms',
      '7108',
      () => new Response('missing', { status: 404 }),
    );
    await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    const firstFailedAt = Date.now();
    vi.setSystemTime(firstFailedAt + 60_000);
    await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    const secondFailedAt = Date.now();
    expect(zipCalls(calls)).toBe(2);
    vi.setSystemTime(secondFailedAt + 30_000);
    await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(zipCalls(calls)).toBe(2);
  });

  it('arms a 60 s cooldown after a sole-waiter 15 s stalled body', async () => {
    let stall = true;
    const { service, calls } = detailBoundary('short_forms', '7108', (init) =>
      stall ? stalledBody(init) : snapshotResponse('registrants', firms),
    );
    const first = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    const stalledAt = Date.now();
    expect(first.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);

    stall = false;
    vi.setSystemTime(stalledAt + 59_999);
    const degraded = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(degraded.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);

    vi.setSystemTime(stalledAt + 60_000);
    const recovered = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(recovered.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(2);
  });

  it('degrades empty active collections during cooldown with 0 ZIP requests and the unread emptyActiveNote', async () => {
    const { service, calls } = boundary((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? new Response('missing', { status: 404 })
        : Response.json({ ROWSET: '' }),
    );
    const first = await settle(
      service.detail({ registration_number: '5926' }, signal(), deadline()),
    );
    expect(first.notices).toContain(
      `Registration 5926 has no active foreign-principal records; status all also returns terminated ones. Its registrant status is unknown: ${UNREAD}.`,
    );
    expect(zipCalls(calls)).toBe(1);
    const second = await settle(
      service.detail({ registration_number: '5926' }, signal(), deadline()),
    );
    expect(second.notices).toEqual(first.notices);
    expect(zipCalls(calls)).toBe(1);
  });

  it.each([
    [503, 'delta 120 s', () => '120', 120_000],
    [429, 'delta 120 s', () => '120', 120_000],
    [503, 'floor at 60 s for delta 20 s', () => '20', 60_000],
    [429, 'floor at 60 s for delta 20 s', () => '20', 60_000],
    [503, 'cap at 300 s for delta 600 s', () => '600', 300_000],
    [429, 'cap at 300 s for delta 600 s', () => '600', 300_000],
    [503, 'HTTP-date +180 s', (now: number) => new Date(now + 180_000).toUTCString(), 180_000],
    [429, 'HTTP-date +180 s', (now: number) => new Date(now + 180_000).toUTCString(), 180_000],
    [503, 'past HTTP-date falls back to 60 s', () => 'Sat, 24 Oct 2026 00:00:00 GMT', 60_000],
    [503, 'unparseable Retry-After falls back to 60 s', () => 'not-a-date', 60_000],
    [404, 'non-429/503 ignores Retry-After 180 s and uses 60 s', () => '180', 60_000],
  ] as const)('HTTP %s %s', async (status, _label, makeHeader, expectedCooldownMs) => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let failing = true;
    let responseAt = 0;
    const { service, calls } = detailBoundary('short_forms', '7108', () => {
      if (!failing) return snapshotResponse('registrants', firms);
      responseAt = Date.now();
      return new Response('err', {
        status,
        headers: { 'Retry-After': makeHeader(responseAt) },
      });
    });
    await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    const finishedAt = Date.now();
    const zipCallsAfterFirst = zipCalls(calls);
    failing = false;
    // HTTP-date truncates to whole seconds; measure from the response timestamp for Retry-After windows.
    const baseAt =
      expectedCooldownMs > 60_000 ? Math.floor(responseAt / 1_000) * 1_000 : finishedAt;
    vi.setSystemTime(baseAt + expectedCooldownMs - 1_500);
    const during = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(during.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(zipCallsAfterFirst);

    vi.setSystemTime(finishedAt + expectedCooldownMs + 1_000);
    const after = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(after.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(zipCallsAfterFirst + 1);
  });

  it('never shortens an already-longer cooldown when a subsequent search load fails with 404', async () => {
    let zipMode: '503' | '404' | 'ok' = '503';
    const { service, calls } = detailBoundary('short_forms', '7108', () =>
      zipMode === '503'
        ? new Response('busy', { status: 503, headers: { 'Retry-After': '180' } })
        : zipMode === '404'
          ? new Response('missing', { status: 404 })
          : snapshotResponse('registrants', firms),
    );
    await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    const armedAt = Date.now();
    // 10 s later, search() fails with 404 (60 s default): must not shorten the 180 s window.
    zipMode = '404';
    vi.setSystemTime(armedAt + 10_000);
    await expect(settle(service.search({}, signal(), deadline()))).rejects.toMatchObject({
      data: { reason: 'snapshot_unavailable' },
    });
    const zipCount = zipCalls(calls);
    zipMode = 'ok';
    vi.setSystemTime(armedAt + 100_000);
    const stillCooling = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(stillCooling.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(zipCount);
  });

  it('arms cooldown when detail 15 s bound aborts mid-retry-sleep after HTTP 503 with Retry-After', async () => {
    let failing = true;
    const { service, calls } = detailBoundary('short_forms', '7108', () =>
      failing
        ? new Response('unavailable', { status: 503, headers: { 'Retry-After': '25' } })
        : snapshotResponse('registrants', firms),
    );
    const first = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    const abortedAt = Date.now();
    expect(first.notices).toContain(unknown(1, 1, UNREAD));
    // Attempt 1 returned 503 Retry-After: 25 s; 15 s bound aborted mid-sleep before attempt 2.
    expect(zipCalls(calls)).toBe(1);

    failing = false;
    vi.setSystemTime(abortedAt + 59_999);
    const during = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(during.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);

    vi.setSystemTime(abortedAt + 60_000);
    const after = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(after.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(2);
  });

  it('does not arm cooldown when budget is exhausted before reserve (budgetMs <= 0)', async () => {
    const { service, calls } = boundary((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? snapshotResponse('registrants', firms)
        : new Promise<Response>((resolve) =>
            setTimeout(
              () => resolve(Response.json({ ROWSET: { ROW: liveRow('short_forms', '7108') } })),
              5_000,
            ),
          ),
    );
    const first = await settle(
      service.detail(
        { detail: 'short_forms', registration_number: '7108' },
        signal(),
        Date.now() + 6_000,
      ),
    );
    expect(first.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(0);
    const second = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(second.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(1);
  });

  it('does not arm cooldown on a reserve-clamped status read budget', async () => {
    let stall = true;
    const clamped = detailBoundary('short_forms', '7108', (init) =>
      stall ? stalledBody(init) : snapshotResponse('registrants', firms),
    );
    const clampedResult = await settle(
      clamped.service.detail(
        { detail: 'short_forms', registration_number: '7108' },
        signal(),
        Date.now() + 10_000,
      ),
    );
    expect(clampedResult.notices).toContain(unknown(1, 1, UNREAD));
    stall = false;
    const afterClamped = await settle(
      clamped.service.detail(
        { detail: 'short_forms', registration_number: '7108' },
        signal(),
        deadline(),
      ),
    );
    expect(afterClamped.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(clamped.calls)).toBe(2);
  });

  it('does not arm cooldown when caller cancels during status read', async () => {
    const controller = new AbortController();
    const reason = new DOMException('Cancelled', 'AbortError');
    let cancelOnce = true;
    const { service, calls } = detailBoundary('short_forms', '7108', (init) => {
      if (!cancelOnce) return snapshotResponse('registrants', firms);
      cancelOnce = false;
      controller.abort(reason);
      return stalledBody(init);
    });
    await expect(
      settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          controller.signal,
          deadline(),
        ),
      ),
    ).rejects.toBe(reason);
    const next = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(next.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(2);
  });

  it('does not arm cooldown when call deadline expires during status read', async () => {
    const deadlines: AbortController[] = [];
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      if (ms === TOOL_DEADLINE_MS) deadlines.push(controller);
      return controller.signal;
    });
    let expireOnce = true;
    const { service, calls } = detailBoundary('short_forms', '7108', (init) => {
      if (!expireOnce) return snapshotResponse('registrants', firms);
      expireOnce = false;
      for (const dl of deadlines) dl.abort(new DOMException('Call deadline', 'TimeoutError'));
      return stalledBody(init);
    });
    await expect(
      settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      ),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    timeoutSpy.mockRestore();
    const next = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(next.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(2);
  });

  it('does not arm cooldown when detail times out while a concurrent search holds SingleFlight', async () => {
    let firstZip = true;
    const { service } = detailBoundary('short_forms', '7108', (init) => {
      if (firstZip) {
        firstZip = false;
        return new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          }),
        );
      }
      return snapshotResponse('registrants', firms);
    });
    let detailDone = false;
    const detailCall = service
      .detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline())
      .finally(() => {
        detailDone = true;
      });
    await vi.advanceTimersByTimeAsync(1_000);
    // Join with search(), then let detail's 15 s bound fire while search still holds the flight.
    const searchController = new AbortController();
    const searchCall = service
      .search({ status: 'all' }, searchController.signal, deadline())
      .catch((error) => error);
    await vi.advanceTimersByTimeAsync(14_000);
    await turns(() => detailDone);
    const degraded = await detailCall;
    expect(degraded.notices).toContain(unknown(1, 1, UNREAD));
    // Cancel the search so the snapshot stays uncached — cooldown must still be unarmed!
    searchController.abort(new DOMException('Cancelled', 'AbortError'));
    await searchCall;
    const retry = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(retry.records[0]?.registrant_status).toBe('terminated');
  });

  it('does not arm cooldown when bound fires before pacer dispatches the bulk fetch', async () => {
    // Queue 4 live calls ahead of the status read so 4 * 4.1 s = 16.4 s > 15 s status bound.
    const { service, calls } = boundary((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? snapshotResponse('registrants', firms)
        : url.pathname.includes('/RegDocs/')
          ? Response.json({ ROWSET: '' })
          : Response.json({ ROWSET: { ROW: liveRow('short_forms', '7108') } }),
    );
    const detailCall = service.detail(
      { detail: 'short_forms', registration_number: '7108' },
      signal(),
      deadline(),
    );
    // Enqueue 4 empty RegDocs live calls right after call 0 starts, before detailCall's status read enters pacer.
    const queued = [1, 2, 3, 4].map((n) =>
      service.detail({ detail: 'documents', registration_number: String(n) }, signal(), deadline()),
    );
    const [first] = await settle(Promise.all([detailCall, ...queued]));
    expect(first.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(0);
    // Cooldown must NOT be armed: the next detail call reads the ZIP immediately and succeeds.
    const next = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(next.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(1);
  });

  it('does not arm cooldown on a programmer error during status read', async () => {
    let failOnce = true;
    const boom = new Error('Synthetic programmer failure');
    const { service } = detailBoundary('short_forms', '7108', () => {
      if (failOnce) {
        failOnce = false;
        throw boom;
      }
      return snapshotResponse('registrants', firms);
    });
    await expect(
      settle(
        service.detail(
          { detail: 'short_forms', registration_number: '7108' },
          signal(),
          deadline(),
        ),
      ),
    ).rejects.toBe(boom);
    const next = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(next.records[0]?.registrant_status).toBe('terminated');
  });

  it('lets search() ignore and clear detail cooldown, and arms detail cooldown when search() fails', async () => {
    let zipOk = false;
    const { service, calls } = detailBoundary('short_forms', '7108', () =>
      zipOk ? snapshotResponse('registrants', firms) : new Response('missing', { status: 404 }),
    );
    // 1. Failed search() arms detail cooldown.
    await expect(settle(service.search({}, signal(), deadline()))).rejects.toMatchObject({
      data: { reason: 'snapshot_unavailable' },
    });
    expect(zipCalls(calls)).toBe(1);
    const degraded = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(degraded.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);

    // 2. search() ignores detail cooldown and succeeds, clearing the cooldown and warming the cache.
    zipOk = true;
    const searched = await settle(service.search({}, signal(), deadline()));
    expect(searched.records.length).toBeGreaterThan(0);
    expect(zipCalls(calls)).toBe(2);

    // 3. Subsequent detail() reads the warm cache with 0 new ZIP requests.
    const enriched = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(enriched.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(2);
  });

  it('skips status read without arming cooldown when pacer.cooldown.remainingMs >= budgetMs, and proceeds when smaller', async () => {
    let rateLimitSeconds = 20;
    let trigger429 = true;
    const { service, calls } = boundary((url) => {
      if (url.pathname === REGISTRANTS_ZIP) return snapshotResponse('registrants', firms);
      if (trigger429 && url.pathname.endsWith('/9999')) {
        trigger429 = false;
        return new Response('Request rate too high', {
          status: 429,
          headers: { 'Retry-After': String(rateLimitSeconds) },
        });
      }
      /**
       * Primary call for 7108 takes 5 s (> 4.1 s minStartGapMs) so queued call 9999 dispatches
       * immediately when 7108's primary finishes, closing the shared pacer cooldown before registrantsWithin().
       */
      return new Promise<Response>((resolve) =>
        setTimeout(
          () => resolve(Response.json({ ROWSET: { ROW: liveRow('short_forms', '7108') } })),
          5_000,
        ),
      );
    });

    // Side 1: pacer.cooldown.remainingMs (20 s) >= budgetMs (15 s) -> degrades with 0 ZIP calls, does NOT arm registrantsCooldownUntilMs.
    const detail1 = service.detail(
      { detail: 'short_forms', registration_number: '7108' },
      signal(),
      deadline(),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const rateLimitedCall = service
      .detail({ registration_number: '9999' }, signal(), Date.now() + 6_000)
      .catch((error) => error);
    const [res1, err1] = await settle(Promise.all([detail1, rateLimitedCall]));
    expect(err1).toMatchObject({ data: { reason: 'source_rate_limited' } });
    expect(res1.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(0);

    // Advance 20 s so pacer.cooldown opens; registrantsCooldownUntilMs must NOT have been armed (60 s has NOT elapsed!).
    vi.setSystemTime(Date.now() + 20_000);
    // Side 2: pacer.cooldown.remainingMs (10 s) < budgetMs (15 s) -> waits for gate and succeeds!
    rateLimitSeconds = 10;
    trigger429 = true;
    const detail2 = service.detail(
      { detail: 'short_forms', registration_number: '7108' },
      signal(),
      deadline(),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const rateLimitedCall2 = service
      .detail({ registration_number: '9999' }, signal(), Date.now() + 6_000)
      .catch((error) => error);
    const [res2, err2] = await settle(Promise.all([detail2, rateLimitedCall2]));
    expect(err2).toMatchObject({ data: { reason: 'source_rate_limited' } });
    expect(res2.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(calls)).toBe(1);
  });

  it('does not arm cooldown on pacer_shed when the pacer queue is full', async () => {
    let releaseBlocker!: (response: Response) => void;
    const { service, calls } = boundary((url) => {
      if (url.pathname === REGISTRANTS_ZIP) return snapshotResponse('registrants', firms);
      if (url.pathname.endsWith('/100'))
        return new Promise<Response>((resolve) => {
          releaseBlocker = resolve;
        });
      return Response.json({ ROWSET: '' });
    });
    // Hold the single concurrency slot, fill maxQueueDepth (32), then search('registrants') gets pacer_shed.
    const fillerController = new AbortController();
    const blocker = service.detail(
      { detail: 'documents', registration_number: '100' },
      signal(),
      Date.now() + 200_000,
    );
    await vi.advanceTimersByTimeAsync(0);
    const fillers = Array.from({ length: 32 }, (_, i) =>
      service
        .detail(
          { detail: 'documents', registration_number: String(200 + i) },
          fillerController.signal,
          Date.now() + 200_000,
        )
        .catch(() => undefined),
    );
    await expect(service.search({}, signal(), Date.now() + 200_000)).rejects.toMatchObject({
      data: { reason: 'pacer_shed' },
    });
    expect(zipCalls(calls)).toBe(0);
    // Abort queued fillers and release blocker, then verify cooldown was NOT armed.
    fillerController.abort(new DOMException('Done', 'AbortError'));
    releaseBlocker(Response.json({ ROWSET: '' }));
    await settle(Promise.all([blocker, ...fillers]));
    const { service: detailSvc, calls: detailCalls } = detailBoundary('short_forms', '7108', () =>
      snapshotResponse('registrants', firms),
    );
    const recovered = await settle(
      detailSvc.detail(
        { detail: 'short_forms', registration_number: '7108' },
        signal(),
        deadline(),
      ),
    );
    expect(recovered.records[0]?.registrant_status).toBe('terminated');
    expect(zipCalls(detailCalls)).toBe(1);
  });

  it('arms cooldown when attempt 1 gets HTTP 503 and retry attempt 2 hits pacer_shed', async () => {
    let releaseBlocker!: (response: Response) => void;
    const fillerController = new AbortController();
    const fillers: Promise<unknown>[] = [];
    let blocker: Promise<unknown> | undefined;
    let firstZip = true;
    const { service, calls } = boundary((url) => {
      if (url.pathname === REGISTRANTS_ZIP) {
        if (firstZip) {
          firstZip = false;
          // Fill the pacer queue during the 10 s retry backoff so attempt 2 hits pacer_shed.
          setTimeout(() => {
            blocker = service
              .detail(
                { detail: 'documents', registration_number: '100' },
                signal(),
                Date.now() + 200_000,
              )
              .catch(() => undefined);
            setTimeout(() => {
              for (let i = 0; i < 32; i++) {
                fillers.push(
                  service
                    .detail(
                      { detail: 'documents', registration_number: String(200 + i) },
                      fillerController.signal,
                      Date.now() + 200_000,
                    )
                    .catch(() => undefined),
                );
              }
            }, 10);
          }, 4_500);
          return new Response('unavailable', { status: 503 });
        }
        return snapshotResponse('registrants', firms);
      }
      if (url.pathname.endsWith('/100'))
        return new Promise<Response>((resolve) => {
          releaseBlocker = resolve;
        });
      if (url.pathname.endsWith('/7108'))
        return Response.json({ ROWSET: { ROW: liveRow('short_forms', '7108') } });
      return Response.json({ ROWSET: '' });
    });
    await expect(settle(service.search({}, signal(), Date.now() + 200_000))).rejects.toMatchObject({
      data: { reason: 'pacer_shed' },
    });
    expect(zipCalls(calls)).toBe(1);
    fillerController.abort(new DOMException('Done', 'AbortError'));
    releaseBlocker(Response.json({ ROWSET: '' }));
    await settle(Promise.all([blocker, ...fillers]));
    vi.setSystemTime(Date.now() + 5_000);
    const degraded = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(degraded.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);
  });

  it('arms cooldown when a reserve-clamped detail budget aborts mid-retry-sleep after HTTP 503 Retry-After', async () => {
    let zipAttempt = 0;
    const { service, calls } = detailBoundary('short_forms', '7108', () => {
      zipAttempt += 1;
      return zipAttempt === 1
        ? new Response('unavailable', { status: 503, headers: { 'Retry-After': '25' } })
        : snapshotResponse('registrants', firms);
    });
    // Reserve-clamped budget: 9_000 - 1_000 = 8_000 ms (< 15_000 ms STATUS_READ_MS); withRetry sleeps 25 s, so 8 s bound aborts mid-sleep.
    const first = await settle(
      service.detail(
        { detail: 'short_forms', registration_number: '7108' },
        signal(),
        Date.now() + 9_000,
      ),
    );
    expect(first.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);
    // 5 s later is inside the 60 s floored cooldown -> 0 new ZIP calls.
    vi.setSystemTime(Date.now() + 5_000);
    const second = await settle(
      service.detail({ detail: 'short_forms', registration_number: '7108' }, signal(), deadline()),
    );
    expect(second.notices).toContain(unknown(1, 1, UNREAD));
    expect(zipCalls(calls)).toBe(1);
  });
});

describe('transport and shared snapshot lifetime', () => {
  it('refuses snapshot redirects once without contacting the supplied target', async () => {
    const { service, calls } = boundary(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://outside.example/snapshot.zip' },
        }),
    );
    await expect(settle(service.search({}, signal(), deadline()))).rejects.toMatchObject({
      data: { reason: 'source_schema_changed', retryable: false },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.href).toBe('https://efile.fara.gov/bulk/zip/FARA_All_Registrants.xml.zip');
  });
  it('classifies plain-text 404 without retry and plain-text 429 with one retry', async () => {
    for (const status of [404, 429]) {
      const { service, calls } = boundary(
        () => new Response('Request rate too high', { status, headers: { 'Retry-After': '1' } }),
      );
      await expect(
        settle(service.detail({ registration_number: '1' }, signal(), deadline())),
      ).rejects.toMatchObject({
        data: { reason: status === 429 ? 'source_rate_limited' : 'upstream_unavailable' },
      });
      expect(calls).toHaveLength(status === 429 ? 2 : 1);
    }
  });
  it.each(['html', 'network'])('retries transient %s exchanges once', async (failure) => {
    const { service, calls } = boundary(() => {
      if (failure === 'network') throw new TypeError('Synthetic fetch failure');
      return new Response('<html>unavailable</html>');
    });
    await expect(
      settle(service.detail({ registration_number: '1' }, signal(), deadline())),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(calls).toHaveLength(2);
  });
  it('does not wrap or retry programmer exceptions', async () => {
    const error = new Error('Synthetic programmer failure');
    const { service, calls } = boundary(() => {
      throw error;
    });
    await expect(
      settle(service.detail({ registration_number: '1' }, signal(), deadline())),
    ).rejects.toBe(error);
    expect(calls).toHaveLength(1);
  });
  it('also preserves programmer exceptions on the bulk-snapshot path', async () => {
    const error = new Error('Synthetic snapshot programmer failure');
    const { service, calls } = boundary(() => {
      throw error;
    });
    await expect(settle(service.search({}, signal(), deadline()))).rejects.toBe(error);
    expect(calls).toHaveLength(1);
  });
  it('retries a failed body read together with its request', async () => {
    let attempts = 0;
    const { service, calls } = boundary(() => {
      attempts++;
      if (attempts > 1) return Response.json({ ROWSET: '' });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('Synthetic network body failure'));
          },
        }),
      );
    });
    expect(
      (await settle(service.detail({ registration_number: '1' }, signal(), deadline()))).records,
    ).toEqual([]);
    // An empty active principal collection then reads registrant status for its note.
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/api/v1/ForeignPrincipals/json/Active/1',
      '/api/v1/ForeignPrincipals/json/Active/1',
      REGISTRANTS_ZIP,
    ]);
  });
  it('shares paced starts across instances and detail collections', async () => {
    const first = boundary(() => Response.json({ ROWSET: '' }));
    const second = new module.FaraService(first.fetcher);
    await settle(
      Promise.all([
        first.service.detail({ registration_number: '1' }, signal(), deadline()),
        second.detail({ registration_number: '2', detail: 'documents' }, signal(), deadline()),
        first.service.detail(
          { registration_number: '3', detail: 'short_forms' },
          signal(),
          deadline(),
        ),
      ]),
    );
    // Both empty active collections join one registrant status read, paced behind the three collections.
    expect(first.calls.map((call) => call.at - first.calls[0]!.at)).toEqual([0, 4100, 8200, 12300]);
    expect(first.calls.at(-1)?.url.pathname).toBe(REGISTRANTS_ZIP);
  });
  it('does not extend a short total deadline to satisfy Retry-After', async () => {
    const { service, calls } = boundary(
      () =>
        new Response('Request rate too high', { status: 429, headers: { 'Retry-After': '30' } }),
    );
    await expect(
      settle(service.detail({ registration_number: '1' }, signal(), Date.now() + 5000)),
    ).rejects.toMatchObject({ data: { reason: 'source_rate_limited' } });
    expect(calls).toHaveLength(1);
  });
  it.each(['broken zip', 'wrong member'])(
    'fails closed for %s rather than inferring zero rows',
    async (failure) => {
      const { service, calls } = boundary(() =>
        failure === 'broken zip'
          ? new Response('not zip bytes')
          : xmlResponse('OtherDataset', '<REGISTRANTS/>'),
      );
      await expect(settle(service.search({}, signal(), deadline()))).rejects.toMatchObject({
        data: { reason: 'source_schema_changed' },
      });
      expect(calls).toHaveLength(1);
    },
  );
  it('returns snapshot_unavailable instead of empty success when download fails', async () => {
    const { service, calls } = boundary(() => new Response('missing', { status: 404 }));
    await expect(settle(service.search({}, signal(), deadline()))).rejects.toMatchObject({
      data: { reason: 'snapshot_unavailable' },
    });
    expect(calls).toHaveLength(1);
  });
  it('shares cache across instances and awaits refresh exactly at 24-hour TTL', async () => {
    let revision = 1;
    const first = boundary(() =>
      snapshotResponse('registrants', registrant('1', `Revision ${revision}`)),
    );
    const second = new module.FaraService(first.fetcher);
    const initial = await settle(first.service.search({}, signal(), deadline()));
    revision = 2;
    vi.setSystemTime(Date.parse(initial.snapshot_retrieved_at ?? '') + 86_400_000 - 1);
    expect((await settle(second.search({}, signal(), deadline()))).records[0]?.name).toBe(
      'Revision 1',
    );
    vi.setSystemTime(Date.parse(initial.snapshot_retrieved_at ?? '') + 86_400_000);
    expect((await settle(second.search({}, signal(), deadline()))).records[0]?.name).toBe(
      'Revision 2',
    );
    expect(first.calls).toHaveLength(2);
  });
  it('single-flights a snapshot while allowing one waiter to cancel independently', async () => {
    let release!: (value: Response) => void;
    let exchange: AbortSignal | undefined;
    const { service, calls } = boundary((_url, init) => {
      exchange = init?.signal ?? undefined;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const controller = new AbortController();
    const cancelled = service.search({}, controller.signal, deadline()).catch((error) => error);
    const retained = service.search({}, signal(), deadline());
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
    expect(await cancelled).toBe(controller.signal.reason);
    expect(exchange?.aborted).toBe(false);
    release(snapshotResponse('registrants', registrant('1', 'Synthetic')));
    expect((await settle(retained)).records).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });
  it('aborts the shared exchange when the final waiter cancels and leaves no cache', async () => {
    let exchange: AbortSignal | undefined;
    let hold = true;
    const { service, calls } = boundary((_url, init) => {
      if (!hold) return snapshotResponse('registrants', registrant('1', 'Fresh'));
      exchange = init?.signal ?? undefined;
      return new Promise((_resolve, reject) =>
        exchange?.addEventListener('abort', () => reject(exchange?.reason), { once: true }),
      );
    });
    const controller = new AbortController();
    const pending = service.search({}, controller.signal, deadline()).catch((error) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
    // No fake time passes, so only the cancellation, never an exchange or call deadline, can abort it.
    await vi.advanceTimersByTimeAsync(0);
    expect(exchange?.aborted).toBe(true);
    expect(await settle(pending)).toBe(controller.signal.reason);
    expect(calls).toHaveLength(1);
    hold = false;
    expect((await settle(service.search({}, signal(), deadline()))).records).toMatchObject([
      { name: 'Fresh' },
    ]);
    expect(calls).toHaveLength(2);
  });
  it('caches the short-form snapshot for 24 hours and single-flights concurrent searches', async () => {
    let revision = 1;
    const { service, calls } = boundary((url) =>
      archive(url) === 'short_forms'
        ? snapshotResponse('short_forms', shortForm('1', { first: `Revision${revision}` }))
        : snapshotResponse('registrants', registrant('1', 'Firm')),
    );
    const downloads = () => calls.filter((call) => archive(call.url) === 'short_forms').length;
    const search = () =>
      service.search({ entity: 'short_forms', status: 'all' }, signal(), deadline());
    const [first, concurrent] = await settle(Promise.all([search(), search()]));
    expect(concurrent).toEqual(first);
    expect(calls).toHaveLength(2);
    revision = 2;
    const retrievedAt = Date.parse(first.snapshot_retrieved_at ?? '');
    vi.setSystemTime(retrievedAt + 86_400_000 - 1);
    expect((await settle(search())).records[0]?.name).toBe('Revision1');
    expect(downloads()).toBe(1);
    vi.setSystemTime(retrievedAt + 86_400_000);
    expect((await settle(search())).records[0]?.name).toBe('Revision2');
    expect(downloads()).toBe(2);
  });
  it.each([
    [
      'an unavailable download',
      () => new Response('missing', { status: 404 }),
      'snapshot_unavailable',
    ],
    [
      'a malformed archive',
      () => xmlResponse('ShortForms', '<SHORTFORM_REGISTRANTS><ROW></SHORTFORM_REGISTRANTS>'),
      'source_schema_changed',
    ],
    [
      'a wrong root element',
      () => xmlResponse('ShortForms', `<REGISTRANTS>${registrant('1', 'Firm')}</REGISTRANTS>`),
      'source_schema_changed',
    ],
  ] as const)('never caches %s of the short-form snapshot', async (_label, failure, reason) => {
    let failing = true;
    const { service, calls } = boundary((url) =>
      archive(url) !== 'short_forms'
        ? snapshotResponse('registrants', registrant('1', 'Firm'))
        : failing
          ? failure()
          : snapshotResponse('short_forms', shortForm('1', { first: 'Recovered' })),
    );
    await expect(
      settle(service.search({ entity: 'short_forms', status: 'all' }, signal(), deadline())),
    ).rejects.toMatchObject({ data: { reason } });
    failing = false;
    expect(
      (await settle(service.search({ entity: 'short_forms', status: 'all' }, signal(), deadline())))
        .records,
    ).toMatchObject([{ name: 'Recovered' }]);
    expect(calls.map((call) => archive(call.url))).toEqual([
      'short_forms',
      'short_forms',
      'registrants',
    ]);
  });
  it('does not let a cancelled short-form download poison the next search', async () => {
    let hold = true;
    const { service, calls } = boundary((url, init) => {
      if (archive(url) !== 'short_forms')
        return snapshotResponse('registrants', registrant('1', 'Firm'));
      if (!hold) return snapshotResponse('short_forms', shortForm('1', { first: 'Fresh' }));
      const exchange = init?.signal;
      return new Promise((_resolve, reject) =>
        exchange?.addEventListener('abort', () => reject(exchange.reason), { once: true }),
      );
    });
    const controller = new AbortController();
    const pending = service
      .search({ entity: 'short_forms' }, controller.signal, deadline())
      .catch((error) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
    // Checked before any fake time passes, so a deadline cannot stand in for the cancellation.
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(await settle(pending)).toBe(controller.signal.reason);
    hold = false;
    expect(
      (await settle(service.search({ entity: 'short_forms', status: 'all' }, signal(), deadline())))
        .records,
    ).toMatchObject([{ name: 'Fresh' }]);
    expect(calls.map((call) => archive(call.url))).toEqual([
      'short_forms',
      'short_forms',
      'registrants',
    ]);
  });
  it('does not start I/O for an exhausted total deadline', async () => {
    const { service, calls } = boundary(() => Response.json({ ROWSET: '' }));
    await expect(
      service.detail({ registration_number: '1' }, signal(), Date.now()),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(calls).toEqual([]);
  });
  it('preserves cancellation before starting detail transport', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
    const { service, calls } = boundary(() => Response.json({ ROWSET: '' }));
    await expect(
      service.detail({ registration_number: '1' }, controller.signal, deadline()),
    ).rejects.toBe(controller.signal.reason);
    expect(calls).toEqual([]);
  });
});

describe('name scan cost over a cached snapshot', () => {
  const ROWS = 2000;
  const BASE_CHARS = 5_000;
  /** Thread CPU per search, independent of how long a loaded machine deschedules the worker. */
  const CPU_BUDGET_MS = 100;
  const cpuMs = async (run: () => Promise<unknown>) => {
    const start = process.threadCpuUsage();
    await run();
    const used = process.threadCpuUsage(start);
    return (used.user + used.system) / 1000;
  };
  const least = async (runs: number, run: () => Promise<unknown>) => {
    let best = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < runs; attempt++) best = Math.min(best, await cpuMs(run));
    return best;
  };
  const shapes = [
    [
      'a multi-token query',
      (n: number) => 'synthetica '.repeat(Math.ceil(n / 11)).slice(0, n),
      320_000,
    ],
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`, 320_000],
    ['line breaks throughout', (n: number) => '  \r\n'.repeat(n / 4), 320_000],
    ['a long digit run', (n: number) => '1'.repeat(n), 320_000],
  ] as const;
  describe.each(['registrants', 'short_forms'] as const)('%s', (entity) => {
    it.each(shapes)(
      'grows linearly in name_contains length for %s',
      async (_label, make, maxChars) => {
        const ids = Array.from({ length: ROWS }, (_, index) => String(index + 1));
        const { service } = snapshots({
          registrants: ids.map((id) => registrant(id, `Synthetica firm ${id}`)).join(''),
          short_forms: ids
            .map((id) => shortForm(id, { first: `Person${id}`, last: 'Synthetica' }))
            .join(''),
        });
        await settle(service.search({ entity, status: 'all' }, signal(), deadline()));
        const measure = (text: string) =>
          least(5, () =>
            service.search({ entity, status: 'all', name_contains: text }, signal(), deadline()),
          );
        const small = make(BASE_CHARS);
        for (let size = BASE_CHARS * 2; size <= maxChars; size *= 2) {
          const large = make(size);
          let growth = Number.POSITIVE_INFINITY;
          let largest = Number.POSITIVE_INFINITY;
          for (let pair = 0; pair < 3; pair++) {
            const smallMs = await measure(small);
            const largeMs = await measure(large);
            growth = Math.min(growth, largeMs / Math.max(smallMs, 0.05));
            largest = Math.min(largest, largeMs);
          }
          expect(largest, `${size} characters`).toBeLessThan(CPU_BUDGET_MS);
          expect(growth, `${size} characters`).toBeLessThan(4 * (size / BASE_CHARS));
        }
      },
      120_000,
    );
  });
});
