import type {
  Category,
  HistorySnapshot,
  RateRow,
  RatesSnapshot,
} from "./rates-data";
import { categories, mortgageCurveTerms } from "./rates-data";
import { filterRows, hasValue, isBigFiveBank, median } from "./rates-stats";
import type { RateFilters } from "./rates-stats";

export type LenderPreset = "all" | "big-five" | "challengers";
export type TimeWindow = "3m" | "6m" | "12m" | "all";

export interface DashboardFilterState extends RateFilters {
  preset: LenderPreset;
  window: TimeWindow;
  selectedProviderId: string | null;
  /** When false (default), excludes 0–1% eco top-ups and closed-to-new-applications offers from mortgage analytics. */
  includePromoAndClosed: boolean;
}

export const defaultComparisonTerms = [
  "Variable floating",
  "6 months",
  "1 year",
  "2 years",
  "3 years",
  "5 years",
] as const;

export function defaultDashboardFilters(
  category: Category
): DashboardFilterState {
  return {
    query: "",
    term: category === "mortgage" ? "1 year" : "",
    plan: "",
    specialsOnly: false,
    balanceTransferOnly: false,
    bigFiveOnly: false,
    preset: "all",
    window: "12m",
    selectedProviderId: null,
    includePromoAndClosed: false,
  };
}

export function isSpecialProduct(product: string) {
  return /\bspecial\b/iu.test(product);
}

/**
 * Identifies mortgage rows that distort residential home-loan benchmarks:
 * products explicitly closed to new applications, and capped green/eco top-up
 * sub-loans (e.g. 0%–1% for solar/EVs/heat pumps requiring an existing loan).
 */
export function isPromotionalOrClosedMortgage(row: RateRow): boolean {
  const condition = row.condition ?? "";
  if (/\bclosed to new\b/iu.test(condition)) {
    return true;
  }
  if (
    /\b(?:good energy|better homes|better future|greater choices|warm up|eco|green home|top[- ]?up)\b/iu.test(
      row.product
    )
  ) {
    return true;
  }
  return row.rate !== null && row.rate <= 2.5;
}

/**
 * Classifies ≥20%-equity ("Special") mortgage rates across all NZ banks,
 * including lenders like ASB, BNZ, and Westpac that name their ≥20% equity
 * tier "Standard" or "Choices Fixed" rather than "Special".
 */
export function isEquityBackedSpecial(row: RateRow): boolean {
  if (isSpecialProduct(row.product)) {
    return true;
  }
  const condition = row.condition ?? "";
  if (/\bless than 20%\b/iu.test(condition)) {
    return false;
  }
  return /\b(?:minimum 20% equity|at least 20% equity|below 20% equity|below 20%\b|lvr.{0,10}80%)\b/iu.test(
    condition
  );
}

/** Applies standard RateFilters plus the dashboard lender preset and selected lender. */
export function filterDashboardRows(
  rows: readonly RateRow[],
  filters: DashboardFilterState,
  options: { ignoreTerm?: boolean; ignoreSelectedProvider?: boolean } = {}
): RateRow[] {
  const effective: RateFilters = {
    query: filters.query,
    term: options.ignoreTerm ? "" : filters.term,
    plan: filters.plan,
    specialsOnly: false,
    balanceTransferOnly: filters.balanceTransferOnly,
    bigFiveOnly: filters.preset === "big-five",
  };
  const base = filterRows(rows, effective);
  return base.filter((row) => {
    if (
      !filters.includePromoAndClosed &&
      row.term !== undefined &&
      isPromotionalOrClosedMortgage(row)
    ) {
      return false;
    }
    if (filters.specialsOnly && !isEquityBackedSpecial(row)) {
      return false;
    }
    if (filters.preset === "challengers" && isBigFiveBank(row.providerId)) {
      return false;
    }
    if (
      !options.ignoreSelectedProvider &&
      filters.selectedProviderId &&
      row.providerId !== filters.selectedProviderId
    ) {
      return false;
    }
    return true;
  });
}

export function percentile(
  values: readonly number[],
  ratio: number
): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = values.toSorted((a, b) => a - b);
  const position = (sorted.length - 1) * Math.min(1, Math.max(0, ratio));
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lo = sorted[lower] ?? 0;
  const hi = sorted[upper] ?? lo;
  return lo + (hi - lo) * (position - lower);
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  return sum / values.length;
}

export function toBasisPoints(delta: number): number {
  return Math.round(delta * 100);
}

export function formatBps(bps: number | null): string {
  if (bps === null) {
    return "—";
  }
  if (bps === 0) {
    return "0 bps";
  }
  const sign = bps > 0 ? "+" : "−";
  return `${sign}${Math.abs(bps)} bps`;
}

export function formatDeltaPercent(delta: number | null): string {
  if (delta === null) {
    return "—";
  }
  if (Math.abs(delta) < 0.005) {
    return "0.00%";
  }
  const sign = delta > 0 ? "+" : "−";
  return `${sign}${Math.abs(delta).toFixed(2)}%`;
}

export function sliceSnapshotsByWindow(
  snapshots: readonly HistorySnapshot[],
  window: TimeWindow
): HistorySnapshot[] {
  if (window === "all" || snapshots.length === 0) {
    return [...snapshots];
  }
  const monthsByWindow: Record<Exclude<TimeWindow, "all">, number> = {
    "3m": 4,
    "6m": 7,
    "12m": 13,
  };
  const count = monthsByWindow[window];
  return snapshots.slice(-count);
}

export interface HistoryBandPoint {
  date: Date;
  isoDate: string;
  snapshotDate: string;
  lowest: number | null;
  q1: number | null;
  median: number | null;
  q3: number | null;
  highest: number | null;
  count: number;
}

export function buildHistoryBandSeries(
  snapshots: readonly HistorySnapshot[],
  filters: DashboardFilterState,
  category: Category
): HistoryBandPoint[] {
  const windowed = sliceSnapshotsByWindow(snapshots, filters.window);
  const effectiveTerm =
    category === "mortgage" ? filters.term || "1 year" : filters.term;
  const effectiveFilters: DashboardFilterState = {
    ...filters,
    term: effectiveTerm,
  };

  return windowed.map((snapshot) => {
    const matched = filterDashboardRows(snapshot.rows, effectiveFilters, {
      ignoreSelectedProvider: true,
    });
    const rates = matched.map((row) => row.rate).filter(hasValue);
    return {
      date: new Date(`${snapshot.date}T00:00:00Z`),
      isoDate: snapshot.date,
      snapshotDate: snapshot.snapshotDate,
      lowest: rates.length > 0 ? Math.min(...rates) : null,
      q1: percentile(rates, 0.25),
      median: median(rates),
      q3: percentile(rates, 0.75),
      highest: rates.length > 0 ? Math.max(...rates) : null,
      count: rates.length,
    };
  });
}

export interface MultiSeriesPoint {
  date: Date;
  isoDate: string;
  series: string;
  rate: number;
}

function aggregateRates(rates: readonly number[], metric: "median" | "lowest") {
  if (metric === "lowest") {
    return rates.length > 0 ? Math.min(...rates) : null;
  }
  return median(rates);
}

export function buildMultiTermHistory(
  snapshots: readonly HistorySnapshot[],
  filters: DashboardFilterState,
  terms: readonly string[],
  metric: "median" | "lowest" = "median"
): MultiSeriesPoint[] {
  const windowed = sliceSnapshotsByWindow(snapshots, filters.window);
  const points: MultiSeriesPoint[] = [];

  for (const snapshot of windowed) {
    const date = new Date(`${snapshot.date}T00:00:00Z`);
    const filtered = filterDashboardRows(snapshot.rows, filters, {
      ignoreTerm: true,
      ignoreSelectedProvider: true,
    });
    for (const term of terms) {
      const rates = filtered
        .filter((row) => row.term === term)
        .map((row) => row.rate)
        .filter(hasValue);
      const value = aggregateRates(rates, metric);
      if (value !== null) {
        points.push({
          date,
          isoDate: snapshot.date,
          series: term,
          rate: value,
        });
      }
    }
  }

  return points;
}

export function buildLenderHistorySeries(
  snapshots: readonly HistorySnapshot[],
  filters: DashboardFilterState,
  category: Category,
  providerIds: readonly string[]
): { points: MultiSeriesPoint[]; providers: { id: string; name: string }[] } {
  const windowed = sliceSnapshotsByWindow(snapshots, filters.window);
  const effectiveTerm =
    category === "mortgage" ? filters.term || "1 year" : filters.term;
  const effectiveFilters: DashboardFilterState = {
    ...filters,
    term: effectiveTerm,
  };
  const wanted = new Set(providerIds);
  const names = new Map<string, string>();
  const points: MultiSeriesPoint[] = [];

  for (const snapshot of windowed) {
    const date = new Date(`${snapshot.date}T00:00:00Z`);
    const matched = filterDashboardRows(snapshot.rows, effectiveFilters, {
      ignoreSelectedProvider: true,
    });
    const bestByProvider = new Map<string, { name: string; rate: number }>();

    for (const row of matched) {
      if (!wanted.has(row.providerId) || !hasValue(row.rate)) {
        continue;
      }
      names.set(row.providerId, row.provider);
      const current = bestByProvider.get(row.providerId);
      if (!current || row.rate < current.rate) {
        bestByProvider.set(row.providerId, {
          name: row.provider,
          rate: row.rate,
        });
      }
    }

    for (const [, entry] of bestByProvider) {
      points.push({
        date,
        isoDate: snapshot.date,
        series: entry.name,
        rate: entry.rate,
      });
    }
  }

  const providers = providerIds
    .map((id) => ({ id, name: names.get(id) ?? "" }))
    .filter((entry) => entry.name !== "");

  return { points, providers };
}

export interface MarketKpis {
  lowest: RateRow | null;
  highest: RateRow | null;
  median: number | null;
  average: number | null;
  q1: number | null;
  q3: number | null;
  spreadBps: number | null;
  iqrBps: number | null;
  windowMedianDelta: number | null;
  windowMedianDeltaBps: number | null;
  windowLowestDeltaBps: number | null;
  activeLenders: number;
  activeProducts: number;
  lowestSparkline: { index: number; value: number }[];
  medianSparkline: { index: number; value: number }[];
}

function findExtremes(rows: readonly RateRow[]) {
  let lowest: RateRow | null = null;
  let highest: RateRow | null = null;
  const rates: number[] = [];

  for (const row of rows) {
    if (!hasValue(row.rate)) {
      continue;
    }
    rates.push(row.rate);
    if (!lowest || row.rate < (lowest.rate ?? Number.POSITIVE_INFINITY)) {
      lowest = row;
    }
    if (!highest || row.rate > (highest.rate ?? Number.NEGATIVE_INFINITY)) {
      highest = row;
    }
  }
  return { lowest, highest, rates };
}

function windowDelta(values: readonly number[]): number | null {
  const first = values.at(0);
  const last = values.at(-1);
  if (values.length < 2 || first === undefined || last === undefined) {
    return null;
  }
  return last - first;
}

export function computeMarketKpis(
  rows: readonly RateRow[],
  historyPoints: readonly HistoryBandPoint[]
): MarketKpis {
  const { lowest, highest, rates } = findExtremes(rows);
  const q1 = percentile(rates, 0.25);
  const q3 = percentile(rates, 0.75);
  const spreadBps =
    hasValue(lowest?.rate) && hasValue(highest?.rate)
      ? toBasisPoints(highest.rate - lowest.rate)
      : null;
  const iqrBps = q1 !== null && q3 !== null ? toBasisPoints(q3 - q1) : null;

  const validMedians = historyPoints
    .map((point) => point.median)
    .filter(hasValue);
  const validLowests = historyPoints
    .map((point) => point.lowest)
    .filter(hasValue);

  const windowMedianDelta = windowDelta(validMedians);
  const windowLowestDelta = windowDelta(validLowests);

  return {
    lowest,
    highest,
    median: median(rates),
    average: mean(rates),
    q1,
    q3,
    spreadBps,
    iqrBps,
    windowMedianDelta,
    windowMedianDeltaBps:
      windowMedianDelta === null ? null : toBasisPoints(windowMedianDelta),
    windowLowestDeltaBps:
      windowLowestDelta === null ? null : toBasisPoints(windowLowestDelta),
    activeLenders: new Set(rows.map((row) => row.providerId)).size,
    activeProducts: rows.length,
    lowestSparkline: validLowests.map((value, index) => ({ index, value })),
    medianSparkline: validMedians.map((value, index) => ({ index, value })),
  };
}

export interface TermCurveBandPoint {
  term: string;
  short: string;
  lowest: number | null;
  p10: number | null;
  q1: number | null;
  median: number | null;
  q3: number | null;
  p90: number | null;
  highest: number | null;
  specialLowest: number | null;
  specialMedian: number | null;
  standardLowest: number | null;
  standardMedian: number | null;
  specialDiscountBps: number | null;
  count: number;
}

export function buildTermCurveBands(
  rows: readonly RateRow[]
): TermCurveBandPoint[] {
  return mortgageCurveTerms.map(({ term, short }) => {
    const matching = rows.filter((row) => row.term === term);
    const rates = matching.map((row) => row.rate).filter(hasValue);
    const specialRates = matching
      .filter((row) => isEquityBackedSpecial(row))
      .map((row) => row.rate)
      .filter(hasValue);
    const standardRates = matching
      .filter((row) => !isEquityBackedSpecial(row))
      .map((row) => row.rate)
      .filter(hasValue);

    const specialMedian = median(specialRates);
    const standardMedian = median(standardRates);
    const specialDiscountBps =
      specialMedian !== null && standardMedian !== null
        ? toBasisPoints(standardMedian - specialMedian)
        : null;

    return {
      term,
      short,
      lowest: rates.length > 0 ? Math.min(...rates) : null,
      p10: percentile(rates, 0.1),
      q1: percentile(rates, 0.25),
      median: median(rates),
      q3: percentile(rates, 0.75),
      p90: percentile(rates, 0.9),
      highest: rates.length > 0 ? Math.max(...rates) : null,
      specialLowest: specialRates.length > 0 ? Math.min(...specialRates) : null,
      specialMedian,
      standardLowest:
        standardRates.length > 0 ? Math.min(...standardRates) : null,
      standardMedian,
      specialDiscountBps,
      count: rates.length,
    };
  });
}

export interface LenderComparisonRow {
  providerId: string;
  provider: string;
  isBigFive: boolean;
  bestRate: number;
  worstRate: number;
  specialRate: number | null;
  standardRate: number | null;
  spreadVsMedianBps: number;
  specialGapBps: number | null;
  productCount: number;
  bestProduct: string;
  sourceUrl?: string;
}

export function buildLenderComparison(
  rows: readonly RateRow[],
  limit = 14
): { items: LenderComparisonRow[]; marketMedian: number | null } {
  const allRates = rows.map((row) => row.rate).filter(hasValue);
  const marketMedian = median(allRates);
  if (marketMedian === null) {
    return { items: [], marketMedian: null };
  }

  const byProvider = new Map<string, RateRow[]>();
  for (const row of rows) {
    if (!hasValue(row.rate)) {
      continue;
    }
    const list = byProvider.get(row.providerId);
    if (list) {
      list.push(row);
    } else {
      byProvider.set(row.providerId, [row]);
    }
  }

  const items: LenderComparisonRow[] = [];
  for (const [providerId, providerRows] of byProvider) {
    const sorted = providerRows.toSorted(
      (a, b) => (a.rate ?? 0) - (b.rate ?? 0)
    );
    const [best] = sorted;
    const worst = sorted.at(-1);
    if (!best || !worst || !hasValue(best.rate) || !hasValue(worst.rate)) {
      continue;
    }

    const specialRates = sorted
      .filter((row) => isEquityBackedSpecial(row))
      .map((row) => row.rate)
      .filter(hasValue);
    const standardRates = sorted
      .filter((row) => !isEquityBackedSpecial(row))
      .map((row) => row.rate)
      .filter(hasValue);

    const specialRate =
      specialRates.length > 0 ? Math.min(...specialRates) : null;
    const standardRate =
      standardRates.length > 0 ? Math.min(...standardRates) : null;

    items.push({
      providerId,
      provider: best.provider,
      isBigFive: isBigFiveBank(providerId),
      bestRate: best.rate,
      worstRate: worst.rate,
      specialRate,
      standardRate,
      spreadVsMedianBps: toBasisPoints(best.rate - marketMedian),
      specialGapBps:
        specialRate !== null && standardRate !== null
          ? toBasisPoints(standardRate - specialRate)
          : null,
      productCount: sorted.length,
      bestProduct: best.product,
      sourceUrl: best.sourceUrl,
    });
  }

  const sortedItems = items.toSorted(
    (a, b) => a.bestRate - b.bestRate || a.provider.localeCompare(b.provider)
  );
  let selected = sortedItems;
  if (sortedItems.length > limit) {
    const lowCount = Math.ceil(limit * 0.6);
    const highCount = limit - lowCount;
    selected = [
      ...sortedItems.slice(0, lowCount),
      ...sortedItems.slice(-highCount),
    ];
  }

  return {
    marketMedian,
    items: selected,
  };
}

export interface DistributionBin {
  id: string;
  label: string;
  min: number;
  max: number;
  total: number;
  bigFive: number;
  challengers: number;
  share: number;
}

const binSteps = [0.25, 0.5, 1, 2, 2.5, 5];

export function buildRateDistribution(
  rows: readonly RateRow[]
): DistributionBin[] {
  const valid = rows.filter((row) => hasValue(row.rate));
  if (valid.length === 0) {
    return [];
  }
  const values = valid.map((row) => row.rate ?? 0);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const span = Math.max(0.25, rawMax - rawMin);
  const step = binSteps.find((candidate) => span / candidate <= 10) ?? 5;

  const start = Math.floor(rawMin / step) * step;
  const end = Math.ceil((rawMax + 0.0001) / step) * step;
  const bins: DistributionBin[] = [];

  for (let lo = start; lo < end - 0.0001; lo = Number((lo + step).toFixed(4))) {
    const hi = Number((lo + step).toFixed(4));
    bins.push({
      id: `${lo}-${hi}`,
      label:
        step < 1 ? `${lo.toFixed(2)}%` : `${lo.toFixed(0)}–${hi.toFixed(0)}%`,
      min: lo,
      max: hi,
      total: 0,
      bigFive: 0,
      challengers: 0,
      share: 0,
    });
  }

  for (const row of valid) {
    const rate = row.rate ?? 0;
    const index = Math.min(
      bins.length - 1,
      Math.max(0, Math.floor((rate - start) / step))
    );
    const bin = bins[index];
    if (!bin) {
      continue;
    }
    bin.total += 1;
    if (isBigFiveBank(row.providerId)) {
      bin.bigFive += 1;
    } else {
      bin.challengers += 1;
    }
  }

  for (const bin of bins) {
    bin.share = valid.length > 0 ? bin.total / valid.length : 0;
  }

  return bins;
}

export interface CrossFamilyMetric {
  category: Category;
  label: string;
  lowest: number;
  q1: number;
  median: number;
  q3: number;
  highest: number;
  providers: number;
  products: number;
  lastUpdated: string;
}

export function buildCrossFamilySummary(
  snapshots: Partial<Record<Category, RatesSnapshot>>,
  preset: LenderPreset
): CrossFamilyMetric[] {
  const results: CrossFamilyMetric[] = [];
  for (const item of categories) {
    const snapshot = snapshots[item.id];
    if (!snapshot) {
      continue;
    }
    const filtered = snapshot.rows.filter((row) => {
      if (item.id === "mortgage" && isPromotionalOrClosedMortgage(row)) {
        return false;
      }
      if (preset === "big-five") {
        return isBigFiveBank(row.providerId);
      }
      if (preset === "challengers") {
        return !isBigFiveBank(row.providerId);
      }
      return true;
    });
    const rates = filtered.map((row) => row.rate).filter(hasValue);
    if (rates.length === 0) {
      continue;
    }
    const q1 = percentile(rates, 0.25);
    const med = median(rates);
    const q3 = percentile(rates, 0.75);
    if (q1 === null || med === null || q3 === null) {
      continue;
    }
    results.push({
      category: item.id,
      label: item.label,
      lowest: Math.min(...rates),
      q1,
      median: med,
      q3,
      highest: Math.max(...rates),
      providers: new Set(filtered.map((row) => row.providerId)).size,
      products: filtered.length,
      lastUpdated: snapshot.lastUpdated,
    });
  }
  return results;
}

export interface RateChangeEvent {
  id: string;
  date: string;
  providerId: string;
  provider: string;
  product: string;
  termOrPlan: string;
  previousRate: number;
  currentRate: number;
  deltaBps: number;
}

function rowIdentity(row: RateRow): string {
  return `${row.providerId}::${row.product}::${row.term ?? row.plan ?? row.group}`;
}

function lowestRateByIdentity(rows: readonly RateRow[]) {
  const map = new Map<string, RateRow>();
  for (const row of rows) {
    if (!hasValue(row.rate)) {
      continue;
    }
    const key = rowIdentity(row);
    const existing = map.get(key);
    if (!existing || row.rate < (existing.rate ?? Number.POSITIVE_INFINITY)) {
      map.set(key, row);
    }
  }
  return map;
}

function diffSnapshotPair(
  previous: HistorySnapshot,
  current: HistorySnapshot,
  filters: DashboardFilterState
): RateChangeEvent[] {
  const prevMap = lowestRateByIdentity(
    filterDashboardRows(previous.rows, filters, {
      ignoreTerm: true,
      ignoreSelectedProvider: true,
    })
  );
  const currMap = lowestRateByIdentity(
    filterDashboardRows(current.rows, filters, {
      ignoreTerm: true,
      ignoreSelectedProvider: true,
    })
  );

  const pairEvents: RateChangeEvent[] = [];
  for (const [key, row] of currMap) {
    const prevRow = prevMap.get(key);
    if (!prevRow || !hasValue(prevRow.rate) || !hasValue(row.rate)) {
      continue;
    }
    const deltaBps = toBasisPoints(row.rate - prevRow.rate);
    if (deltaBps === 0) {
      continue;
    }
    pairEvents.push({
      id: `${current.date}:${key}`,
      date: current.date,
      providerId: row.providerId,
      provider: row.provider,
      product: row.product,
      termOrPlan: row.term || row.plan || row.group,
      previousRate: prevRow.rate,
      currentRate: row.rate,
      deltaBps,
    });
  }
  return pairEvents;
}

export function detectRecentRateChanges(
  recentSnapshots: readonly HistorySnapshot[],
  filters: DashboardFilterState,
  limit = 16
): { events: RateChangeEvent[]; cuts: number; hikes: number } {
  if (recentSnapshots.length < 2) {
    return { events: [], cuts: 0, hikes: 0 };
  }
  const ordered = recentSnapshots.toSorted((a, b) =>
    a.date.localeCompare(b.date)
  );
  const events: RateChangeEvent[] = [];

  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous && current) {
      events.push(...diffSnapshotPair(previous, current, filters));
    }
  }

  let cuts = 0;
  let hikes = 0;
  for (const event of events) {
    if (event.deltaBps < 0) {
      cuts += 1;
    } else {
      hikes += 1;
    }
  }

  const sorted = events
    .toSorted(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        Math.abs(b.deltaBps) - Math.abs(a.deltaBps) ||
        a.provider.localeCompare(b.provider)
    )
    .slice(0, limit);

  return { events: sorted, cuts, hikes };
}

export interface MortgageMatrixRow {
  providerId: string;
  provider: string;
  isBigFive: boolean;
  cells: Record<string, { rate: number; heat: number } | null>;
  oneYearRate: number;
}

export function buildMortgageMatrix(
  rows: readonly RateRow[],
  limit = 12
): {
  terms: readonly { term: string; short: string }[];
  rows: MortgageMatrixRow[];
} {
  const byTermBounds = new Map<string, { min: number; max: number }>();
  for (const { term } of mortgageCurveTerms) {
    const rates = rows
      .filter((row) => row.term === term)
      .map((row) => row.rate)
      .filter(hasValue);
    if (rates.length > 0) {
      byTermBounds.set(term, {
        min: Math.min(...rates),
        max: Math.max(...rates),
      });
    }
  }

  const byProvider = new Map<
    string,
    { provider: string; isBigFive: boolean; bestByTerm: Map<string, number> }
  >();

  for (const row of rows) {
    if (!row.term || !hasValue(row.rate) || !byTermBounds.has(row.term)) {
      continue;
    }
    let entry = byProvider.get(row.providerId);
    if (!entry) {
      entry = {
        provider: row.provider,
        isBigFive: isBigFiveBank(row.providerId),
        bestByTerm: new Map<string, number>(),
      };
      byProvider.set(row.providerId, entry);
    }
    const existing = entry.bestByTerm.get(row.term);
    if (existing === undefined || row.rate < existing) {
      entry.bestByTerm.set(row.term, row.rate);
    }
  }

  const matrixRows: MortgageMatrixRow[] = [];
  for (const [providerId, entry] of byProvider) {
    if (entry.bestByTerm.size < 2) {
      continue;
    }
    const cells: Record<string, { rate: number; heat: number } | null> = {};
    for (const { term } of mortgageCurveTerms) {
      const rate = entry.bestByTerm.get(term);
      const bounds = byTermBounds.get(term);
      if (rate === undefined || !bounds) {
        cells[term] = null;
      } else {
        const span = bounds.max - bounds.min;
        cells[term] = {
          rate,
          heat: span > 0 ? (rate - bounds.min) / span : 0,
        };
      }
    }
    const fallbackRate = Math.min(...entry.bestByTerm.values());
    matrixRows.push({
      providerId,
      provider: entry.provider,
      isBigFive: entry.isBigFive,
      cells,
      oneYearRate: entry.bestByTerm.get("1 year") ?? fallbackRate,
    });
  }

  matrixRows.sort(
    (a, b) =>
      Number(b.isBigFive) - Number(a.isBigFive) ||
      a.oneYearRate - b.oneYearRate ||
      a.provider.localeCompare(b.provider)
  );

  return {
    terms: mortgageCurveTerms,
    rows: matrixRows.slice(0, limit),
  };
}

export interface PlanBreakdownMetric {
  plan: string;
  lowest: number;
  median: number;
  highest: number;
  count: number;
  providers: number;
}

export function buildPlanBreakdown(
  rows: readonly RateRow[]
): PlanBreakdownMetric[] {
  const byPlan = new Map<string, RateRow[]>();
  for (const row of rows) {
    if (!hasValue(row.rate)) {
      continue;
    }
    const plan = row.plan || "Standard / Unspecified";
    const list = byPlan.get(plan);
    if (list) {
      list.push(row);
    } else {
      byPlan.set(plan, [row]);
    }
  }

  const metrics: PlanBreakdownMetric[] = [];
  for (const [plan, planRows] of byPlan) {
    const rates = planRows.map((row) => row.rate).filter(hasValue);
    const med = median(rates);
    if (rates.length === 0 || med === null) {
      continue;
    }
    metrics.push({
      plan,
      lowest: Math.min(...rates),
      median: med,
      highest: Math.max(...rates),
      count: rates.length,
      providers: new Set(planRows.map((row) => row.providerId)).size,
    });
  }
  return metrics.toSorted((a, b) => a.median - b.median);
}
