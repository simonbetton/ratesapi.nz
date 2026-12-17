import { barX, defineChart, dot, link } from "@tanstack/charts";
import type { ChartPoint } from "@tanstack/charts";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import { scaleBand, scaleLinear } from "d3-scale";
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
import {
  buildMortgageMatrix,
  buildPlanBreakdown,
} from "../../lib/dashboard-analytics";
import type { PlanBreakdownMetric } from "../../lib/dashboard-analytics";
import type { Category, RateRow } from "../../lib/rates-data";
import { formatRate, hasValue, isBigFiveBank } from "../../lib/rates-stats";
import { cn } from "../../lib/utils";
import {
  ChartEmptyState,
  ChartLegendPills,
  DashboardCard,
} from "./chart-primitives";

interface CardScatterDatum {
  key: string;
  providerId: string;
  provider: string;
  product: string;
  fee: number;
  rate: number;
  interestFreeDays: number | null;
  isBigFive: boolean;
}

function heatCellClass(heat: number): string {
  if (heat <= 0.15) {
    return "is-heat-1";
  }
  if (heat <= 0.4) {
    return "is-heat-2";
  }
  if (heat <= 0.65) {
    return "is-heat-3";
  }
  if (heat <= 0.85) {
    return "is-heat-4";
  }
  return "is-heat-5";
}

export function MortgageHeatmapCard({
  rows,
  activeTerm,
  selectedProviderId,
  onSelectCell,
}: {
  rows: readonly RateRow[];
  activeTerm: string;
  selectedProviderId: string | null;
  onSelectCell: (providerId: string, term: string) => void;
}) {
  const matrix = useMemo(() => buildMortgageMatrix(rows), [rows]);

  return (
    <DashboardCard
      description="Each lender’s lowest rate per term, shaded relative to that term’s market range (click any cell to filter)"
      footer={
        <div className="dash-card-insight">
          <span className="dash-insight-lead">
            Emerald = cheapest in term · Coral = priciest in term
          </span>
          <span className="dash-insight-meta dash-tabular">
            {matrix.rows.length} multi-term lenders shown
          </span>
        </div>
      }
      title="Lender × term rate matrix"
    >
      {matrix.rows.length === 0 ? (
        <ChartEmptyState message="No multi-term mortgage lenders match the current filters." />
      ) : (
        <div className="dash-matrix-wrap">
          <table className="dash-matrix">
            <thead>
              <tr>
                <th scope="col">Lender</th>
                {matrix.terms.map((item) => (
                  <th
                    className={cn(
                      "is-numeric",
                      activeTerm === item.term && "is-active-col"
                    )}
                    key={item.term}
                    scope="col"
                  >
                    {item.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr
                  className={cn(
                    selectedProviderId === row.providerId && "is-selected-row"
                  )}
                  key={row.providerId}
                >
                  <th scope="row">
                    <span className="dash-matrix-provider">
                      {row.provider}
                      {row.isBigFive && (
                        <span className="dash-big5-tag">Big 5</span>
                      )}
                    </span>
                  </th>
                  {matrix.terms.map(({ term }) => {
                    const cell = row.cells[term];
                    if (!cell) {
                      return (
                        <td className="dash-matrix-empty" key={term}>
                          —
                        </td>
                      );
                    }
                    const isFocused =
                      selectedProviderId === row.providerId &&
                      activeTerm === term;
                    return (
                      <td key={term}>
                        <button
                          aria-label={`${row.provider} ${term}: ${formatRate(cell.rate)}`}
                          className={cn(
                            "dash-heat-cell dash-tabular",
                            heatCellClass(cell.heat),
                            isFocused && "is-focused"
                          )}
                          onClick={() => {
                            trackEvent("analysis_matrix_cell_click", {
                              category: "mortgage",
                              provider_id: row.providerId,
                              provider: row.provider,
                              term,
                              rate: cell.rate,
                              focused: !isFocused,
                            });
                            onSelectCell(row.providerId, term);
                          }}
                          type="button"
                        >
                          {formatRate(cell.rate)}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DashboardCard>
  );
}

export function CreditCardScatterCard({
  rows,
  onSelectProvider,
}: {
  rows: readonly RateRow[];
  onSelectProvider: (providerId: string) => void;
}) {
  const points = useMemo<CardScatterDatum[]>(
    () =>
      rows
        .filter((row) => hasValue(row.rate) && hasValue(row.fee))
        .map((row) => ({
          key: row.key,
          providerId: row.providerId,
          provider: row.provider,
          product: row.product,
          fee: row.fee ?? 0,
          rate: row.rate ?? 0,
          interestFreeDays: row.interestFreeDays ?? null,
          isBigFive: isBigFiveBank(row.providerId),
        })),
    [rows]
  );

  const definition = useMemo(() => {
    const maxFee = Math.max(100, ...points.map((d) => d.fee));
    const [yMin, yMax] = niceRateBounds(
      points.map((d) => d.rate),
      0.12
    );
    const bigFiveCards = points.filter((d) => d.isBigFive);
    const otherCards = points.filter((d) => !d.isBigFive);

    return defineChart(
      {
        marks: [
          dot(otherCards, {
            id: "card-scatter-other",
            key: (d) => d.key,
            x: "fee",
            y: "rate",
            fill: chartPalette.chart1,
            fillOpacity: 0.85,
            r: 5.5,
            stroke: "var(--dash-surface)",
            strokeWidth: 1.5,
          }),
          dot(bigFiveCards, {
            id: "card-scatter-big5",
            key: (d) => d.key,
            x: "fee",
            y: "rate",
            fill: chartPalette.chart3,
            fillOpacity: 0.9,
            r: 5.5,
            stroke: "var(--dash-surface)",
            strokeWidth: 1.5,
          }),
        ],
        scales: {
          x: {
            scale: scaleLinear()
              .domain([0, Math.ceil(maxFee / 50) * 50])
              .nice(),
            grid: true,
            axis: {
              line: false,
              ticks: {
                size: 0,
                padding: 8,
                format: (value: number) => `$${Math.round(value)}`,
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
                format: (value: number) => `${value.toFixed(0)}%`,
              },
            },
          },
        },
        margin: { top: 14, right: 18, bottom: 32, left: 46 },
        theme: dashboardChartTheme,
      },
      {
        focus: "nearest",
        tooltip: {
          use: tooltip,
          motion: tooltipMotion,
          className: tooltipClassName,
          content: (hovered: readonly ChartPoint<CardScatterDatum>[]) => {
            const d = hovered[0]?.datum;
            if (!d) {
              return { title: "", rows: [] };
            }
            const tooltipRows: {
              label: string;
              value: string;
              color: string;
            }[] = [
              {
                label: "Purchase rate",
                value: formatRate(d.rate),
                color: chartPalette.chart1,
              },
              {
                label: "Annual fee",
                value: `$${d.fee} NZD`,
                color: chartPalette.chart2,
              },
            ];
            if (d.interestFreeDays !== null) {
              tooltipRows.push({
                label: "Interest-free",
                value: `${d.interestFreeDays} days`,
                color: chartPalette.chart3,
              });
            }
            return {
              title: `${d.provider} · ${d.product}`,
              rows: tooltipRows,
            };
          },
        },
      }
    );
  }, [points]);

  const noFeeCards = points.filter((d) => d.fee === 0).length;

  return (
    <DashboardCard
      description="Annual card fee ($NZD) plotted against purchase APR (bottom-left is lowest fee and lowest rate)"
      footer={
        <div className="dash-card-insight">
          <span className="dash-insight-lead dash-tabular">
            {noFeeCards} of {points.length} plotted cards carry a $0 annual fee
          </span>
          <span className="dash-insight-meta">
            Click any dot to filter issuer
          </span>
        </div>
      }
      title="Annual fee vs. purchase rate"
    >
      <ChartLegendPills
        items={[
          { key: "big5", label: "Big 5 issuers", color: chartPalette.chart3 },
          {
            key: "other",
            label: "Specialist & retail issuers",
            color: chartPalette.chart1,
          },
        ]}
      />
      {points.length === 0 ? (
        <ChartEmptyState message="No credit cards with both fee and purchase rate match the filters." />
      ) : (
        <div className="dash-chart-box h-[280px]">
          <Chart
            ariaLabel="Credit card annual fee versus purchase interest rate scatter plot"
            definition={definition}
            height={280}
            onFocusChange={(point) => {
              const datum = point?.datum as CardScatterDatum | undefined;
              if (!datum) {
                return;
              }
              trackThrottledEvent(
                "analysis-hover:credit_card_scatter",
                datum.key,
                1000,
                "analysis_chart_hover",
                {
                  chart: "credit_card_scatter",
                  category: "credit-card",
                  provider_id: datum.providerId,
                  provider: datum.provider,
                }
              );
            }}
            onSelect={(point) => {
              const datum = point?.datum as CardScatterDatum | undefined;
              if (datum) {
                trackEvent("analysis_chart_select", {
                  chart: "credit_card_scatter",
                  category: "credit-card",
                  provider_id: datum.providerId,
                  provider: datum.provider,
                  product: datum.product,
                });
                onSelectProvider(datum.providerId);
              }
            }}
            renderer={dashboardMotionRenderer}
          />
        </div>
      )}
    </DashboardCard>
  );
}

export function LoanPlanBreakdownCard({
  category,
  rows,
  activePlan,
  onSelectPlan,
}: {
  category: Category;
  rows: readonly RateRow[];
  activePlan: string;
  onSelectPlan: (plan: string) => void;
}) {
  const plans = useMemo(() => buildPlanBreakdown(rows), [rows]);

  const definition = useMemo(() => {
    const labels = plans.map((item) => item.plan);
    const [xMin, xMax] = niceRateBounds(
      plans.flatMap((item) => [item.lowest, item.highest]),
      0.08
    );

    return defineChart(
      {
        marks: [
          link(plans, {
            id: "plan-range-link",
            key: (d) => d.plan,
            x1: "lowest",
            y1: "plan",
            x2: "highest",
            y2: "plan",
            stroke: "var(--dash-grid-strong)",
            strokeWidth: 2.5,
          }),
          barX(plans, {
            id: "plan-median-bar",
            key: (d) => `${d.plan}:bar`,
            x1: "lowest",
            x2: "median",
            y: "plan",
            fill: chartPalette.chart1,
            fillOpacity: 0.22,
            radius: 3,
            maxThickness: 18,
          }),
          dot(plans, {
            id: "plan-low-dot",
            key: (d) => `${d.plan}:low`,
            x: "lowest",
            y: "plan",
            fill: chartPalette.chart3,
            r: (d) => (d.plan === activePlan ? 6.5 : 4.5),
            stroke: "var(--dash-surface)",
            strokeWidth: 1.5,
          }),
          dot(plans, {
            id: "plan-med-dot",
            key: (d) => `${d.plan}:med`,
            x: "median",
            y: "plan",
            fill: chartPalette.chart2,
            r: (d) => (d.plan === activePlan ? 7 : 5),
            stroke: "var(--dash-surface)",
            strokeWidth: 1.5,
          }),
          dot(plans, {
            id: "plan-high-dot",
            key: (d) => `${d.plan}:high`,
            x: "highest",
            y: "plan",
            fill: chartPalette.chart5,
            r: (d) => (d.plan === activePlan ? 6 : 4),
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
            axis: { line: false, ticks: { size: 0, padding: 8 } },
          },
        },
        margin: { top: 10, right: 18, bottom: 30, left: 145 },
        theme: dashboardChartTheme,
      },
      {
        focus: "nearest",
        tooltip: {
          use: tooltip,
          motion: tooltipMotion,
          className: tooltipClassName,
          content: (hovered: readonly ChartPoint<PlanBreakdownMetric>[]) => {
            const d = hovered[0]?.datum;
            if (!d) {
              return { title: "", rows: [] };
            }
            return {
              title: `${d.plan} (${d.providers} lenders)`,
              rows: [
                {
                  label: "Lowest",
                  value: formatRate(d.lowest),
                  color: chartPalette.chart3,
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
                {
                  label: "Offers",
                  value: String(d.count),
                  color: "var(--dash-axis)",
                },
              ],
            };
          },
        },
      }
    );
  }, [activePlan, plans]);

  return (
    <DashboardCard
      description="Secured, unsecured, and specialised loan plan pricing ranges across active providers"
      footer={
        <div className="dash-card-insight">
          <span className="dash-insight-lead">
            Compare security tiers at a glance
          </span>
          <span className="dash-insight-meta dash-tabular">
            {plans.length} loan plan tiers
          </span>
        </div>
      }
      title="Pricing by loan plan"
    >
      <ChartLegendPills
        items={[
          { key: "low", label: "Lowest", color: chartPalette.chart3 },
          { key: "med", label: "Median", color: chartPalette.chart2 },
          { key: "high", label: "Highest", color: chartPalette.chart5 },
        ]}
      />
      {plans.length === 0 ? (
        <ChartEmptyState message="No loan plans match the current filters." />
      ) : (
        <div className="dash-chart-box h-[250px]">
          <Chart
            ariaLabel="Loan plan pricing comparison chart"
            definition={definition}
            height={250}
            onFocusChange={(point) => {
              const datum = point?.datum as PlanBreakdownMetric | undefined;
              if (!datum) {
                return;
              }
              trackThrottledEvent(
                "analysis-hover:loan_plan_breakdown",
                datum.plan,
                1000,
                "analysis_chart_hover",
                {
                  chart: "loan_plan_breakdown",
                  category,
                  plan: datum.plan,
                }
              );
            }}
            onSelect={(point) => {
              const datum = point?.datum as PlanBreakdownMetric | undefined;
              if (datum && datum.plan !== "Standard / Unspecified") {
                trackEvent("analysis_chart_select", {
                  chart: "loan_plan_breakdown",
                  category,
                  plan: datum.plan,
                  selected: activePlan !== datum.plan,
                });
                onSelectPlan(datum.plan);
              }
            }}
            renderer={dashboardMotionRenderer}
          />
        </div>
      )}
    </DashboardCard>
  );
}
