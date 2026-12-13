<div align="center">
  <h1>@cyanheads/us-lobbying-mcp-server</h1>
  <p><b>Search US lobbying disclosures and foreign-agent registrations via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/us-lobbying-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/us-lobbying-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/us-lobbying-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/us-lobbying-mcp-server/releases/latest/download/us-lobbying-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22us-lobbying-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fus-lobbying-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://us-lobbying.caseyjhand.com/mcp](https://us-lobbying.caseyjhand.com/mcp)

</div>

---

## Overview

US federal lobbying disclosures from the Senate's LDA API and foreign-agent registrations from the Department of Justice's FARA records. Search filings, resolve client relationships, inspect lobbyist and contribution disclosures, and analyze reported amounts with optional local SQL. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above; no API key required.

### Tools

| Tool | Description |
|:---|:---|
| `uslobbying_search_filings` | Search registrations and activity reports, retaining original and amended filings |
| `uslobbying_get_client_profile` | Resolve client relationships, then analyze explicitly selected IDs and years |
| `uslobbying_get_issue_spending` | Analyze reported amounts on filings mentioning an issue, or on a registrant's filings across every issue |
| `uslobbying_search_lobbyists` | Find lobbyists and retrieve filing-specific activity and covered-position evidence |
| `uslobbying_get_contributions` | Retrieve LD-203 reports with full or matched-only contribution lists, PAC disclosures, and certifications |
| `uslobbying_search_foreign_agents` | Search FARA registrants, foreign principals, or short-form registrants, or retrieve a registration's chosen live detail collection |
| `uslobbying_list_reference` | Look up official codes, identifiers, methodology, and source limitations |
| `uslobbying_dataframe_query` | Materialize a read-only SQL result and page its complete rows |
| `uslobbying_dataframe_describe` | Inspect staged table schemas, counts, lifecycle, and provenance |
| `uslobbying_dataframe_drop` | Remove a staged table; opt-in |

## Capability reference

### `uslobbying_search_filings` <sub>tool</sub>

- Supply at least one upstream filter: `filing_uuid`, `filing_year` (1999–current UTC year), client/registrant/lobbyist ID or name, `filing_type`, `filing_period`, `specific_issues`, `lobbyist_covered_position`, `affiliated_organization_name`, `posted_after` / `posted_before`, `amount_min` / `amount_max`, `client_state`, `client_country`, `foreign_entity_name`, or `foreign_entity_country`. `specific_issues` and `lobbyist_covered_position` take LDA's observed text grammar: bare words must all appear in any order, quoted phrases must appear adjacent and in order, `OR` (any case) joins alternatives, a leading `-` excludes, and matching is case-insensitive on whole words with no stemming or prefix match. `affiliated_organization_name` is a word-prefix match within one affiliate's name, with no operators. Dates are real `YYYY-MM-DD` calendar dates; amounts are exact decimal USD strings with at most two fractional digits and use native filing-filter semantics. Text is trimmed and blanks omitted. State and country codes are uppercased and checked against LDA's two-letter codes (`uslobbying_list_reference` topics `states` and `countries`, LDA entries only; FARA country labels are not valid filter values), so an unknown code fails `invalid_filter` before any request. Filters combine conjunctively; optional `issue_code` applies locally and cannot narrow upstream requests.
- Pass a `filing_uuid` from lobbyist evidence or analytical selections to retrieve the complete filing, including nested source fields and document links.
- Returns whole `filings` with `amendment_policy: "all_versions"`, separate nullable USD decimal-string `income` / `expenses`, document links, and nested disclosures. Activity `description` and `lobbyists` are omitted unless `include` names `activity_descriptions` / `activity_lobbyists`; `filing_uuid` returns both. `page_size` defaults to 10 (cap 25). Shared delivery rules appear under Features.

---

### `uslobbying_get_client_profile` <sub>tool</sub>

- `mode: "resolve"` (default) requires `client_name`; `mode: "profile"` requires explicit `client_ids` and `years` (1999–current UTC year). Pass each candidate's `id`, not its registrant-assigned `client_id`. IDs identify relationships with registrants; candidates are never automatically merged into a corporate identity.
- Profile returns `status: "collecting"` until acquisition completes, then typed `annual_ledgers`, `selections`, `firms`, `clients`, `issue_codes`, `targeted_entities`, `selected_filings`, `activities`, and `raw_filings` across output windows of `page_size` rows (default 25, cap 250; resolve mode caps at 25). `row_set_totals` / `row_set_offsets` describe each list's delivery. Activity `description` and `lobbyists` appear in those rows only when `include` names `activity_descriptions` / `activity_lobbyists`; totals and SQL datasets are unaffected.
- Optional nonempty, unique `row_sets` selects which of those lists to deliver inline. Omission delivers every set; `raw_filings` always means every acquired version, including selected versions. Selection never limits acquisition, analysis, complete-set totals or SQL staging. Omitted sets remain available by restarting the same scope with another selection or querying staged tables. On a continuation, omit `row_sets` or list the first call's sets in any order; any other selection fails `cursor_invalid`, including listing every set after a first call that omitted `row_sets`. Offsets and `output_complete` follow the selected stream; notices remain deliverable for every selection.
- Empty client/year partitions produce factual notices naming the selected ID and year; zero rows do not establish whether an ID is valid. Notices share bounded delivery windows and count in `total_records` and delivery counters, while `row_set_totals` counts domain rows only. Follow every cursor.
- With `CANVAS_PROVIDER_TYPE=duckdb`, the first completed-acquisition delivery window returns a `dataset` containing all acquired filings, selected filings, and selected activities. Its exact replay retains the dataset; later windows retain `canvas_id`, `describe_tool`, `query_tool` and table guidance without repeating schemas. Optional input `canvas_id` reuses an existing canvas; an expired token fails `canvas_not_found`.

---

### `uslobbying_get_issue_spending` <sub>tool</sub>

- Requires explicit `years` and either `issue_code` or `registrant_id`; optional `client_id` / `registrant_id` narrow upstream acquisition. All versions are acquired before latest-period selection and local issue filtering; broad scans can take hours.
- With `registrant_id` and no `issue_code`, ledgers cover every selected filing of that registrant across all issues, broken out per client relationship in `clients`, with a notice saying so; `client_id` alone is rejected.
- Returns the same collecting/final analytical lists, optional `row_sets` selection, `include` selector, `page_size` (default 25, cap 250) and dataset routing as profile mode, with `attribution_basis: "whole_filing_mentions_issue"`. Whole-filing amounts overlap across issue buckets and are not allocated issue spending.

---

### `uslobbying_search_lobbyists` <sub>tool</sub>

- `mode: "search"` (default) requires `name`, `registrant_name`, or `registrant_id`; `mode: "activity"` requires `lobbyist_id` and `filing_year`, with optional `client_id` and `covered_positions_only`, which checks only that the lobbyist's disclosure is nonblank; search position text with `uslobbying_search_filings` `lobbyist_covered_position`.
- Returns identity `lobbyists` or filing-scoped `evidence`, including the matching participant, matched activity, original indexes, and filing UUID/document. Evidence activities omit `description` and `lobbyists` unless activity mode's `include` names `activity_descriptions` / `activity_lobbyists`. Use the filing UUID with `uslobbying_search_filings` for the complete filing. Covered positions are disclosed text, not verified current employment.
- `page_size` defaults to 25: identity search caps at 25, activity evidence at 1,000.

---

### `uslobbying_get_contributions` <sub>tool</sub>

- Requires `filing_year` (2008–current UTC year); optional `filing_period` (`mid_year` / `year_end`), registrant/lobbyist selectors, `contribution_type`, `contributor`, `payee`, `honoree`, inclusive `contribution_date_after` / `contribution_date_before`, inclusive local item `amount_min` / `amount_max` decimal USD strings, and `matched_items_only` (default `false`). Unknown item amounts cannot satisfy a bound. Contribution amount predicates run locally because native amount filters do not reliably select matching reports.
- Returns full parent `reports` with `contribution_item_count` (full pre-trim item count), `contribution_items` (complete by default; only matched items in original order when `matched_items_only` is `true` with an item-level filter, or complete with a notice when no item-level filter is set), and original 0-based `matched_item_indexes` where every child predicate matched the same item. Originals and amendments remain separate; `report_count_in_batch` and `item_count_in_batch` (items returned in this batch) are not donation totals. `page_size` counts whole reports: default 10, cap 25.

---

### `uslobbying_search_foreign_agents` <sub>tool</sub>

- `mode: "search"` (default) searches daily XML snapshots; choose `entity: "registrants"` (default), `"foreign_principals"`, or `"short_forms"` (the individuals filed under a registration, matched by first and last name; a hit is a name match, not an identity across registrations or with LDA lobbyists), optional literal token-AND `name_contains`, and exact `country` labels for principals only. `status` is `active` (default), `terminated`, or `all`; principal and short-form status is independent of registrant status (`registrant_status`).
- `mode: "detail"` requires a digit-string `registration_number` and retrieves the chosen live collection: `foreign_principals` (default), `short_forms`, or `documents`, then joins `registrant_status` and its listing from the cached daily registrant snapshot. `detail: "documents"` also accepts optional open-string `document_type` and `country` filters, matched locally case-insensitively against live RegDocs labels without bulk-snapshot validation (preserving RegDocs punctuation such as `KOREA, SOUTH`; filtered-empty results name the unfiltered document count and omit the "never existed" notice). When the registrant snapshot cannot be read within its bound, lacks the registration, or lists it with conflicting statuses, `registrant_status` is omitted, `listing_url` is the default Active listing, and a notice says status is unknown and why; an unreadable snapshot never fails a detail call, and after an upstream or archive failure detail status reads cool down briefly (60 s default, up to 300 s on upstream `Retry-After`) so repeated detail calls degrade immediately while `search` continues attempting uncached loads. An empty `active` principal or short-form collection notes that `status: "all"` also returns terminated records. Terminated principals and short forms carry `termination_date`. Documents require `status: "all"` (the effective default for documents); an empty upstream collection does not prove a registration never existed.
- `page_size` is the number of whole records per window over pinned results (default 25, cap 1,000); follow `next_cursor`. Responses retain source fields, official links, and snapshot retrieval metadata where applicable.

---

### `uslobbying_list_reference` <sub>tool</sub>

- Start with `topic`: `issue_codes`, `filing_types`, `government_entities`, `contribution_types`, `countries`, `states`, `identifiers`, `methodology`, or `fara_rules`; optional `filter` applies literal case-insensitive token-AND matching.
- Returns attributed `entries`, `total_entries`, and `matched_entries` in fixed windows of 125 entries (no count input); follow `next_cursor` for the rest. LDA constants are cached for 24 hours. Countries retain separately attributed LDA codes and FARA labels, without a guessed ISO mapping; only the LDA codes are valid filing filters.

---

### `uslobbying_dataframe_query` <sub>tool</sub>

- Requires `canvas_id` and either one read-only SELECT in `sql` (optional fresh `register_as`) or a stored `result_table` with optional `offset`. `row_limit` defaults to 25; larger positive integers clamp to 100, then any lower provider ceiling, and the clamp is disclosed in `delivery_limits`. Each call returns `min(row_limit, remaining)` whole rows.
- New SQL materializes the complete result. Continue with `result_table` / `next_offset`; `row_count` is exact and `row_order: "sql_result"` means rows follow the materialized result order set by a top-level `ORDER BY` (an `ORDER BY` only inside a CTE or subquery does not guarantee it). An `offset` equal to `row_count` returns no rows; a larger one fails `invalid_filter`. Writes, multiple statements, external reads, and prohibited plan operators fail with typed reasons.
- Missing/expired tables fail `missing_table`; SQL is unavailable without an enabled canvas.

---

### `uslobbying_dataframe_describe` <sub>tool</sub>

- Requires a returned `canvas_id`; optional `table_name` selects one table. Inspect authoritative columns and types before SQL.
- Returns exact row counts, grain, creation/expiry, source tool, acquisition provenance, and materializing SQL where applicable. It does not enumerate other canvases.

---

### `uslobbying_dataframe_drop` <sub>tool</sub>

- Requires `canvas_id` and `table_name`; idempotent, returning `dropped: false` for an absent table.
- Off unless `USLOBBYING_DATAFRAME_DROP_ENABLED=true`; when disabled it is absent from `tools/list`. This deletes local staged data only.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

LDA/FARA-specific:

- Shared source pacing: anonymous LDA access uses 15 requests/minute per originating IP; an optional registered token uses 120/minute. FARA requests start at least 4.1 seconds apart; separate processes must coordinate shared upstream budgets.
- Analytical selection uses the latest posting within each registrant/client/year/period, quarterly from 2008 and semiannual through 2007; a relationship-year that filed both grains keeps its statutory grain and excludes the other as `off_cycle_period`. Equal-latest candidates are marked ambiguous and excluded from sums; this is an analytical rule, not a verified legal amendment lineage.
- Income and expenses remain separate, missing amounts remain unknown, and expense methods retain separate ledgers. Disclosure records establish neither wrongdoing nor policy outcomes or influence.
- FARA search uses complete official daily XML snapshots cached for 24 hours; chosen registration details use the live API plus the registrant snapshot for status. Name search cost is linear in the query. LDA pagination is live and does not promise an immutable historical snapshot.

Agent-friendly output:

- Explicit completion: follow `next_cursor` until `coverage.complete`, then continue final windows until `output_complete`. Filters may be omitted or repeated unchanged; `page_size` compares after clamping, while workload controls (`max_pages`, the cursor) do not change scope identity. LDA `max_pages` is the most upstream pages fetched per call (default one for discovery, five for analytics, cap five); upstream LDA pages are always 25 rows.
- Count-based delivery: every call returns exactly `min(page_size, remaining)` whole records or rows, however large each is; nothing measures bytes, so output size is the caller's `page_size` / `row_limit`. A page is short only at the end of the result or while acquisition is still collecting. Defaults and caps:

  | Tool and mode | Unit | Default | Cap |
  |:---|:---|--:|--:|
  | `uslobbying_search_filings`, `uslobbying_get_contributions` | filing, LD-203 report | 10 | 25 |
  | `uslobbying_search_lobbyists` search, `uslobbying_get_client_profile` resolve | identity, candidate | 25 | 25 |
  | `uslobbying_search_lobbyists` activity | evidence row | 25 | 1,000 |
  | `uslobbying_get_client_profile` profile, `uslobbying_get_issue_spending` | analytical row | 25 | 250 |
  | `uslobbying_search_foreign_agents` | FARA record | 25 | 1,000 |
  | `uslobbying_list_reference` | entry | fixed 125-entry window | — |
  | `uslobbying_dataframe_query` | SQL row (`row_limit`) | 25 | 100, then any lower provider ceiling |

- Delivery controls: LDA, FARA and SQL responses expose `delivery_limits` with `{requested,effective}` pairs for controls clamped on this call; an empty map means none. `USLOBBYING_CLAMP_LIMITS=false` rejects over-cap values with `invalid_filter` instead. Exact cursor replay retains the original response and its disclosure. Zero, negative, fractional and nonfinite controls remain invalid.
- Activity text selector: `include` (`activity_descriptions`, `activity_lobbyists`) restores the activity `description` and `lobbyists` that LDA tools omit by default. Totals, analysis and SQL datasets always cover the complete records.
- Source counts: `coverage.upstream_count`, when known for every partition, sums each partition's latest observed envelope count. It can include duplicate source rows and differs from `unique_records`; live pagination is not a frozen snapshot.
- Recoverable progress: cursors and retained scan data expire 24 hours after acquisition starts. The latest cursor replays its response; older or expired ones fail `cursor_invalid`. In-memory restarts lose progress, filesystem storage keeps it until expiry, and the default 128 MiB acquisition budget favors narrow year/client/registrant scopes.
- Matching response surfaces: `structuredContent` and the JSON text in `content[]` carry the same fields, plus clickable official source links. Analytical `dataset` responses name the staged tables and route to the describe/query tools.
- Published agent skill: `us-lobbying-guide` (root `skills/`, served to MCP clients as `skill://us-lobbying-guide/SKILL.md` and shipped in the npm package, Docker image and `.mcpb` bundle) carries identifier sources, accounting gates and multi-step workflows.

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http us-lobbying-mcp-server https://us-lobbying.caseyjhand.com/mcp
```

Or run it locally. Add the following to your MCP client configuration file.

```json
{
  "mcpServers": {
    "us-lobbying-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/us-lobbying-mcp-server@latest"],
      "env": { "MCP_TRANSPORT_TYPE": "stdio" }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "us-lobbying-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/us-lobbying-mcp-server@latest"],
      "env": { "MCP_TRANSPORT_TYPE": "stdio" }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "us-lobbying-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/us-lobbying-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).
- Anonymous access needs no account or key. Optional registered LDA tokens can be configured as `USLOBBYING_LDA_API_KEY`.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/us-lobbying-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd us-lobbying-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment:**

```sh
cp .env.example .env
# edit .env for optional overrides
```

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `USLOBBYING_LDA_API_KEY` | Optional registered LDA token for the authenticated request allowance. | — |
| `USLOBBYING_DATAFRAME_DROP_ENABLED` | Expose `uslobbying_dataframe_drop`, which removes local staged tables. | `false` |
| `USLOBBYING_CLAMP_LIMITS` | Clamp an over-cap `page_size`, `max_pages` or `row_limit` to its ceiling and disclose it in `delivery_limits`; `false` rejects such values with `invalid_filter`. | `true` |
| `CANVAS_PROVIDER_TYPE` | `none` or `duckdb`; npm/Docker installs can enable local SQL. MCPB fixes this to `none` and keeps complete inline delivery. | `none` |
| `STORAGE_PROVIDER_TYPE` | Acquisition checkpoint storage; `filesystem` opts into durable public-record retention. | `in-memory` |
| `STORAGE_FILESYSTEM_PATH` | Explicit writable directory when selecting filesystem storage. Checkpoints expire 24 hours after acquisition starts. | — |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address; Docker defaults to `0.0.0.0`. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | MCP endpoint path. | `/mcp` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log failed tool arguments/results, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). Free-form secrets are not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP base URL for traces and metrics. | — |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Opt-in OTLP log export endpoint. | — |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

- **Build and run the production version:**

  ```sh
  bun run rebuild
  bun run start:http   # or start:stdio
  ```

- **Run checks and tests:**
  ```sh
  bun run devcheck     # Lints, formats, type-checks
  bun run test         # Runs test suite
  ```

### Docker

```sh
docker build -t us-lobbying-mcp-server .
docker run -p 3010:3010 us-lobbying-mcp-server
```

The image defaults to HTTP on port 3010. Enable SQL with `-e CANVAS_PROVIDER_TYPE=duckdb`; use one server process per storage/upstream budget because acquisition locks and pacing are process-local.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point, direct tool registration, service/canvas lifecycle. |
| `src/config` | Server environment validation and shared tool deadlines. |
| `src/domain` | Validated disclosure records, provenance, delivery contracts, and lossless formatting. |
| `src/mcp-server/tools/definitions` | LDA, FARA, reference, and dataframe tools. |
| `src/services/lda` | Fixed-host LDA client with shared pacing and validated pagination. |
| `src/services/fara` | Daily XML snapshots and live per-registration detail collections. |
| `src/services/acquisition` | Resumable acquisition, replay, storage admission, and count-bounded delivery windows. |
| `src/services/lobbying` | Quarterly and semiannual version selection, exact accounting, and filing-specific evidence. |
| `src/services/canvas` | Complete analytical table staging and stable SQL result delivery. |
| `skills` | Published agent skill served over MCP. |
| `scripts` | Build, devcheck, packaging, and release tooling. |
| `tests` | Unit and integration tests mirroring the source structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) and [`AGENTS.md`](./AGENTS.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register tools directly in the `createApp()` array in `src/index.ts`
- Validate complete upstream records, preserve sparse and unknown fields, and keep income, expenses, relationship IDs, and acquisition/output completion distinct

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
