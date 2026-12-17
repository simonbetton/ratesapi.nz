import { apiUrl } from "./site-urls";

export type Category =
  | "mortgage"
  | "personal-loan"
  | "car-loan"
  | "credit-card";

interface CategoryInfo {
  id: Category;
  label: string;
  path: string;
  payloadType: string;
}

export const categories: readonly CategoryInfo[] = [
  {
    id: "mortgage",
    label: "Mortgages",
    path: "/api/v1/mortgage-rates",
    payloadType: "MortgageRates",
  },
  {
    id: "personal-loan",
    label: "Personal loans",
    path: "/api/v1/personal-loan-rates",
    payloadType: "PersonalLoanRates",
  },
  {
    id: "car-loan",
    label: "Car loans",
    path: "/api/v1/car-loan-rates",
    payloadType: "CarLoanRates",
  },
  {
    id: "credit-card",
    label: "Credit cards",
    path: "/api/v1/credit-card-rates",
    payloadType: "CreditCardRates",
  },
];

export function categoryInfo(category: Category): CategoryInfo {
  const info = categories.find((item) => item.id === category);
  if (!info) {
    throw new Error(`Unknown rates category: ${category}`);
  }
  return info;
}

/** One table row, flattened from any of the four API families. */
export interface RateRow {
  key: string;
  /** The API's institution or issuer ID, e.g. "institution:anz". */
  providerId: string;
  provider: string;
  product: string;
  /** Headline rate for stats, charts, and the default sort: the mortgage or
   * loan rate, or a card's purchase rate. */
  rate: number | null;
  sourceUrl?: string;
  rateType?: "advertised" | "from" | "range";
  rateMaximum?: number;
  /** Rows compete for the "lowest" badge within their group. */
  group: string;
  term?: string;
  termInMonths?: number | null;
  plan?: string | null;
  condition?: string | null;
  cashAdvanceRate?: number | null;
  balanceTransferRate?: number | null;
  balanceTransferPeriod?: string | null;
  interestFreeDays?: number | null;
  fee?: number | null;
}

export interface RatesSnapshot {
  rows: RateRow[];
  lastUpdated: string;
}

export interface HistorySnapshot {
  /** Monthly sample date. A previous stored snapshot may supply its rates. */
  date: string;
  snapshotDate: string;
  rows: RateRow[];
}

export interface RateHistory {
  /** One sample per month, oldest first, ending with the latest stored day. */
  snapshots: HistorySnapshot[];
  /** The newest stored days, oldest first. */
  recent: HistorySnapshot[];
  /** Total stored dates in the dataset's history index. */
  storedDays: number;
}

export type Loaded<T> =
  | { status: "success"; value: T }
  | { status: "error"; message: string };

// The API's JSON, typed only as far as the explorer reads it.
interface ApiRate {
  id: string;
  rate: number;
  sourceUrl?: string;
  rateType?: "advertised" | "from" | "range";
  rateMaximum?: number;
  term?: string;
  termInMonths?: number | null;
  plan?: string | null;
  condition?: string | null;
}

interface ApiProduct {
  id: string;
  name: string;
  rates: ApiRate[];
}

interface ApiPlan {
  sourceUrl?: string;
  condition?: string;
  id: string;
  name: string;
  interestFreePeriodInMonths: number | null;
  primaryFeeNZD: number | null;
  balanceTransferRate: number | null;
  balanceTransferPeriod: string | null;
  cashAdvanceRate: number | null;
  purchaseRate: number | null;
}

interface ApiProvider {
  id: string;
  name: string;
  products?: ApiProduct[];
  plans?: ApiPlan[];
}

export interface ApiRates {
  type: string;
  data: ApiProvider[];
  lastUpdated: string;
}

function isApiRates(value: unknown, payloadType: string): value is ApiRates {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.type === payloadType &&
    Array.isArray(record.data) &&
    typeof record.lastUpdated === "string"
  );
}

const mortgageTermOrder = [
  "Variable floating",
  "6 months",
  "1 year",
  "18 months",
  "2 years",
  "3 years",
  "4 years",
  "5 years",
] as const;

export const mortgageTerms = [
  ...mortgageTermOrder,
  "By agreement",
  "Fixed for 3–18 months",
] as const;

export const mortgageCurveTerms = mortgageTermOrder.map((term) => ({
  term,
  short: term === "Variable floating" ? "Float" : shortTerm(term),
}));

function shortTerm(term: string) {
  const [count, unit] = term.split(" ");
  return `${count}${unit?.startsWith("year") ? "y" : "m"}`;
}

/** Floating first, then fixed terms from shortest to longest. */
export function termSortValue(row: RateRow) {
  return row.termInMonths ?? 0;
}

export function toRows(category: Category, payload: ApiRates): RateRow[] {
  // Row keys include the position: a few upstream IDs repeat within a payload.
  let index = 0;
  const nextKey = (id: string) => {
    index += 1;
    return `${id}#${index}`;
  };

  if (category === "credit-card") {
    return payload.data.flatMap((issuer) =>
      (issuer.plans ?? [])
        // Debit, prepaid, and charge cards are listed with a 0% purchase rate.
        // They are not credit, and would always show as the cheapest card.
        .filter((plan) => plan.purchaseRate !== 0 || Boolean(plan.sourceUrl))
        .map((plan) => ({
          key: nextKey(plan.id),
          providerId: issuer.id,
          provider: issuer.name,
          product: plan.name,
          rate: plan.purchaseRate,
          sourceUrl: plan.sourceUrl,
          condition: plan.condition,
          group: "Purchase rate",
          cashAdvanceRate: plan.cashAdvanceRate,
          balanceTransferRate: plan.balanceTransferRate,
          balanceTransferPeriod: plan.balanceTransferPeriod,
          // The API names this field in months, but the value is in days.
          interestFreeDays: plan.interestFreePeriodInMonths,
          fee: plan.primaryFeeNZD,
        }))
    );
  }

  return payload.data.flatMap((institution) =>
    (institution.products ?? []).flatMap((product) =>
      product.rates.map((rate) => {
        const row: RateRow = {
          key: nextKey(rate.id),
          providerId: institution.id,
          provider: institution.name,
          product: product.name,
          // Direct collectors validate zero-rate offers; legacy zeros can be placeholders.
          rate: rate.rate > 0 || rate.sourceUrl ? rate.rate : null,
          sourceUrl: rate.sourceUrl,
          rateType: rate.rateType,
          rateMaximum: rate.rateMaximum,
          condition: rate.condition,
          group: "",
        };
        if (category === "mortgage") {
          row.term = rate.term ?? "";
          row.termInMonths = rate.termInMonths ?? null;
          row.group = row.term;
        } else {
          row.plan = rate.plan ?? null;
          row.condition = rate.condition ?? null;
          row.group = rate.plan ?? "Other";
        }
        return row;
      })
    )
  );
}

export async function fetchJson(url: string): Promise<Loaded<unknown>> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      return {
        status: "error",
        message: `The API returned HTTP ${response.status}.`,
      };
    }
    return { status: "success", value: await response.json() };
  } catch {
    return {
      status: "error",
      message: "Could not reach the API. Check your connection and retry.",
    };
  }
}

async function fetchLatest(category: Category): Promise<Loaded<RatesSnapshot>> {
  const info = categoryInfo(category);
  const result = await fetchJson(apiUrl(info.path));
  if (result.status === "error") {
    return result;
  }
  if (!isApiRates(result.value, info.payloadType)) {
    return {
      status: "error",
      message: "The API response was not in the expected format.",
    };
  }
  return {
    status: "success",
    value: {
      rows: toRows(category, result.value),
      lastUpdated: result.value.lastUpdated,
    },
  };
}

interface TimeSeriesPayload {
  timeSeries: Record<string, unknown>;
  availableDates: string[];
}

function isTimeSeries(value: unknown): value is TimeSeriesPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.timeSeries === "object" &&
    record.timeSeries !== null &&
    Array.isArray(record.availableDates) &&
    record.availableDates.every(
      (date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(date)
    )
  );
}

async function fetchSnapshot(
  category: Category,
  date: string
): Promise<HistorySnapshot | null> {
  const info = categoryInfo(category);
  const result = await fetchJson(
    apiUrl(`${info.path}/time-series?date=${date}`)
  );
  if (result.status === "error" || !isTimeSeries(result.value)) {
    return null;
  }
  const payload = result.value.timeSeries[date];
  if (!isApiRates(payload, info.payloadType)) {
    return null;
  }
  return {
    date,
    snapshotDate: date,
    rows: toRows(category, payload),
  };
}

function shiftMonths(date: string, months: number) {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)))
    .toISOString()
    .slice(0, 10);
}

/**
 * One point per month, going back from `latestDate`. The API only stores a
 * snapshot when rates change, so a month's rates are those of the newest
 * stored snapshot on or before it (which may be several months older).
 */
export function pickMonthlySnapshots(
  availableDates: readonly string[],
  latestDate: string,
  months: number
) {
  const sorted = availableDates.toSorted();
  const picks: { date: string; snapshot: string }[] = [];
  for (let offset = -months; offset < 0; offset += 1) {
    const date = shiftMonths(latestDate, offset);
    const snapshot = sorted.findLast((available) => available <= date);
    if (snapshot) {
      picks.push({ date, snapshot });
    }
  }
  return picks;
}

const historyMonths = 12;

const incompleteHistory: Loaded<never> = {
  status: "error",
  message: "Some rate history could not be loaded. Try again.",
};

// Samples monthly single-date snapshots instead of one long range request:
// each is a small, cheap read, while long ranges decode every stored day.
export async function fetchHistory(
  category: Category,
  months: number,
  recentCount = 0
): Promise<Loaded<RateHistory>> {
  // A snapshot is keyed by its persistence day. Partial collections retain the
  // older model lastUpdated, and a collection can finish across UTC midnight.
  const index = await fetchJson(
    apiUrl(`${categoryInfo(category).path}/time-series`)
  );
  if (index.status === "error" || !isTimeSeries(index.value)) {
    return { status: "error", message: "Rate history is unavailable." };
  }
  const storedDates = index.value.availableDates.toSorted();
  const latestDate = storedDates.at(-1);
  if (!latestDate) {
    return {
      status: "success",
      value: { snapshots: [], recent: [], storedDays: 0 },
    };
  }
  const samples = [
    ...pickMonthlySnapshots(storedDates, latestDate, months),
    { date: latestDate, snapshot: latestDate },
  ];
  const recentDates = recentCount > 0 ? storedDates.slice(-recentCount) : [];
  const neededDates = new Set([
    ...samples.map((sample) => sample.snapshot),
    ...recentDates,
  ]);
  const fetched = await Promise.all(
    [...neededDates].map((date) => fetchSnapshot(category, date))
  );
  const rowsByDate = new Map<string, RateRow[]>();
  for (const snapshot of fetched) {
    if (snapshot) {
      rowsByDate.set(snapshot.date, snapshot.rows);
    }
  }

  const snapshots: HistorySnapshot[] = [];
  for (const { date, snapshot } of samples) {
    const rows = rowsByDate.get(snapshot);
    if (!rows) {
      return incompleteHistory;
    }
    snapshots.push({ date, snapshotDate: snapshot, rows });
  }
  const recent: HistorySnapshot[] = [];
  for (const date of recentDates) {
    const rows = rowsByDate.get(date);
    if (!rows) {
      return incompleteHistory;
    }
    recent.push({ date, snapshotDate: date, rows });
  }
  return {
    status: "success",
    value: { snapshots, recent, storedDays: storedDates.length },
  };
}

// Promises are cached so React's `use()` sees a stable promise per request.
const latestCache = new Map<Category, Promise<Loaded<RatesSnapshot>>>();
const historyCache = new Map<string, Promise<Loaded<RateHistory>>>();

export function loadLatest(category: Category) {
  let promise = latestCache.get(category);
  if (!promise) {
    promise = fetchLatest(category);
    latestCache.set(category, promise);
  }
  return promise;
}

export function loadHistory(
  category: Category,
  latestDate: string,
  options: { retry?: boolean } = {}
) {
  const key = `${category}:${latestDate}`;
  let promise = historyCache.get(key);
  if (!promise || options.retry) {
    promise = fetchHistory(category, historyMonths);
    historyCache.set(key, promise);
  }
  return promise;
}

export function forgetCategory(category: Category) {
  latestCache.delete(category);
  for (const key of historyCache.keys()) {
    if (key.startsWith(`${category}:`)) {
      historyCache.delete(key);
    }
  }
}
