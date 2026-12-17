// Categorical slots of the validated data-viz palette (light & dark surfaces).
export const seriesColors = {
  lowest: "#2a78d6",
  median: "#eb6834",
} as const;

export const chartPalette = {
  chart1: "var(--chart-1)",
  chart2: "var(--chart-2)",
  chart3: "var(--chart-3)",
  chart4: "var(--chart-4)",
  chart5: "var(--chart-5)",
  chart6: "var(--chart-6)",
} as const;

export const categoricalPalette = [
  chartPalette.chart1,
  chartPalette.chart2,
  chartPalette.chart3,
  chartPalette.chart4,
  chartPalette.chart5,
  chartPalette.chart6,
] as const;

/** Fixed color assignment for Big 5 NZ banks and primary series. */
export const termSeriesColors: Record<string, string> = {
  "Variable floating": chartPalette.chart6,
  "6 months": chartPalette.chart5,
  "1 year": chartPalette.chart1,
  "18 months": chartPalette.chart3,
  "2 years": chartPalette.chart2,
  "3 years": chartPalette.chart4,
  "4 years": "#8b6d5c",
  "5 years": "#0f766e",
};

export function seriesColorAt(index: number): string {
  return (
    categoricalPalette[index % categoricalPalette.length] ?? chartPalette.chart1
  );
}
