/** @fileoverview One cancellation deadline for every stage of a tool call. @module config/tool-deadline */
import type { Context } from '@cyanheads/mcp-ts-core';
import { type DeadlineContext, TOOL_DEADLINE_MS } from '@/domain/contracts.js';

/**
 * Fix the call's one deadline at handler entry and preserve caller cancellation. The signal aborts at
 * `deadlineAtMs`; validation, acquisition's graceful stop, every page bound and finalization read the same instant.
 */
export function withToolDeadline<T extends Context>(ctx: T): DeadlineContext<T> {
  const deadlineAtMs = Date.now() + TOOL_DEADLINE_MS;
  return {
    ...ctx,
    deadlineAtMs,
    signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(TOOL_DEADLINE_MS)]),
  };
}
