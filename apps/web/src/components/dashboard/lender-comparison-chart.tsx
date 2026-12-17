import { barX, defineChart, dot, link, ruleX } from "@tanstack/charts";
import type { ChartPoint } from "@tanstack/charts";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import { scaleBand, scaleLinear } from "d3-scale";
import { useMemo, useState } from "react";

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
import type { LenderComparisonRow } from "../../lib/dashboard-analytics";
import type { Category } from "../../lib/rates-data";
import { formatRate } from "../../lib/rates-stats";
import {
  ChartEmptyState,
  ChartLegendPills,
  DashboardCard,
  SegmentedControl,
} from "./chart-primitives";

type CompareMode = "spread" | "range";
type DisplayLenderRow = LenderComparisonRow & { shortLabel: string };

function shortProviderLabel(name: string): string {
  return name.length > 16 ? `${name.slice(0, 15)}…` : name;
}

function buildSpreadTooltipRows(d: LenderComparisonRow) {
  const rows: { label: string; value: string; color: string }[] = [
    {
      label: "Best rate",
      value: formatRate(d.bestRate),
      color: chartPalette.chart1,
    },
    {
      label: "vs. market median",
      value: formatBps(d.spreadVsMedianBps),
      color:
        d.spreadVsMedianBps <= 0 ? chartPalette.chart3 : chartPalette.chart2,
    },
  ];
  if (d.specialGapBps !== null) {
    rows.push({
      label: "Special vs. standard gap",
      value: `${d.specialGapBps} bps`,
      color: chartPalette.chart4,
    });
  }
  rows.push({
    label: "Best product",
    value: d.bestProduct,
    color: "var(--dash-axis)",
  });
  return rows;
}

function createSpreadDefinition(
  displayItems: readonly DisplayLenderRow[],
  selectedProviderId: string | null
) {
  const labels = displayItems.map((d) => d.shortLabel);
  const maxAbs = Math.max(
    40,
    ...displayItems.map((d) => Math.abs(d.spreadVsMedianBps))
  );
  const bound = Math.ceil((maxAbs * 1.15) / 25) * 25;

  return defineChart(
    {
      marks: [
        ruleX([0], {
          id: "median-zero-rule",
          stroke: "var(--dash-axis)",
          strokeOpacity: 0.45,
          strokeWidth: 1.25,
          strokeDasharray: "3 3",
        }),
        barX(displayItems, {
          id: "spread-bars",
          key: (d) => d.providerId,
          x: "spreadVsMedianBps",
          y: "shortLabel",
          fill: (d) => {
            if (selectedProviderId && d.providerId !== selectedProviderId) {
              return "var(--dash-muted-bar)";
            }
            return d.spreadVsMedianBps <= 0
              ? chartPalette.chart3
              : chartPalette.chart2;
          },
          radius: 3,
          maxThickness: 16,
        }),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([-bound, bound]),
          grid: true,
          axis: {
            line: false,
            ticks: {
              size: 0,
              padding: 8,
              format: (value: number) =>
                value === 0 ? "Median" : `${value > 0 ? "+" : ""}${value}`,
            },
          },
        },
        y: {
          scale: () =>
            scaleBand<string>()
              .domain(labels)
              .paddingInner(0.32)
              .paddingOuter(0.16),
          axis: {
            line: false,
            ticks: { size: 0, padding: 8 },
          },
        },
      },
      margin: { top: 10, right: 18, bottom: 30, left: 118 },
      theme: dashboardChartTheme,
    },
    {
      focus: "group-y",
      tooltip: {
        use: tooltip,
        motion: tooltipMotion,
        className: tooltipClassName,
        content: (hovered: readonly ChartPoint<DisplayLenderRow>[]) => {
          const d = hovered[0]?.datum;
          return d
            ? {
                title: `${d.provider}${d.isBigFive ? " · Big 5" : ""}`,
                rows: buildSpreadTooltipRows(d),
              }
            : { title: "", rows: [] };
        },
      },
    }
  );
}

function createDumbbellDefinition(
  displayItems: readonly DisplayLenderRow[],
  marketMedian: number | null
) {
  const labels = displayItems.map((d) => d.shortLabel);
  const [xMin, xMax] = niceRateBounds(
    displayItems.flatMap((d) => [d.bestRate, d.worstRate]),
    0.1
  );
  const bigFiveItems = displayItems.filter((item) => item.isBigFive);
  const otherItems = displayItems.filter((item) => !item.isBigFive);

  return defineChart(
    {
      marks: [
        ...(marketMedian === null
          ? []
          : [
              ruleX([marketMedian], {
                id: "dumbbell-median-rule",
                stroke: chartPalette.chart2,
                strokeOpacity: 0.45,
                strokeWidth: 1.25,
                strokeDasharray: "4 4",
              }),
            ]),
        link(displayItems, {
          id: "lender-range-link",
          key: (d) => d.providerId,
          x1: "bestRate",
          y1: "shortLabel",
          x2: "worstRate",
          y2: "shortLabel",
          stroke: "var(--dash-grid-strong)",
          strokeWidth: 2.5,
        }),
        dot(displayItems, {
          id: "lender-worst-dot",
          key: (d) => `${d.providerId}:max`,
          x: "worstRate",
          y: "shortLabel",
          fill: chartPalette.chart5,
          r: 4.5,
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
        dot(bigFiveItems, {
          id: "lender-best-big5-dot",
          key: (d) => `${d.providerId}:min-b5`,
          x: "bestRate",
          y: "shortLabel",
          fill: chartPalette.chart3,
          r: 5,
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
        dot(otherItems, {
          id: "lender-best-other-dot",
          key: (d) => `${d.providerId}:min-other`,
          x: "bestRate",
          y: "shortLabel",
          fill: chartPalette.chart1,
          r: 5,
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([xMin, xMax]).nice(),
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
        y: {
          scale: () =>
            scaleBand<string>()
              .domain(labels)
              .paddingInner(0.32)
              .paddingOuter(0.16),
          axis: {
            line: false,
            ticks: { size: 0, padding: 8 },
          },
        },
      },
      margin: { top: 10, right: 18, bottom: 30, left: 118 },
      theme: dashboardChartTheme,
    },
    {
      focus: "group-y",
      tooltip: {
        use: tooltip,
        motion: tooltipMotion,
        className: tooltipClassName,
        content: (hovered: readonly ChartPoint<DisplayLenderRow>[]) => {
          const d = hovered[0]?.datum;
          if (!d) {
            return { title: "", rows: [] };
          }
          return {
            title: `${d.provider} (${d.productCount} offers)`,
            rows: [
              {
                label: "Lowest / Special",
                value: formatRate(d.bestRate),
                color: d.isBigFive ? chartPalette.chart3 : chartPalette.chart1,
              },
              {
                label: "Highest / Standard",
                value: formatRate(d.worstRate),
                color: chartPalette.chart5,
              },
              {
                label: "Internal range",
                value: `${Math.round((d.worstRate - d.bestRate) * 100)} bps`,
                color: "var(--dash-axis)",
              },
            ],
          };
        },
      },
    }
  );
}

export function LenderComparisonCard({
  category,
  items,
  marketMedian,
  selectedProviderId,
  onSelectProvider,
}: {
  category: Category;
  items: readonly LenderComparisonRow[];
  marketMedian: number | null;
  selectedProviderId: string | null;
  onSelectProvider: (providerId: string | null) => void;
}) {
  const [mode, setMode] = useState<CompareMode>("spread");

  const displayItems = useMemo<DisplayLenderRow[]>(
    () =>
      items.map((item) => ({
        ...item,
        shortLabel: shortProviderLabel(item.provider),
      })),
    [items]
  );

  const chartHeight = Math.max(260, displayItems.length * 26 + 56);

  const spreadDefinition = useMemo(
    () => createSpreadDefinition(displayItems, selectedProviderId),
    [displayItems, selectedProviderId]
  );

  const dumbbellDefinition = useMemo(
    () => createDumbbellDefinition(displayItems, marketMedian),
    [displayItems, marketMedian]
  );

  const [leader] = displayItems;
  const belowMedianCount = displayItems.filter(
    (item) => item.spreadVsMedianBps < 0
  ).length;

  function handleSelect(point: ChartPoint<DisplayLenderRow> | null) {
    const datum = point?.datum;
    if (!datum) {
      return;
    }
    const nextSelected = selectedProviderId !== datum.providerId;
    trackEvent("analysis_chart_select", {
      chart: "lender_comparison",
      category,
      mode,
      provider_id: datum.providerId,
      provider: datum.provider,
      selected: nextSelected,
    });
    onSelectProvider(nextSelected ? datum.providerId : null);
  }

  function handleHover(hovered: readonly ChartPoint<DisplayLenderRow>[]) {
    const datum = hovered[0]?.datum;
    if (!datum) {
      return;
    }
    trackThrottledEvent(
      "analysis-hover:lender_comparison",
      `${mode}:${datum.providerId}`,
      1000,
      "analysis_chart_hover",
      {
        chart: "lender_comparison",
        category,
        mode,
        provider_id: datum.providerId,
        provider: datum.provider,
      }
    );
  }

  return (
    <DashboardCard
      description={
        mode === "spread"
          ? "Each lender’s best rate relative to the market median in basis points (click a bar to filter table)"
          : "Each lender’s lowest-to-highest rate spread (dashed line marks market median)"
      }
      footer={
        <div className="dash-card-insight">
          <span className="dash-insight-lead">
            {leader ? (
              <>
                <strong>{leader.provider}</strong> leads at{" "}
                <strong className="dash-tabular">
                  {formatRate(leader.bestRate)}
                </strong>{" "}
                ({formatBps(leader.spreadVsMedianBps)} vs. median)
              </>
            ) : (
              "Click any lender to focus the breakdown table"
            )}
          </span>
          <span className="dash-insight-meta dash-tabular">
            {belowMedianCount} of {displayItems.length} below median
          </span>
        </div>
      }
      headerAction={
        <SegmentedControl
          label="Lender chart mode"
          onChange={(nextMode) => {
            if (nextMode !== mode) {
              trackEvent("analysis_chart_mode_change", {
                chart: "lender_comparison",
                category,
                mode: nextMode,
              });
            }
            setMode(nextMode);
          }}
          options={[
            { id: "spread", label: "Spread (bps)" },
            { id: "range", label: "Range dumbbell" },
          ]}
          value={mode}
        />
      }
      title="Lender spread & ranking"
    >
      <ChartLegendPills
        items={
          mode === "spread"
            ? [
                {
                  key: "below",
                  label: "Below median",
                  color: chartPalette.chart3,
                },
                {
                  key: "above",
                  label: "Above median",
                  color: chartPalette.chart2,
                },
              ]
            : [
                {
                  key: "big5",
                  label: "Big 5 lowest",
                  color: chartPalette.chart3,
                },
                {
                  key: "other",
                  label: "Other lowest",
                  color: chartPalette.chart1,
                },
                {
                  key: "high",
                  label: "Highest product",
                  color: chartPalette.chart5,
                },
              ]
        }
      />
      {displayItems.length === 0 ? (
        <ChartEmptyState message="No lenders match the current filters." />
      ) : (
        <div className="dash-chart-box" style={{ height: chartHeight }}>
          {mode === "spread" ? (
            <Chart
              ariaLabel="Lender spread relative to market median in basis points"
              definition={spreadDefinition}
              height={chartHeight}
              onFocusGroupChange={handleHover}
              onSelect={handleSelect}
              renderer={dashboardMotionRenderer}
            />
          ) : (
            <Chart
              ariaLabel="Lender lowest to highest interest rate dumbbell chart"
              definition={dumbbellDefinition}
              height={chartHeight}
              onFocusGroupChange={handleHover}
              onSelect={handleSelect}
              renderer={dashboardMotionRenderer}
            />
          )}
        </div>
      )}
    </DashboardCard>
  );
}
