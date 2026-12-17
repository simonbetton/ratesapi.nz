import {
  categories,
  categoryInfo,
  fetchJson,
  fetchSnapshot,
  forgetCategory,
  isTimeSeries,
  loadLatest,
  pickMonthlySnapshots,
} from "./rates-data";
import type {
  Category,
  HistorySnapshot,
  Loaded,
  RatesSnapshot,
} from "./rates-data";
import { apiUrl } from "./site-urls";

export interface HealthDataSet {
  dataType: string;
  lastUpdated: string;
  lastChecked: string;
  stale: boolean;
}

export interface ApiHealth {
  status: string;
  timestamp: string;
  dataSets: HealthDataSet[];
}

export interface DashboardHistory {
  /** Monthly samples spanning up to all available history, oldest first. */
  monthly: HistorySnapshot[];
  /** Most recent distinct stored snapshots (newest last) for rate-change deltas. */
  recent: HistorySnapshot[];
  storedDays: number;
  earliestDate: string | null;
  latestDate: string | null;
}

export type AllFamilySnapshots = Record<Category, Loaded<RatesSnapshot>>;

const maxHistoryMonths = 24;
const recentSnapshotLimit = 5;

function isHealthDataSet(value: unknown): value is HealthDataSet {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.dataType === "string" &&
    typeof record.lastUpdated === "string" &&
    typeof record.lastChecked === "string" &&
    typeof record.stale === "boolean"
  );
}

function isApiHealth(value: unknown): value is ApiHealth {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.status === "string" &&
    typeof record.timestamp === "string" &&
    Array.isArray(record.dataSets) &&
    record.dataSets.every(isHealthDataSet)
  );
}

async function fetchHealth(): Promise<Loaded<ApiHealth>> {
  const result = await fetchJson(apiUrl("/api/v1/health"));
  if (result.status === "error") {
    return result;
  }
  if (!isApiHealth(result.value)) {
    return {
      status: "error",
      message: "Health status response was not in the expected format.",
    };
  }
  return { status: "success", value: result.value };
}

async function fetchDashboardHistory(
  category: Category
): Promise<Loaded<DashboardHistory>> {
  const index = await fetchJson(
    apiUrl(`${categoryInfo(category).path}/time-series`)
  );
  if (index.status === "error" || !isTimeSeries(index.value)) {
    return {
      status: "error",
      message: "Historical time series is unavailable.",
    };
  }

  const sortedDates = index.value.availableDates.toSorted();
  const latestDate = sortedDates.at(-1) ?? null;
  const earliestDate = sortedDates.at(0) ?? null;
  if (!latestDate) {
    return {
      status: "success",
      value: {
        monthly: [],
        recent: [],
        storedDays: 0,
        earliestDate: null,
        latestDate: null,
      },
    };
  }

  const picks = pickMonthlySnapshots(sortedDates, latestDate, maxHistoryMonths);
  const recentDates = sortedDates.slice(-recentSnapshotLimit);

  const neededDates = [
    ...new Set([
      ...picks.map((pick) => pick.snapshot),
      ...recentDates,
      latestDate,
    ]),
  ];

  const fetched = await Promise.all(
    neededDates.map((date) => fetchSnapshot(category, date))
  );

  const byDate = new Map<string, HistorySnapshot>();
  for (const snapshot of fetched) {
    if (snapshot) {
      byDate.set(snapshot.date, snapshot);
    }
  }

  const latest = byDate.get(latestDate);
  if (!latest) {
    return {
      status: "error",
      message: "Latest historical snapshot could not be loaded.",
    };
  }

  const monthly: HistorySnapshot[] = [];
  for (const { date, snapshot } of picks) {
    const stored = byDate.get(snapshot);
    if (stored) {
      monthly.push({ date, snapshotDate: snapshot, rows: stored.rows });
    }
  }
  monthly.push(latest);

  const recent: HistorySnapshot[] = [];
  for (const date of recentDates) {
    const stored = byDate.get(date);
    if (stored) {
      recent.push(stored);
    }
  }

  return {
    status: "success",
    value: {
      monthly,
      recent,
      storedDays: sortedDates.length,
      earliestDate,
      latestDate,
    },
  };
}

let healthPromise: Promise<Loaded<ApiHealth>> | undefined;
const dashboardHistoryCache = new Map<
  Category,
  Promise<Loaded<DashboardHistory>>
>();
let allFamiliesPromise: Promise<AllFamilySnapshots> | undefined;

export function loadHealth(options: { retry?: boolean } = {}) {
  if (!healthPromise || options.retry) {
    healthPromise = fetchHealth();
  }
  return healthPromise;
}

export function loadDashboardHistory(
  category: Category,
  options: { retry?: boolean } = {}
) {
  let promise = dashboardHistoryCache.get(category);
  if (!promise || options.retry) {
    promise = fetchDashboardHistory(category);
    dashboardHistoryCache.set(category, promise);
  }
  return promise;
}

export function loadAllFamilies(options: { retry?: boolean } = {}) {
  if (!allFamiliesPromise || options.retry) {
    if (options.retry) {
      for (const item of categories) {
        forgetCategory(item.id);
      }
    }
    allFamiliesPromise = Promise.all(
      categories.map(
        async (item) => [item.id, await loadLatest(item.id)] as const
      )
    ).then((entries) => Object.fromEntries(entries) as AllFamilySnapshots);
  }
  return allFamiliesPromise;
}

export function forgetDashboardCategory(category: Category) {
  forgetCategory(category);
  dashboardHistoryCache.delete(category);
  allFamiliesPromise = undefined;
}

/** Matches a dashboard Category to its /api/v1/health dataset record. */
export function healthForCategory(
  health: ApiHealth | null,
  category: Category
): HealthDataSet | null {
  if (!health) {
    return null;
  }
  const expected = `${category}-rates`;
  return health.dataSets.find((item) => item.dataType === expected) ?? null;
}
