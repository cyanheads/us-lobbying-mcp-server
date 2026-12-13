/** @fileoverview Fixed-host, paced LDA source acquisition without cursor storage. @module services/lda/lda-service */
import { z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { createPacer, type Pacer, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { EXCHANGE_DEADLINE_MS, SOURCE_CACHE_TTL_MS, TOOL_DEADLINE_MS } from '@/domain/contracts.js';
import { IdSchema, JsonValueSchema } from '@/domain/json.js';
import {
  ClientSchema,
  ContributionReportSchema,
  FilingSchema,
  LdaConstantSchema,
  LobbyistSchema,
  ldaPageSchema,
  normalizeLdaRecord,
  RegistrantSchema,
} from '@/domain/lda.js';
import { SingleFlight } from '@/services/single-flight.js';

const BASE = 'https://lda.gov/api/v1/';
const common = ['page', 'page_size', 'ordering'] as const;
const allowed = {
  filings: [
    ...common,
    'filing_uuid',
    'registrant_id',
    'registrant_name',
    'registrant_country',
    'registrant_ppb_country',
    'client_id',
    'client_name',
    'client_state',
    'client_country',
    'client_ppb_state',
    'client_ppb_country',
    'lobbyist_id',
    'lobbyist_name',
    'lobbyist_covered_position',
    'lobbyist_covered_position_indicator',
    'lobbyist_conviction_disclosure',
    'lobbyist_conviction_disclosure_indicator',
    'lobbyist_conviction_date_range_after',
    'lobbyist_conviction_date_range_before',
    'filing_type',
    'filing_year',
    'filing_period',
    'filing_dt_posted_after',
    'filing_dt_posted_before',
    'filing_amount_reported_min',
    'filing_amount_reported_max',
    'filing_specific_lobbying_issues',
    'affiliated_organization_name',
    'affiliated_organization_country',
    'affiliated_organization_listed_indicator',
    'foreign_entity_name',
    'foreign_entity_country',
    'foreign_entity_listed_indicator',
    'foreign_entity_ppb_country',
    'foreign_entity_ownership_percentage_min',
    'foreign_entity_ownership_percentage_max',
  ],
  contributions: [
    ...common,
    'filing_uuid',
    'filing_type',
    'filing_year',
    'filing_period',
    'filing_dt_posted_after',
    'filing_dt_posted_before',
    'registrant_id',
    'registrant_name',
    'lobbyist_id',
    'lobbyist_name',
    'lobbyist_exclude',
    'contribution_date_after',
    'contribution_date_before',
    'contribution_amount_min',
    'contribution_amount_max',
    'contribution_type',
    'contribution_contributor',
    'contribution_payee',
    'contribution_honoree',
  ],
  clients: [
    ...common,
    'id',
    'client_name',
    'client_state',
    'client_country',
    'client_ppb_state',
    'client_ppb_country',
    'registrant_id',
    'registrant_name',
  ],
  registrants: [
    ...common,
    'id',
    'registrant_name',
    'state',
    'country',
    'ppb_country',
    'dt_updated_after',
    'dt_updated_before',
  ],
  lobbyists: [...common, 'id', 'lobbyist_name', 'registrant_id', 'registrant_name'],
} as const;
/** Endpoint names constrain both filters and continuation paths. */
export type LdaNoun = keyof typeof allowed;
function isAllowed(noun: LdaNoun, key: string): boolean {
  return (allowed[noun] as readonly string[]).includes(key);
}
/** Statuses outside this map classify as ServiceUnavailable (5xx) or ValidationError. */
const STATUS_CODES = new Map<number, JsonRpcErrorCode>([
  [401, JsonRpcErrorCode.Unauthorized],
  [403, JsonRpcErrorCode.Forbidden],
  [404, JsonRpcErrorCode.NotFound],
  [408, JsonRpcErrorCode.Timeout],
  [429, JsonRpcErrorCode.RateLimited],
]);
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const GATEWAY_BLOCK_MAX_BYTES = 16_384;
const GATEWAY_BLOCK_READ_TIMEOUT_MS = 2_000;
const HTML_DOCUMENT = /^\s*<(?:!doctype\s+html|html[\s>])/i;
function isHtmlGatewayBlock(body: string | undefined): boolean {
  return (
    body !== undefined &&
    HTML_DOCUMENT.test(body) &&
    /<title>\s*access denied\s*<\/title>/i.test(body)
  );
}
function gatewayBlockHint(url: URL): string {
  const values = [...url.searchParams.values()];
  if (values.some((value) => /admin/i.test(value)))
    return 'LDA\'s gateway rejects filter text containing "admin" (including inside words such as "Administration" or "administrative"). Reword the text filter to omit that substring (for example, "Food and Drug" instead of "Food and Drug Administration") and retry.';
  if (values.some((value) => /login/i.test(value)))
    return 'LDA\'s gateway rejects filter text containing "login". Reword or omit that term from the text filter and retry.';
  return 'LDA\'s gateway rejected this query string (commonly triggered by substrings such as "admin" or "login"). Simplify or reword text filters and retry.';
}
async function readBoundedErrorPrefix(
  response: Response,
  attemptSignal: AbortSignal,
): Promise<string | undefined> {
  const stream = response.body;
  if (!stream) return undefined;
  const readSignal = AbortSignal.any([
    attemptSignal,
    AbortSignal.timeout(GATEWAY_BLOCK_READ_TIMEOUT_MS),
  ]);
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let totalBytes = 0;
  let cancelPromise: Promise<void> | undefined;
  const onAbort = () => {
    cancelPromise = reader.cancel(readSignal.reason).catch(() => {});
  };
  if (readSignal.aborted) {
    onAbort();
    await cancelPromise;
    return undefined;
  }
  readSignal.addEventListener('abort', onAbort, { once: true });
  try {
    while (totalBytes < GATEWAY_BLOCK_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = GATEWAY_BLOCK_MAX_BYTES - totalBytes;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      totalBytes += slice.byteLength;
      text += decoder.decode(slice, { stream: true });
    }
    if (readSignal.aborted) return undefined;
    text += decoder.decode();
    return text;
  } catch {
    return undefined;
  } finally {
    readSignal.removeEventListener('abort', onAbort);
    if (cancelPromise) {
      await cancelPromise;
    } else {
      try {
        await reader.cancel();
      } catch {
        // Stream may already be closed or errored.
      }
    }
  }
}
/** Only official endpoint parameters are representable. Runtime validation also rejects unknown keys. */
export type LdaFilters<N extends LdaNoun> = Partial<
  Record<(typeof allowed)[N][number], string | number | boolean>
>;
/** One request's cancellation and deadline. */
export interface LdaRequestOptions {
  /**
   * Absolute epoch-millisecond instant the request's pacer wait, attempts and backoff all end by; acquisition
   * passes its page bound. Without one, the request keeps its own 45 s budget: the shared constants flight serves
   * several calls, each waiter bounded by its own signal.
   */
  deadlineAtMs?: number;
  signal?: AbortSignal;
}
/** Fetch-compatible seam for deterministic transport verification. */
export interface LdaServiceOptions {
  apiKey?: string;
  fetch?: typeof globalThis.fetch;
}
const constantPaths = {
  issue_codes: 'filing/lobbyingactivityissues',
  filing_types: 'filing/filingtypes',
  government_entities: 'filing/governmententities',
  countries: 'general/countries',
  states: 'general/states',
  prefixes: 'lobbyist/prefixes',
  suffixes: 'lobbyist/suffixes',
  contribution_types: 'contribution/itemtypes',
} as const;
/** Supported verified constant families. */
export type LdaConstantTopic = keyof typeof constantPaths;
type LdaConstant = z.infer<typeof LdaConstantSchema>;
/** One topic's verified entries. `entries` is the shared cached array: copy it before mutating. */
export interface LdaConstants {
  entries: LdaConstant[];
  /** ISO 8601 instant this instance fetched the entries; a cache hit reports that fetch. */
  retrieved_at: string;
}
let sharedPacer: Pacer | undefined;
let sharedAuthenticated: boolean | undefined;
function sourcePacer(authenticated: boolean): Pacer {
  if (sharedPacer && sharedAuthenticated !== authenticated)
    throw new Error('LDA authentication mode cannot change after service initialization.');
  sharedAuthenticated = authenticated;
  sharedPacer ??= createPacer({
    name: 'lda',
    limits: [{ requests: authenticated ? 120 : 15, perMs: 60_000 }],
    minStartGapMs: authenticated ? 510 : 4100,
    maxConcurrent: 1,
    maxQueueDepth: 32,
    cooldown: { baseMs: 4100, maxMs: 30_000 },
  });
  return sharedPacer;
}
/** One process-wide upstream gate spans all service instances and tools. */
export class LdaService {
  private readonly transport: typeof globalThis.fetch;
  private readonly apiKey: string | undefined;
  private readonly pacer: Pacer;
  private readonly constantsCache = new Map<LdaConstantTopic, LdaConstants>();
  private readonly constantsFlights = new SingleFlight<LdaConstantTopic, LdaConstants>();
  constructor(options: LdaServiceOptions = {}) {
    this.apiKey = options.apiKey;
    this.transport = options.fetch ?? globalThis.fetch;
    this.pacer = sourcePacer(Boolean(options.apiKey));
  }
  /** Release queued work during application teardown. */
  dispose(): void {
    this.pacer.dispose();
    if (sharedPacer === this.pacer) {
      sharedPacer = undefined;
      sharedAuthenticated = undefined;
    }
  }
  private url<N extends LdaNoun>(noun: N, filters: LdaFilters<N>): URL {
    const url = new URL(`${noun}/`, BASE);
    for (const [key, value] of Object.entries(filters)) {
      if (!isAllowed(noun, key))
        throw validationError('Unsupported LDA endpoint filter.', {
          reason: 'invalid_filter',
          parameter: key,
        });
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const size = url.searchParams.get('page_size');
    const page = url.searchParams.get('page');
    if (
      (size !== null && (!/^\d+$/.test(size) || Number(size) < 1 || Number(size) > 25)) ||
      (page !== null && (!/^\d+$/.test(page) || Number(page) < 1))
    )
      throw validationError(
        'LDA page and page_size must be valid positive integers; page_size cannot exceed 25.',
        { reason: 'invalid_filter' },
      );
    return url;
  }
  /** Validate an untrusted source link and return only its advancing page number. Requests rebuild stored filters. */
  validateNext<N extends LdaNoun>(
    noun: N,
    next: string | null,
    filters: LdaFilters<N>,
    currentPage: number,
  ): number | null {
    if (next === null) return null;
    const invalid = () =>
      serviceUnavailable('LDA returned an invalid or nonprogressing pagination link.', {
        reason: 'pagination_invalid',
        retryable: false,
      });
    let link: URL;
    try {
      link = new URL(next);
    } catch {
      throw invalid();
    }
    const expected = this.url(noun, filters);
    if (
      link.origin !== expected.origin ||
      link.pathname !== expected.pathname ||
      link.username ||
      link.password ||
      link.hash
    )
      throw invalid();
    for (const key of link.searchParams.keys())
      if (!isAllowed(noun, key) || link.searchParams.getAll(key).length !== 1) throw invalid();
    const page = link.searchParams.get('page');
    if (!page || !/^\d+$/.test(page) || Number(page) !== currentPage + 1) throw invalid();
    expected.searchParams.delete('page');
    const actual = new URLSearchParams(link.searchParams);
    actual.delete('page');
    expected.searchParams.sort();
    actual.sort();
    if (expected.searchParams.toString() !== actual.toString()) throw invalid();
    return Number(page);
  }
  private request<T>(url: URL, schema: z.ZodType<T>, options: LdaRequestOptions): Promise<T> {
    const deadline = options.deadlineAtMs ?? Date.now() + TOOL_DEADLINE_MS;
    // The retry ladder's expiry reason: a bound that elapses after acquisition's stop check is a missed page bound.
    if (deadline <= Date.now())
      throw timeout('The LDA acquisition deadline has elapsed.', {
        reason: 'retry_deadline_exceeded',
        retryable: false,
      });
    return withRetry(
      ({ signal, remainingMs }) =>
        this.pacer.run(
          async (queuedSignal) => {
            const exchange = AbortSignal.any([
              queuedSignal,
              AbortSignal.timeout(EXCHANGE_DEADLINE_MS),
            ]);
            let response: Response;
            let body: string;
            try {
              response = await this.transport(url, {
                signal: exchange,
                redirect: 'error',
                headers: {
                  Accept: 'application/json',
                  ...(this.apiKey ? { Authorization: `Token ${this.apiKey}` } : {}),
                },
              });
              if (!response.ok) {
                const { status } = response;
                if (
                  status === 403 &&
                  url.searchParams.size > 0 &&
                  !response.headers.get('content-type')?.toLowerCase().includes('json')
                ) {
                  const errorBody = await readBoundedErrorPrefix(response, exchange);
                  signal.throwIfAborted();
                  if (isHtmlGatewayBlock(errorBody)) {
                    throw new McpError(
                      JsonRpcErrorCode.Forbidden,
                      'The official LDA gateway blocked this query string.',
                      {
                        reason: 'source_query_blocked',
                        status,
                        retryable: false,
                        recovery: { hint: gatewayBlockHint(url) },
                      },
                    );
                  }
                } else {
                  await response.body?.cancel();
                }
                const code =
                  STATUS_CODES.get(status) ??
                  (status >= 500
                    ? JsonRpcErrorCode.ServiceUnavailable
                    : JsonRpcErrorCode.ValidationError);
                const retryAfter = response.headers.get('retry-after');
                throw new McpError(code, 'The official LDA request failed.', {
                  status,
                  retryable: RETRYABLE_STATUSES.has(status),
                  ...(retryAfter ? { retryAfter } : {}),
                });
              }
              body = await response.text();
            } catch (error) {
              signal.throwIfAborted();
              if (error instanceof McpError) throw error;
              if (
                error instanceof TypeError ||
                exchange.aborted ||
                (error instanceof DOMException &&
                  ['NetworkError', 'AbortError', 'TimeoutError'].includes(error.name))
              )
                throw serviceUnavailable(
                  'The official LDA exchange could not complete.',
                  { retryable: true },
                  { cause: error },
                );
              throw error;
            }
            exchange.throwIfAborted();
            if (HTML_DOCUMENT.test(body))
              throw serviceUnavailable('LDA returned HTML instead of JSON.', { retryable: true });
            let value: unknown;
            try {
              value = normalizeLdaRecord(JsonValueSchema.parse(JSON.parse(body)));
            } catch (error) {
              throw serializationError(
                'LDA returned an incompatible JSON response.',
                { reason: 'source_schema_changed', retryable: false },
                { cause: error },
              );
            }
            const parsed = schema.safeParse(value);
            if (!parsed.success)
              throw serializationError('LDA returned an incompatible source schema.', {
                reason: 'source_schema_changed',
                retryable: false,
              });
            signal.throwIfAborted();
            return parsed.data;
          },
          { signal, maxWaitMs: remainingMs },
        ),
      {
        ...(options.signal ? { signal: options.signal } : {}),
        deadlineMs: Math.max(1, deadline - Date.now()),
        maxRetries: 1,
        baseDelayMs: 1000,
        maxDelayMs: 30_000,
        operation: 'lda.request',
        isTransient: (error) => error instanceof McpError && error.data?.retryable === true,
      },
    );
  }
  /** Fetch one complete raw filing page, including every version. */
  listFilings(filters: LdaFilters<'filings'>, options: LdaRequestOptions = {}) {
    return this.request(this.url('filings', filters), ldaPageSchema(FilingSchema), options);
  }
  /** Fetch one LD-203 page, preserving complete child lists. */
  listContributions(filters: LdaFilters<'contributions'>, options: LdaRequestOptions = {}) {
    return this.request(
      this.url('contributions', filters),
      ldaPageSchema(ContributionReportSchema),
      options,
    );
  }
  /** Resolve relationship candidates without merging names. */
  listClients(filters: LdaFilters<'clients'>, options: LdaRequestOptions = {}) {
    return this.request(this.url('clients', filters), ldaPageSchema(ClientSchema), options);
  }
  /** Fetch one registrant page. */
  listRegistrants(filters: LdaFilters<'registrants'>, options: LdaRequestOptions = {}) {
    return this.request(this.url('registrants', filters), ldaPageSchema(RegistrantSchema), options);
  }
  /** Fetch identity records, not filing-scoped employment evidence. */
  listLobbyists(filters: LdaFilters<'lobbyists'>, options: LdaRequestOptions = {}) {
    return this.request(this.url('lobbyists', filters), ldaPageSchema(LobbyistSchema), options);
  }
  private detail<T>(noun: LdaNoun, id: string, schema: z.ZodType<T>, options: LdaRequestOptions) {
    if (
      !(noun === 'filings' || noun === 'contributions'
        ? z.string().uuid().safeParse(id).success
        : /^\d+$/.test(id))
    )
      throw validationError('Invalid LDA record identifier.', { reason: 'invalid_filter' });
    return this.request(new URL(`${noun}/${encodeURIComponent(id)}/`, BASE), schema, options);
  }
  /** Fetch a complete filing by UUID. */
  getFiling(id: string, options: LdaRequestOptions = {}) {
    return this.detail('filings', id, FilingSchema, options);
  }
  /** Fetch one complete LD-203 report. */
  getContribution(id: string, options: LdaRequestOptions = {}) {
    return this.detail('contributions', id, ContributionReportSchema, options);
  }
  /** Fetch one client relationship. */
  getClient(id: string, options: LdaRequestOptions = {}) {
    return this.detail('clients', id, ClientSchema, options);
  }
  /** Fetch one registrant. */
  getRegistrant(id: string, options: LdaRequestOptions = {}) {
    return this.detail('registrants', id, RegistrantSchema, options);
  }
  /** Fetch one lobbyist identity. */
  getLobbyist(id: string, options: LdaRequestOptions = {}) {
    return this.detail('lobbyists', id, LobbyistSchema, options);
  }
  /**
   * Fetch an official reference family through this instance's 24-hour per-topic cache. Concurrent
   * misses share one request; a failed or schema-invalid response is never cached, and a waiter's
   * cancellation rejects only that waiter.
   */
  async constants(
    topic: LdaConstantTopic,
    options: Pick<LdaRequestOptions, 'signal'> = {},
  ): Promise<LdaConstants> {
    const { signal } = options;
    signal?.throwIfAborted();
    const cached = this.constantsCache.get(topic);
    if (cached && Date.now() - Date.parse(cached.retrieved_at) < SOURCE_CACHE_TTL_MS) return cached;
    return await this.constantsFlights.join(topic, signal, async (flightSignal) => {
      const entries = await this.fetchConstants(topic, flightSignal);
      const fetched = { entries, retrieved_at: new Date().toISOString() };
      this.constantsCache.set(topic, fetched);
      return fetched;
    });
  }
  private fetchConstants(topic: LdaConstantTopic, signal: AbortSignal): Promise<LdaConstant[]> {
    const record =
      topic === 'government_entities'
        ? LdaConstantSchema.omit({ value: true })
            .extend({ id: IdSchema })
            .transform((entry) => ({ ...entry, value: entry.id }))
        : LdaConstantSchema;
    return this.request(new URL(`constants/${constantPaths[topic]}/`, BASE), z.array(record), {
      signal,
    });
  }
}
let service: LdaService | undefined;
function configuredOptions(): LdaServiceOptions {
  const apiKey = getServerConfig().ldaApiKey;
  return apiKey ? { apiKey } : {};
}
/** Initialize once in application setup; transport injection is available to verification. */
export function initLdaService(options?: LdaServiceOptions): void {
  service = new LdaService(options ?? configuredOptions());
}
/** Lazily provide the configured source service for tools. */
export function getLdaService(): LdaService {
  service ??= new LdaService(configuredOptions());
  return service;
}
