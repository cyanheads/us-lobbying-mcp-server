/** @fileoverview Retrieve semiannual LD-203 reports, contributions, PAC relationships and certifications, preserving original and amended reports. Child predicates must match the same item; full parent lists return by default, or set matched_items_only to return only matched items while keeping original matched_item_indexes and contribution_item_count. Report counts are not donation counts and no cross-report donation total is inferred. @module mcp-server/tools/definitions/lda/get-contributions.tool.ts */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { withToolDeadline } from '@/config/tool-deadline.js';
import { CEILINGS } from '@/domain/delivery-limits.js';
import { formatResult } from '@/domain/format.js';
import { JsonValueSchema } from '@/domain/json.js';
import { ContributionReportSchema } from '@/domain/lda.js';
import { acquire } from '@/services/acquisition/acquisition-service.js';
import { matchContributionItems } from '@/services/lobbying/analysis.js';
import {
  amountFilter,
  commonInput,
  deliveryShape,
  envelope,
  id,
  invalid,
  nativeFilters,
  outputObject,
  provenance,
  scope,
  source,
  validateAmountRange,
  verifyCode,
  year,
} from './shared.js';

const NAME = 'uslobbying_get_contributions';
const ContributionPredicatesSchema = z.object({
  amount_min: z.string().optional(),
  amount_max: z.string().optional(),
  contribution_type: z.string().optional(),
  contributor: z.string().optional(),
  payee: z.string().optional(),
  honoree: z.string().optional(),
  contribution_date_after: z.string().optional(),
  contribution_date_before: z.string().optional(),
});
const Output = z.union([
  z.object({
    ...deliveryShape,
    reports: z
      .array(ContributionReportSchema)
      .describe(
        'Matched parent reports; contribution_items carries the complete list by default, or only matched items when matched_items_only is true with an item-level filter, alongside contribution_item_count and original matched_item_indexes.',
      ),
    report_count_in_batch: z.number().int().describe('Complete parent reports returned.'),
    item_count_in_batch: z
      .number()
      .int()
      .describe('Contribution items returned across reports in this batch.'),
    amendment_policy: z.literal('all_versions').describe('Amendments remain separate reports.'),
  }),
]);
/** Retrieve semiannual LD-203 reports, contributions, PAC relationships and certifications, preserving original and amended reports. Child predicates must match the same item; full parent contribution lists return by default, or set matched_items_only to return only matched items while preserving original matched_item_indexes and contribution_item_count. Report counts are not donation counts and no cross-report donation total is inferred. */
export const getContributions = tool(NAME, {
  description:
    'Retrieve semiannual LD-203 reports, contributions, PAC relationships and certifications, preserving original and amended reports. Child predicates must match the same item; full parent contribution lists return by default, or set matched_items_only to true with an item-level filter to return only matched items while keeping original matched_item_indexes and full contribution_item_count. Report counts are not donation counts and no cross-report donation total is inferred.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    ...commonInput,
    page_size: commonInput.page_size.describe(
      `Whole LD-203 reports delivered per call (each with complete contribution_items by default, or only matched items when matched_items_only is true with an item-level filter): default 10, at most ${CEILINGS.source.page_size}; larger values clamp to it and are disclosed in delivery_limits. Not the upstream page size; a page is short only at the end of the result or while acquisition is still collecting.`,
    ),
    amount_min: amountFilter.describe(
      'Inclusive local same-item minimum exact decimal USD; complete parent lists remain available.',
    ),
    amount_max: amountFilter.describe(
      'Inclusive local same-item maximum exact decimal USD; complete parent lists remain available.',
    ),
    filing_year: year
      .min(2008)
      .optional()
      .describe('Required first-call reporting year, 2008 through current UTC year.'),
    filing_period: z.enum(['mid_year', 'year_end']).optional().describe('Semiannual period.'),
    registrant_id: id.optional().describe('Registrant ID.'),
    lobbyist_id: id.optional().describe('Lobbyist filer ID.'),
    registrant_name: z.string().optional().describe('Registrant name upstream search.'),
    lobbyist_name: z.string().optional().describe('Lobbyist name upstream search.'),
    contribution_type: z
      .string()
      .optional()
      .describe('Official feca, he, me, ple or pic payment code.'),
    contributor: z.string().optional().describe('Case-insensitive literal contributor substring.'),
    payee: z.string().optional().describe('Case-insensitive literal payee substring.'),
    honoree: z.string().optional().describe('Case-insensitive literal honoree substring.'),
    contribution_date_after: z.iso
      .date()
      .optional()
      .describe('Inclusive earliest item calendar date.'),
    contribution_date_before: z.iso
      .date()
      .optional()
      .describe('Inclusive latest item calendar date.'),
    matched_items_only: z
      .boolean()
      .optional()
      .describe(
        'When true and at least one item-level filter (amount_min, amount_max, contribution_type, contributor, payee, honoree, contribution_date_after, contribution_date_before) is set, return only matched items in contribution_items while keeping original 0-based matched_item_indexes and full contribution_item_count. Ignored with a notice when no item-level filter is set. Default false. Fixed for the scan: a continuation omits it or repeats it unchanged.',
      ),
  }),
  output: outputObject(Output.options),
  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Invalid scope, identifier, reference code or mode combination, or an over-cap page_size or max_pages while clamping is disabled.',
      recovery:
        'Call uslobbying_list_reference with topic identifiers or methodology, then retry this tool with the required filters.',
      thrownBy: 'service',
    },
    {
      reason: 'cursor_invalid',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Unknown, expired, stale or mismatched continuation.',
      recovery: 'Restart the same tool with the original filters and omit cursor.',
      thrownBy: 'service',
    },
    {
      reason: 'acquisition_storage_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Storage cannot safely retain a checkpoint.',
      recovery:
        'Retry the last cursor after storage is available, or restart this source tool with narrower year/client/registrant filters; larger durable scans can use STORAGE_PROVIDER_TYPE=filesystem and STORAGE_FILESYSTEM_PATH.',
      thrownBy: 'service',
    },
    {
      reason: 'pagination_invalid',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Invalid or nonprogressing upstream pagination.',
      recovery:
        'Retry the source tool without cursor with a narrower client or registrant scope; consult uslobbying_list_reference topic methodology.',
      thrownBy: 'service',
    },
    {
      reason: 'source_schema_changed',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Successful source response violates its verified schema.',
      recovery:
        'Use uslobbying_list_reference topic methodology for source limitations; retry the source tool after the upstream response format is supported.',
      thrownBy: 'service',
    },
    {
      reason: 'source_query_blocked',
      code: JsonRpcErrorCode.Forbidden,
      retryable: false,
      when: 'The official LDA gateway rejected the request query string with an HTML Access Denied response.',
      recovery:
        'Reword or simplify text filters to avoid substrings blocked by the LDA gateway (such as "admin" or "login") and retry.',
      thrownBy: 'service',
    },
  ],
  async handler(input, requestCtx) {
    const ctx = withToolDeadline(requestCtx);
    const resolved = await scope(input, ctx, NAME, CEILINGS.source);
    const f = resolved.filters;
    validateAmountRange(f);
    if (typeof f.filing_year !== 'number') invalid('filing_year is required on the first call.');
    if (
      typeof f.contribution_date_after === 'string' &&
      typeof f.contribution_date_before === 'string' &&
      f.contribution_date_after > f.contribution_date_before
    )
      invalid('Contribution date range is inverted.');
    // A continuation carries the stored scope its first call already verified.
    if (!input.cursor)
      await verifyCode('contribution_types', f.contribution_type, ctx, 'contribution_type');
    const parsed = ContributionPredicatesSchema.parse(f);
    const predicates: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed))
      if (value !== undefined) predicates[key] = value;
    const hasItemFilters = Object.keys(predicates).length > 0;
    f.matched_items_only ??= false;
    const trimItems = f.matched_items_only === true && hasItemFilters;
    const native = nativeFilters(f, [
      'filing_year',
      'filing_period',
      'registrant_id',
      'lobbyist_id',
      'registrant_name',
      'lobbyist_name',
      'contribution_type',
      'contribution_date_after',
      'contribution_date_before',
    ]);
    for (const key of ['contributor', 'payee', 'honoree'])
      if (typeof f[key] === 'string') native[`contribution_${key}`] = f[key];
    const upstream = source('contributions', [native]);
    const result = await acquire(ctx, {
      tool: NAME,
      scanKind: 'contributions',
      filters: f,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      pageSize: resolved.page_size ?? 10,
      ...(resolved.max_pages ? { maxPages: resolved.max_pages } : {}),
      provenance: provenance(f, resolved.delivery_limits),
      source: {
        ...upstream,
        async fetchPage(...args) {
          const page = await upstream.fetchPage(...args);
          return {
            ...page,
            records: z.array(JsonValueSchema).parse(
              z
                .array(ContributionReportSchema)
                .parse(page.records)
                .map((report) => {
                  const matched_item_indexes = matchContributionItems(report, predicates);
                  const matched = trimItems ? new Set(matched_item_indexes) : undefined;
                  return {
                    ...report,
                    contribution_item_count: report.contribution_items.length,
                    matched_item_indexes,
                    ...(matched
                      ? {
                          contribution_items: report.contribution_items.filter((_, index) =>
                            matched.has(index),
                          ),
                        }
                      : {}),
                  };
                }),
            ),
          };
        },
      },
      matches: (row) =>
        !hasItemFilters ||
        (ContributionReportSchema.parse(row).matched_item_indexes?.length ?? 0) > 0,
      buildResponse: (w, _metadata, stored) => {
        const base = envelope(
          w,
          f,
          'No LD-203 reports matched the completed scope; use uslobbying_list_reference topic contribution_types, then revise uslobbying_get_contributions.',
          stored,
          resolved.delivery_limits,
        );
        return {
          ...base,
          notices:
            f.matched_items_only === true && !hasItemFilters
              ? [
                  ...base.notices,
                  'matched_items_only requires at least one item-level filter (amount_min, amount_max, contribution_type, contributor, payee, honoree, contribution_date_after, or contribution_date_before); complete contribution_items lists were returned.',
                ]
              : base.notices,
          reports: w.records,
          report_count_in_batch: w.records.length,
          item_count_in_batch: z
            .array(ContributionReportSchema)
            .parse(w.records)
            .reduce((sum, r) => sum + r.contribution_items.length, 0),
          amendment_policy: 'all_versions',
        };
      },
    });
    return Output.parse(result.response);
  },
  format: formatResult,
});
