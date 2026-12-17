import { track as vercelTrack } from "@vercel/analytics";

import type { Category } from "./rates-data";

export type AnalyticsPrimitive = string | number | boolean | null;
export type AnalyticsProperties = Record<
  string,
  AnalyticsPrimitive | undefined
>;

export interface AnalyticsEventMap {
  // Home page: Hero & API demo
  hero_cta_click: {
    cta: "quickstart" | "analysis_dashboard" | "api_docs";
    href: string;
  };
  hero_demo_language_select: {
    language: string;
    term: string;
  };
  hero_demo_copy: {
    language: string;
    term: string;
    copied: boolean;
  };
  hero_demo_term_change: {
    term: string;
    language: string;
  };
  hero_demo_run_request: {
    term: string;
    language: string;
  };
  hero_demo_endpoint_click: {
    term: string;
    language: string;
  };
  hero_demo_health_click: {
    source: "success_note" | "error_alert";
  };

  // Home page: Explore section
  explorer_analysis_link_click: Record<string, never>;
  explorer_category_select: {
    category: Category;
  };
  explorer_endpoint_click: {
    category: Category;
    path: string;
  };
  explorer_retry: {
    category: Category;
    target: "latest" | "history";
  };
  explorer_filter_change: {
    category: Category;
    filter:
      | "search"
      | "big_five_only"
      | "term"
      | "specials_only"
      | "plan"
      | "balance_transfer_only";
    value: AnalyticsPrimitive;
  };
  explorer_filter_reset: {
    category: Category;
    source: "filter_bar" | "empty_state";
  };
  explorer_chart_interact: {
    chart: "term_curve" | "history_12m";
    category: Category;
    label: string;
    input: "pointer" | "keyboard";
  };
  explorer_ranking_hover: {
    chart: "provider_ranking";
    category: Category;
    provider: string;
  };
  explorer_table_sort: {
    category: Category;
    column: string;
    direction: "asc" | "desc";
  };
  explorer_provider_link_click: {
    category: Category;
    provider_id: string;
    provider: string;
  };

  // /analysis dashboard & graphs
  analysis_endpoint_click: {
    category: Category;
    path: string;
  };
  analysis_theme_toggle: {
    theme: "light" | "dark";
  };
  analysis_category_select: {
    category: Category;
    source: "tab" | "cross_family_chart";
  };
  analysis_retry: {
    category: Category;
    target: "latest" | "history";
  };
  analysis_filter_change: {
    category: Category;
    filter:
      | "preset"
      | "term"
      | "specials_only"
      | "include_promo_closed"
      | "plan"
      | "balance_transfer_only"
      | "search";
    value: AnalyticsPrimitive;
  };
  analysis_filter_reset: {
    category: Category;
    source: "filter_bar" | "table_empty";
  };
  analysis_chart_mode_change: {
    chart: "history_trend" | "term_curve" | "lender_comparison";
    category: Category;
    mode: string;
  };
  analysis_history_window_change: {
    category: Category;
    window: string;
  };
  analysis_chart_legend_toggle: {
    chart: "history_trend";
    category: Category;
    mode: string;
    series: string;
    enabled: boolean;
  };
  analysis_chart_select: {
    chart:
      | "term_curve"
      | "lender_comparison"
      | "rate_distribution"
      | "cross_family"
      | "credit_card_scatter"
      | "loan_plan_breakdown";
    category: Category;
    mode?: string;
    term?: string;
    provider_id?: string;
    provider?: string;
    product?: string;
    plan?: string;
    range?: string;
    selected?: boolean;
  };
  analysis_chart_hover: {
    chart:
      | "history_trend"
      | "term_curve"
      | "lender_comparison"
      | "rate_distribution"
      | "cross_family"
      | "credit_card_scatter"
      | "loan_plan_breakdown";
    category: Category;
    mode?: string;
    date?: string;
    term?: string;
    provider_id?: string;
    provider?: string;
    plan?: string;
    range?: string;
  };
  analysis_recent_change_click: {
    category: Category;
    provider_id: string;
    provider: string;
    delta_bps: number;
    direction: "cut" | "hike";
  };
  analysis_matrix_cell_click: {
    category: "mortgage";
    provider_id: string;
    provider: string;
    term: string;
    rate: number;
    focused: boolean;
  };
  analysis_table_sort: {
    category: Category;
    column: string;
    direction: "asc" | "desc";
  };
  analysis_table_clear_provider: {
    category: Category;
    provider: string;
  };
  analysis_table_provider_link_click: {
    category: Category;
    provider_id: string;
    provider: string;
  };
}

export type AnalyticsEventName = keyof AnalyticsEventMap;

export type AnalyticsSink = (
  name: string,
  properties?: Record<string, AnalyticsPrimitive>
) => void;

const maxPropertyLength = 255;

function defaultSink(
  name: string,
  properties?: Record<string, AnalyticsPrimitive>
) {
  if (properties && Object.keys(properties).length > 0) {
    vercelTrack(name, properties);
  } else {
    vercelTrack(name);
  }
}

let activeSink: AnalyticsSink = defaultSink;

/** Override the analytics sink in tests; pass `null` to restore Vercel Analytics. */
export function setAnalyticsSink(sink: AnalyticsSink | null): void {
  activeSink = sink ?? defaultSink;
}

/** Strips undefined keys and enforces Vercel Analytics primitive & length limits. */
export function sanitizeProperties(
  properties?: AnalyticsProperties
): Record<string, AnalyticsPrimitive> | undefined {
  if (!properties) {
    return undefined;
  }
  const clean: Record<string, AnalyticsPrimitive> = {};
  let hasEntries = false;
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) {
      continue;
    }
    if (typeof value === "string") {
      clean[key] =
        value.length > maxPropertyLength
          ? value.slice(0, maxPropertyLength)
          : value;
      hasEntries = true;
    } else if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      clean[key] = value;
      hasEntries = true;
    }
  }
  return hasEntries ? clean : undefined;
}

/**
 * Safely sends a typed custom event to Vercel Analytics.
 * No-ops during SSR and never throws if analytics is blocked or unavailable.
 */
export function trackEvent<K extends AnalyticsEventName>(
  name: K,
  ...args: Record<string, never> extends AnalyticsEventMap[K]
    ? [properties?: AnalyticsEventMap[K]]
    : [properties: AnalyticsEventMap[K]]
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const cleaned = sanitizeProperties(args[0] as AnalyticsProperties);
    activeSink(name, cleaned);
  } catch {
    // Analytics must never interrupt user interactions.
  }
}

interface ThrottleRecord {
  lastAt: number;
  lastKey: string;
}

const throttleState = new Map<string, ThrottleRecord>();

/**
 * Throttles and deduplicates high-frequency events (e.g. chart hover/focus).
 * Emits immediately on the first interaction for a bucket, then suppresses repeats within
 * `cooldownMs` or for the same `dedupeKey`.
 */
export function trackThrottledEvent<K extends AnalyticsEventName>(
  bucket: string,
  dedupeKey: string,
  cooldownMs: number,
  name: K,
  properties: AnalyticsEventMap[K],
  now: () => number = Date.now
): boolean {
  const timestamp = now();
  const previous = throttleState.get(bucket);
  if (
    previous &&
    (previous.lastKey === dedupeKey || timestamp - previous.lastAt < cooldownMs)
  ) {
    return false;
  }
  throttleState.set(bucket, { lastAt: timestamp, lastKey: dedupeKey });
  trackEvent(
    name,
    ...([properties] as Record<string, never> extends AnalyticsEventMap[K]
      ? [properties?: AnalyticsEventMap[K]]
      : [properties: AnalyticsEventMap[K]])
  );
  return true;
}

interface DebounceRecord {
  timer: ReturnType<typeof setTimeout> | null;
  lastEmittedKey: string | null;
}

const debounceState = new Map<string, DebounceRecord>();

/**
 * Debounces and deduplicates text-input events (e.g. search queries).
 * Waits `delayMs` after the last call in a bucket before emitting the final value,
 * skipping emission if the settled `dedupeKey` matches the last emitted key.
 */
export function trackDebouncedEvent<K extends AnalyticsEventName>(
  bucket: string,
  dedupeKey: string,
  delayMs: number,
  name: K,
  properties: AnalyticsEventMap[K]
): void {
  if (typeof window === "undefined") {
    return;
  }
  const existing = debounceState.get(bucket);
  if (existing?.timer !== null && existing?.timer !== undefined) {
    clearTimeout(existing.timer);
  }
  const lastEmittedKey = existing?.lastEmittedKey ?? null;
  const timer = setTimeout(() => {
    const current = debounceState.get(bucket);
    if (!current || current.timer !== timer) {
      return;
    }
    current.timer = null;
    if (current.lastEmittedKey === dedupeKey) {
      return;
    }
    current.lastEmittedKey = dedupeKey;
    trackEvent(
      name,
      ...([properties] as Record<string, never> extends AnalyticsEventMap[K]
        ? [properties?: AnalyticsEventMap[K]]
        : [properties: AnalyticsEventMap[K]])
    );
  }, delayMs);
  debounceState.set(bucket, { timer, lastEmittedKey });
}

/** Clears throttle and debounce buckets (useful in unit tests). */
export function resetAnalyticsThrottle(): void {
  throttleState.clear();
  for (const record of debounceState.values()) {
    if (record.timer !== null) {
      clearTimeout(record.timer);
    }
  }
  debounceState.clear();
}
