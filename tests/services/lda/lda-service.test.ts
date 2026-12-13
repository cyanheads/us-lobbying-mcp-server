/** @fileoverview Real LDA transport contracts with a strict network boundary. @module tests/services/lda/lda-service */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOURCE_CACHE_TTL_MS } from '../../../src/domain/contracts.js';
import { formatResult } from '../../../src/domain/format.js';
import { LdaService } from '../../../src/services/lda/lda-service.js';

const uuid = '00000000-0000-4000-8000-000000000001';
const filing = {
  filing_uuid: uuid,
  filing_type: 'Q1',
  filing_year: 2024,
  filing_period: 'first_quarter',
  dt_posted: '2024-04-01T00:00:00Z',
  registrant: { id: 1, name: 'Synthetic firm' },
  client: { id: '0002', name: 'Synthetic client' },
  income: null,
  expenses: '0.00',
  lobbying_activities: [
    {
      general_issue_code: 'TEC',
      description: 'Synthetic\r\n``` record',
      government_entities: [{ id: 3, name: null }],
      lobbyists: [{ lobbyist: { id: 4 }, covered_position: null }],
      future: { values: [null, false, 0] },
    },
  ],
  future: { nested: [{ text: 'é🌲' }] },
};
const page = (records: unknown[] = []) => ({
  count: records.length,
  next: null,
  previous: null,
  results: records,
});
let services: LdaService[] = [];
function source(
  respond: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>,
) {
  const calls: { url: URL; init: RequestInit | undefined; at: number }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init, at: Date.now() });
    if (url.origin !== 'https://lda.gov') throw new Error(`Unexpected host ${url.origin}`);
    return respond(url, init);
  };
  const service = new LdaService({ fetch: fetcher });
  services.push(service);
  return { service, calls, fetcher };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(() => {
  for (const service of services) service.dispose();
  services = [];
  vi.useRealTimers();
});
async function settle<T>(pending: Promise<T>): Promise<T> {
  const observed = pending.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await vi.runAllTimersAsync();
  const result = await observed;
  if ('error' in result) throw result.error;
  return result.value;
}

describe('LDA noun wiring', () => {
  it.each(['filings', 'contributions', 'clients', 'registrants', 'lobbyists'] as const)(
    'fetches %s pages and details through their schema',
    async (noun) => {
      const record =
        noun === 'filings'
          ? filing
          : noun === 'contributions'
            ? {
                ...filing,
                contribution_items: [{ contributor_name: null, amount: '1.01' }],
                pacs: [],
              }
            : noun === 'clients'
              ? { id: 2, name: 'Synthetic client', registrant: filing.registrant }
              : noun === 'registrants'
                ? filing.registrant
                : { id: 4, first_name: null, registrant: filing.registrant };
      const id = noun === 'filings' || noun === 'contributions' ? uuid : '0002';
      const { service, calls } = source((url) => {
        if (url.pathname === `/api/v1/${noun}/`) return Response.json(page([record]));
        if (url.pathname === `/api/v1/${noun}/${id}/`) return Response.json(record);
        throw new Error(`Unmatched ${url}`);
      });
      const lists = {
        filings: service.listFilings.bind(service),
        contributions: service.listContributions.bind(service),
        clients: service.listClients.bind(service),
        registrants: service.listRegistrants.bind(service),
        lobbyists: service.listLobbyists.bind(service),
      };
      const details = {
        filings: service.getFiling.bind(service),
        contributions: service.getContribution.bind(service),
        clients: service.getClient.bind(service),
        registrants: service.getRegistrant.bind(service),
        lobbyists: service.getLobbyist.bind(service),
      };
      const result = await settle<{ results: unknown[] }>(lists[noun]({ page_size: 25 }));
      expect(result.results).toHaveLength(1);
      expect(await settle<unknown>(details[noun](id))).toEqual(result.results[0]);
      expect(calls.map((x) => x.url.pathname)).toEqual([
        `/api/v1/${noun}/`,
        `/api/v1/${noun}/${id}/`,
      ]);
      expect(calls[0]?.init).toMatchObject({
        redirect: 'error',
        headers: { Accept: 'application/json' },
      });
      expect(result.results[0]).toHaveProperty(
        noun === 'filings' || noun === 'contributions' ? 'registrant.id' : 'id',
        noun === 'filings' || noun === 'contributions' || noun === 'registrants'
          ? '1'
          : noun === 'clients'
            ? '2'
            : '4',
      );
      const text = formatResult(result)[0]?.text ?? '';
      const start = text.indexOf('\n');
      const fence = text.slice(0, start - 4);
      expect(JSON.parse(text.slice(start + 1, text.indexOf(`\n${fence}`, start)))).toEqual(result);
    },
  );
  it('fetches every official constants path', async () => {
    const { service, calls } = source((url) =>
      Response.json([
        url.pathname === '/api/v1/constants/filing/governmententities/'
          ? { id: 211, name: 'Synthetic board', extra: null }
          : { value: 'TEC', name: 'Synthetic label', extra: null },
      ]),
    );
    const paths = {
      issue_codes: 'filing/lobbyingactivityissues',
      filing_types: 'filing/filingtypes',
      government_entities: 'filing/governmententities',
      countries: 'general/countries',
      states: 'general/states',
      prefixes: 'lobbyist/prefixes',
      suffixes: 'lobbyist/suffixes',
      contribution_types: 'contribution/itemtypes',
    } as const;
    for (const topic of Object.keys(paths) as (keyof typeof paths)[])
      expect((await settle(service.constants(topic))).entries).toEqual([
        topic === 'government_entities'
          ? { id: '211', value: '211', name: 'Synthetic board', extra: null }
          : { value: 'TEC', name: 'Synthetic label', extra: null },
      ]);
    expect(calls.map((x) => x.url.pathname)).toEqual(
      Object.values(paths).map((path) => `/api/v1/constants/${path}/`),
    );
  });
  it.each([211, '000211', '900719925474099312345'])(
    'normalizes government entity constant identity %s without dropping source fields',
    async (id) => {
      const { service, calls } = source((url) => {
        if (url.pathname !== '/api/v1/constants/filing/governmententities/')
          throw new Error(`Unmatched ${url}`);
        return Response.json([{ id, name: 'Synthetic board', future: { nested: [null, false] } }]);
      });
      expect((await settle(service.constants('government_entities'))).entries).toEqual([
        {
          id: String(id),
          value: String(id),
          name: 'Synthetic board',
          future: { nested: [null, false] },
        },
      ]);
      expect(calls).toHaveLength(1);
    },
  );
  it('rejects unsafe numeric government entity constants without retry', async () => {
    const { service, calls } = source(() =>
      Response.json([{ id: Number.MAX_SAFE_INTEGER + 1, name: 'Synthetic board' }]),
    );
    await expect(settle(service.constants('government_entities'))).rejects.toMatchObject({
      data: { reason: 'source_schema_changed', retryable: false },
    });
    expect(calls).toHaveLength(1);
  });
  it('returns genuine empty pages and preserves huge string and safe integer identities', async () => {
    const { service } = source((url) =>
      Response.json(
        url.pathname.includes('/clients/')
          ? page([{ id: '000900719925474099312345', name: 'Synthetic' }])
          : page(),
      ),
    );
    expect(await settle(service.listFilings({}))).toEqual(page());
    expect((await settle(service.listClients({}))).results[0]?.id).toBe('000900719925474099312345');
  });
  it.each([{ issue_code: 'TEC' }, { page_size: 26 }, { page: 0 }, { page_size: '' }])(
    'rejects invalid filters %j before fetch',
    (filters) => {
      const { service, calls } = source(() => {
        throw new Error('Unexpected fetch');
      });
      expect(() => service.listFilings(filters)).toThrow();
      expect(calls).toEqual([]);
    },
  );
  it.each(['../1', 'https://evil.test', '1?x=2', ''])(
    'rejects unsafe detail ID %s before fetch',
    (id) => {
      const { service, calls } = source(() => {
        throw new Error('Unexpected fetch');
      });
      expect(() => service.getClient(id)).toThrow();
      expect(calls).toEqual([]);
    },
  );
});

describe('validated pagination', () => {
  it.each(['filings', 'contributions', 'clients', 'registrants', 'lobbyists'] as const)(
    'binds %s links to exact host, path, filters and next page',
    (noun) => {
      const { service, calls } = source(() => {
        throw new Error('Unexpected fetch');
      });
      const base = `https://lda.gov/api/v1/${noun}/?page_size=25&page=2`;
      expect(service.validateNext(noun, base, { page_size: 25 }, 1)).toBe(2);
      expect(service.validateNext(noun, null, {}, 1)).toBeNull();
      for (const bad of [
        base.replace('lda.gov', 'lda.gov.evil.test'),
        base.replace('https:', 'http:'),
        base.replace(`/${noun}/`, '/other/'),
        base.replace('page=2', 'page=1'),
        base.replace('page=2', 'page=3'),
        `${base}&page=2`,
        `${base}&unknown=1`,
        base.replace('25', '24'),
        `${base}#fragment`,
        base.replace('https://', 'https://user:secret@'),
        'not a url',
      ])
        expect(() => service.validateNext(noun, bad, { page_size: 25 }, 1)).toThrow(
          expect.objectContaining({
            data: expect.objectContaining({ reason: 'pagination_invalid' }),
          }),
        );
      expect(calls).toEqual([]);
    },
  );
});

describe('transport failures and shared budget', () => {
  function expectMcpError(error: unknown): McpError {
    expect(error).toBeInstanceOf(McpError);
    if (!(error instanceof McpError)) throw new Error('Expected McpError');
    return error;
  }
  const AKAMAI_403_HTML = `<HTML><HEAD>
<TITLE>Access Denied</TITLE>
</HEAD><BODY>
<H1>Access Denied</H1>
 
You don't have permission to access "http&#58;&#47;&#47;lda&#46;gov&#47;api&#47;v1&#47;filings&#47;&#63;" on this server.<P>
Reference&#32;&#35;18&#46;4d532217&#46;1797194221&#46;a1e7bd9d
<P>https&#58;&#47;&#47;errors&#46;edgesuite&#46;net&#47;18&#46;4d532217&#46;1797194221&#46;a1e7bd9d</P>
</BODY>
</HTML>`;
  it.each([400, 401, 403, 404])('does not retry HTTP %s', async (status) => {
    const { service, calls } = source(() => new Response('plain failure', { status }));
    await expect(settle(service.listClients({}))).rejects.toMatchObject({
      data: { status, retryable: false },
    });
    expect(calls).toHaveLength(1);
  });
  it('characterizes plain-text 403, JSON 403, and JSON 401 with query params without misclassifying as source_query_blocked', async () => {
    const cases = [
      {
        label: 'plain-text 403',
        response: () => new Response('plain failure', { status: 403 }),
        code: JsonRpcErrorCode.Forbidden,
        status: 403,
      },
      {
        label: 'JSON 403',
        response: () =>
          Response.json(
            { detail: '<HTML><TITLE>Access Denied</TITLE></HTML>' },
            { status: 403, headers: { 'content-type': 'application/json' } },
          ),
        code: JsonRpcErrorCode.Forbidden,
        status: 403,
      },
      {
        label: 'JSON 401',
        response: () =>
          Response.json(
            { detail: 'Invalid token.' },
            { status: 401, headers: { 'content-type': 'application/json' } },
          ),
        code: JsonRpcErrorCode.Unauthorized,
        status: 401,
      },
    ];
    for (const entry of cases) {
      const { service, calls } = source(() => entry.response());
      const error = await settle(
        service.listClients({ client_name: 'Small Business Administration' }),
      ).catch((err: unknown) => err);
      expect(error, entry.label).toMatchObject({
        code: entry.code,
        data: { status: entry.status, retryable: false },
      });
      expect(expectMcpError(error).data).not.toHaveProperty('reason');
      expect(calls).toHaveLength(1);
      service.dispose();
    }
  });
  it.each([
    {
      label: 'admin inside word (administrative)',
      query: { filing_specific_lobbying_issues: 'transfer administrative jurisdiction land' },
      expectedSubstrings: ['"admin"', 'Administration', 'Food and Drug'],
    },
    {
      label: 'admin uppercase',
      query: { filing_specific_lobbying_issues: 'ADMIN' },
      expectedSubstrings: ['"admin"', 'Food and Drug'],
    },
    {
      label: 'admin embedded in badminton',
      query: { filing_specific_lobbying_issues: 'badminton' },
      expectedSubstrings: ['"admin"', 'Food and Drug'],
    },
    {
      label: 'login mixed case',
      query: { filing_specific_lobbying_issues: 'Login.gov integration' },
      expectedSubstrings: ['"login"'],
    },
    {
      label: 'other blocked query without admin or login',
      query: { filing_specific_lobbying_issues: 'some other blocked phrase' },
      expectedSubstrings: ['"admin"', '"login"'],
    },
  ])(
    'classifies Akamai 403 HTML Access Denied for $label as source_query_blocked without retry',
    async ({ query, expectedSubstrings }) => {
      const { service, calls } = source(
        () =>
          new Response(AKAMAI_403_HTML, {
            status: 403,
            headers: { 'content-type': 'text/html' },
          }),
      );
      const error = await settle(service.listFilings({ filing_year: 2026, ...query })).catch(
        (err: unknown) => err,
      );
      const mcpError = expectMcpError(error);
      expect(mcpError).toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        data: {
          reason: 'source_query_blocked',
          status: 403,
          retryable: false,
          recovery: { hint: expect.any(String) },
        },
      });
      for (const expected of expectedSubstrings)
        expect(mcpError.data).toMatchObject({
          recovery: { hint: expect.stringContaining(expected) },
        });
      expect(calls).toHaveLength(1);
    },
  );
  it('does not classify parameterless 403 HTML as source_query_blocked', async () => {
    const { service, calls } = source(
      () =>
        new Response(AKAMAI_403_HTML, {
          status: 403,
          headers: { 'content-type': 'text/html' },
        }),
    );
    const error = await settle(service.listClients({})).catch((err: unknown) => err);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.Forbidden,
      data: { status: 403, retryable: false },
    });
    expect(expectMcpError(error).data).not.toHaveProperty('reason');
    expect(calls).toHaveLength(1);
  });
  it('bounds 403 HTML body reads to 16 KiB and falls back to generic 403 on stalled streams', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Synthetic timeout', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      // Stalled 403 stream falls back after the 2 s body-read bound without stalling the whole exchange.
      let stalledCancelled = false;
      const stalled = source(
        () =>
          new Response(
            new ReadableStream({
              cancel() {
                stalledCancelled = true;
              },
            }),
            { status: 403, headers: { 'content-type': 'text/html' } },
          ),
      );
      const stalledError = await settle(
        stalled.service.listFilings({ filing_specific_lobbying_issues: 'admin' }),
      ).catch((err: unknown) => err);
      expect(stalledCancelled).toBe(true);
      expect(stalledError).toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        data: { status: 403, retryable: false },
      });
      expect(expectMcpError(stalledError).data).not.toHaveProperty('reason');
      expect(stalled.calls).toHaveLength(1);
      stalled.service.dispose();

      // Caller abort while reading a stalled 403 body propagates cancellation instead of a generic 403.
      const abortController = new AbortController();
      const abortReason = new DOMException('Caller cancelled during 403 read', 'AbortError');
      const cancelling = source(
        () =>
          new Response(new ReadableStream({}), {
            status: 403,
            headers: { 'content-type': 'text/html' },
          }),
      );
      const pendingAbort = cancelling.service
        .listFilings(
          { filing_specific_lobbying_issues: 'admin' },
          { signal: abortController.signal },
        )
        .catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(100);
      abortController.abort(abortReason);
      await vi.runAllTimersAsync();
      expect(await pendingAbort).toBe(abortReason);
      cancelling.service.dispose();

      // Oversized 403 HTML whose title sits past 16 KiB stops reading at the cap and falls back.
      let chunksPulled = 0;
      const hugePadding = new Uint8Array(8_192).fill(0x20);
      const oversized = source(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                chunksPulled += 1;
                if (chunksPulled === 1) {
                  controller.enqueue(new TextEncoder().encode('<HTML><HEAD>'));
                } else if (chunksPulled <= 5) {
                  controller.enqueue(hugePadding);
                } else {
                  controller.enqueue(
                    new TextEncoder().encode('<TITLE>Access Denied</TITLE></HTML>'),
                  );
                  controller.close();
                }
              },
            }),
            { status: 403, headers: { 'content-type': 'text/html' } },
          ),
      );
      const oversizedError = await settle(
        oversized.service.listFilings({ filing_specific_lobbying_issues: 'admin' }),
      ).catch((err: unknown) => err);
      expect(chunksPulled).toBeLessThanOrEqual(4);
      expect(oversizedError).toMatchObject({
        code: JsonRpcErrorCode.Forbidden,
        data: { status: 403, retryable: false },
      });
      expect(expectMcpError(oversizedError).data).not.toHaveProperty('reason');
      expect(oversized.calls).toHaveLength(1);
    } finally {
      timeoutSpy.mockRestore();
    }
  });
  it.each([408, 429, 500, 502, 503, 504])('retries HTTP %s exactly once', async (status) => {
    const { service, calls } = source(() => new Response('plain failure', { status }));
    await expect(settle(service.listClients({}))).rejects.toMatchObject({
      data: { status, retryable: true },
    });
    expect(calls).toHaveLength(2);
  });
  it.each([
    '{}',
    'not json',
    JSON.stringify(page([{ id: Number.MAX_SAFE_INTEGER + 1, name: 'Synthetic' }])),
    '{"count":0,"next":null,"results":[],"__proto__":{"x":1}}',
  ])('fails closed without retry on malformed source %s', async (body) => {
    const { service, calls } = source(() => new Response(body));
    await expect(settle(service.listClients({}))).rejects.toMatchObject({
      data: { reason: 'source_schema_changed', retryable: false },
    });
    expect(calls).toHaveLength(1);
  });
  it('retries network and HTML failures but never an arbitrary programmer error', async () => {
    for (const failure of [new TypeError('Synthetic network'), '<html>unavailable</html>']) {
      const { service, calls } = source(() => {
        if (failure instanceof Error) throw failure;
        return new Response(failure);
      });
      await expect(settle(service.listClients({}))).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
      });
      expect(calls).toHaveLength(2);
      service.dispose();
    }
    const error = new Error('Synthetic programmer failure');
    const { service, calls } = source(() => {
      throw error;
    });
    await expect(settle(service.listClients({}))).rejects.toBe(error);
    expect(calls).toHaveLength(1);
  });
  it('shares starts across simultaneous instances and endpoint methods', async () => {
    const first = source(() => Response.json(page()));
    const second = new LdaService({ fetch: first.fetcher });
    services.push(second);
    const pending = Promise.all([
      first.service.listClients({}),
      second.listRegistrants({}),
      first.service.listLobbyists({}),
    ]);
    await settle(pending);
    expect(first.calls.map((x) => x.at - first.calls[0]!.at)).toEqual([0, 4100, 8200]);
  });
  it('uses the authenticated shared budget and token header', async () => {
    const boundary = source(() => Response.json(page()));
    boundary.service.dispose();
    const authenticated = new LdaService({
      apiKey: 'synthetic-test-token',
      fetch: boundary.fetcher,
    });
    services.push(authenticated);
    await settle(Promise.all([authenticated.listClients({}), authenticated.listRegistrants({})]));
    expect(boundary.calls.map((call) => call.at - boundary.calls[0]!.at)).toEqual([0, 510]);
    expect(boundary.calls[0]?.init?.headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Token synthetic-test-token',
    });
  });
  it('does not fetch queued work whose absolute deadline expires before its paced start', async () => {
    const { service, calls } = source(() => Response.json(page()));
    const first = service.listClients({});
    const queued = service.listRegistrants({}, { deadlineAtMs: Date.now() + 1000 });
    const observed = queued.catch((error: unknown) => error);
    await settle(first);
    expect(await observed).toBeInstanceOf(Error);
    expect(calls).toHaveLength(1);
  });
  it('refuses a Retry-After beyond the retry cap without retrying before upstream permits', async () => {
    const { service, calls } = source(
      () => new Response('rate limit', { status: 429, headers: { 'Retry-After': '999999' } }),
    );
    await expect(
      settle(service.listClients({}, { deadlineAtMs: Date.now() + 44000 })),
    ).rejects.toMatchObject({ data: { status: 429, retryAfter: '999999' } });
    expect(calls).toHaveLength(1);
  });
  it('honors an accepted Retry-After and returns the successful second response', async () => {
    let attempt = 0;
    const { service, calls } = source(() =>
      ++attempt === 1
        ? new Response('rate limit', { status: 429, headers: { 'Retry-After': '10' } })
        : Response.json(page()),
    );
    expect(await settle(service.listClients({}))).toEqual(page());
    expect(calls.map((call) => call.at - calls[0]!.at)).toEqual([0, 10000]);
  });
  it('rejects an over-deadline Retry-After without another attempt', async () => {
    const { service, calls } = source(
      () => new Response('rate limit', { status: 429, headers: { 'Retry-After': '10' } }),
    );
    await expect(
      settle(service.listClients({}, { deadlineAtMs: Date.now() + 5000 })),
    ).rejects.toMatchObject({ data: { status: 429 } });
    expect(calls).toHaveLength(1);
  });
  it('preserves complete 25-record pages including unknown nested disclosures', async () => {
    const records = Array.from({ length: 25 }, (_, index) => ({
      ...filing,
      filing_uuid: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    }));
    const { service } = source(() => Response.json(page(records)));
    const result = await settle(service.listFilings({ page_size: 25 }));
    expect(result.results).toHaveLength(25);
    expect(result.results[24]).toMatchObject({
      registrant: { id: '1' },
      client: { id: '0002' },
      future: { nested: [{ text: 'é🌲' }] },
      lobbying_activities: [
        { government_entities: [{ id: '3', name: null }], future: { values: [null, false, 0] } },
      ],
    });
  });
  it('fails closed on nested own prototype keys', async () => {
    const body =
      '{"count":1,"next":null,"results":[{"id":1,"name":"Synthetic","future":{"__proto__":null}}]}';
    const { service, calls } = source(() => new Response(body));
    await expect(settle(service.listClients({}))).rejects.toMatchObject({
      data: { reason: 'source_schema_changed', retryable: false },
    });
    expect(calls).toHaveLength(1);
  });
  it('does not start after an expired deadline or retry beyond the remaining budget', async () => {
    const { service, calls } = source(() => new Response('unavailable', { status: 503 }));
    /**
     * A bound that elapses between acquisition's stop check and this check is a missed page bound: it carries the
     * reason acquire() pauses on, like an expiry inside the retry ladder, rather than failing the paused call.
     */
    expect(() => service.listClients({}, { deadlineAtMs: Date.now() })).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.Timeout,
        data: expect.objectContaining({ reason: 'retry_deadline_exceeded', retryable: false }),
      }),
    );
    expect(calls).toEqual([]);
    await expect(
      settle(service.listClients({}, { deadlineAtMs: Date.now() + 100 })),
    ).rejects.toBeDefined();
    expect(calls).toHaveLength(1);
  });
  it('preserves cancellation during exchange and removes queued work without fetching', async () => {
    const controller = new AbortController();
    const reason = new DOMException('Synthetic caller cancellation', 'AbortError');
    const { service, calls } = source(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    const pending = service.listClients({}, { signal: controller.signal });
    const observed = pending.catch((error) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(reason);
    expect(await observed).toBe(reason);
    expect(calls).toHaveLength(1);
    service.dispose();
    const next = source(() => Response.json(page()));
    await settle(next.service.listClients({}));
    const queuedController = new AbortController();
    const queued = next.service
      .listClients({}, { signal: queuedController.signal })
      .catch((error) => error);
    queuedController.abort(reason);
    expect(await queued).toBe(reason);
    expect(next.calls).toHaveLength(1);
  });
});

/** The shapes a request that runs out of its deadline takes; acquisition pauses on exactly these. */
describe('deadline misses', () => {
  /** A response that never arrives; the exchange rejects only when its own signal aborts. */
  const held = (init: RequestInit | undefined) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  it('ends an exchange still in flight at its deadline as retry_deadline_exceeded', async () => {
    const { service, calls } = source((_url, init) => held(init));
    const startedAt = Date.now();
    const observed = service
      .listFilings({ filing_year: 2024 }, { deadlineAtMs: startedAt + 5000 })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(4999);
    expect(calls[0]?.init?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    expect(await observed).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded' },
    });
    expect(calls).toHaveLength(1);
  });
  it('sheds, before dispatch, a request whose paced slot falls past its deadline', async () => {
    const { service, calls } = source(() => Response.json(page()));
    const first = service.listClients({});
    const late = service
      .listRegistrants({}, { deadlineAtMs: Date.now() + 4099 })
      .catch((error: unknown) => error);
    expect(await late).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'pacer_shed', shedKind: 'wait_projected' },
    });
    await settle(first);
    expect(calls).toHaveLength(1);
  });
  it('sheds a queued request when a 429 cooldown closes the gate past its deadline', async () => {
    const { service, calls } = source(
      (url) =>
        new Promise<Response>((resolve) =>
          setTimeout(
            () =>
              resolve(
                url.pathname === '/api/v1/clients/'
                  ? new Response('rate limit', { status: 429, headers: { 'Retry-After': '30' } })
                  : Response.json(page()),
              ),
            2000,
          ),
        ),
    );
    const startedAt = Date.now();
    const limited = service.listClients({}).catch((error: unknown) => error);
    let shedAt: number | undefined;
    // Its paced slot at 4.1 s fits the 10 s deadline, so it queues; the 429 at 2 s closes the gate until 32 s.
    const queued = service
      .listRegistrants({}, { deadlineAtMs: startedAt + 10_000 })
      .catch((error: unknown) => {
        shedAt = Date.now() - startedAt;
        return error;
      });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await queued).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'pacer_shed', shedKind: 'wait_projected' },
    });
    expect(shedAt).toBe(2000);
    await vi.runAllTimersAsync();
    expect(await limited).toMatchObject({ data: { status: 429 } });
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/api/v1/clients/',
      '/api/v1/clients/',
    ]);
  });
});

describe('constants cache', () => {
  const countries = [
    { value: 'US', name: 'United States' },
    { value: 'XK', name: 'Kosovo' },
  ];
  const states = [{ value: 'WA', name: 'Washington' }];
  const reason = new DOMException('Synthetic caller cancellation', 'AbortError');
  /** A response that never arrives; the exchange rejects only when its own signal aborts. */
  const held = (init: RequestInit | undefined) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  it('serves a topic from the instance cache for 24 hours, then refetches', async () => {
    let body: unknown = countries;
    const { service, calls } = source(() => Response.json(body));
    expect((await settle(service.constants('countries'))).entries).toEqual(countries);
    const fetchedAt = calls[0]!.at;
    body = [{ value: 'NEW', name: 'New vocabulary' }];
    vi.setSystemTime(fetchedAt + SOURCE_CACHE_TTL_MS - 1);
    expect((await settle(service.constants('countries'))).entries).toEqual(countries);
    expect(calls).toHaveLength(1);
    vi.setSystemTime(fetchedAt + SOURCE_CACHE_TTL_MS);
    expect((await settle(service.constants('countries'))).entries).toEqual(body);
    expect(calls).toHaveLength(2);
  });
  it('reports the fetch instant as retrieved_at on cache hits and a new instant after refetch', async () => {
    const { service, calls } = source(() => Response.json(countries));
    const fetched = await settle(service.constants('countries'));
    expect(fetched).toEqual({
      entries: countries,
      retrieved_at: new Date(calls[0]!.at).toISOString(),
    });
    vi.setSystemTime(calls[0]!.at + 60_000);
    const hit = await settle(service.constants('countries'));
    expect(hit.retrieved_at).toBe(fetched.retrieved_at);
    expect(hit.entries).toBe(fetched.entries);
    vi.setSystemTime(calls[0]!.at + SOURCE_CACHE_TTL_MS);
    const refetched = await settle(service.constants('countries'));
    expect(calls).toHaveLength(2);
    expect(refetched.retrieved_at).toBe(new Date(calls[1]!.at).toISOString());
    expect(refetched.retrieved_at).not.toBe(fetched.retrieved_at);
  });
  it('shares one request among concurrent misses and caches each topic separately', async () => {
    const { service, calls } = source((url) =>
      Response.json(url.pathname.includes('/states/') ? states : countries),
    );
    const results = await settle(
      Promise.all([
        service.constants('countries'),
        service.constants('countries'),
        service.constants('states'),
      ]),
    );
    expect(results.map((result) => result.entries)).toEqual([countries, countries, states]);
    expect(results[1]).toBe(results[0]);
    expect((await settle(service.constants('states'))).entries).toEqual(states);
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/api/v1/constants/general/countries/',
      '/api/v1/constants/general/states/',
    ]);
  });
  it('starts every service instance with an empty cache', async () => {
    const first = source(() => Response.json(countries));
    await settle(first.service.constants('countries'));
    const second = new LdaService({ fetch: first.fetcher });
    services.push(second);
    expect((await settle(second.constants('countries'))).entries).toEqual(countries);
    expect(first.calls).toHaveLength(2);
  });
  it.each([
    [
      'an upstream failure',
      () => new Response('unavailable', { status: 503 }),
      'The official LDA request failed. (failed after 2 attempts)',
      { code: JsonRpcErrorCode.ServiceUnavailable, data: { status: 503, retryable: true } },
      2,
    ],
    [
      'a schema-invalid response',
      () => Response.json([{ value: 'US' }]),
      'LDA returned an incompatible source schema.',
      {
        code: JsonRpcErrorCode.SerializationError,
        data: { reason: 'source_schema_changed', retryable: false },
      },
      1,
    ],
  ] as const)(
    'never caches %s and surfaces its own error',
    async (_label, failure, message, error, attempts) => {
      let failing = true;
      const { service, calls } = source(() => (failing ? failure() : Response.json(countries)));
      const outcomes = await settle(
        Promise.allSettled([service.constants('countries'), service.constants('countries')]),
      );
      for (const outcome of outcomes) {
        expect(outcome.status).toBe('rejected');
        if (outcome.status !== 'rejected') continue;
        expect(outcome.reason).toMatchObject(error);
        expect(outcome.reason.message).toBe(message);
      }
      expect(calls).toHaveLength(attempts);
      failing = false;
      expect((await settle(service.constants('countries'))).entries).toEqual(countries);
      expect(calls).toHaveLength(attempts + 1);
    },
  );
  it('lets one waiter cancel without failing the shared request', async () => {
    let release: ((response: Response) => void) | undefined;
    const { service, calls } = source(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const controller = new AbortController();
    const cancelled = service
      .constants('countries', { signal: controller.signal })
      .catch((error) => error);
    const retained = service.constants('countries', { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    controller.abort(reason);
    expect(await cancelled).toBe(reason);
    expect(calls[0]?.init?.signal?.aborted).toBe(false);
    release?.(Response.json(countries));
    expect((await settle(retained)).entries).toEqual(countries);
    expect((await settle(service.constants('countries'))).entries).toEqual(countries);
    expect(calls).toHaveLength(1);
  });
  it('aborts the request when its last waiter cancels and caches nothing', async () => {
    let hold = true;
    const { service, calls } = source((_url, init) =>
      hold ? held(init) : Response.json(countries),
    );
    const controller = new AbortController();
    const pending = service
      .constants('countries', { signal: controller.signal })
      .catch((error) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect(calls[0]?.init?.signal?.aborted).toBe(true);
    hold = false;
    expect((await settle(service.constants('countries'))).entries).toEqual(countries);
    expect(calls).toHaveLength(2);
  });
  it('rejects an already-cancelled caller without a request or a cache read', async () => {
    const { service, calls } = source(() => Response.json(countries));
    await settle(service.constants('countries'));
    const controller = new AbortController();
    controller.abort(reason);
    await expect(service.constants('states', { signal: controller.signal })).rejects.toBe(reason);
    await expect(service.constants('countries', { signal: controller.signal })).rejects.toBe(
      reason,
    );
    expect(calls).toHaveLength(1);
  });
});
