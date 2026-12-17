import { d3Curve } from "@tanstack/charts/d3/shape";
import { motion } from "@tanstack/charts/motion";
import { curveMonotoneX } from "d3-shape";

/** Shared PaceUI-inspired spring motion renderer for TanStack Charts. */
export const dashboardMotionRenderer = motion({
  initial: "always",
  transition: { type: "spring", stiffness: 170, damping: 20, mass: 0.9 },
});

export const smoothCurve = d3Curve(curveMonotoneX);

export const dashboardChartTheme = {
  foreground: "var(--dash-axis)",
  grid: "var(--dash-grid)",
  background: "transparent",
} as const;

export const tooltipClassName = "dash-chart-tooltip";

export const tooltipMotion = {
  type: "spring" as const,
  stiffness: 220,
  damping: 22,
};

export function deltaTone(
  value: number | null
): "is-down" | "is-up" | "is-neutral" {
  if (value === null || value === 0) {
    return "is-neutral";
  }
  return value < 0 ? "is-down" : "is-up";
}

export function niceRateBounds(
  values: readonly number[],
  paddingRatio = 0.12
): [number, number] {
  if (values.length === 0) {
    return [0, 10];
  }
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = Math.max(0.4, hi - lo);
  const pad = span * paddingRatio;
  return [
    Math.max(0, Number((lo - pad).toFixed(2))),
    Number((hi + pad).toFixed(2)),
  ];
}
