import { areaY, defineChart, dot, lineY } from "@tanstack/charts";
import type { ChartPoint } from "@tanstack/charts";
import { focusGuideX } from "@tanstack/charts/focus/guide";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import { scaleLinear, scalePoint } from "d3-scale";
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
import { chartPalette } from "../../lib/chart-palette";
import { formatBps } from "../../lib/dashboard-analytics";
import type { TermCurveBandPoint } from "../../lib/dashboard-analytics";
import { formatRate } from "../../lib/rates-stats";
import {
  ChartEmptyState,
  ChartLegendPills,
  DashboardCard,
  SegmentedControl,
} from "./chart-primitives";

type CurveMode = "market-band" | "special-vs-standard";

type ValidCurvePoint = TermCurveBandPoint & {
  lowest: number;
  median: number;
  highest: number;
};

type ValidSpreadPoint = ValidCurvePoint & {
  specialMedian: number;
  standardMedian: number;
};

function buildSpreadTooltipRows(d: TermCurveBandPoint) {
  const rows: { label: string; value: string; color: string }[] = [];
  if (d.specialMedian !== null) {
    rows.push({
      label: "Special median (≥20% equity)",
      value: formatRate(d.specialMedian),
      color: chartPalette.chart3,
    });
  }
  if (d.standardMedian !== null) {
    rows.push({
      label: "Standard median",
      value: formatRate(d.standardMedian),
      color: chartPalette.chart2,
    });
  }
  if (d.specialDiscountBps !== null) {
    rows.push({
      label: "Special discount",
      value: formatBps(-d.specialDiscountBps),
      color: chartPalette.chart1,
    });
  }
  return rows;
}

function buildBandTooltipRows(d: TermCurveBandPoint) {
  const rows: { label: string; value: string; color: string }[] = [
    {
      label: "Lowest",
      value: formatRate(d.lowest ?? 0),
      color: chartPalette.chart1,
    },
    {
      label: "Median",
      value: formatRate(d.median ?? 0),
      color: chartPalette.chart2,
    },
  ];
  if (d.q1 !== null && d.q3 !== null) {
    rows.push({
      label: "Middle 50%",
      value: `${formatRate(d.q1)}–${formatRate(d.q3)}`,
      color: chartPalette.chart3,
    });
  }
  rows.push({
    label: "Highest",
    value: formatRate(d.highest ?? 0),
    color: chartPalette.chart5,
  });
  return rows;
}

function createSpreadCurveDefinition(points: readonly ValidSpreadPoint[]) {
  const spreadTerms = points.map((d) => d.short);
  const [yMin, yMax] = niceRateBounds(
    points.flatMap((d) => [d.specialMedian, d.standardMedian])
  );
  return defineChart(
    {
      marks: [
        areaY(points, {
          id: "special-spread-band",
          key: (d) => d.short,
          x: "short",
          y1: "specialMedian",
          y2: "standardMedian",
          fill: chartPalette.chart3,
          fillOpacity: 0.16,
          curve: smoothCurve,
        }),
        lineY(points, {
          id: "standard-median-line",
          key: (d) => d.short,
          x: "short",
          y: "standardMedian",
          stroke: chartPalette.chart2,
          strokeWidth: 2.25,
          curve: smoothCurve,
          points: false,
        }),
        lineY(points, {
          id: "special-median-line",
          key: (d) => d.short,
          x: "short",
          y: "specialMedian",
          stroke: chartPalette.chart3,
          strokeWidth: 2.5,
          curve: smoothCurve,
          points: false,
        }),
        dot(points, {
          id: "standard-dots",
          x: "short",
          y: "standardMedian",
          fill: chartPalette.chart2,
          r: 3.5,
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
        dot(points, {
          id: "special-dots",
          x: "short",
          y: "specialMedian",
          fill: chartPalette.chart3,
          r: 4,
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
        focusGuideX(points, {
          id: "curve-spread-guide",
          x: "short",
          y: "specialMedian",
          xRule: {
            stroke: "var(--dash-crosshair)",
            strokeDasharray: "3 3",
          },
          yRule: false,
          marker: {
            radius: 5,
            fill: chartPalette.chart3,
            stroke: "var(--dash-surface)",
            strokeWidth: 2,
          },
        }),
      ],
      scales: {
        x: {
          scale: () => scalePoint<string>().domain(spreadTerms).padding(0.35),
          axis: { line: false, ticks: { size: 0, padding: 10 } },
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
      margin: { top: 18, right: 20, bottom: 30, left: 48 },
      theme: dashboardChartTheme,
    },
    {
      focus: "group-x",
      tooltip: {
        use: tooltip,
        motion: tooltipMotion,
        className: tooltipClassName,
        content: (hovered: readonly ChartPoint<TermCurveBandPoint>[]) => {
          const d = hovered[0]?.datum;
          return d
            ? {
                title: `${d.term} (${d.count} rates)`,
                rows: buildSpreadTooltipRows(d),
              }
            : { title: "", rows: [] };
        },
      },
    }
  );
}

function createBandCurveDefinition(
  points: readonly ValidCurvePoint[],
  activeTerm: string
) {
  const terms = points.map((d) => d.short);
  const [yMin, yMax] = niceRateBounds(
    points.flatMap((d) => [d.lowest, d.p90 ?? d.highest])
  );
  return defineChart(
    {
      marks: [
        areaY(points, {
          id: "curve-p10-p90-band",
          key: (d) => d.short,
          x: "short",
          y1: "lowest",
          y2: (d) => d.p90 ?? d.highest,
          fill: chartPalette.chart1,
          fillOpacity: 0.09,
          curve: smoothCurve,
        }),
        areaY(points, {
          id: "curve-iqr-band",
          key: (d) => d.short,
          x: "short",
          y1: (d) => d.q1 ?? d.lowest,
          y2: (d) => d.q3 ?? d.highest,
          fill: chartPalette.chart1,
          fillOpacity: 0.17,
          curve: smoothCurve,
        }),
        lineY(points, {
          id: "curve-median-line",
          key: (d) => d.short,
          x: "short",
          y: "median",
          stroke: chartPalette.chart2,
          strokeWidth: 2.4,
          curve: smoothCurve,
          points: false,
        }),
        lineY(points, {
          id: "curve-lowest-line",
          key: (d) => d.short,
          x: "short",
          y: "lowest",
          stroke: chartPalette.chart1,
          strokeWidth: 2.4,
          curve: smoothCurve,
          points: false,
        }),
        dot(points, {
          id: "curve-median-dots",
          x: "short",
          y: "median",
          fill: chartPalette.chart2,
          r: (d) => (d.term === activeTerm ? 5.5 : 3.5),
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
        dot(points, {
          id: "curve-lowest-dots",
          x: "short",
          y: "lowest",
          fill: chartPalette.chart1,
          r: (d) => (d.term === activeTerm ? 5.5 : 3.5),
          stroke: "var(--dash-surface)",
          strokeWidth: 1.5,
        }),
        focusGuideX(points, {
          id: "curve-focus-guide",
          x: "short",
          y: "median",
          xRule: {
            stroke: "var(--dash-crosshair)",
            strokeDasharray: "3 3",
          },
          yRule: false,
          marker: {
            radius: 5,
            fill: chartPalette.chart2,
            stroke: "var(--dash-surface)",
            strokeWidth: 2,
          },
        }),
      ],
      scales: {
        x: {
          scale: () => scalePoint<string>().domain(terms).padding(0.35),
          axis: { line: false, ticks: { size: 0, padding: 10 } },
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
      margin: { top: 18, right: 20, bottom: 30, left: 48 },
      theme: dashboardChartTheme,
    },
    {
      focus: "group-x",
      tooltip: {
        use: tooltip,
        motion: tooltipMotion,
        className: tooltipClassName,
        content: (hovered: readonly ChartPoint<TermCurveBandPoint>[]) => {
          const d = hovered[0]?.datum;
          return d
            ? {
                title: `${d.term} (${d.count} rates)`,
                rows: buildBandTooltipRows(d),
              }
            : { title: "", rows: [] };
        },
      },
    }
  );
}

function CurveFooterInsight({
  mode,
  avgSpecialDiscount,
  cheapestHorizon,
  slopeBps,
}: {
  mode: CurveMode;
  avgSpecialDiscount: number | null;
  cheapestHorizon: ValidCurvePoint | undefined;
  slopeBps: number | null;
}) {
  let lead = <span>Mortgage yield curve across active terms</span>;
  if (mode === "special-vs-standard" && avgSpecialDiscount !== null) {
    lead = (
      <span>
        Special rates average{" "}
        <strong className="dash-tabular">{avgSpecialDiscount} bps</strong> below
        standard rates across terms
      </span>
    );
  } else if (cheapestHorizon) {
    lead = (
      <span>
        Lowest fixed median is <strong>{cheapestHorizon.term}</strong> at{" "}
        <strong className="dash-tabular">
          {formatRate(cheapestHorizon.median)}
        </strong>
      </span>
    );
  }

  return (
    <div className="dash-card-insight">
      <span className="dash-insight-lead">{lead}</span>
      {slopeBps !== null && (
        <span className="dash-insight-meta dash-tabular">
          5y vs 1y slope: {formatBps(slopeBps)}
        </span>
      )}
    </div>
  );
}

export function TermCurveCard({
  curve,
  activeTerm,
  onSelectTerm,
}: {
  curve: readonly TermCurveBandPoint[];
  activeTerm: string;
  onSelectTerm?: (term: string) => void;
}) {
  const [mode, setMode] = useState<CurveMode>("market-band");

  const valid = useMemo(
    () =>
      curve.filter(
        (point): point is ValidCurvePoint =>
          point.lowest !== null &&
          point.median !== null &&
          point.highest !== null
      ),
    [curve]
  );

  const validSpecialSpread = useMemo(
    () =>
      valid.filter(
        (point): point is ValidSpreadPoint =>
          point.specialMedian !== null && point.standardMedian !== null
      ),
    [valid]
  );

  const spreadDefinition = useMemo(
    () => createSpreadCurveDefinition(validSpecialSpread),
    [validSpecialSpread]
  );

  const bandDefinition = useMemo(
    () => createBandCurveDefinition(valid, activeTerm),
    [activeTerm, valid]
  );

  const fixedOnly = valid.filter((point) => point.term !== "Variable floating");
  const [cheapestHorizon] = fixedOnly.toSorted((a, b) => a.median - b.median);
  const oneYear = valid.find((point) => point.term === "1 year");
  const fiveYear = valid.find((point) => point.term === "5 years");
  const slopeBps =
    oneYear && fiveYear
      ? Math.round((fiveYear.median - oneYear.median) * 100)
      : null;

  const avgSpecialDiscount = useMemo(() => {
    const discounts = validSpecialSpread
      .map((point) => point.specialDiscountBps)
      .filter((value): value is number => value !== null);
    if (discounts.length === 0) {
      return null;
    }
    return Math.round(
      discounts.reduce((acc, value) => acc + value, 0) / discounts.length
    );
  }, [validSpecialSpread]);

  const showSpread =
    mode === "special-vs-standard" && validSpecialSpread.length >= 2;

  return (
    <DashboardCard
      description={
        showSpread
          ? "Median ≥20%-equity rate (including ASB, BNZ, Westpac equity tiers) vs. standard rates"
          : "Floating to 5-year fixed curve with IQR (25th–75th) and 90th-percentile bands (click any term point to filter)"
      }
      footer={
        <CurveFooterInsight
          avgSpecialDiscount={avgSpecialDiscount}
          cheapestHorizon={cheapestHorizon}
          mode={mode}
          slopeBps={slopeBps}
        />
      }
      headerAction={
        <SegmentedControl
          label="Yield curve mode"
          onChange={(nextMode) => {
            if (nextMode !== mode) {
              trackEvent("analysis_chart_mode_change", {
                chart: "term_curve",
                category: "mortgage",
                mode: nextMode,
              });
            }
            setMode(nextMode);
          }}
          options={[
            { id: "market-band", label: "Market band" },
            {
              id: "special-vs-standard",
              label: "Special vs. Std",
              disabled: validSpecialSpread.length < 2,
            },
          ]}
          value={mode}
        />
      }
      title="Mortgage term & yield curve"
    >
      <ChartLegendPills
        items={
          showSpread
            ? [
                {
                  key: "special",
                  label: "≥20% equity / Special",
                  color: chartPalette.chart3,
                },
                {
                  key: "standard",
                  label: "Standard / <20% equity",
                  color: chartPalette.chart2,
                },
              ]
            : [
                { key: "lowest", label: "Lowest", color: chartPalette.chart1 },
                { key: "median", label: "Median", color: chartPalette.chart2 },
                {
                  key: "band",
                  label: "IQR & 90th pct band",
                  color: chartPalette.chart1,
                },
              ]
        }
      />
      {valid.length < 2 ? (
        <ChartEmptyState message="Not enough mortgage terms match the current filters." />
      ) : (
        <div className="dash-chart-box h-[275px]">
          <Chart
            ariaLabel="New Zealand mortgage term and yield curve chart"
            definition={showSpread ? spreadDefinition : bandDefinition}
            height={275}
            onFocusGroupChange={(hovered) => {
              const datum = hovered[0]?.datum as TermCurveBandPoint | undefined;
              if (!datum) {
                return;
              }
              trackThrottledEvent(
                "analysis-hover:term_curve",
                `${mode}:${datum.term}`,
                1000,
                "analysis_chart_hover",
                {
                  chart: "term_curve",
                  category: "mortgage",
                  mode,
                  term: datum.term,
                }
              );
            }}
            onSelect={(point) => {
              const datum = point?.datum as TermCurveBandPoint | undefined;
              if (datum && onSelectTerm) {
                trackEvent("analysis_chart_select", {
                  chart: "term_curve",
                  category: "mortgage",
                  mode,
                  term: datum.term,
                  selected: activeTerm !== datum.term,
                });
                onSelectTerm(datum.term);
              }
            }}
            renderer={dashboardMotionRenderer}
          />
        </div>
      )}
    </DashboardCard>
  );
}
