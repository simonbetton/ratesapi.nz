import { areaY, defineChart, dot, lineY } from "@tanstack/charts";
import type { ChartPoint } from "@tanstack/charts";
import { focusGuideX } from "@tanstack/charts/focus/guide";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import { extent } from "d3-array";
import { scaleLinear, scaleUtc } from "d3-scale";
import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";

import { trackEvent, trackThrottledEvent } from "../../lib/analytics";
import {
  dashboardChartTheme,
  dashboardMotionRenderer,
  niceRateBounds,
  smoothCurve,
  tooltipClassName,
  tooltipMotion,
} from "../../lib/chart-config";
import {
  chartPalette,
  seriesColorAt,
  termSeriesColors,
} from "../../lib/chart-palette";
import {
  buildLenderHistorySeries,
  buildMultiTermHistory,
  defaultComparisonTerms,
  formatBps,
} from "../../lib/dashboard-analytics";
import type {
  DashboardFilterState,
  HistoryBandPoint,
  MultiSeriesPoint,
  TimeWindow,
} from "../../lib/dashboard-analytics";
import type { Category, HistorySnapshot, RateRow } from "../../lib/rates-data";
import { formatRate, hasValue, isBigFiveBank } from "../../lib/rates-stats";
import {
  ChartEmptyState,
  ChartLegendPills,
  DashboardCard,
  SegmentedControl,
} from "./chart-primitives";

type TrendViewMode = "market-band" | "multi-term" | "lenders";

const monthAxisFormat = new Intl.DateTimeFormat("en-NZ", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});

const fullDateFormat = new Intl.DateTimeFormat("en-NZ", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const timeWindows: { id: TimeWindow; label: string }[] = [
  { id: "3m", label: "3M" },
  { id: "6m", label: "6M" },
  { id: "12m", label: "12M" },
  { id: "24m", label: "24M" },
];

function formatTooltipUtcDate(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return fullDateFormat.format(value);
  }
  return String(value ?? "");
}

function pickTopComparisonProviders(rows: readonly RateRow[]): string[] {
  const bestByProvider = new Map<
    string,
    { id: string; isBigFive: boolean; rate: number }
  >();
  for (const row of rows) {
    if (!hasValue(row.rate)) {
      continue;
    }
    const existing = bestByProvider.get(row.providerId);
    if (!existing || row.rate < existing.rate) {
      bestByProvider.set(row.providerId, {
        id: row.providerId,
        isBigFive: isBigFiveBank(row.providerId),
        rate: row.rate,
      });
    }
  }
  return [...bestByProvider.values()]
    .toSorted(
      (a, b) => Number(b.isBigFive) - Number(a.isBigFive) || a.rate - b.rate
    )
    .slice(0, 5)
    .map((entry) => entry.id);
}

function trendDescription(
  mode: TrendViewMode,
  activeTermLabel: string
): string {
  if (mode === "market-band") {
    return `Lowest, interquartile (25th–75th), median, and full market range for ${activeTermLabel}`;
  }
  if (mode === "multi-term") {
    return "Median rate trajectory across floating and fixed mortgage horizons";
  }
  return `Head-to-head lowest advertised rate history across leading NZ lenders (${activeTermLabel})`;
}

function toggleKeyInSet(
  current: ReadonlySet<string>,
  key: string,
  minSize: number
): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(key) && next.size > minSize) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return next;
}

function MarketBandPlot({
  category,
  points,
  activeSeries,
}: {
  category: Category;
  points: readonly HistoryBandPoint[];
  activeSeries: ReadonlySet<string>;
}) {
  const valid = useMemo(
    () =>
      points.filter(
        (
          point
        ): point is HistoryBandPoint & {
          lowest: number;
          median: number;
          highest: number;
        } =>
          point.lowest !== null &&
          point.median !== null &&
          point.highest !== null
      ),
    [points]
  );

  const definition = useMemo(() => {
    const xExtent = extent(valid, (d) => d.date) as [Date, Date];
    const allY = valid.flatMap((d) => [
      ...(activeSeries.has("band") ? [d.lowest, d.highest] : []),
      ...(activeSeries.has("lowest") ? [d.lowest] : []),
      ...(activeSeries.has("median") ? [d.median] : []),
    ]);
    const [yMin, yMax] = niceRateBounds(allY.length > 0 ? allY : [4, 7]);

    const marks = [
      ...(activeSeries.has("band")
        ? [
            areaY(valid, {
              id: "market-minmax-band",
              key: (d) => d.isoDate,
              x: "date",
              y1: "lowest",
              y2: "highest",
              fill: chartPalette.chart1,
              fillOpacity: 0.1,
              curve: smoothCurve,
            }),
            areaY(valid, {
              id: "market-iqr-band",
              key: (d) => d.isoDate,
              x: "date",
              y1: (d) => d.q1 ?? d.lowest,
              y2: (d) => d.q3 ?? d.highest,
              fill: chartPalette.chart1,
              fillOpacity: 0.16,
              curve: smoothCurve,
            }),
          ]
        : []),
      ...(activeSeries.has("median")
        ? [
            lineY(valid, {
              id: "median-line",
              key: (d) => d.isoDate,
              x: "date",
              y: "median",
              stroke: chartPalette.chart2,
              strokeWidth: 2.5,
              curve: smoothCurve,
              points: false,
            }),
          ]
        : []),
      ...(activeSeries.has("lowest")
        ? [
            lineY(valid, {
              id: "lowest-line",
              key: (d) => d.isoDate,
              x: "date",
              y: "lowest",
              stroke: chartPalette.chart1,
              strokeWidth: 2.5,
              curve: smoothCurve,
              points: false,
            }),
          ]
        : []),
      focusGuideX(valid, {
        id: "history-focus-guide",
        x: "date",
        y: (d) => (activeSeries.has("median") ? d.median : d.lowest),
        xRule: {
          stroke: "var(--dash-crosshair)",
          strokeWidth: 1,
          strokeDasharray: "3 3",
        },
        yRule: false,
        marker: {
          radius: 4.5,
          fill: activeSeries.has("median")
            ? chartPalette.chart2
            : chartPalette.chart1,
          stroke: "var(--dash-surface)",
          strokeWidth: 2,
        },
      }),
    ];

    return defineChart(
      {
        marks,
        scales: {
          x: {
            scale: scaleUtc().domain(xExtent),
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 10,
                format: (value: Date) => monthAxisFormat.format(value),
              },
            },
          },
          y: {
            scale: scaleLinear().domain([yMin, yMax]).nice(),
            grid: true,
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 8,
                format: (value: number) => `${value.toFixed(1)}%`,
              },
            },
          },
        },
        margin: { top: 18, right: 20, bottom: 32, left: 48 },
        theme: dashboardChartTheme,
      },
      {
        focus: "group-x",
        tooltip: {
          use: tooltip,
          motion: tooltipMotion,
          className: tooltipClassName,
          content: (hovered: readonly ChartPoint<HistoryBandPoint>[]) => {
            const datum = hovered[0]?.datum;
            if (!datum) {
              return { title: "", rows: [] };
            }
            const rows: { label: string; value: string; color: string }[] = [];
            if (datum.lowest !== null) {
              rows.push({
                label: "Market lowest",
                value: formatRate(datum.lowest),
                color: chartPalette.chart1,
              });
            }
            if (datum.median !== null) {
              rows.push({
                label: "Market median",
                value: formatRate(datum.median),
                color: chartPalette.chart2,
              });
            }
            if (datum.q1 !== null && datum.q3 !== null) {
              rows.push({
                label: "IQR (25th–75th)",
                value: `${formatRate(datum.q1)}–${formatRate(datum.q3)}`,
                color: chartPalette.chart3,
              });
            }
            if (datum.highest !== null) {
              rows.push({
                label: "Market highest",
                value: formatRate(datum.highest),
                color: chartPalette.chart5,
              });
            }
            return { title: formatTooltipUtcDate(datum.date), rows };
          },
        },
      }
    );
  }, [activeSeries, valid]);

  if (valid.length < 2) {
    return (
      <ChartEmptyState message="Need at least two monthly snapshots for this filter combination." />
    );
  }

  return (
    <div className="dash-chart-box h-[310px]">
      <Chart
        ariaLabel="Historical market interest rate band showing lowest, interquartile range, median, and highest rates"
        definition={definition}
        height={310}
        onFocusGroupChange={(hovered) => {
          const datum = hovered[0]?.datum as HistoryBandPoint | undefined;
          if (!datum) {
            return;
          }
          trackThrottledEvent(
            "analysis-hover:history_trend:market-band",
            datum.isoDate,
            1000,
            "analysis_chart_hover",
            {
              chart: "history_trend",
              category,
              mode: "market-band",
              date: datum.isoDate,
            }
          );
        }}
        renderer={dashboardMotionRenderer}
      />
    </div>
  );
}

function MultiSeriesPlot({
  category,
  mode,
  points,
  seriesNames,
  colorBySeries,
  ariaLabel,
}: {
  category: Category;
  mode: TrendViewMode;
  points: readonly MultiSeriesPoint[];
  seriesNames: readonly string[];
  colorBySeries: ReadonlyMap<string, string>;
  ariaLabel: string;
}) {
  const definition = useMemo(() => {
    const xExtent = extent(points, (d) => d.date) as [Date, Date];
    const [yMin, yMax] = niceRateBounds(points.map((d) => d.rate));

    const dotMarks = seriesNames.map((name) => {
      const subset = points.filter((point) => point.series === name);
      return dot(subset, {
        id: `series-dots-${name}`,
        x: "date",
        y: "rate",
        key: (d) => `${d.series}:${d.isoDate}`,
        fill: colorBySeries.get(name) ?? chartPalette.chart1,
        r: 2.75,
        stroke: "var(--dash-surface)",
        strokeWidth: 1.5,
      });
    });

    return defineChart(
      {
        marks: [
          lineY(points, {
            id: "multi-series-lines",
            x: "date",
            y: "rate",
            z: "series",
            key: (d) => `${d.series}:${d.isoDate}`,
            stroke: (d) => colorBySeries.get(d.series) ?? chartPalette.chart1,
            strokeWidth: 2.25,
            curve: smoothCurve,
            points: false,
          }),
          ...dotMarks,
          focusGuideX(points, {
            id: "multi-series-guide",
            x: "date",
            y: "rate",
            z: "series",
            xRule: {
              stroke: "var(--dash-crosshair)",
              strokeWidth: 1,
              strokeDasharray: "3 3",
            },
            yRule: false,
            marker: {
              radius: 4.5,
              fill: (d) => colorBySeries.get(d.series) ?? chartPalette.chart1,
              stroke: "var(--dash-surface)",
              strokeWidth: 2,
            },
          }),
        ],
        scales: {
          x: {
            scale: scaleUtc().domain(xExtent),
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 10,
                format: (value: Date) => monthAxisFormat.format(value),
              },
            },
          },
          y: {
            scale: scaleLinear().domain([yMin, yMax]).nice(),
            grid: true,
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 8,
                format: (value: number) => `${value.toFixed(1)}%`,
              },
            },
          },
        },
        margin: { top: 18, right: 20, bottom: 32, left: 48 },
        theme: dashboardChartTheme,
      },
      {
        focus: "group-x",
        tooltip: {
          use: tooltip,
          motion: tooltipMotion,
          className: tooltipClassName,
          content: (hovered: readonly ChartPoint<MultiSeriesPoint>[]) => {
            if (hovered.length === 0) {
              return { title: "", rows: [] };
            }
            const firstDate = hovered[0]?.datum?.date;
            const seen = new Set<string>();
            const rows: { label: string; value: string; color: string }[] = [];
            for (const point of hovered) {
              const { datum } = point;
              if (!datum || seen.has(datum.series)) {
                continue;
              }
              seen.add(datum.series);
              rows.push({
                label: datum.series,
                value: formatRate(datum.rate),
                color: colorBySeries.get(datum.series) ?? chartPalette.chart1,
              });
            }
            rows.sort(
              (a, b) => Number.parseFloat(a.value) - Number.parseFloat(b.value)
            );
            return { title: formatTooltipUtcDate(firstDate), rows };
          },
        },
      }
    );
  }, [colorBySeries, points, seriesNames]);

  if (points.length < 2) {
    return (
      <ChartEmptyState message="Select at least one series with historical snapshots to compare." />
    );
  }

  return (
    <div className="dash-chart-box h-[310px]">
      <Chart
        ariaLabel={ariaLabel}
        definition={definition}
        height={310}
        onFocusGroupChange={(hovered) => {
          const datum = hovered[0]?.datum as MultiSeriesPoint | undefined;
          if (!datum) {
            return;
          }
          trackThrottledEvent(
            `analysis-hover:history_trend:${mode}`,
            datum.isoDate,
            1000,
            "analysis_chart_hover",
            {
              chart: "history_trend",
              category,
              mode,
              date: datum.isoDate,
            }
          );
        }}
        renderer={dashboardMotionRenderer}
      />
    </div>
  );
}

function TrendIcon({ deltaBps }: { deltaBps: number }) {
  if (deltaBps === 0) {
    return <Minus aria-hidden="true" size={15} />;
  }
  return deltaBps < 0 ? (
    <TrendingDown aria-hidden="true" className="is-down" size={15} />
  ) : (
    <TrendingUp aria-hidden="true" className="is-up" size={15} />
  );
}

function TrendFooter({
  deltaBps,
  storedDays,
}: {
  deltaBps: number | null;
  storedDays: number;
}) {
  return (
    <div className="dash-card-insight">
      {deltaBps === null ? (
        <span className="dash-insight-lead">Showing stored API snapshots</span>
      ) : (
        <span className="dash-insight-lead">
          <TrendIcon deltaBps={deltaBps} />
          Median rate moved{" "}
          <strong className="dash-tabular">{formatBps(deltaBps)}</strong> across
          this window
        </span>
      )}
      <span className="dash-insight-meta dash-tabular">
        {storedDays} total stored snapshot days in API history
      </span>
    </div>
  );
}

export function HistoryTrendCard({
  category,
  filters,
  currentRows,
  bandPoints,
  windowMedianDeltaBps,
  snapshots,
  storedDays,
  onWindowChange,
}: {
  category: Category;
  filters: DashboardFilterState;
  currentRows: readonly RateRow[];
  bandPoints: readonly HistoryBandPoint[];
  windowMedianDeltaBps: number | null;
  snapshots: readonly HistorySnapshot[];
  storedDays: number;
  onWindowChange: (window: TimeWindow) => void;
}) {
  const [mode, setMode] = useState<TrendViewMode>("market-band");
  const [activeBandKeys, setActiveBandKeys] = useState<ReadonlySet<string>>(
    () => new Set(["band", "median", "lowest"])
  );
  const [activeTerms, setActiveTerms] = useState<ReadonlySet<string>>(
    () => new Set(["Variable floating", "1 year", "2 years", "5 years"])
  );
  const [hiddenLenders, setHiddenLenders] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const effectiveMode: TrendViewMode =
    category !== "mortgage" && mode === "multi-term" ? "market-band" : mode;

  const comparisonProviderIds = useMemo(
    () => pickTopComparisonProviders(currentRows),
    [currentRows]
  );

  const visibleTerms = useMemo(
    () => defaultComparisonTerms.filter((term) => activeTerms.has(term)),
    [activeTerms]
  );

  const multiTermPoints = useMemo(() => {
    if (effectiveMode !== "multi-term") {
      return [];
    }
    return buildMultiTermHistory(snapshots, filters, visibleTerms);
  }, [effectiveMode, filters, snapshots, visibleTerms]);

  const lenderHistory = useMemo(() => {
    if (effectiveMode !== "lenders") {
      return { points: [], providers: [] };
    }
    return buildLenderHistorySeries(snapshots, filters, comparisonProviderIds);
  }, [comparisonProviderIds, effectiveMode, filters, snapshots]);

  const termColorMap = useMemo(
    () =>
      new Map(
        defaultComparisonTerms.map((term, index) => [
          term,
          termSeriesColors[term] ?? seriesColorAt(index),
        ])
      ),
    []
  );

  const lenderColorMap = useMemo(
    () =>
      new Map(
        lenderHistory.providers.map((provider, index) => [
          provider.name,
          seriesColorAt(index),
        ])
      ),
    [lenderHistory.providers]
  );

  const visibleLenderNames = useMemo(
    () =>
      lenderHistory.providers
        .map((provider) => provider.name)
        .filter((name) => !hiddenLenders.has(name)),
    [hiddenLenders, lenderHistory.providers]
  );

  const visibleLenderPoints = useMemo(
    () =>
      lenderHistory.points.filter((point) => !hiddenLenders.has(point.series)),
    [hiddenLenders, lenderHistory.points]
  );

  function toggleLender(name: string) {
    const currentlyHidden = hiddenLenders.has(name);
    const canHide = lenderHistory.providers.length - hiddenLenders.size > 1;
    if (currentlyHidden || canHide) {
      trackEvent("analysis_chart_legend_toggle", {
        chart: "history_trend",
        category,
        mode: "lenders",
        series: name,
        enabled: currentlyHidden,
      });
    }
    setHiddenLenders((current) => {
      const next = new Set(current);
      if (next.has(name)) {
        next.delete(name);
      } else if (lenderHistory.providers.length - next.size > 1) {
        next.add(name);
      }
      return next;
    });
  }

  const latestBand = bandPoints.at(-1);

  const activeTermLabel =
    category === "mortgage" ? filters.term || "all terms" : "all active offers";

  const modeOptions: { id: TrendViewMode; label: string }[] =
    category === "mortgage"
      ? [
          { id: "market-band", label: "Market band" },
          { id: "multi-term", label: "By term" },
          { id: "lenders", label: "By lender" },
        ]
      : [
          { id: "market-band", label: "Market band" },
          { id: "lenders", label: "By lender" },
        ];

  return (
    <DashboardCard
      description={trendDescription(effectiveMode, activeTermLabel)}
      footer={
        <TrendFooter deltaBps={windowMedianDeltaBps} storedDays={storedDays} />
      }
      headerAction={
        <div className="dash-toolbar-group">
          <SegmentedControl
            label="Trend view mode"
            onChange={(nextMode) => {
              if (nextMode !== effectiveMode) {
                trackEvent("analysis_chart_mode_change", {
                  chart: "history_trend",
                  category,
                  mode: nextMode,
                });
              }
              setMode(nextMode);
            }}
            options={modeOptions}
            value={effectiveMode}
          />
          <SegmentedControl
            label="Time window"
            onChange={(nextWindow) => {
              if (nextWindow !== filters.window) {
                trackEvent("analysis_history_window_change", {
                  category,
                  window: nextWindow,
                });
              }
              onWindowChange(nextWindow);
            }}
            options={timeWindows}
            value={filters.window}
          />
        </div>
      }
      title="Historical rate movements"
    >
      {effectiveMode === "market-band" && (
        <>
          <ChartLegendPills
            activeKeys={activeBandKeys}
            items={[
              {
                key: "lowest",
                label: "Lowest",
                color: chartPalette.chart1,
                value: hasValue(latestBand?.lowest)
                  ? formatRate(latestBand.lowest)
                  : undefined,
              },
              {
                key: "median",
                label: "Median",
                color: chartPalette.chart2,
                value: hasValue(latestBand?.median)
                  ? formatRate(latestBand.median)
                  : undefined,
              },
              {
                key: "band",
                label: "IQR & Min–Max Band",
                color: chartPalette.chart1,
              },
            ]}
            onToggle={(key) => {
              const next = toggleKeyInSet(activeBandKeys, key, 1);
              if (next.has(key) !== activeBandKeys.has(key)) {
                trackEvent("analysis_chart_legend_toggle", {
                  chart: "history_trend",
                  category,
                  mode: "market-band",
                  series: key,
                  enabled: next.has(key),
                });
              }
              setActiveBandKeys(next);
            }}
          />
          <MarketBandPlot
            activeSeries={activeBandKeys}
            category={category}
            points={bandPoints}
          />
        </>
      )}

      {effectiveMode === "multi-term" && (
        <>
          <ChartLegendPills
            activeKeys={activeTerms}
            items={defaultComparisonTerms.map((term) => ({
              key: term,
              label: term === "Variable floating" ? "Floating" : term,
              color: termColorMap.get(term) ?? chartPalette.chart1,
            }))}
            onToggle={(term) => {
              const next = toggleKeyInSet(activeTerms, term, 1);
              if (next.has(term) !== activeTerms.has(term)) {
                trackEvent("analysis_chart_legend_toggle", {
                  chart: "history_trend",
                  category,
                  mode: "multi-term",
                  series: term,
                  enabled: next.has(term),
                });
              }
              setActiveTerms(next);
            }}
          />
          <MultiSeriesPlot
            ariaLabel="Multi-term historical median mortgage rate comparison"
            category={category}
            colorBySeries={termColorMap}
            mode="multi-term"
            points={multiTermPoints}
            seriesNames={visibleTerms}
          />
        </>
      )}

      {effectiveMode === "lenders" && (
        <>
          <ChartLegendPills
            activeKeys={new Set(visibleLenderNames)}
            items={lenderHistory.providers.map((provider) => ({
              key: provider.name,
              label: provider.name,
              color: lenderColorMap.get(provider.name) ?? chartPalette.chart1,
            }))}
            onToggle={toggleLender}
          />
          <MultiSeriesPlot
            ariaLabel="Multi-lender historical lowest rate comparison"
            category={category}
            colorBySeries={lenderColorMap}
            mode="lenders"
            points={visibleLenderPoints}
            seriesNames={visibleLenderNames}
          />
        </>
      )}
    </DashboardCard>
  );
}
