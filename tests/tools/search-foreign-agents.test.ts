/** @fileoverview FARA invocation schema, count-bounded pinned windows and short-form search contracts. @module tests/tools/search-foreign-agents */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOL_DEADLINE_MS } from '../../src/domain/contracts.js';
import {
  latin1,
  principal,
  registrant,
  settle,
  shortForm,
  snapshotResponse,
} from '../services/fara/fixtures.js';

const NAME = 'uslobbying_search_foreign_agents';
const CLAMP_LOG = 'Clamped a count control to its served ceiling.';
const REGISTRANTS_ZIP = '/bulk/zip/FARA_All_Registrants.xml.zip';
const ACTIVE = 'https://efile.fara.gov/api/v1/Registrants/html/Active';
const TERMINATED = 'https://efile.fara.gov/api/v1/Registrants/html/Terminated';
let fara: typeof import('../../src/services/fara/fara-service.js');
let definition: typeof import('../../src/mcp-server/tools/definitions/search-foreign-agents.tool.js');
/** Fresh module graph, so server config and module-owned snapshot caches start empty. */
async function load() {
  vi.resetModules();
  fara = await import('../../src/services/fara/fara-service.js');
  definition = await import('../../src/mcp-server/tools/definitions/search-foreign-agents.tool.js');
}
beforeEach(async () => {
  vi.stubEnv('USLOBBYING_CLAMP_LIMITS', undefined);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-25T00:00:00Z'));
  await load();
});
afterEach(() => {
  fara.disposeFaraPacer();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function install(respond: (url: URL) => Response) {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://efile.fara.gov') throw new Error('Unexpected origin');
    calls.push(url.pathname);
    return respond(url);
  };
  fara.initFaraService(fetcher);
  return calls;
}
/** Registrant rows numbered from `start + 1`, each named `${name} ${id}`. */
function registrants(count: number, name: string, start = 0): string {
  return Array.from({ length: count }, (_, index) =>
    registrant(String(start + index + 1), `${name} ${start + index + 1}`),
  ).join('');
}
function ids(from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, index) => String(from + index));
}
function context() {
  return createMockContext({ errors: definition.searchForeignAgentsTool.errors });
}
type Input = Parameters<typeof runToolContract<typeof definition.searchForeignAgentsTool>>[1];
async function invoke(input: Input, ctx?: ReturnType<typeof context>) {
  // runToolContract creates fresh storage per invocation; retained calls share the real mock facade.
  const response = ctx
    ? await settle(
        (async () => {
          // The framework parses the handler's return against `output` before format() sees it.
          const output = definition.searchForeignAgentsTool.output.parse(
            await definition.searchForeignAgentsTool.handler(
              definition.searchForeignAgentsTool.input.parse(input),
              ctx,
            ),
          );
          return {
            structuredContent: output,
            content: definition.searchForeignAgentsTool.format?.(output) ?? [],
            isError: false,
          };
        })(),
      )
    : await settle(runToolContract(definition.searchForeignAgentsTool, input));
  expect(response.isError).not.toBe(true);
  const output = definition.searchForeignAgentsTool.output.parse(response.structuredContent);
  const block = response.content.find((part) => part.type === 'text');
  if (block?.type !== 'text') throw new Error('Expected formatted JSON');
  const fence = block.text.slice(0, block.text.indexOf('json\n'));
  expect(
    JSON.parse(
      block.text.slice(fence.length + 5, block.text.indexOf(`\n${fence}`, fence.length + 5)),
    ),
  ).toEqual(output);
  return { output, text: block.text };
}
async function failure(
  input: Record<string, unknown>,
  reason: string,
  code = JsonRpcErrorCode.ValidationError,
) {
  const response = await settle(runToolContract(definition.searchForeignAgentsTool, input));
  expect(response.isError).toBe(true);
  expect(response.structuredContent).toMatchObject({ error: { code, data: { reason } } });
  const text = response.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  expect(text).toContain(reason);
  return text;
}

describe('FARA delivery counts', () => {
  it('delivers 25 records by default and clamps an over-cap page_size to 1,000, disclosed and logged once', async () => {
    install(() => snapshotResponse('registrants', registrants(1030, 'Synthetic')));
    const ctx = context();
    const info = vi.spyOn(ctx.log, 'info');
    const clamps = () => info.mock.calls.filter(([message]) => message === CLAMP_LOG);
    const defaults = await invoke({}, ctx);
    expect(defaults.output).toMatchObject({
      records_returned: 25,
      delivery_limits: {},
      effective_filters: { page_size: 25 },
      output_complete: false,
    });
    const first = await invoke({ page_size: 1e20 }, ctx);
    expect(first.output.delivery_limits).toEqual({
      page_size: { requested: 1e20, effective: 1000 },
    });
    expect(first.output.records.map((row) => row.registration_number)).toEqual(ids(1, 1000));
    expect(first.output.effective_filters.page_size).toBe(1000);
    expect(clamps()).toEqual([
      [CLAMP_LOG, { tool: NAME, control: 'page_size', requested: 1e20, effective: 1000 }],
    ]);
    const rest = await invoke({ cursor: first.output.next_cursor!, page_size: 5000 }, ctx);
    expect(rest.output).toMatchObject({
      offset: 1000,
      records_returned: 30,
      output_complete: true,
      delivery_limits: { page_size: { requested: 5000, effective: 1000 } },
    });
    expect(rest.output).not.toHaveProperty('next_cursor');
    expect(clamps()).toHaveLength(1);
    await expect(
      invoke({ cursor: first.output.next_cursor!, page_size: 999 }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'cursor_invalid' } });
  });
  it('rejects an over-cap page_size before any download when clamping is disabled', async () => {
    fara.disposeFaraPacer();
    vi.stubEnv('USLOBBYING_CLAMP_LIMITS', 'false');
    await load();
    const calls = install(() => snapshotResponse('registrants', registrants(2, 'Synthetic')));
    const response = await settle(
      runToolContract(definition.searchForeignAgentsTool, { page_size: 1001 }),
    );
    expect(response.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_filter', field: 'page_size', maximum: 1000 } },
    });
    const text = response.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    expect(text).toContain('page_size cannot exceed 1000.');
    expect(calls).toEqual([]);
    expect((await invoke({ page_size: 1000 })).output.delivery_limits).toEqual({});
  });
  it('reads float noise in page_size as the integer it denotes', async () => {
    install(() => snapshotResponse('registrants', registrants(30, 'Synthetic')));
    const ctx = context();
    const first = await invoke({ page_size: 20.000000000000004 }, ctx);
    expect(first.output).toMatchObject({
      records_returned: 20,
      effective_filters: { page_size: 20 },
    });
    const rest = await invoke({ cursor: first.output.next_cursor!, page_size: 20 }, ctx);
    expect(rest.output).toMatchObject({ offset: 20, records_returned: 10, output_complete: true });
  });
  it('re-slices pinned windows across 125-row storage chunks and ends exact multiples without an empty window', async () => {
    const calls = install(() =>
      snapshotResponse('registrants', registrants(260, 'Alpha') + registrants(40, 'Beta', 260)),
    );
    const ctx = context();
    async function walk(input: Input) {
      let page = await invoke(input, ctx);
      const windows = [[page.output.offset, page.output.records_returned]];
      const delivered = [...page.output.records];
      let last: string | undefined;
      while (page.output.next_cursor) {
        last = page.output.next_cursor;
        page = await invoke({ cursor: last }, ctx);
        windows.push([page.output.offset, page.output.records_returned]);
        delivered.push(...page.output.records);
      }
      return { windows, delivered, final: page.output, last };
    }
    // 300 matches at 130: windows cross the storage chunks at 125 and 250; the tail continuation ends it.
    const all = await walk({ page_size: 130 });
    expect(all.windows).toEqual([
      [0, 130],
      [130, 130],
      [260, 40],
    ]);
    expect(all.delivered.map((row) => row.registration_number)).toEqual(ids(1, 300));
    expect(all.final).toMatchObject({
      total_matches: 300,
      output_complete: true,
      truncated: false,
    });
    expect((await invoke({ cursor: all.last }, ctx)).output).toEqual(all.final);
    // 260 matches at 130 end on their second full window with no trailing cursor.
    const alpha = await walk({ name_contains: 'alpha', page_size: 130 });
    expect(alpha.windows).toEqual([
      [0, 130],
      [130, 130],
    ]);
    expect(alpha.delivered.map((row) => row.registration_number)).toEqual(ids(1, 260));
    expect(alpha.final).toMatchObject({ total_matches: 260, output_complete: true });
    expect(alpha.final).not.toHaveProperty('next_cursor');
    expect(calls).toHaveLength(1);
  });
  it('delivers records far over 24,000 bytes whole within page_size', async () => {
    const rows = [1, 2, 3].map((id) => ({
      REGISTRATION_NUMBER: '0001',
      DOCUMENT_TYPE: `Synthetic ${id}`,
      URL: `https://efile.fara.gov/docs/source-${id}.pdf`,
      ...(id === 1 && { extra: { text: 'Café '.repeat(8000), values: [null, false, 0] } }),
    }));
    install(() => new Response(latin1(JSON.stringify({ ROWSET: { ROW: rows } }))));
    const ctx = context();
    const first = await invoke(
      { mode: 'detail', detail: 'documents', registration_number: '0001', page_size: 2 },
      ctx,
    );
    expect(first.output.records.map((row) => row.raw)).toEqual(rows.slice(0, 2));
    expect(first.output.records_returned).toBe(2);
    expect(Buffer.byteLength(first.text, 'utf8')).toBeGreaterThan(48_000);
    const rest = await invoke({ cursor: first.output.next_cursor }, ctx);
    expect(rest.output.records.map((row) => row.raw)).toEqual(rows.slice(2));
  });
  it('advertises no record-window inputs or outputs', () => {
    expect(Object.keys(definition.searchForeignAgentsTool.input.shape).sort()).toEqual([
      'country',
      'cursor',
      'detail',
      'document_type',
      'entity',
      'mode',
      'name_contains',
      'page_size',
      'registration_number',
      'status',
    ]);
    const outputs = Object.keys(definition.searchForeignAgentsTool.output.shape);
    for (const removed of ['record_handles', 'records_deferred', 'record_window', 'retrieval_tool'])
      expect(outputs).not.toContain(removed);
  });
});

describe('FARA short-form search', () => {
  it('finds short-form registrants by name with independent registrant status, downloading their snapshot only for them', async () => {
    const calls = install((url) =>
      url.pathname.includes('ShortForms')
        ? snapshotResponse(
            'short_forms',
            shortForm('7108', { first: 'Anthony T', last: 'Podesta', date: '05/01/2016' }) +
              shortForm('6103', {
                first: 'Heather M.',
                last: 'Podesta',
                date: '01/02/2013',
                termination: '12/31/2019',
              }) +
              shortForm('4894', { last: 'Podesta' }) +
              shortForm('5000', { first: 'Someone', last: 'Else' }),
          )
        : snapshotResponse(
            'registrants',
            registrant('7108', 'Firm A', '01/01/2020') + registrant('6103', 'Firm B'),
          ),
    );
    await invoke({ name_contains: 'firm' });
    expect(calls).toEqual(['/bulk/zip/FARA_All_Registrants.xml.zip']);
    const all = await invoke({ entity: ' SHORT_FORMS ', name_contains: 'podesta', status: 'all' });
    expect(all.output).toMatchObject({
      mode: 'search',
      entity: 'short_forms',
      status: 'all',
      total_matches: 3,
      effective_filters: { entity: 'short_forms', name_contains: 'podesta', status: 'all' },
    });
    expect(all.output.records[0]).toMatchObject({
      registration_number: '7108',
      entity: 'short_forms',
      name: 'Anthony T Podesta',
      first_name: 'Anthony T',
      last_name: 'Podesta',
      status: 'active',
      registration_date: '2016-05-01',
      registrant_status: 'terminated',
    });
    expect(all.output.records[1]).toMatchObject({
      registration_number: '6103',
      status: 'terminated',
      termination_date: '2019-12-31',
      termination_date_raw: '12/31/2019',
      registrant_status: 'active',
    });
    expect(all.output.records[2]).toMatchObject({ registration_number: '4894', name: 'Podesta' });
    expect(all.output.records[2]).not.toHaveProperty('first_name');
    expect(all.output.records[2]).not.toHaveProperty('registrant_status');
    expect(all.output.notices).toEqual(
      expect.arrayContaining([expect.stringContaining('establish no identity')]),
    );
    expect(all.text).toContain('establish no identity across registrations or with LDA lobbyists');
    const active = await invoke({ entity: 'short_forms', name_contains: 'podesta' });
    expect(active.output.records.map((row) => row.registration_number)).toEqual(['7108', '4894']);
    expect(calls).toEqual([
      '/bulk/zip/FARA_All_Registrants.xml.zip',
      '/bulk/zip/FARA_All_ShortForms.xml.zip',
    ]);
  });
  it.each([
    [
      'foreign_principals',
      'ForeignPrincipals',
      'TERMINATION_DATE',
      { REG_NUMBER: 7108, FP_NAME: 'Synthetic principal', COUNTRY_NAME: 'Canada' },
    ],
    [
      'short_forms',
      'ShortFormRegistrants',
      'SF_TERM_DATE',
      { REG_NUMBER: 7108, SF_FIRST_NAME: 'Anthony T', SF_LAST_NAME: 'Podesta' },
    ],
  ] as const)(
    'carries detail %s termination dates from the terminated arm on both surfaces',
    async (detail, noun, field, row) => {
      const calls = install((url) =>
        Response.json({
          ROWSET: {
            ROW: url.pathname.includes('/Terminated/')
              ? { ...row, [field]: '2022-05-11T00:00:00' }
              : row,
          },
        }),
      );
      const result = await invoke({
        mode: 'detail',
        detail,
        registration_number: '7108',
        status: 'all',
      });
      expect(result.output.records).toHaveLength(2);
      expect(result.output.records[0]).toMatchObject({ entity: detail, status: 'active' });
      expect(result.output.records[0]).not.toHaveProperty('termination_date');
      expect(result.output.records[1]).toMatchObject({
        entity: detail,
        status: 'terminated',
        termination_date: '2022-05-11',
        termination_date_raw: '2022-05-11T00:00:00',
      });
      expect(result.text).toContain('"termination_date":"2022-05-11"');
      expect(result.text).toContain('"termination_date_raw":"2022-05-11T00:00:00"');
      expect(calls).toEqual([
        `/api/v1/${noun}/json/Active/7108`,
        `/api/v1/${noun}/json/Terminated/7108`,
        REGISTRANTS_ZIP,
      ]);
    },
  );
});

describe('FARA tool invocation', () => {
  it('delivers every redirected document through pinned windows with equal response surfaces', async () => {
    const target =
      'https://efile.fara.gov/CallAPI/GetJSON?a=f?p=API:REGISTRANTDOCS-F_XML:::::F_XML_REG_NUM,F_XML_CC,F_XML_DOC_TYPE:5931,,';
    const rows = Array.from({ length: 145 }, (_, index) => ({
      REGISTRATION_NUMBER: 5931,
      DATE_STAMPED: '2026-08-27T00:00:00',
      DOCUMENT_TYPE: 'Amendment',
      URL: `https://efile.fara.gov/docs/5931-Amendment-${index}.pdf`,
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
      FOREIGN_PRINCIPAL_COUNTRY: '',
      REGISTRANT_NAME: 'Synthetic firm',
      future: { index, values: [null, false, 0] },
    }));
    const calls = install((url) =>
      url.pathname.startsWith('/api/')
        ? new Response(null, { status: 302, headers: { Location: target } })
        : new Response(latin1(JSON.stringify({ ROWSET: { ROW: rows } }))),
    );
    const ctx = context();
    let page = await invoke(
      { mode: 'detail', detail: 'documents', registration_number: '5931', page_size: 5 },
      ctx,
    );
    const delivered = [];
    for (;;) {
      expect(page.output.source_urls).toEqual([
        'https://efile.fara.gov/api/v1/RegDocs/json/5931',
        target,
      ]);
      expect(page.output.total_matches).toBe(145);
      delivered.push(...page.output.records);
      if (!page.output.next_cursor) break;
      page = await invoke({ cursor: page.output.next_cursor }, ctx);
    }
    expect(delivered.map((row) => row.raw)).toEqual(rows);
    expect(delivered.map((row) => row.document_url)).toEqual(rows.map((row) => row.URL));
    expect(calls).toEqual(['/api/v1/RegDocs/json/5931', '/CallAPI/GetJSON', REGISTRANTS_ZIP]);
  });
  it('renders unsupported redirect recovery and the nonretryable reason on both error surfaces', async () => {
    const calls = install(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://outside.example/documents' },
        }),
    );
    const response = await settle(
      runToolContract(definition.searchForeignAgentsTool, {
        mode: 'detail',
        detail: 'documents',
        registration_number: '5931',
      }),
    );
    expect(response.structuredContent).toMatchObject({
      error: { data: { reason: 'source_schema_changed', retryable: false } },
    });
    const text = response.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    expect(text).toContain('source_schema_changed');
    expect(text).toContain('redirect route is supported');
    expect(calls).toHaveLength(1);
  });
  it('filters all rows before local page_size, pins provenance, replays and completes without refetch', async () => {
    let revision = 'Original';
    const calls = install(() =>
      snapshotResponse(
        'registrants',
        registrant('0', 'Other') +
          Array.from({ length: 7 }, (_, index) =>
            registrant(String(index + 1), `${revision} Match ${index}`),
          ).join(''),
      ),
    );
    await settle(
      fara.getFaraService().search({}, new AbortController().signal, Date.now() + TOOL_DEADLINE_MS),
    );
    vi.advanceTimersByTime(3_600_000);
    const ctx = context();
    const first = await invoke({ name_contains: 'Match', page_size: 2 }, ctx);
    expect(first.output).toMatchObject({
      mode: 'search',
      entity: 'registrants',
      status: 'active',
      total_matches: 7,
      records_returned: 2,
      output_complete: false,
    });
    revision = 'Changed';
    // Refresh an older source snapshot while the later acquisition remains valid.
    vi.setSystemTime(Date.parse(first.output.snapshot_retrieved_at ?? '') + 86_400_000);
    expect(
      (
        await settle(
          fara
            .getFaraService()
            .search({}, new AbortController().signal, Date.now() + TOOL_DEADLINE_MS),
        )
      ).records[1]?.name,
    ).toBe('Changed Match 0');
    const ids = first.output.records.map((row) => row.registration_number);
    let cursor = first.output.next_cursor;
    let final = first.output;
    while (cursor) {
      const page = await invoke({ cursor }, ctx);
      const replay = await invoke({ cursor }, ctx);
      expect(replay.output).toEqual(page.output);
      expect(page.output.records_returned).toBeLessThanOrEqual(2);
      expect(page.output.snapshot_retrieved_at).toBe(first.output.snapshot_retrieved_at);
      expect(page.output.snapshot_source_urls).toEqual(first.output.snapshot_source_urls);
      expect(page.output.retrieved_at).toBe(first.output.retrieved_at);
      expect(page.output.effective_filters.page_size).toBe(2);
      expect(page.output.records.every((record) => record.name.startsWith('Original'))).toBe(true);
      ids.push(...page.output.records.map((row) => row.registration_number));
      cursor = page.output.next_cursor;
      final = page.output;
    }
    expect(ids).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(final.output_complete).toBe(true);
    expect(calls).toHaveLength(2);
  });
  it('pins complete principal country/status matches with independent registrant status', async () => {
    const calls = install((url) =>
      url.pathname.includes('ForeignPrincipals')
        ? snapshotResponse(
            'foreign_principals',
            principal('1', 'Outside', 'France') +
              principal('2', 'Selected A') +
              principal('3', 'Selected B') +
              principal('4', 'Selected terminated', 'Canada', '01/01/2025'),
          )
        : snapshotResponse(
            'registrants',
            registrant('2', 'Firm', '01/01/2025') + registrant('3', 'Firm'),
          ),
    );
    const ctx = context();
    const first = await invoke(
      { entity: 'foreign_principals', country: 'canada', name_contains: 'selected', page_size: 1 },
      ctx,
    );
    expect(first.output.total_matches).toBe(2);
    expect(first.output.records[0]).toMatchObject({
      registration_number: '2',
      status: 'active',
      registrant_status: 'terminated',
    });
    const next = await invoke({ cursor: first.output.next_cursor }, ctx);
    expect(next.output.records[0]?.registration_number).toBe('3');
    expect(calls).toHaveLength(2);
  });
  it('retains live detail documents and authoritative links on both surfaces', async () => {
    const calls = install(
      () =>
        new Response(
          latin1(
            JSON.stringify({
              ROWSET: {
                ROW: [1, 2, 3].map((id) => ({
                  REGISTRATION_NUMBER: '0001',
                  DOCUMENT_TYPE: `Café \u0080 ${id}`,
                  URL: `https://efile.fara.gov/docs/source-${id}.pdf`,
                  extra: { nested: [false, null, '```\r\n'] },
                })),
              },
            }),
          ),
        ),
    );
    const ctx = context();
    const first = await invoke(
      { mode: ' DETAIL ', detail: ' DOCUMENTS ', registration_number: '0001', page_size: 1 },
      ctx,
    );
    expect(first.output.status).toBe('all');
    expect(first.output.records[0]).not.toHaveProperty('status');
    expect(first.text).toContain('[Official source');
    expect(first.text).toContain('https://efile.fara.gov/docs/source-1.pdf');
    const second = await invoke({ cursor: first.output.next_cursor }, ctx);
    expect(second.output.effective_filters.page_size).toBe(1);
    expect(second.output.records[0]?.name).toBe('Café \u0080 2');
    expect(calls).toEqual(['/api/v1/RegDocs/json/0001', REGISTRANTS_ZIP]);
  });
  it('reports empty detail and no-match snapshot honestly on both surfaces', async () => {
    install((url) =>
      url.pathname.endsWith('.zip')
        ? snapshotResponse('registrants', registrant('1', 'Other'))
        : Response.json({ ROWSET: '' }),
    );
    const detail = await invoke({ mode: 'detail', registration_number: '1' });
    expect(detail.output.records).toEqual([]);
    expect(detail.text).toContain('does not establish');
    const search = await invoke({ name_contains: 'No match' });
    expect(search.output).toMatchObject({ records: [], total_matches: 0, output_complete: true });
    expect(search.text).toContain('No FARA records matched');
  });
  it('preserves hostile source URLs as data without emitting unfenced instructions', async () => {
    const url = 'https://efile.fara.gov/\n\n# Injected heading\nSource paragraph.\n';
    install(() =>
      Response.json({
        ROWSET: { ROW: { REGISTRATION_NUMBER: '1', DOCUMENT_TYPE: 'Test', URL: url } },
      }),
    );
    const result = await invoke({ mode: 'detail', registration_number: '1', detail: 'documents' });
    expect(result.output.records[0]?.raw.URL).toBe(url);
    const links = result.text.slice(result.text.lastIndexOf('\n```') + 4);
    expect(links).not.toContain('\n# Injected heading');
    expect(links).not.toContain('\nSource paragraph.');
    expect(links).toContain('(<https://efile.fara.gov/#%20Injected%20headingSource%20paragraph.>)');
  });
  it.each([
    { mode: 'detail' },
    { registration_number: '1' },
    { detail: 'documents' },
    { document_type: 'Exhibit AB' },
    { entity: 'foreign_principals', document_type: 'Exhibit AB' },
    { country: 'Canada' },
    { entity: 'short_forms', country: 'Canada' },
    { mode: 'detail', registration_number: '1', entity: 'registrants' },
    { mode: 'detail', registration_number: '1', name_contains: 'x' },
    { mode: 'detail', registration_number: '1', country: 'QATAR' },
    { mode: 'detail', registration_number: '1', detail: 'foreign_principals', country: 'QATAR' },
    { mode: 'detail', registration_number: '1', detail: 'short_forms', country: 'QATAR' },
    {
      mode: 'detail',
      registration_number: '1',
      detail: 'foreign_principals',
      document_type: 'Exhibit AB',
    },
    {
      mode: 'detail',
      registration_number: '1',
      detail: 'short_forms',
      document_type: 'Short-Form',
    },
    { mode: 'detail', registration_number: '1', detail: 'documents', status: 'active' },
  ])('rejects conflicting selectors before fetch %j', async (input) => {
    const calls = install(() => {
      throw new Error('Unexpected I/O');
    });
    const text = await failure(input, 'invalid_filter');
    expect(text).toContain('uslobbying_list_reference');
    expect(calls).toEqual([]);
  });
  it.each([
    { page_size: 0 },
    { page_size: 1.5 },
    { page_size: '' },
    { mode: 'invalid' },
    { entity: 'documents' },
    { registration_number: '../1' },
    { unexpected: true },
    { record_handle: 'unknown' },
    { record_path: '/raw' },
    { record_offset: 1 },
    { record_limit: 2 },
  ])('rejects schema-invalid invocation %j', async (input) => {
    const calls = install(() => {
      throw new Error('Unexpected I/O');
    });
    await failure(input, 'invalid_arguments', JsonRpcErrorCode.InvalidParams);
    expect(calls).toEqual([]);
  });
  it('accepts blank form selectors as absent and rejects unknown country', async () => {
    install((url) =>
      url.pathname.includes('ForeignPrincipals')
        ? snapshotResponse('foreign_principals', principal('1', 'Synthetic'))
        : snapshotResponse('registrants', registrant('1', 'Synthetic')),
    );
    const blank = await invoke({
      mode: '',
      entity: '',
      name_contains: '',
      country: '',
      document_type: '',
      status: '',
      registration_number: '',
      detail: '',
      cursor: '',
    });
    expect(blank.output.mode).toBe('search');
    await failure({ entity: 'foreign_principals', country: 'CA' }, 'invalid_filter');
  });
  it('rejects changed continuation page_size and foreign-tenant cursors', async () => {
    install(() => snapshotResponse('registrants', registrant('1', 'One') + registrant('2', 'Two')));
    const ctx = context();
    const first = await invoke({ page_size: 1 }, ctx);
    await expect(
      invoke({ cursor: first.output.next_cursor, page_size: 2 }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'cursor_invalid' } });
    const foreign = await settle(
      runToolContract(
        definition.searchForeignAgentsTool,
        { cursor: first.output.next_cursor },
        { context: { tenantId: 'foreign' } },
      ),
    );
    expect(foreign.structuredContent).toMatchObject({
      error: { data: { reason: 'cursor_invalid' } },
    });
  });
  it.each([
    {
      body: 'not json',
      status: 200,
      reason: 'source_schema_changed',
      code: JsonRpcErrorCode.SerializationError,
    },
    {
      body: 'Request rate too high',
      status: 429,
      reason: 'source_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
    },
  ])(
    'renders $reason and recovery on both invocation surfaces',
    async ({ body, status, reason, code }) => {
      install(() => new Response(body, { status }));
      const text = await failure({ mode: 'detail', registration_number: '1' }, reason, code);
      expect(text).toContain(
        reason === 'source_rate_limited' ? 'Wait for retryAfter' : 'uslobbying_list_reference',
      );
    },
  );
  it('renders required snapshot failure with its detail-mode recovery', async () => {
    install(() => new Response('missing', { status: 404 }));
    const text = await failure({}, 'snapshot_unavailable', JsonRpcErrorCode.ServiceUnavailable);
    expect(text).toContain('mode detail');
    expect(text).toContain('registration_number');
  });
  it('cancels an active source exchange and renders cancellation on both surfaces', async () => {
    const controller = new AbortController();
    let started = false;
    let exchange: AbortSignal | undefined;
    const fetcher: typeof fetch = async (_input, init) => {
      started = true;
      exchange = init?.signal ?? undefined;
      return new Promise((_resolve, reject) =>
        exchange?.addEventListener('abort', () => reject(exchange?.reason), { once: true }),
      );
    };
    fara.initFaraService(fetcher);
    const pending = runToolContract(
      definition.searchForeignAgentsTool,
      { mode: 'detail', registration_number: '1' },
      { context: { signal: controller.signal } },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(true);
    controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
    const response = await settle(pending);
    expect(exchange?.aborted).toBe(true);
    expect(response.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(
      response.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n'),
    ).toMatch(/cancel/i);
  });
});

describe('FARA detail registrant status', () => {
  /** Live 7766-style principal rows, with every snapshot request answered by `snapshot`. */
  function principalDetail(snapshot: (init?: RequestInit) => Response | Promise<Response>) {
    const calls: string[] = [];
    fara.initFaraService(async (input, init) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      return url.pathname.endsWith('.zip')
        ? snapshot(init)
        : Response.json({ ROWSET: { ROW: { REG_NUMBER: 7766, FP_NAME: 'Synthetic principal' } } });
    });
    return calls;
  }
  it('carries the joined registrant status and its listing into detail records on both surfaces', async () => {
    const calls = install((url) =>
      url.pathname.endsWith('.zip')
        ? snapshotResponse('registrants', registrant('7108', 'Firm A', '05/11/2022'))
        : Response.json({
            ROWSET: {
              ROW: {
                REG_NUMBER: 7108,
                SF_FIRST_NAME: 'Anthony T',
                SF_LAST_NAME: 'Podesta',
                SF_TERM_DATE: '2022-05-11T00:00:00',
              },
            },
          }),
    );
    const result = await invoke({
      mode: 'detail',
      detail: 'short_forms',
      registration_number: '7108',
      status: 'terminated',
    });
    expect(result.output.records[0]).toMatchObject({
      status: 'terminated',
      registrant_status: 'terminated',
      listing_url: TERMINATED,
    });
    expect(result.output.snapshot_source_urls).toEqual([
      `https://efile.fara.gov${REGISTRANTS_ZIP}`,
    ]);
    expect(result.text).toContain('"registrant_status":"terminated"');
    expect(result.text).toContain(`"listing_url":"${TERMINATED}"`);
    expect(calls).toEqual(['/api/v1/ShortFormRegistrants/json/Terminated/7108', REGISTRANTS_ZIP]);
  });
  it('discloses an unknown registrant status on both surfaces when the status read fails', async () => {
    const calls = principalDetail(() => new Response('missing', { status: 404 }));
    const result = await invoke({ mode: 'detail', registration_number: '7766' });
    const notice =
      "Registrant status is unknown for 1 of 1 records: the daily registrant snapshot could not be read. Those records omit registrant_status and carry the default Active registrant listing_url, which does not state their registrant's status.";
    expect(result.output.records[0]).not.toHaveProperty('registrant_status');
    expect(result.output.records[0]?.listing_url).toBe(ACTIVE);
    expect(result.output.notices).toContain(notice);
    expect(result.text).toContain(notice);
    expect(result.output).not.toHaveProperty('snapshot_source_urls');
    expect(calls).toEqual(['/api/v1/ForeignPrincipals/json/Active/7766', REGISTRANTS_ZIP]);
  });
  it('points an empty active collection to status all beside the empty-result notices on both surfaces', async () => {
    install((url) =>
      url.pathname.endsWith('.zip')
        ? snapshotResponse('registrants', registrant('5926', 'Firm C', '12/31/2017'))
        : Response.json({ ROWSET: '' }),
    );
    const result = await invoke({ mode: 'detail', registration_number: '5926' });
    expect(result.output.total_matches).toBe(0);
    expect(result.output.notices).toEqual([
      'An empty FARA detail collection does not establish that the registration never existed.',
      'Registration 5926 has no active foreign-principal records; status all also returns terminated ones. The registration is terminated in the daily registrant snapshot.',
      'No FARA records matched; use uslobbying_list_reference topic fara_rules or countries, then revise uslobbying_search_foreign_agents.',
    ]);
    for (const notice of result.output.notices) expect(result.text).toContain(notice);
  });
  it('renders cancellation during the status read as a failed call', async () => {
    const controller = new AbortController();
    principalDetail((init) => {
      controller.abort(new DOMException('Synthetic cancelled', 'AbortError'));
      const exchange = init?.signal;
      return new Promise((_resolve, reject) =>
        exchange?.addEventListener('abort', () => reject(exchange.reason), { once: true }),
      );
    });
    const response = await settle(
      runToolContract(
        definition.searchForeignAgentsTool,
        { mode: 'detail', registration_number: '7766' },
        { context: { signal: controller.signal } },
      ),
    );
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(response.structuredContent).not.toHaveProperty('records');
  });
  it('fails the call with Timeout, never a degraded success, when the tool deadline fires during the status read', async () => {
    // Fake-clock stand-ins for the 45-second call deadline signals; the mock request signal stays live.
    const deadlines: AbortController[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      if (ms === 45_000) deadlines.push(controller);
      return controller.signal;
    });
    principalDetail((init) => {
      for (const deadline of deadlines)
        deadline.abort(new DOMException('Synthetic call deadline', 'TimeoutError'));
      const exchange = init?.signal;
      return new Promise((_resolve, reject) =>
        exchange?.addEventListener('abort', () => reject(exchange.reason), { once: true }),
      );
    });
    const response = await settle(
      runToolContract(definition.searchForeignAgentsTool, {
        mode: 'detail',
        registration_number: '7766',
      }),
    );
    expect(deadlines.length).toBeGreaterThan(0);
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.Timeout } });
    expect(response.structuredContent).not.toHaveProperty('records');
  });
  it('finds a principal by its Windows-1252 curly apostrophe on both surfaces', async () => {
    install((url) =>
      url.pathname.includes('ForeignPrincipals')
        ? snapshotResponse(
            'foreign_principals',
            principal('7791', 'Prosecutor General’s Office of the Republic of Kazakhstan') +
              principal('7792', 'Prosecutor General Office'),
          )
        : snapshotResponse('registrants', registrant('7791', 'Firm') + registrant('7792', 'Firm')),
    );
    const result = await invoke({
      entity: 'foreign_principals',
      name_contains: 'Prosecutor General’s',
      status: 'all',
    });
    expect(result.output.total_matches).toBe(1);
    expect(result.output.records[0]?.name).toBe(
      'Prosecutor General’s Office of the Republic of Kazakhstan',
    );
    expect(result.text).toContain(
      '"name":"Prosecutor General’s Office of the Republic of Kazakhstan"',
    );
  });
});

describe('FARA call deadline', () => {
  it.each([
    ['search', { name_contains: 'Firm' }],
    ['detail', { mode: 'detail', registration_number: '7108' }],
  ] as const)(
    'bounds FARA %s by the deadline fixed at handler entry, not a clock of its own',
    async (method, input) => {
      install((url) =>
        url.pathname.endsWith('.zip')
          ? snapshotResponse('registrants', registrant('7108', 'Firm A'))
          : Response.json({ ROWSET: { ROW: { REG_NUMBER: 7108, FP_NAME: 'Principal' } } }),
      );
      const service = vi.spyOn(fara.FaraService.prototype, method);
      const tool = definition.searchForeignAgentsTool;
      const enteredAt = Date.now();
      const output = tool.output.parse(
        await settle(Promise.resolve(tool.handler(tool.input.parse(input), context()))),
      );
      expect(output.total_matches).toBe(1);
      expect(service).toHaveBeenCalledOnce();
      expect(service.mock.calls[0]?.slice(1)).toEqual([
        expect.any(AbortSignal),
        enteredAt + TOOL_DEADLINE_MS,
      ]);
    },
  );
});

describe('FARA detail document filters and registrant cooldown (#33, #30)', () => {
  const docRows = [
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
      DATE_STAMPED: '1995-07-20T00:00:00',
      REGISTRATION_NUMBER: 6170,
      FOREIGN_PRINCIPAL_COUNTRY: '',
      DOCUMENT_TYPE: 'Dissemination Report',
      REGISTRANT_NAME: 'Mercury Public Affairs, LLC',
      URL: 'https://efile.fara.gov/docs/6170-Dissemination-Report-19950720-1.pdf',
      SHORT_FORM_NAME: '',
      FOREIGN_PRINCIPAL_NAME: '',
    },
  ];

  it('filters detail documents by country and document_type on both surfaces, pins continuations, and rejects changed or added filters', async () => {
    const calls = install((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? snapshotResponse('registrants', registrant('6170', 'Mercury Public Affairs, LLC'))
        : Response.json({ ROWSET: { ROW: docRows } }),
    );
    const ctx = context();
    const first = await invoke(
      {
        mode: 'detail',
        detail: 'documents',
        registration_number: '6170',
        country: '  QATAR  ',
        document_type: '  Exhibit AB  ',
        page_size: 1,
      },
      ctx,
    );
    expect(first.output).toMatchObject({
      mode: 'detail',
      detail: 'documents',
      status: 'all',
      total_matches: 2,
      records_returned: 1,
      output_complete: false,
      coverage: { complete: true, records_fetched: 2, unique_records: 2 },
      effective_filters: {
        mode: 'detail',
        detail: 'documents',
        status: 'all',
        registration_number: '6170',
        country: 'QATAR',
        document_type: 'Exhibit AB',
        page_size: 1,
      },
    });
    expect(first.output.records[0]?.document_url).toBe(
      'https://efile.fara.gov/docs/6170-Exhibit-AB-20251223-142.pdf',
    );
    expect(first.text).toContain('https://efile.fara.gov/docs/6170-Exhibit-AB-20251223-142.pdf');

    // Continuation repeating filters unchanged succeeds and replays identically.
    const second = await invoke(
      { cursor: first.output.next_cursor!, country: 'QATAR', document_type: 'Exhibit AB' },
      ctx,
    );
    expect(second.output.records[0]?.document_url).toBe(
      'https://efile.fara.gov/docs/6170-Exhibit-AB-20230301-120.pdf',
    );
    expect(second.output.output_complete).toBe(true);
    expect((await invoke({ cursor: first.output.next_cursor! }, ctx)).output).toEqual(
      second.output,
    );

    // Changing document_type or country on a continuation fails cursor_invalid.
    await expect(
      invoke({ cursor: first.output.next_cursor!, document_type: 'Informational Materials' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'cursor_invalid' } });
    await expect(
      invoke({ cursor: first.output.next_cursor!, country: 'KOREA, SOUTH' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'cursor_invalid' } });

    // Adding a filter to an originally unfiltered continuation also fails cursor_invalid.
    const unfiltered = await invoke(
      { mode: 'detail', detail: 'documents', registration_number: '6170', page_size: 1 },
      ctx,
    );
    await expect(
      invoke({ cursor: unfiltered.output.next_cursor!, document_type: 'Exhibit AB' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'cursor_invalid' } });
    await expect(
      invoke({ cursor: unfiltered.output.next_cursor!, country: 'QATAR' }, ctx),
    ).rejects.toMatchObject({ data: { reason: 'cursor_invalid' } });

    // Open label (Dissemination Report) and punctuation-variant country (KOREA, SOUTH) match with 0 bulk-principal calls.
    const diss = await invoke({
      mode: 'detail',
      detail: 'documents',
      registration_number: '6170',
      document_type: 'dissemination report',
    });
    expect(diss.output.total_matches).toBe(1);
    expect(diss.output.records[0]?.document_type).toBe('Dissemination Report');

    const korea = await invoke({
      mode: 'detail',
      detail: 'documents',
      registration_number: '6170',
      country: 'korea, south',
    });
    expect(korea.output.total_matches).toBe(1);
    expect(korea.output.records[0]?.country).toBe('KOREA, SOUTH');

    // Exact-multiple page_size completes in one window with no trailing cursor.
    const exactFit = await invoke({
      mode: 'detail',
      detail: 'documents',
      registration_number: '6170',
      country: 'QATAR',
      document_type: 'Exhibit AB',
      page_size: 2,
    });
    expect(exactFit.output).toMatchObject({
      total_matches: 2,
      records_returned: 2,
      output_complete: true,
      truncated: false,
    });
    expect(exactFit.output).not.toHaveProperty('next_cursor');

    // Blank country and document_type normalize to omitted on both documents and non-documents detail.
    const blankDocs = await invoke({
      mode: 'detail',
      detail: 'documents',
      registration_number: '6170',
      country: '   ',
      document_type: '',
    });
    expect(blankDocs.output.total_matches).toBe(docRows.length);
    expect(blankDocs.output.effective_filters).not.toHaveProperty('country');
    expect(blankDocs.output.effective_filters).not.toHaveProperty('document_type');
    expect(calls.some((path) => path.includes('ForeignPrincipals'))).toBe(false);

    // Non-documents detail with blank country/document_type is also accepted as omitted.
    install((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? snapshotResponse('registrants', registrant('6170', 'Mercury Public Affairs, LLC'))
        : Response.json({ ROWSET: '' }),
    );
    const blankPrincipals = await invoke({
      mode: 'detail',
      detail: 'foreign_principals',
      registration_number: '6170',
      country: '   ',
      document_type: '  ',
    });
    expect(blankPrincipals.output.detail).toBe('foreign_principals');
    expect(blankPrincipals.output.effective_filters).not.toHaveProperty('country');
    expect(blankPrincipals.output.effective_filters).not.toHaveProperty('document_type');
  });

  it('renders filtered-empty document notices without never-existed notice and spends 0 snapshot requests', async () => {
    const calls = install((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? snapshotResponse('registrants', registrant('6170', 'Mercury Public Affairs, LLC'))
        : Response.json({ ROWSET: { ROW: docRows } }),
    );
    const result = await invoke({
      mode: 'detail',
      detail: 'documents',
      registration_number: '6170',
      document_type: 'Amendment',
      country: 'QATAR',
    });
    expect(result.output.total_matches).toBe(0);
    expect(result.output.records).toEqual([]);
    expect(result.output.notices[0]).toContain('Registration 6170 has 6 documents');
    expect(result.output.notices[0]).toContain('Exhibit AB');
    expect(result.output.notices.join(' ')).not.toContain('never existed');
    expect(result.text).toContain('Registration 6170 has 6 documents');
    expect(result.text).not.toContain('never existed');
    expect(calls).toEqual(['/api/v1/RegDocs/json/6170']);
  });

  it('degrades subsequent detail tool calls during registrant snapshot cooldown with 0 ZIP requests on both surfaces', async () => {
    let failing = true;
    const calls = install((url) =>
      url.pathname === REGISTRANTS_ZIP
        ? failing
          ? new Response('unavailable', { status: 503, headers: { 'Retry-After': '120' } })
          : snapshotResponse('registrants', registrant('7108', 'Firm A', '05/11/2022'))
        : Response.json({
            ROWSET: { ROW: { REG_NUMBER: 7108, FP_NAME: 'Synthetic principal' } },
          }),
    );
    const first = await invoke({ mode: 'detail', registration_number: '7108' });
    const failedAt = Date.now();
    const notice =
      "Registrant status is unknown for 1 of 1 records: the daily registrant snapshot could not be read. Those records omit registrant_status and carry the default Active registrant listing_url, which does not state their registrant's status.";
    expect(first.output.notices).toContain(notice);
    expect(first.text).toContain(notice);
    expect(calls).toEqual(['/api/v1/ForeignPrincipals/json/Active/7108', REGISTRANTS_ZIP]);

    // During 120 s cooldown: 0 ZIP requests, identical degraded output on both surfaces.
    failing = false;
    vi.setSystemTime(failedAt + 90_000);
    const second = await invoke({ mode: 'detail', registration_number: '7108' });
    expect(second.output.notices).toContain(notice);
    expect(second.text).toContain(notice);
    expect(second.output.records[0]).not.toHaveProperty('registrant_status');
    expect(calls).toEqual([
      '/api/v1/ForeignPrincipals/json/Active/7108',
      REGISTRANTS_ZIP,
      '/api/v1/ForeignPrincipals/json/Active/7108',
    ]);

    // After 120 s cooldown expires: retries ZIP and enriches registrant_status.
    vi.setSystemTime(failedAt + 120_000);
    const third = await invoke({ mode: 'detail', registration_number: '7108' });
    expect(third.output.records[0]).toMatchObject({
      registrant_status: 'terminated',
      listing_url: TERMINATED,
    });
    expect(calls).toEqual([
      '/api/v1/ForeignPrincipals/json/Active/7108',
      REGISTRANTS_ZIP,
      '/api/v1/ForeignPrincipals/json/Active/7108',
      '/api/v1/ForeignPrincipals/json/Active/7108',
      REGISTRANTS_ZIP,
    ]);
  });
});
