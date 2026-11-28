/**
 * @fileoverview uslobbying_search_filings against its one call deadline, through the runtime contract with the real
 * anonymous LDA pacer and retry under fake time: a later page that misses its bound pauses the call with a cursor,
 * and the continuation refetches that page. The transport delays each response by a per-request schedule.
 * @module tests/tools/lda/call-deadline
 */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchFilings } from '../../../src/mcp-server/tools/definitions/lda/search-filings.tool.js';
import { getLdaService, initLdaService } from '../../../src/services/lda/lda-service.js';
import { page, resetTenant, tenant, uuid } from './harness.js';

/** Page `n` carries two filings, numbered `10n + 1` and `10n + 2`. */
const filingsOf = (n: number) => [n * 10 + 1, n * 10 + 2];
const filing = (n: number) => ({
  filing_uuid: uuid(n),
  filing_type: 'Q1',
  filing_year: 2024,
  filing_period: 'first_quarter',
  dt_posted: '2024-04-01T00:00:00Z',
  client: { id: '2', name: 'Synthetic client', state: 'WA' },
  registrant: { id: '1', name: 'Synthetic firm' },
  income: '1.01',
  expenses: null,
  lobbying_activities: [],
});
const uuids = (pages: number[]) => pages.flatMap(filingsOf).map(uuid);
/** How the transport answers one request: after `ms`, a response, or headers then a body that never ends. */
type Answer = { ms: number; status?: number; retryAfter?: string; stallBody?: boolean };
interface Exchange {
  endMs?: number;
  outcome?: 'ok' | 'aborted';
  request: string;
  startMs: number;
}
let t0: number;
let exchanges: Exchange[];
let answer: (request: string) => Answer;
/** Fires once, when a request of that name reaches the transport. */
let onRequest: ((request: string) => void) | undefined;
/** Every transport wait still pending; teardown aborts them so nothing outlives its test. */
const holds = new Set<AbortController>();
const calls: Promise<unknown>[] = [];
const rel = () => Date.now() - t0;
function hold(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  const own = new AbortController();
  holds.add(own);
  const either = signal ? AbortSignal.any([signal, own.signal]) : own.signal;
  return new Promise<void>((resolve, reject) => {
    if (either.aborted) return reject(either.reason);
    const timer = setTimeout(() => {
      holds.delete(own);
      resolve();
    }, ms);
    either.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        holds.delete(own);
        reject(either.reason);
      },
      { once: true },
    );
  });
}
/** A body that never yields a byte and errors when its exchange aborts. */
function stalled(signal: AbortSignal | null | undefined, entry: Exchange): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        const own = new AbortController();
        holds.add(own);
        const either = signal ? AbortSignal.any([signal, own.signal]) : own.signal;
        either.addEventListener(
          'abort',
          () => {
            holds.delete(own);
            entry.endMs = rel();
            entry.outcome = 'aborted';
            controller.error(either.reason);
          },
          { once: true },
        );
      },
    }),
  );
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  /**
   * The platform's AbortSignal.timeout ignores fake timers; arm the call abort and every exchange timeout on the
   * fake clock instead, with the platform's own TimeoutError.
   */
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      ms,
    );
    return controller.signal;
  });
  resetTenant();
  t0 = Date.now();
  exchanges = [];
  onRequest = undefined;
  answer = () => ({ ms: 0 });
  initLdaService({
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== 'https://lda.gov') throw new Error(`Unexpected source ${url.origin}`);
      const request = url.pathname.includes('/constants/')
        ? 'states'
        : url.pathname === '/api/v1/clients/'
          ? 'clients'
          : `page ${url.searchParams.get('page')}`;
      const entry: Exchange = { request, startMs: rel() };
      exchanges.push(entry);
      onRequest?.(request);
      const planned = answer(request);
      try {
        await hold(planned.ms, init?.signal);
      } catch (error) {
        entry.endMs = rel();
        entry.outcome = 'aborted';
        throw error;
      }
      if (planned.stallBody) return stalled(init?.signal, entry);
      entry.endMs = rel();
      entry.outcome = 'ok';
      if (planned.status)
        return new Response('upstream', {
          status: planned.status,
          headers: planned.retryAfter ? { 'Retry-After': planned.retryAfter } : {},
        });
      if (request === 'states') return Response.json([{ value: 'WA', name: 'Washington' }]);
      if (request === 'clients') return Response.json(page([]));
      const n = Number(url.searchParams.get('page'));
      const next = new URL(url);
      next.searchParams.set('page', String(n + 1));
      return Response.json({ ...page(filingsOf(n).map(filing), next.href), count: 100 });
    },
  });
});
afterEach(async () => {
  getLdaService().dispose();
  for (const own of holds) own.abort(new DOMException('Test teardown', 'AbortError'));
  holds.clear();
  await vi.runAllTimersAsync();
  await Promise.allSettled(calls.splice(0));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const definition = {
  ...searchFilings,
  handler: (args: never, ctx: Parameters<typeof searchFilings.handler>[1]) =>
    searchFilings.handler(args, { ...ctx, state: tenant.state }),
} as typeof searchFilings;
/** Start one call; `settledAt` reads the fake instant, relative to the test start, its result arrived. */
function start(input: Record<string, unknown>, signal?: AbortSignal) {
  let settledAt: number | undefined;
  const pending = runToolContract(definition, input, signal ? { context: { signal } } : {}).then(
    (result) => {
      settledAt = rel();
      return result;
    },
  );
  calls.push(pending);
  return { pending, settledAt: () => settledAt };
}
/** Both response surfaces: content[] carries the JSON twin of structuredContent. */
function surfaces(result: Awaited<ReturnType<typeof runToolContract>>) {
  const data = z.record(z.string(), z.unknown()).parse(result.structuredContent);
  const text = result.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  if (!result.isError) {
    const fence = text.slice(0, text.indexOf('json\n'));
    expect(
      JSON.parse(text.slice(fence.length + 5, text.indexOf(`\n${fence}`, fence.length + 5))),
    ).toEqual(data);
  }
  return { data, text };
}
const filingUuids = (data: Record<string, unknown>) =>
  z
    .array(z.object({ filing_uuid: z.string() }))
    .parse(data.filings)
    .map((row) => row.filing_uuid);
/** Continue a paused scan with an instant transport; it must fetch exactly the page the pause left. */
async function resume(cursor: string, expectedPage: number) {
  answer = () => ({ ms: 0 });
  const before = exchanges.length;
  const next = start({ cursor, max_pages: 1 });
  await vi.advanceTimersByTimeAsync(10_000);
  const { data } = surfaces(await next.pending);
  expect(exchanges.slice(before).map((entry) => entry.request)).toEqual([`page ${expectedPage}`]);
  return filingUuids(data);
}
const WA = { client_state: 'WA', filing_year: 2024, page_size: 25 };

describe('late pages pause at the call deadline', () => {
  /**
   * The call starts at 0 s; its paced `states` validation answers after 3 s, and filings pages start on the
   * anonymous 4.1 s pacer gap. The call deadline is 45 s and every page is bounded by 44 s.
   */
  it.each([
    {
      shape: 'a late page still in flight at the page bound (would end at 44.2 s)',
      pageMs: [1000, 18_000, 18_000, 5000],
      maxPages: 4,
      pausedAtMs: 44_000,
      delivered: [1, 2],
      cut: 3,
      lastRequested: 'page 3',
    },
    {
      shape: 'a page that starts at 40.2 s and is still reading its body at 45 s',
      pageMs: [1000, 14_000, 18_000, 1000],
      stallPage: 4,
      maxPages: 4,
      pausedAtMs: 44_000,
      delivered: [1, 2, 3],
      cut: 4,
      lastRequested: 'page 4',
    },
    {
      shape: 'a pacer slot past the deadline at enqueue (page 5 at 47.1 s)',
      pageMs: [1000, 18_000, 16_800, 200, 2000],
      maxPages: 5,
      pausedAtMs: 43_200,
      delivered: [1, 2, 3, 4],
      cut: 5,
      // Shed before dispatch: page 5 never reaches the transport.
      lastRequested: 'page 4',
    },
  ])('pauses on $shape, and the continuation refetches that page', async (timeline) => {
    answer = (request) =>
      request === 'states'
        ? { ms: 3000 }
        : {
            ms: timeline.pageMs[Number(request.slice(5)) - 1] ?? 0,
            stallBody: request === `page ${timeline.stallPage}`,
          };
    const call = start({ ...WA, max_pages: timeline.maxPages });
    await vi.advanceTimersByTimeAsync(45_000);
    const result = await call.pending;
    const { data } = surfaces(result);
    expect(result.isError, JSON.stringify(data)).not.toBe(true);
    expect(call.settledAt()).toBe(timeline.pausedAtMs);
    expect(data).toMatchObject({
      records_returned: timeline.delivered.length * 2,
      output_complete: false,
      truncated: true,
      next_cursor: expect.any(String),
      coverage: { complete: false, pages_fetched: timeline.delivered.length },
    });
    const first = filingUuids(data);
    expect(first).toEqual(uuids(timeline.delivered));
    expect(exchanges.map((entry) => entry.request).at(-1)).toBe(timeline.lastRequested);
    const rest = await resume(String(data.next_cursor), timeline.cut);
    expect([...first, ...rest]).toEqual(uuids([...timeline.delivered, timeline.cut]));
  });
  it('pauses when a 429 cooldown sheds the queued page past its bound, and the continuation refetches it', async () => {
    // No validation request: page 1 starts at 0 s. A concurrent clients request queues ahead of page 2.
    answer = (request) =>
      request === 'clients'
        ? { ms: 15_900, status: 429, retryAfter: '30' }
        : { ms: request === 'page 1' ? 1000 : 0 };
    const call = start({ filing_year: 2024, page_size: 25, max_pages: 2 });
    await vi.advanceTimersByTimeAsync(500);
    const concurrent = getLdaService()
      .listClients({})
      .catch((error: unknown) => error);
    calls.push(concurrent);
    await vi.advanceTimersByTimeAsync(25_000);
    // The clients request starts at 4.1 s and answers 429 at 20 s, closing the gate until 50 s.
    expect(await concurrent).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { status: 429 },
    });
    const result = await call.pending;
    const { data } = surfaces(result);
    expect(result.isError, JSON.stringify(data)).not.toBe(true);
    expect(call.settledAt()).toBe(20_000);
    expect(exchanges.map((entry) => entry.request)).toEqual(['page 1', 'clients']);
    expect(data).toMatchObject({
      records_returned: 2,
      next_cursor: expect.any(String),
      coverage: { complete: false, pages_fetched: 1 },
    });
    expect(filingUuids(data)).toEqual(uuids([1]));
    // The gate reopens at 50 s; the continuation waits for it inside its own budget.
    answer = () => ({ ms: 0 });
    const next = start({ cursor: String(data.next_cursor), max_pages: 1 });
    await vi.advanceTimersByTimeAsync(31_000);
    const resumed = surfaces(await next.pending).data;
    expect(exchanges.map((entry) => entry.request)).toEqual(['page 1', 'clients', 'page 2']);
    expect(exchanges.at(-1)?.startMs).toBe(50_000);
    expect(filingUuids(resumed)).toEqual(uuids([2]));
  });
});

describe('what still fails', () => {
  it('fails a first page that misses its bound with nothing to deliver, at the page bound', async () => {
    answer = (request) => ({ ms: request === 'states' ? 3000 : 60_000 });
    const call = start({ ...WA, max_pages: 2 });
    await vi.advanceTimersByTimeAsync(45_000);
    const result = await call.pending;
    const { data, text } = surfaces(result);
    expect(call.settledAt()).toBe(44_000);
    expect(result.isError).toBe(true);
    expect(data).toMatchObject({
      error: { code: JsonRpcErrorCode.Timeout, data: { reason: 'retry_deadline_exceeded' } },
    });
    expect(text).toContain('retry_deadline_exceeded');
    expect(data).not.toHaveProperty('next_cursor');
    // The 20 s exchange timeout ends the first attempt at 24.1 s; the page bound cuts the retry at 44 s.
    expect(exchanges.map((entry) => [entry.request, entry.outcome, entry.endMs])).toEqual([
      ['states', 'ok', 3000],
      ['page 1', 'aborted', 24_100],
      ['page 1', 'aborted', 44_000],
    ]);
  });
  it('fails as RequestCancelled when the caller cancels while a late page is in flight', async () => {
    const controller = new AbortController();
    answer = (request) =>
      request === 'states'
        ? { ms: 3000 }
        : { ms: [1000, 18_000, 18_000][Number(request.slice(5)) - 1] ?? 0 };
    onRequest = (request) => {
      if (request === 'page 3')
        controller.abort(new DOMException('Synthetic caller cancellation', 'AbortError'));
    };
    const call = start({ ...WA, max_pages: 4 }, controller.signal);
    await vi.advanceTimersByTimeAsync(45_000);
    const result = await call.pending;
    const { data } = surfaces(result);
    expect(call.settledAt()).toBe(26_200);
    expect(result.isError).toBe(true);
    expect(data).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled, message: 'Synthetic caller cancellation' },
    });
    expect(exchanges.at(-1)).toMatchObject({ request: 'page 3', outcome: 'aborted' });
  });
  it('fails on an upstream 5xx from a later page after its bounded retry', async () => {
    answer = (request) =>
      request === 'page 2' ? { ms: 0, status: 503 } : { ms: request === 'states' ? 3000 : 0 };
    const call = start({ ...WA, max_pages: 3 });
    await vi.advanceTimersByTimeAsync(45_000);
    const result = await call.pending;
    const { data } = surfaces(result);
    expect(result.isError).toBe(true);
    expect(data).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { status: 503 } },
    });
    expect(exchanges.map((entry) => entry.request)).toEqual([
      'states',
      'page 1',
      'page 2',
      'page 2',
    ]);
  });
});
