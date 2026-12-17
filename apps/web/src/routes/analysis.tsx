import { createFileRoute } from "@tanstack/react-router";

import { RatesAnalysisDashboard } from "#/components/dashboard/rates-dashboard";
import { analysisPage } from "#/content/analysis";
import { contentPageHead } from "#/lib/page-head";

export const Route = createFileRoute("/analysis")({
  head: () => contentPageHead(analysisPage),
  component: AnalysisRoute,
});

function AnalysisRoute() {
  return <RatesAnalysisDashboard />;
}
