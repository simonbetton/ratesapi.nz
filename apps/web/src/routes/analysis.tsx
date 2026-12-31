import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";

import { RatesAnalysisDashboard } from "#/components/dashboard/rates-dashboard";
import { analysisPage } from "#/content/analysis";
import { loadAnalysisSummary } from "#/lib/analysis-summary.server";
import { contentPageHead } from "#/lib/page-head";

const getAnalysisSummary = createServerFn({ method: "GET" }).handler(() =>
  loadAnalysisSummary()
);

export const Route = createFileRoute("/analysis")({
  loader: () => getAnalysisSummary(),
  staleTime: Number.POSITIVE_INFINITY,
  head: () => contentPageHead(analysisPage),
  component: AnalysisRoute,
});

function AnalysisRoute() {
  const summary = Route.useLoaderData();
  return <RatesAnalysisDashboard initialSummary={summary} />;
}
