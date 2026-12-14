# Historical rates oracle

Run `bun run test:oracles` from the repository root on Node.js 24. It checks the mortgage, personal loan, car loan and credit card time-series endpoints. CI fails on a failed baseline or an incomplete run. Mutation gaps appear in the report for investigation.

## Four regressions

The [oracle](../apps/api/test/time-series.oracle.ts) failed 42 of 339 tests on the original base `f476abd`. All 339 passed with the fixes in `1433d1e`. The counts below come from separate local HTTP probes. They describe the tested inputs, without estimating production traffic.

| Request or stored value | Before | After |
| --- | --- | --- |
| `startDate=2024-02-29&endDate=2024-02-28` | Empty history returned 404 and unavailable storage returned 500 in all 336 such requests. Even populated histories triggered a read. | All 504 reversed requests returned 400 `invalid_request` with zero reads. |
| One stored mortgage day, queried as a range with `institutionId=institution:nope` | All 100 ranges missing a lender reported `no_data`, including 75 with a term filter. | All returned 404 `institution_not_found`. All 101 probes with a present lender and an unmatched term retained `no_data`. |
| `date=0001-01-01` | All 1,188 valid date samples from years 0001–0099 failed validation. | All reached lookup. Missing days returned 404. All 792 impossible dates in those years still failed validation. |
| A selected row with `data = ''` | All 64 date and one-day range reads returned 404. All 32 wider ranges silently omitted the damaged row. | All 96 returned 500 `server_error`. Discovery and reads of other days succeeded. A valid snapshot with an empty list of providers remains readable. |

The two local HTTP adapters covered reversed dates and empty payloads. A separate Worker adapter probe compared 245 single-date requests with their one-day ranges. Status, error code, index and snapshots agreed in all 245 comparisons after the fixes.

### Integration with paginated reads

By `b7e990d`, the API already rejected reversed ranges before reading storage and fetched history in pages. The same oracle detected 28 failures on that revision. I kept its early validation and pagination, applied the three remaining fixes and verified that all 339 tests passed again.

I also queried a 22-day range on both adapters for all four datasets. A provider present only on day 19 yielded just that day and the full date index. An absent provider returned the dataset's specific 404. An empty payload on day 21 failed the entire request with 500. These probes reach a second page beyond the oracle's four-day limit.

## What the oracle checks

The six laws come from [filters and identifiers](../apps/docs/content/docs/api-reference/concepts.mdx), [responses](../apps/docs/content/docs/api-reference/index.mdx), [history reads](state-machines.md#5-api-reads-history-queries-freshness-and-routing) and the [API contract tests](../apps/api/test/api-contract.test.ts). The maintainer approved the four interpretations above on 2026-12-14. Each law includes a calibration that feeds a wrong response to its check.

| Law | Expected result | Wrong response rejected |
| --- | --- | --- |
| Invalid dates | Reject malformed, incomplete, mixed or reversed selections before reading history. | 404 for February 30 |
| Calendar | Accept real dates in years 0001–9999. | 400 for February 29, 2000 |
| Storage | Distinguish missing rows from failed reads. Return structured JSON. | An exception escaping a database outage |
| Snapshots | Return the complete ascending date index and only the snapshots in the inclusive range. | Empty index for a populated range |
| Providers | Match IDs case-insensitively and identify an absent lender or issuer. | `no_data` for an absent issuer |
| Fixed terms | Keep just the matching fixed offers. | No snapshots despite a matching 12-month offer |

Six laws at one boundary and several gaps in individual helpers prompted a design check. Each history describes one request, the stored rows and any read failure. The model uses Gregorian month lengths and array selection. The driver loads a fresh SQLite database, runs the actual SQL and calls the Worker HTTP adapter or the shared handler directly. An unrelated dataset tests isolation. The database closes after each history, including replays during shrinking.

The response is the only checkpoint. The check compares status, error code, JSON structure, dates and complete selected records, including optional offer details. It checks the shape of timestamps and explanatory text while allowing the clock and wording to vary. The row key controls selection even if `lastUpdated` is earlier. IDs use the dataset's `issuer:` or `institution:` prefix.

### Histories reached

Oracles 0.0.7 ran the suite with fixed seed 20240229 and run seed 1729. Each pass exercised 101 constructed examples across the suite and 40 generated histories for each of the six laws, for 682 histories in all. Counts overlap across rows and within the last two rows.

| Dimension | Histories |
| --- | --- |
| Entry point | 351 HTTP, 331 direct handler |
| Dataset | 310 mortgage, 131 personal loan, 111 car loan, 130 credit card |
| Storage | 536 populated, 71 empty, 75 outage |
| Selection | 93 invalid, 77 reversed, 39 index, 273 day, 28 one-day range, 172 longer range |
| Dates and data | 20 early year, 167 leap day, 262 no snapshot, 84 no lenders, 7 empty payload, 9 unreadable snapshot, 90 invalid snapshot field |
| Filters | 29 absent ID, 8 partial ID match, 13 case match, 94 term, 34 partial term match |

Histories use a stable database with at most four dates and two providers per dataset. The schema rules out duplicate keys. Concurrent writes, live D1, MCP envelopes, year zero, repeated parameters and blank IDs have no guarantee here.

## Mutation results

| Revision | Run | API source files | Changes | Caught | Gaps | No oracle owner |
| --- | --- | --: | --: | --: | --: | --: |
| Original fixes | `d658b71296fd` | 36 | 2,620 | 573 | 192 | 1,855 |
| With paginated reads | `8604a5d19329` | 37 | 2,796 | 593 | 211 | 1,992 |

Both runs reached the same states and showed no nondeterministic tests. All 437 previously detected mutations whose keys remained in the merged code were still detected.

A separate run (`7bdc536436d2`) included 12 temporary regression mutations. All 12 failed. They bypassed range validation, changed the lender error, restored two-digit year conversion, dropped either range endpoint, reversed the index, mixed datasets, made ID matching case-sensitive, retained floating rates, hid a read error, treated empty data as missing or dropped the damaged day. The expanded storage histories caught 17 more schema mutations while preserving all 568 previous detections, for 585 of 2,632 changes caught in that run.

### Remaining gaps

Of the 211 gaps after integration, 192 mutations ran without changing a checked response and 19 were never reached. A gap identifies an untested distinction. It does not establish a defect.

| Count | Affected behavior | How to investigate |
| --: | --- | --- |
| 93 | Titles, descriptions and examples on rate, provider and plan schemas | Check the published OpenAPI document for metadata promises. |
| 32 | `additionalProperties` rules on 16 schema objects | Decide whether unknown stored fields should be stripped or rejected, then add rows with extra keys. |
| 36 | `createLogger`, loader and handler logs, and error causes | Define what operators need to observe during failed reads, including pretty logging. Test the logging output separately. |
| 16 | Page sizing, end conditions and cursor progress in `loadTimeSeriesData` | Extend the oracle beyond one page and test a stalled cursor. Existing Bun tests and the 22-day probes run separately. |
| 13 | Internal return markers, Boolean validation and paired range guards | Probe direct helper callers that distinguish missing fields, null and false or that can bypass paired date validation. |
| 10 | Mortgage term validation and no matching offers | Decide the error contract for non-digits and wholly unmatched terms. Exercise both direct and HTTP calls for a day and range. |
| 9 | Generic route 404, rate limiting and fallback provider hints in `apiErrorKinds` | Exercise unknown routes, exhausted quotas and callers that omit a custom hint in the API error contract. |
| 2 | Date and payload presence checks in `loadTimeSeriesData` | Decide how to handle non-text or missing columns returned by a faulty database adapter. The fixture uses the declared text columns. |
