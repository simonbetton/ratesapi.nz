// Server-rendered market summary for /analysis so search engines and AI
// assistants that do not execute client-side JavaScript can still extract
// dated New Zealand mortgage rate medians, lows, and highs.

import type { RatesApiFetcher } from "./key-facts";

export interface TermSummary {
  label: string;
  termInMonths: number | null;
  lowest: number;
  median: number;
  highest: number;
  offerCount: number;
}

export interface AnalysisSummary {
  lastUpdated: string;
  lenderCount: number;
  terms: TermSummary[];
}

const apiOrigin = "https://www.ratesapi.nz";
const mortgagePath = "/api/v1/mortgage-rates";

const summaryTerms: { label: string; termInMonths: number | null }[] = [
  { label: "Floating", termInMonths: null },
  { label: "6 months", termInMonths: 6 },
  { label: "1 year", termInMonths: 12 },
  { label: "2 years", termInMonths: 24 },
  { label: "3 years", termInMonths: 36 },
  { label: "5 years", termInMonths: 60 },
];

interface RawMortgageRate {
  rate?: unknown;
  termInMonths?: unknown;
  type?: unknown;
}

interface RawInstitution {
  products?: { rates?: RawMortgageRate[] }[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function medianOf(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function rejectOnAbort(signal: AbortSignal) {
  // oxlint-disable-next-line promise/avoid-new -- turns the abort event into a promise to race
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

function collectBuckets(institutions: RawInstitution[]) {
  const buckets = new Map<number | null, number[]>();
  for (const term of summaryTerms) {
    buckets.set(term.termInMonths, []);
  }
  for (const entry of institutions) {
    for (const product of entry.products ?? []) {
      for (const item of product.rates ?? []) {
        if (typeof item.rate !== "number" || !Number.isFinite(item.rate)) {
          continue;
        }
        const key =
          typeof item.termInMonths === "number" ? item.termInMonths : null;
        buckets.get(key)?.push(item.rate);
      }
    }
  }
  return buckets;
}

function summarizeTerm(
  label: string,
  termInMonths: number | null,
  values: number[]
): TermSummary {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    label,
    termInMonths,
    lowest: sorted[0] ?? 0,
    median: Math.round(medianOf(sorted) * 100) / 100,
    highest: sorted.at(-1) ?? 0,
    offerCount: sorted.length,
  };
}

export function buildAnalysisSummary(payload: unknown): AnalysisSummary | null {
  const record = asRecord(payload);
  if (
    record?.type !== "MortgageRates" ||
    typeof record.lastUpdated !== "string" ||
    Number.isNaN(Date.parse(record.lastUpdated)) ||
    !Array.isArray(record.data) ||
    record.data.length === 0
  ) {
    return null;
  }

  const buckets = collectBuckets(record.data as RawInstitution[]);
  const terms = summaryTerms.flatMap((term) => {
    const values = buckets.get(term.termInMonths) ?? [];
    return values.length > 0
      ? [summarizeTerm(term.label, term.termInMonths, values)]
      : [];
  });

  if (terms.length === 0) {
    return null;
  }

  return {
    lastUpdated: new Date(Date.parse(record.lastUpdated)).toISOString(),
    lenderCount: record.data.length,
    terms,
  };
}

export async function fetchAnalysisSummary(
  api: RatesApiFetcher,
  timeoutMs = 2500
): Promise<AnalysisSummary | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await Promise.race([
      api.fetch(`${apiOrigin}${mortgagePath}`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      }),
      rejectOnAbort(controller.signal),
    ]);
    if (!response.ok) {
      return null;
    }
    const payload: unknown = await response.json();
    return buildAnalysisSummary(payload);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
