import { barX, barY, defineChart, dot, link } from "@tanstack/charts";
import type { ChartPoint } from "@tanstack/charts";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import { scaleBand, scaleLinear } from "d3-scale";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { useMemo } from "react";

import { trackEvent, trackThrottledEvent } from "../../lib/analytics";
import {
  dashboardChartTheme,
  dashboardMotionRenderer,
  niceRateBounds,
  tooltipClassName,
  tooltipMotion,
} from "../../lib/chart-config";
import { chartPalette } from "../../lib/chart-palette";
import { formatBps } from "../../lib/dashboard-analytics";
import type {
  CrossFamilyMetric,
  DistributionBin,
  RateChangeEvent,
} from "../../lib/dashboard-analytics";
import type { Category } from "../../lib/rates-data";
import { formatRate } from "../../lib/rates-stats";
import { cn } from "../../lib/utils";
import {
  ChartEmptyState,
  ChartLegendPills,
  DashboardCard,
} from "./chart-primitives";

const changeDayFormat = new Intl.DateTimeFormat("en-NZ", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

interface StackedBinDatum {
  label: string;
  segment: "Big 5 banks" | "Challengers & non-banks";
  y1: number;
  y2: number;
  count: number;
  binTotal: number;
  range: string;
  share: number;
}

export function RateDistributionCard({
  category,
  bins,
  medianRate,
}: {
  category: Category;
  bins: readonly DistributionBin[];
  medianRate: number | null;
}) {
  const stacked = useMemo<StackedBinDatum[]>(() => {
    const rows: StackedBinDatum[] = [];
    for (const bin of bins) {
      const range = `${formatRate(bin.min)}–${formatRate(bin.max)}`;
      rows.push(
        {
          label: bin.label,
          segment: "Big 5 banks",
          y1: 0,
          y2: bin.bigFive,
          count: bin.bigFive,
          binTotal: bin.total,
          range,
          share: bin.share,
        },
        {
          label: bin.label,
          segment: "Challengers & non-banks",
          y1: bin.bigFive,
          y2: bin.total,
          count: bin.challengers,
          binTotal: bin.total,
          range,
          share: bin.share,
        }
      );
    }
    return rows;
  }, [bins]);

  const definition = useMemo(() => {
    const labels = bins.map((bin) => bin.label);
    const maxCount = Math.max(4, ...bins.map((bin) => bin.total));

    return defineChart(
      {
        marks: [
          barY(stacked, {
            id: "distribution-bars",
            key: (d) => `${d.label}:${d.segment}`,
            x: "label",
            y1: "y1",
            y2: "y2",
            fill: (d) =>
              d.segment === "Big 5 banks"
                ? chartPalette.chart3
                : chartPalette.chart1,
            radius: 3,
            maxThickness: 36,
          }),
        ],
        scales: {
          x: {
            scale: () =>
              scaleBand<string>()
                .domain(labels)
                .paddingInner(0.24)
                .paddingOuter(0.12),
            axis: {
              line: false,
              ticks: { size: 0, padding: 10 },
            },
          },
          y: {
            scale: scaleLinear()
              .domain([0, Math.ceil(maxCount * 1.15)])
              .nice(),
            grid: true,
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 8,
                format: (value: number) => String(Math.round(value)),
              },
            },
          },
        },
        margin: { top: 14, right: 16, bottom: 32, left: 38 },
        theme: dashboardChartTheme,
      },
      {
        focus: "group-x",
        tooltip: {
          use: tooltip,
          motion: tooltipMotion,
          className: tooltipClassName,
          content: (hovered: readonly ChartPoint<StackedBinDatum>[]) => {
            const first = hovered[0]?.datum;
            if (!first) {
              return { title: "", rows: [] };
            }
            const bigFive = hovered.find(
              (point) => point.datum.segment === "Big 5 banks"
            )?.datum.count;
            const others = hovered.find(
              (point) => point.datum.segment === "Challengers & non-banks"
            )?.datum.count;
            return {
              title: `Band ${first.range}`,
              rows: [
                {
                  label: "Big 5 banks",
                  value: `${bigFive ?? 0} offers`,
                  color: chartPalette.chart3,
                },
                {
                  label: "Other lenders",
                  value: `${others ?? 0} offers`,
                  color: chartPalette.chart1,
                },
                {
                  label: "Share of market",
                  value: `${Math.round(first.share * 100)}% (${first.binTotal})`,
                  color: "var(--dash-axis)",
                },
              ],
            };
          },
        },
      }
    );
  }, [bins, stacked]);

  const peakBin = useMemo(
    () => bins.toSorted((a, b) => b.total - a.total)[0],
    [bins]
  );

  const footer = (
    <div className="dash-card-insight">
      <span className="dash-insight-lead">
        {peakBin ? (
          <>
            Densest cluster:{" "}
            <strong className="dash-tabular">
              {formatRate(peakBin.min)}–{formatRate(peakBin.max)}
            </strong>{" "}
            ({Math.round(peakBin.share * 100)}% of offers)
          </>
        ) : (
          "Distribution across active offers"
        )}
      </span>
      {medianRate !== null && (
        <span className="dash-insight-meta dash-tabular">
          Median: {formatRate(medianRate)}
        </span>
      )}
    </div>
  );

  return (
    <DashboardCard
      description="How advertised rates cluster across Big 5 NZ banks versus challengers and non-bank lenders"
      footer={footer}
      title="Rate distribution histogram"
    >
      <ChartLegendPills
        items={[
          { key: "big5", label: "Big 5 banks", color: chartPalette.chart3 },
          {
            key: "other",
            label: "Challengers & non-banks",
            color: chartPalette.chart1,
          },
        ]}
      />
      {bins.length === 0 ? (
        <ChartEmptyState message="No rates available to bin for this filter." />
      ) : (
        <div className="dash-chart-box h-[250px]">
          <Chart
            ariaLabel="Rate distribution histogram stacked by Big 5 banks and challenger lenders"
            definition={definition}
            height={250}
            onFocusGroupChange={(hovered) => {
              const datum = hovered[0]?.datum as StackedBinDatum | undefined;
              if (!datum) {
                return;
              }
              trackThrottledEvent(
                "analysis-hover:rate_distribution",
                datum.range,
                1000,
                "analysis_chart_hover",
                {
                  chart: "rate_distribution",
                  category,
                  range: datum.range,
                }
              );
            }}
            onSelect={(point) => {
              const datum = point?.datum as StackedBinDatum | undefined;
              if (!datum) {
                return;
              }
              trackEvent("analysis_chart_select", {
                chart: "rate_distribution",
                category,
                range: datum.range,
              });
            }}
            renderer={dashboardMotionRenderer}
          />
        </div>
      )}
    </DashboardCard>
  );
}

export function CrossFamilyCard({
  metrics,
  activeCategory,
  onSelectCategory,
}: {
  metrics: readonly CrossFamilyMetric[];
  activeCategory: Category;
  onSelectCategory: (category: Category) => void;
}) {
  const definition = useMemo(() => {
    const labels = metrics.map((item) => item.label);
    const [xMin, xMax] = niceRateBounds(
      metrics.flatMap((item) => [item.lowest, item.highest]),
      0.06
    );

    return defineChart(
      {
        marks: [
          link(metrics, {
            id: "family-minmax-whisker",
            key: (d) => d.category,
            x1: "lowest",
            y1: "label",
            x2: "highest",
            y2: "label",
            stroke: "var(--dash-grid-strong)",
            strokeWidth: 2,
          }),
          barX(metrics, {
            id: "family-iqr-box",
            key: (d) => `${d.category}:iqr`,
            x1: "q1",
            x2: "q3",
            y: "label",
            fill: (d) =>
              d.category === activeCategory
                ? chartPalette.chart1
                : chartPalette.chart4,
            fillOpacity: 0.28,
            stroke: (d) =>
              d.category === activeCategory
                ? chartPalette.chart1
                : chartPalette.chart4,
            strokeWidth: 1.5,
            radius: 4,
            maxThickness: 18,
          }),
          dot(metrics, {
            id: "family-median-dot",
            key: (d) => `${d.category}:med`,
            x: "median",
            y: "label",
            fill: chartPalette.chart2,
            r: 5.5,
            stroke: "var(--dash-surface)",
            strokeWidth: 2,
          }),
          dot(metrics, {
            id: "family-lowest-dot",
            key: (d) => `${d.category}:min`,
            x: "lowest",
            y: "label",
            fill: chartPalette.chart3,
            r: 4,
            stroke: "var(--dash-surface)",
            strokeWidth: 1.5,
          }),
        ],
        scales: {
          x: {
            scale: scaleLinear()
              .domain([Math.max(0, xMin), xMax])
              .nice(),
            grid: true,
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 8,
                format: (value: number) => `${value.toFixed(0)}%`,
              },
            },
          },
          y: {
            scale: () =>
              scaleBand<string>()
                .domain(labels)
                .paddingInner(0.35)
                .paddingOuter(0.2),
            axis: { line: false, ticks: { size: 0, padding: 10 } },
          },
        },
        margin: { top: 10, right: 18, bottom: 30, left: 106 },
        theme: dashboardChartTheme,
      },
      {
        focus: "group-y",
        tooltip: {
          use: tooltip,
          motion: tooltipMotion,
          className: tooltipClassName,
          content: (hovered: readonly ChartPoint<CrossFamilyMetric>[]) => {
            const d = hovered[0]?.datum;
            if (!d) {
              return { title: "", rows: [] };
            }
            return {
              title: `${d.label} (${d.providers} lenders)`,
              rows: [
                {
                  label: "Lowest",
                  value: formatRate(d.lowest),
                  color: chartPalette.chart3,
                },
                {
                  label: "Middle 50% (IQR)",
                  value: `${formatRate(d.q1)}–${formatRate(d.q3)}`,
                  color: chartPalette.chart1,
                },
                {
                  label: "Median",
                  value: formatRate(d.median),
                  color: chartPalette.chart2,
                },
                {
                  label: "Highest",
                  value: formatRate(d.highest),
                  color: chartPalette.chart5,
                },
              ],
            };
          },
        },
      }
    );
  }, [activeCategory, metrics]);

  const totalOffers = metrics.reduce((sum, item) => sum + item.products, 0);

  return (
    <DashboardCard
      description="All four NZ lending markets compared by min–max range, interquartile box, and median (click a row to switch family)"
      footer={
        <div className="dash-card-insight">
          <span className="dash-insight-lead">
            Live across all 4 lending families
          </span>
          <span className="dash-insight-meta dash-tabular">
            {totalOffers} total active offers
          </span>
        </div>
      }
      title="Cross-family market comparison"
    >
      <ChartLegendPills
        items={[
          { key: "low", label: "Lowest", color: chartPalette.chart3 },
          {
            key: "iqr",
            label: "IQR box (25th–75th)",
            color: chartPalette.chart1,
          },
          { key: "med", label: "Median", color: chartPalette.chart2 },
        ]}
      />
      {metrics.length === 0 ? (
        <ChartEmptyState message="Loading cross-family rates…" />
      ) : (
        <div className="dash-chart-box h-[250px]">
          <Chart
            ariaLabel="Cross-family New Zealand interest rates comparison across mortgages, personal loans, car loans, and credit cards"
            definition={definition}
            height={250}
            onFocusGroupChange={(hovered) => {
              const datum = hovered[0]?.datum as CrossFamilyMetric | undefined;
              if (!datum) {
                return;
              }
              trackThrottledEvent(
                "analysis-hover:cross_family",
                datum.category,
                1000,
                "analysis_chart_hover",
                {
                  chart: "cross_family",
                  category: datum.category,
                }
              );
            }}
            onSelect={(point) => {
              const datum = point?.datum as CrossFamilyMetric | undefined;
              if (datum) {
                trackEvent("analysis_chart_select", {
                  chart: "cross_family",
                  category: datum.category,
                });
                onSelectCategory(datum.category);
              }
            }}
            renderer={dashboardMotionRenderer}
          />
        </div>
      )}
    </DashboardCard>
  );
}

export function RecentChangesCard({
  category,
  events,
  cuts,
  hikes,
  onSelectProvider,
}: {
  category: Category;
  events: readonly RateChangeEvent[];
  cuts: number;
  hikes: number;
  onSelectProvider: (providerId: string) => void;
}) {
  const shownEvents = events.slice(0, 8);
  const maxAbsBps = Math.max(
    25,
    ...shownEvents.map((event) => Math.abs(event.deltaBps))
  );

  return (
    <DashboardCard
      description="Latest rate movements detected across the most recent stored API snapshots"
      footer={
        <div className="dash-card-insight">
          <span className="dash-insight-lead dash-tabular">
            {cuts} cuts · {hikes} hikes in recent snapshots
          </span>
          <span className="dash-insight-meta">
            Click any row to filter table
          </span>
        </div>
      }
      title="Recent rate-change activity"
    >
      {events.length === 0 ? (
        <ChartEmptyState message="No rate changes detected across the latest stored snapshots for this filter." />
      ) : (
        <ul className="dash-changes-list">
          {shownEvents.map((event) => {
            const isCut = event.deltaBps < 0;
            const barWidth = `${Math.max(12, Math.round((Math.abs(event.deltaBps) / maxAbsBps) * 100))}%`;
            return (
              <li key={event.id}>
                <button
                  aria-label={`Filter table to ${event.provider}: ${event.product} changed from ${formatRate(event.previousRate)} to ${formatRate(event.currentRate)}`}
                  className="dash-change-row"
                  onClick={() => {
                    trackEvent("analysis_recent_change_click", {
                      category,
                      provider_id: event.providerId,
                      provider: event.provider,
                      delta_bps: event.deltaBps,
                      direction: isCut ? "cut" : "hike",
                    });
                    onSelectProvider(event.providerId);
                  }}
                  type="button"
                >
                  <div className="dash-change-meta">
                    <span className="dash-change-provider">
                      {event.provider}
                      <span className="dash-change-date">
                        {changeDayFormat.format(
                          new Date(`${event.date}T00:00:00Z`)
                        )}
                      </span>
                    </span>
                    <span className="dash-change-detail">
                      {event.product}
                      {event.termOrPlan ? ` · ${event.termOrPlan}` : ""}
                    </span>
                  </div>
                  <div className="dash-change-metric">
                    <span className="dash-change-rates dash-tabular">
                      {formatRate(event.previousRate)} →{" "}
                      {formatRate(event.currentRate)}
                    </span>
                    <span aria-hidden="true" className="dash-change-bar-track">
                      <span
                        className={cn(
                          "dash-change-bar-fill",
                          isCut ? "is-down" : "is-up"
                        )}
                        style={{ width: barWidth }}
                      />
                    </span>
                    <span
                      className={cn(
                        "dash-change-delta dash-tabular",
                        isCut ? "is-down" : "is-up"
                      )}
                    >
                      {isCut ? (
                        <ArrowDownRight aria-hidden="true" size={13} />
                      ) : (
                        <ArrowUpRight aria-hidden="true" size={13} />
                      )}
                      {formatBps(event.deltaBps)}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </DashboardCard>
  );
}
