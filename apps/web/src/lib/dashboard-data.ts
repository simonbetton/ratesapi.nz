import {
  categories,
  fetchHistory,
  fetchJson,
  forgetCategory,
  loadLatest,
} from "./rates-data";
import type {
  Category,
  Loaded,
  RateHistory,
  RatesSnapshot,
} from "./rates-data";
import { apiUrl } from "./site-urls";

export interface HealthDataSet {
  dataType: string;
  lastUpdated: string;
  lastChecked: string | null;
  stale: boolean | null;
}

export interface ApiHealth {
  status: string;
  timestamp: string;
  dataSets: HealthDataSet[];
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
    (typeof record.lastChecked === "string" || record.lastChecked === null) &&
    (typeof record.stale === "boolean" || record.stale === null)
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

let healthPromise: Promise<Loaded<ApiHealth>> | undefined;
const dashboardHistoryCache = new Map<Category, Promise<Loaded<RateHistory>>>();
let allFamiliesPromise: Promise<AllFamilySnapshots> | undefined;

export function loadHealth() {
  healthPromise ??= fetchHealth();
  return healthPromise;
}

export function loadDashboardHistory(
  category: Category,
  options: { retry?: boolean } = {}
) {
  let promise = dashboardHistoryCache.get(category);
  if (!promise || options.retry) {
    promise = fetchHistory(category, maxHistoryMonths, recentSnapshotLimit);
    dashboardHistoryCache.set(category, promise);
  }
  return promise;
}

export function loadAllFamilies() {
  allFamiliesPromise ??= Promise.all(
    categories.map(
      async (item) => [item.id, await loadLatest(item.id)] as const
    )
  ).then((entries) => Object.fromEntries(entries) as AllFamilySnapshots);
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
