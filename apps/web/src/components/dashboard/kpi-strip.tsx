import { areaY, defineChart, lineY } from "@tanstack/charts";
import { Chart } from "@tanstack/react-charts/core";
import { scaleLinear } from "d3-scale";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Minus,
} from "lucide-react";
import { useMemo } from "react";

import {
  dashboardMotionRenderer,
  deltaTone,
  niceRateBounds,
  smoothCurve,
} from "../../lib/chart-config";
import { chartPalette } from "../../lib/chart-palette";
import { formatBps, formatDeltaPercent } from "../../lib/dashboard-analytics";
import type { MarketKpis, TimeWindow } from "../../lib/dashboard-analytics";
import type { HealthDataSet } from "../../lib/dashboard-data";
import type { Category } from "../../lib/rates-data";
import {
  formatAdvertisedRate,
  formatRate,
  hasValue,
} from "../../lib/rates-stats";
import { cn } from "../../lib/utils";

const windowLabels: Record<TimeWindow, string> = {
  "3m": "3-month",
  "6m": "6-month",
  "12m": "12-month",
  "24m": "24-month",
};

const shortTimeFormat = new Intl.DateTimeFormat("en-NZ", {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Pacific/Auckland",
});

function formatHealthTimestamp(raw: string): string {
  // Health endpoint formats SQLite UTC strings like "2026-12-16 21:11:20".
  const iso = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return raw;
  }
  return shortTimeFormat.format(parsed);
}

function MiniSparkline({
  points,
  color,
  ariaLabel,
}: {
  points: readonly { index: number; value: number }[];
  color: string;
  ariaLabel: string;
}) {
  const definition = useMemo(() => {
    const [lo, hi] = niceRateBounds(
      points.map((point) => point.value),
      0.15
    );
    return defineChart({
      marks: [
        areaY(points, {
          id: "spark-area",
          x: "index",
          y1: lo,
          y2: "value",
          fill: color,
          fillOpacity: 0.16,
          curve: smoothCurve,
        }),
        lineY(points, {
          id: "spark-line",
          x: "index",
          y: "value",
          stroke: color,
          strokeWidth: 2,
          curve: smoothCurve,
          points: false,
        }),
      ],
      scales: {
        x: {
          scale: scaleLinear().domain([0, Math.max(1, points.length - 1)]),
          axis: false,
        },
        y: {
          scale: scaleLinear().domain([lo, hi]),
          axis: false,
        },
      },
      margin: { top: 4, right: 2, bottom: 2, left: 2 },
      theme: {
        foreground: "transparent",
        grid: "transparent",
        background: "transparent",
      },
    });
  }, [color, points]);

  if (points.length < 2) {
    return null;
  }

  return (
    <div aria-hidden="true" className="dash-kpi-spark">
      <Chart
        ariaLabel={ariaLabel}
        definition={definition}
        height={42}
        renderer={dashboardMotionRenderer}
      />
    </div>
  );
}

function DeltaIcon({ bps }: { bps: number | null }) {
  if (bps === null || bps === 0) {
    return <Minus aria-hidden="true" size={14} />;
  }
  return bps < 0 ? (
    <ArrowDownRight aria-hidden="true" size={14} />
  ) : (
    <ArrowUpRight aria-hidden="true" size={14} />
  );
}

function FreshnessDetail({
  activeProducts,
  health,
  lastUpdated,
}: {
  activeProducts: number;
  health: HealthDataSet | null;
  lastUpdated: string;
}) {
  if (!health || health.lastChecked === null) {
    return (
      <span>
        {activeProducts} offers · Updated {formatHealthTimestamp(lastUpdated)}
      </span>
    );
  }
  return (
    <>
      {health.stale ? (
        <AlertTriangle
          aria-hidden="true"
          className="dash-health-warn"
          size={13}
        />
      ) : (
        <CheckCircle2 aria-hidden="true" className="dash-health-ok" size={13} />
      )}
      <span>
        {activeProducts} offers · Checked{" "}
        {formatHealthTimestamp(health.lastChecked)}
      </span>
    </>
  );
}

function formatLowestSubtitle(lowest: MarketKpis["lowest"]): string {
  if (!lowest) {
    return "No matching rates";
  }
  const base = `${lowest.provider} · ${lowest.product}`;
  if (lowest.rateType === "range" && hasValue(lowest.rateMaximum)) {
    return `${base} (${formatAdvertisedRate(lowest)})`;
  }
  return base;
}

export function KpiStrip({
  category,
  kpis,
  window,
  health,
  lastUpdated,
}: {
  category: Category;
  kpis: MarketKpis;
  window: TimeWindow;
  health: HealthDataSet | null;
  lastUpdated: string;
}) {
  const rateNoun = category === "credit-card" ? "purchase rate" : "rate";
  const medianDeltaClass = deltaTone(kpis.windowMedianDeltaBps);
  const lowestDeltaClass = deltaTone(kpis.windowLowestDeltaBps);

  const rangeSummary =
    hasValue(kpis.lowest?.rate) && hasValue(kpis.highest?.rate)
      ? `${formatRate(kpis.lowest.rate)} to ${formatRate(kpis.highest.rate)} (${kpis.highest.provider})`
      : "Requires at least two rates";

  const iqrSummary =
    hasValue(kpis.q1) && hasValue(kpis.q3)
      ? `Middle 50%: ${formatRate(kpis.q1)}–${formatRate(kpis.q3)}`
      : "Interquartile range unavailable";

  return (
    <section aria-label="Market summary metrics" className="dash-kpi-grid">
      <article className="dash-kpi-card">
        <div className="dash-kpi-top">
          <span className="dash-kpi-label">Lowest {rateNoun}</span>
          {kpis.windowLowestDeltaBps !== null && (
            <span
              className={cn("dash-kpi-pill dash-tabular", lowestDeltaClass)}
            >
              {formatBps(kpis.windowLowestDeltaBps)}
            </span>
          )}
        </div>
        <div className="dash-kpi-main">
          <strong className="dash-kpi-value dash-tabular">
            {hasValue(kpis.lowest?.rate) ? formatRate(kpis.lowest.rate) : "—"}
          </strong>
          <MiniSparkline
            ariaLabel="Lowest rate trend sparkline"
            color={chartPalette.chart1}
            points={kpis.lowestSparkline}
          />
        </div>
        <p className="dash-kpi-sub">{formatLowestSubtitle(kpis.lowest)}</p>
      </article>

      <article className="dash-kpi-card">
        <div className="dash-kpi-top">
          <span className="dash-kpi-label">Market median</span>
          {hasValue(kpis.average) && (
            <span className="dash-kpi-pill is-neutral dash-tabular">
              Avg {formatRate(kpis.average)}
            </span>
          )}
        </div>
        <div className="dash-kpi-main">
          <strong className="dash-kpi-value dash-tabular">
            {hasValue(kpis.median) ? formatRate(kpis.median) : "—"}
          </strong>
          <MiniSparkline
            ariaLabel="Median rate trend sparkline"
            color={chartPalette.chart2}
            points={kpis.medianSparkline}
          />
        </div>
        <p className="dash-kpi-sub dash-tabular">{iqrSummary}</p>
      </article>

      <article className="dash-kpi-card">
        <div className="dash-kpi-top">
          <span className="dash-kpi-label">{windowLabels[window]} shift</span>
          <Activity aria-hidden="true" className="dash-kpi-icon" size={15} />
        </div>
        <div className="dash-kpi-main">
          <strong
            className={cn("dash-kpi-value dash-tabular", medianDeltaClass)}
          >
            {formatBps(kpis.windowMedianDeltaBps)}
          </strong>
          <span
            className={cn("dash-delta-badge dash-tabular", medianDeltaClass)}
          >
            <DeltaIcon bps={kpis.windowMedianDeltaBps} />
            {formatDeltaPercent(kpis.windowMedianDelta)}
          </span>
        </div>
        <p className="dash-kpi-sub">
          Median change across {kpis.medianSparkline.length} monthly samples
        </p>
      </article>

      <article className="dash-kpi-card">
        <div className="dash-kpi-top">
          <span className="dash-kpi-label">Min–max spread</span>
          {kpis.iqrBps !== null && (
            <span className="dash-kpi-pill is-neutral dash-tabular">
              IQR {kpis.iqrBps} bps
            </span>
          )}
        </div>
        <div className="dash-kpi-main">
          <strong className="dash-kpi-value dash-tabular">
            {kpis.spreadBps === null ? "—" : `${kpis.spreadBps} bps`}
          </strong>
        </div>
        <p className="dash-kpi-sub dash-tabular">{rangeSummary}</p>
      </article>

      <article className="dash-kpi-card">
        <div className="dash-kpi-top">
          <span className="dash-kpi-label">Coverage & freshness</span>
          <Building2 aria-hidden="true" className="dash-kpi-icon" size={15} />
        </div>
        <div className="dash-kpi-main">
          <strong className="dash-kpi-value dash-tabular">
            {kpis.activeLenders}
            <span className="dash-kpi-unit"> lenders</span>
          </strong>
        </div>
        <p className="dash-kpi-sub dash-health-line">
          <FreshnessDetail
            activeProducts={kpis.activeProducts}
            health={health}
            lastUpdated={lastUpdated}
          />
        </p>
      </article>
    </section>
  );
}
