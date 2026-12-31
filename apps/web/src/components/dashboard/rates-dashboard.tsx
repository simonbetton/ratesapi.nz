import {
  ArrowUpRight,
  Moon,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import {
  Suspense,
  use,
  useDeferredValue,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import type { AnalysisSummary } from "../../lib/analysis-summary";
import { trackDebouncedEvent, trackEvent } from "../../lib/analytics";
import {
  buildCrossFamilySummary,
  buildHistoryBandSeries,
  buildLenderComparison,
  buildRateDistribution,
  buildTermCurveBands,
  computeMarketKpis,
  defaultDashboardFilters,
  detectRecentRateChanges,
  filterDashboardRows,
  isPromotionalOrClosedMortgage,
} from "../../lib/dashboard-analytics";
import type {
  DashboardFilterState,
  LenderPreset,
} from "../../lib/dashboard-analytics";
import {
  forgetDashboardCategory,
  healthForCategory,
  loadAllFamilies,
  loadDashboardHistory,
  loadHealth,
} from "../../lib/dashboard-data";
import type { AllFamilySnapshots } from "../../lib/dashboard-data";
import {
  categories,
  categoryInfo,
  loadLatest,
  mortgageTerms,
} from "../../lib/rates-data";
import type { Category, RateRow, RatesSnapshot } from "../../lib/rates-data";
import { bigFiveBankNames, distinctPlans } from "../../lib/rates-stats";
import { apiUrl } from "../../lib/site-urls";
import { cn } from "../../lib/utils";
import { SiteHeader } from "../header";
import { MobileNav } from "../mobile-nav";
import { SiteFooter } from "../static-sections";
import { SegmentedControl } from "./chart-primitives";
import {
  CreditCardScatterCard,
  LoanPlanBreakdownCard,
  MortgageHeatmapCard,
} from "./context-deep-dive";
import {
  CrossFamilyCard,
  RateDistributionCard,
  RecentChangesCard,
} from "./distribution-and-family-charts";
import { HistoryTrendCard } from "./history-trend-chart";
import { KpiStrip } from "./kpi-strip";
import { LenderComparisonCard } from "./lender-comparison-chart";
import { LenderBreakdownTable } from "./lender-table";
import { TermCurveCard } from "./term-curve-chart";

function emptySubscribe() {
  return () => {
    // External client-only flag never emits updates after hydration.
  };
}

function useIsClient() {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

const updatedNzFormat = new Intl.DateTimeFormat("en-NZ", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Pacific/Auckland",
});

const presets: { id: LenderPreset; label: string; title?: string }[] = [
  { id: "all", label: "All lenders" },
  { id: "big-five", label: "Big 5 banks", title: bigFiveBankNames },
  { id: "challengers", label: "Challengers" },
];

function DashboardSkeleton() {
  return (
    <output aria-busy="true" className="dash-skeleton">
      <span className="sr-only">Loading live New Zealand interest rates…</span>
      <div className="dash-kpi-grid">
        {["kpi-1", "kpi-2", "kpi-3", "kpi-4", "kpi-5"].map((id) => (
          <div className="dash-skel-box h-[126px]" key={id} />
        ))}
      </div>
      <div className="dash-skel-box mt-5 h-[400px]" />
      <div className="dash-two-col mt-5">
        <div className="dash-skel-box h-[370px]" />
        <div className="dash-skel-box h-[370px]" />
      </div>
      <div className="dash-skel-box mt-5 h-[340px]" />
    </output>
  );
}

function HistorySection({
  category,
  filters,
  currentRows,
  snapshot,
  onWindowChange,
  onSelectProvider,
}: {
  category: Category;
  filters: DashboardFilterState;
  currentRows: readonly RateRow[];
  snapshot: RatesSnapshot;
  onWindowChange: (window: DashboardFilterState["window"]) => void;
  onSelectProvider: (providerId: string | null) => void;
}) {
  const [, setRetryCount] = useState(0);
  const historyPromise = loadDashboardHistory(category);
  const healthPromise = loadHealth();
  const historyResult = use(historyPromise);
  const healthResult = use(healthPromise);

  const healthData =
    healthResult.status === "success"
      ? healthForCategory(healthResult.value, category)
      : null;

  const historyValue =
    historyResult.status === "success" ? historyResult.value : null;

  const bandPoints = useMemo(
    () =>
      historyValue
        ? buildHistoryBandSeries(historyValue.snapshots, filters)
        : [],
    [filters, historyValue]
  );

  const kpis = useMemo(
    () => computeMarketKpis(currentRows, bandPoints),
    [bandPoints, currentRows]
  );

  const recentChanges = useMemo(
    () =>
      historyValue
        ? detectRecentRateChanges(historyValue.recent, filters)
        : { events: [], cuts: 0, hikes: 0 },
    [filters, historyValue]
  );

  return (
    <>
      <KpiStrip
        category={category}
        health={healthData}
        kpis={kpis}
        lastUpdated={snapshot.lastUpdated}
        window={filters.window}
      />

      {historyResult.status === "error" ? (
        <div className="dash-inline-alert" role="alert">
          <p>{historyResult.message}</p>
          <button
            className="dash-secondary-btn"
            onClick={() => {
              trackEvent("analysis_retry", { category, target: "history" });
              void loadDashboardHistory(category, { retry: true });
              setRetryCount((count) => count + 1);
            }}
            type="button"
          >
            <RotateCw aria-hidden="true" size={14} />
            Retry history
          </button>
        </div>
      ) : (
        historyValue && (
          <div className="dash-section-gap">
            <HistoryTrendCard
              bandPoints={bandPoints}
              category={category}
              currentRows={currentRows}
              filters={filters}
              onWindowChange={onWindowChange}
              snapshots={historyValue.snapshots}
              storedDays={historyValue.storedDays}
              windowMedianDeltaBps={kpis.windowMedianDeltaBps}
            />
          </div>
        )
      )}

      {historyValue && (
        <div className="dash-recent-slot">
          <RecentChangesCard
            category={category}
            cuts={recentChanges.cuts}
            events={recentChanges.events}
            hikes={recentChanges.hikes}
            onSelectProvider={(id) => onSelectProvider(id)}
          />
        </div>
      )}
    </>
  );
}

function CrossFamilySection({
  activeCategory,
  preset,
  onSelectCategory,
}: {
  activeCategory: Category;
  preset: LenderPreset;
  onSelectCategory: (category: Category) => void;
}) {
  const allFamilies: AllFamilySnapshots = use(loadAllFamilies());
  const snapshotsByCategory = useMemo(() => {
    const map: Partial<Record<Category, RatesSnapshot>> = {};
    for (const item of categories) {
      const loaded = allFamilies[item.id];
      if (loaded.status === "success") {
        map[item.id] = loaded.value;
      }
    }
    return map;
  }, [allFamilies]);

  const metrics = useMemo(
    () => buildCrossFamilySummary(snapshotsByCategory, preset),
    [preset, snapshotsByCategory]
  );

  return (
    <CrossFamilyCard
      activeCategory={activeCategory}
      metrics={metrics}
      onSelectCategory={onSelectCategory}
    />
  );
}

function DashboardFilterBar({
  category,
  filters,
  plans,
  onChange,
  onReset,
}: {
  category: Category;
  filters: DashboardFilterState;
  plans: readonly string[];
  onChange: (patch: Partial<DashboardFilterState>) => void;
  onReset: () => void;
}) {
  const defaults = defaultDashboardFilters(category);
  const isModified =
    filters.query !== defaults.query ||
    filters.term !== defaults.term ||
    filters.plan !== defaults.plan ||
    filters.specialsOnly !== defaults.specialsOnly ||
    filters.balanceTransferOnly !== defaults.balanceTransferOnly ||
    filters.preset !== defaults.preset ||
    filters.includePromoAndClosed !== defaults.includePromoAndClosed ||
    filters.selectedProviderId !== null;

  return (
    <section aria-label="Dashboard filters" className="dash-filter-bar">
      <div className="dash-filter-left">
        <SegmentedControl
          label="Lender preset"
          onChange={(preset) => {
            trackEvent("analysis_filter_change", {
              category,
              filter: "preset",
              value: preset,
            });
            onChange({ preset, selectedProviderId: null });
          }}
          options={presets}
          value={filters.preset}
        />

        {category === "mortgage" && (
          <>
            <label className="dash-select-field">
              <span>Term</span>
              <select
                name="mortgage-term"
                onChange={(event) => {
                  const nextTerm = event.target.value;
                  trackEvent("analysis_filter_change", {
                    category,
                    filter: "term",
                    value: nextTerm || "all",
                  });
                  onChange({ term: nextTerm });
                }}
                value={filters.term}
              >
                <option value="">All terms</option>
                {mortgageTerms.map((term) => (
                  <option key={term} value={term}>
                    {term}
                  </option>
                ))}
              </select>
            </label>
            <label className="dash-checkbox">
              <input
                checked={filters.specialsOnly}
                name="specials-only"
                onChange={(event) => {
                  const { checked } = event.target;
                  trackEvent("analysis_filter_change", {
                    category,
                    filter: "specials_only",
                    value: checked,
                  });
                  onChange({ specialsOnly: checked });
                }}
                type="checkbox"
              />
              <span>≥20% equity / Specials</span>
            </label>
            <label
              className="dash-checkbox"
              title="Include 0%–1% green/eco top-up sub-loans and offers marked closed to new applications"
            >
              <input
                checked={filters.includePromoAndClosed}
                name="include-promo-closed"
                onChange={(event) => {
                  const { checked } = event.target;
                  trackEvent("analysis_filter_change", {
                    category,
                    filter: "include_promo_closed",
                    value: checked,
                  });
                  onChange({ includePromoAndClosed: checked });
                }}
                type="checkbox"
              />
              <span>Include eco top-ups & closed</span>
            </label>
          </>
        )}

        {(category === "personal-loan" || category === "car-loan") && (
          <label className="dash-select-field">
            <span>Plan</span>
            <select
              name="loan-plan"
              onChange={(event) => {
                const nextPlan = event.target.value;
                trackEvent("analysis_filter_change", {
                  category,
                  filter: "plan",
                  value: nextPlan || "all",
                });
                onChange({ plan: nextPlan });
              }}
              value={filters.plan}
            >
              <option value="">All plans</option>
              {plans.map((plan) => (
                <option key={plan} value={plan}>
                  {plan}
                </option>
              ))}
            </select>
          </label>
        )}

        {category === "credit-card" && (
          <label className="dash-checkbox">
            <input
              checked={filters.balanceTransferOnly}
              name="balance-transfer-only"
              onChange={(event) => {
                const { checked } = event.target;
                trackEvent("analysis_filter_change", {
                  category,
                  filter: "balance_transfer_only",
                  value: checked,
                });
                onChange({ balanceTransferOnly: checked });
              }}
              type="checkbox"
            />
            <span>Balance transfer offers</span>
          </label>
        )}
      </div>

      <div className="dash-filter-right">
        <label className="dash-search-field">
          <span className="sr-only">Search lenders or products</span>
          <Search aria-hidden="true" size={14} />
          <input
            name="dashboard-search"
            onChange={(event) => {
              const nextQuery = event.target.value;
              const trimmed = nextQuery.trim();
              trackDebouncedEvent(
                `analysis-search:${category}`,
                trimmed.toLowerCase(),
                800,
                "analysis_filter_change",
                {
                  category,
                  filter: "search",
                  value: trimmed.slice(0, 80),
                }
              );
              onChange({ query: nextQuery });
            }}
            placeholder={
              category === "credit-card"
                ? "Search issuers or cards…"
                : "Search lenders or products…"
            }
            type="search"
            value={filters.query}
          />
        </label>
        {isModified && (
          <button
            className="dash-reset-link"
            onClick={() => {
              trackEvent("analysis_filter_reset", {
                category,
                source: "filter_bar",
              });
              onReset();
            }}
            type="button"
          >
            Reset
          </button>
        )}
      </div>
    </section>
  );
}

function DashboardLoadedView({
  category,
  stale,
  onSelectCategory,
  onRetry,
}: {
  category: Category;
  stale: boolean;
  onSelectCategory: (category: Category) => void;
  onRetry: () => void;
}) {
  const latestResult = use(loadLatest(category));
  const [filters, setFilters] = useState<DashboardFilterState>(() =>
    defaultDashboardFilters(category)
  );

  if (latestResult.status === "error") {
    return (
      <div className="dash-error-panel" role="alert">
        <h2>Could not load live rates</h2>
        <p>{latestResult.message}</p>
        <button className="dash-secondary-btn" onClick={onRetry} type="button">
          <RotateCw aria-hidden="true" size={15} />
          Retry API request
        </button>
      </div>
    );
  }

  return (
    <DashboardWorkspace
      category={category}
      filters={filters}
      onChangeFilters={(patch) =>
        setFilters((current) => ({ ...current, ...patch }))
      }
      onResetFilters={() => setFilters(defaultDashboardFilters(category))}
      onSelectCategory={onSelectCategory}
      snapshot={latestResult.value}
      stale={stale}
    />
  );
}

function DashboardWorkspace({
  category,
  snapshot,
  filters,
  stale,
  onChangeFilters,
  onResetFilters,
  onSelectCategory,
}: {
  category: Category;
  snapshot: RatesSnapshot;
  filters: DashboardFilterState;
  stale: boolean;
  onChangeFilters: (patch: Partial<DashboardFilterState>) => void;
  onResetFilters: () => void;
  onSelectCategory: (category: Category) => void;
}) {
  const plans = useMemo(() => distinctPlans(snapshot.rows), [snapshot.rows]);

  // Rows filtered without the selectedProviderId so comparison charts keep full context.
  const comparisonRows = useMemo(
    () =>
      filterDashboardRows(snapshot.rows, filters, {
        ignoreSelectedProvider: true,
      }),
    [filters, snapshot.rows]
  );

  // Rows filtered with every active control including single-lender focus.
  const tableRows = useMemo(
    () => filterDashboardRows(snapshot.rows, filters),
    [filters, snapshot.rows]
  );

  // All-term rows (respecting preset/query/specials) for yield curve & mortgage matrix.
  const allTermRows = useMemo(
    () =>
      filterDashboardRows(snapshot.rows, filters, {
        ignoreTerm: true,
        ignoreSelectedProvider: true,
      }),
    [filters, snapshot.rows]
  );

  // All-plan rows (respecting preset/query) for the loan plan breakdown.
  const allPlanRows = useMemo(
    () =>
      filterDashboardRows(snapshot.rows, filters, {
        ignorePlan: true,
        ignoreSelectedProvider: true,
      }),
    [filters, snapshot.rows]
  );

  const curveBands = useMemo(
    () => (category === "mortgage" ? buildTermCurveBands(allTermRows) : []),
    [allTermRows, category]
  );

  const lenderComparison = useMemo(
    () => buildLenderComparison(comparisonRows),
    [comparisonRows]
  );

  const distributionBins = useMemo(
    () => buildRateDistribution(comparisonRows),
    [comparisonRows]
  );

  const selectedProviderName = useMemo(() => {
    if (!filters.selectedProviderId) {
      return null;
    }
    return (
      snapshot.rows.find((row) => row.providerId === filters.selectedProviderId)
        ?.provider ?? null
    );
  }, [filters.selectedProviderId, snapshot.rows]);

  const fallbackKpis = useMemo(
    () => computeMarketKpis(comparisonRows, []),
    [comparisonRows]
  );

  const excludedPromoCount = useMemo(
    () =>
      category === "mortgage" && !filters.includePromoAndClosed
        ? snapshot.rows.filter(isPromotionalOrClosedMortgage).length
        : 0,
    [category, filters.includePromoAndClosed, snapshot.rows]
  );

  return (
    <div
      aria-busy={stale}
      className={cn("dash-workspace", stale && "is-stale")}
    >
      <DashboardFilterBar
        category={category}
        filters={filters}
        onChange={onChangeFilters}
        onReset={onResetFilters}
        plans={plans}
      />

      <Suspense
        fallback={
          <>
            <KpiStrip
              category={category}
              health={null}
              kpis={fallbackKpis}
              lastUpdated={snapshot.lastUpdated}
              window={filters.window}
            />
            <div className="dash-skel-box mt-5 h-[400px]" />
          </>
        }
      >
        <HistorySection
          category={category}
          currentRows={comparisonRows}
          filters={filters}
          onSelectProvider={(providerId) =>
            onChangeFilters({ selectedProviderId: providerId })
          }
          onWindowChange={(window) => onChangeFilters({ window })}
          snapshot={snapshot}
        />
      </Suspense>

      <div className="dash-two-col dash-section-gap">
        {category === "mortgage" && (
          <TermCurveCard
            activeTerm={filters.term}
            curve={curveBands}
            onSelectTerm={(term) =>
              onChangeFilters({ term: filters.term === term ? "" : term })
            }
          />
        )}
        {category === "credit-card" && (
          <CreditCardScatterCard
            onSelectProvider={(providerId) =>
              onChangeFilters({ selectedProviderId: providerId })
            }
            rows={comparisonRows}
          />
        )}
        {(category === "personal-loan" || category === "car-loan") && (
          <LoanPlanBreakdownCard
            activePlan={filters.plan}
            category={category}
            onSelectPlan={(plan) =>
              onChangeFilters({ plan: filters.plan === plan ? "" : plan })
            }
            rows={allPlanRows}
          />
        )}

        <LenderComparisonCard
          category={category}
          items={lenderComparison.items}
          marketMedian={lenderComparison.marketMedian}
          onSelectProvider={(providerId) =>
            onChangeFilters({ selectedProviderId: providerId })
          }
          selectedProviderId={filters.selectedProviderId}
        />
      </div>

      <div className="dash-two-col dash-section-gap">
        <RateDistributionCard
          bins={distributionBins}
          category={category}
          medianRate={lenderComparison.marketMedian}
        />
        <Suspense fallback={<div className="dash-skel-box h-[350px]" />}>
          <CrossFamilySection
            activeCategory={category}
            onSelectCategory={onSelectCategory}
            preset={filters.preset}
          />
        </Suspense>
      </div>

      {category === "mortgage" && (
        <div className="dash-section-gap">
          <MortgageHeatmapCard
            activeTerm={filters.term}
            onSelectCell={(providerId, term) =>
              onChangeFilters({
                selectedProviderId:
                  filters.selectedProviderId === providerId &&
                  filters.term === term
                    ? null
                    : providerId,
                term,
              })
            }
            rows={allTermRows}
            selectedProviderId={filters.selectedProviderId}
          />
        </div>
      )}

      <div className="dash-section-gap">
        <LenderBreakdownTable
          category={category}
          marketMedian={lenderComparison.marketMedian}
          onClearProvider={() => onChangeFilters({ selectedProviderId: null })}
          onResetFilters={onResetFilters}
          rows={tableRows}
          selectedProviderName={selectedProviderName}
          total={snapshot.rows.length}
        />
      </div>

      <p className="dash-footnote">
        Live data from <code>GET {categoryInfo(category).path}</code> · Last
        changed {updatedNzFormat.format(new Date(snapshot.lastUpdated))} (NZ
        time). Statistics and charts use advertised minimum rates for ranges.
        {excludedPromoCount > 0 &&
          ` Excluding ${excludedPromoCount} capped green/eco top-up and closed-to-new-applications offers by default (toggle above to include).`}{" "}
        Rates are indicative; confirm directly with the lender before acting.
      </p>
    </div>
  );
}

function ServerSummarySection({ summary }: { summary: AnalysisSummary }) {
  return (
    <section
      aria-label="New Zealand mortgage rate summary"
      className="dash-card mt-5 p-6"
    >
      <h2 className="text-lg font-semibold">
        Current New Zealand mortgage rate summary
      </h2>
      <p className="mt-1 text-sm opacity-80">
        Snapshot across {summary.lenderCount} New Zealand mortgage lenders, last
        updated{" "}
        <time dateTime={summary.lastUpdated}>
          {updatedNzFormat.format(new Date(summary.lastUpdated))}
        </time>{" "}
        (NZ time). Source: <code>GET /api/v1/mortgage-rates</code>.
      </p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b">
              <th className="py-2 pr-4 font-medium">Term</th>
              <th className="py-2 pr-4 font-medium">Lowest</th>
              <th className="py-2 pr-4 font-medium">Median</th>
              <th className="py-2 pr-4 font-medium">Highest</th>
              <th className="py-2 font-medium">Offers</th>
            </tr>
          </thead>
          <tbody>
            {summary.terms.map((row) => (
              <tr className="border-b last:border-b-0" key={row.label}>
                <td className="py-2 pr-4 font-medium">{row.label}</td>
                <td className="py-2 pr-4">{row.lowest.toFixed(2)}%</td>
                <td className="py-2 pr-4">{row.median.toFixed(2)}%</td>
                <td className="py-2 pr-4">{row.highest.toFixed(2)}%</td>
                <td className="py-2">{row.offerCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ServerFallback({ summary }: { summary: AnalysisSummary | null }) {
  return summary ? (
    <ServerSummarySection summary={summary} />
  ) : (
    <DashboardSkeleton />
  );
}

export function RatesAnalysisDashboard({
  initialSummary = null,
}: {
  initialSummary?: AnalysisSummary | null;
} = {}) {
  const isClient = useIsClient();
  const [category, setCategory] = useState<Category>("mortgage");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [attempt, setAttempt] = useState(0);

  const shownCategory = useDeferredValue(category);
  const stale = shownCategory !== category;

  function handleRetry() {
    trackEvent("analysis_retry", { category: shownCategory, target: "latest" });
    forgetDashboardCategory(shownCategory);
    setAttempt((count) => count + 1);
  }

  return (
    <div className="dash-shell" data-theme={theme} id="rates-dashboard">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <SiteHeader />
      <main className="dash-main" id="main-content" tabIndex={-1}>
        <div className="dash-container">
          <header className="dash-hero">
            <div className="dash-hero-copy">
              <p className="dash-eyebrow">
                <SlidersHorizontal aria-hidden="true" size={13} />
                Live NZ market intelligence
              </p>
              <h1>New Zealand interest rates analysis</h1>
              <p className="dash-lede">
                Real-time yield curves, historical rate cycles, lender spread
                rankings, and distribution analytics powered directly by the
                open <code>ratesapi.nz</code> API across mortgages, personal
                loans, car loans, and credit cards.
              </p>
            </div>
            <div className="dash-hero-controls">
              <a
                className="dash-endpoint-pill"
                href={apiUrl(categoryInfo(category).path)}
                onClick={() =>
                  trackEvent("analysis_endpoint_click", {
                    category,
                    path: categoryInfo(category).path,
                  })
                }
                rel="noreferrer"
                target="_blank"
              >
                <span aria-hidden="true" className="dash-live-dot" />
                <code>GET {categoryInfo(category).path}</code>
                <ArrowUpRight aria-hidden="true" size={13} />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              <button
                aria-label={`Switch dashboard to ${theme === "light" ? "dark" : "light"} mode`}
                aria-pressed={theme === "dark"}
                className="dash-theme-toggle"
                onClick={() => {
                  const nextTheme = theme === "light" ? "dark" : "light";
                  trackEvent("analysis_theme_toggle", { theme: nextTheme });
                  setTheme(nextTheme);
                }}
                type="button"
              >
                {theme === "light" ? (
                  <>
                    <Moon aria-hidden="true" size={14} />
                    <span>Dark</span>
                  </>
                ) : (
                  <>
                    <Sun aria-hidden="true" size={14} />
                    <span>Light</span>
                  </>
                )}
              </button>
            </div>
          </header>

          <nav aria-label="Lending family" className="dash-family-bar">
            {categories.map((item) => (
              <button
                aria-pressed={category === item.id}
                className="dash-family-tab"
                key={item.id}
                onClick={() => {
                  if (category !== item.id) {
                    trackEvent("analysis_category_select", {
                      category: item.id,
                      source: "tab",
                    });
                  }
                  setCategory(item.id);
                }}
                type="button"
              >
                {item.label}
              </button>
            ))}
          </nav>

          {isClient ? (
            <Suspense fallback={<DashboardSkeleton />}>
              <DashboardLoadedView
                category={shownCategory}
                key={`${shownCategory}:${attempt}`}
                onRetry={handleRetry}
                onSelectCategory={(next) => {
                  trackEvent("analysis_category_select", {
                    category: next,
                    source: "cross_family_chart",
                  });
                  setCategory(next);
                }}
                stale={stale}
              />
            </Suspense>
          ) : (
            <ServerFallback summary={initialSummary} />
          )}
        </div>
      </main>
      <SiteFooter />
      <MobileNav />
    </div>
  );
}
