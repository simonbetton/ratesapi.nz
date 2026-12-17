import { apiLinks } from "../components/rates-api-content";
import type { ContentPage } from "../lib/page-content";

export const analysisPage: ContentPage = {
  path: "/analysis",
  schemaType: "WebPage",
  title: "New Zealand Interest Rates Analysis Dashboard",
  eyebrow: "Market analysis",
  description:
    "Interactive New Zealand interest rates analysis dashboard with yield curves, historical rate trends, lender spreads, and distributions from Rates API.",
  lede: [
    "The Rates API analysis dashboard visualises live New Zealand mortgage, personal loan, car loan, and credit card interest rates directly from the public JSON endpoints.",
  ],
  blocks: [
    { kind: "heading", text: "What the dashboard analyses" },
    {
      kind: "list",
      items: [
        [
          "Market KPI summary strip showing the lowest advertised rate, market median and mean, min–max lender spread, interquartile range, window movement in basis points, active lender coverage, and dataset freshness from ",
          { code: "GET /api/v1/health" },
          ".",
        ],
        [
          "Historical rate trends across selectable 3-month, 6-month, 12-month, and full-history windows, with Market Band, Multi-Term, and Head-to-Head Lender views built from stored ",
          { code: "/time-series" },
          " snapshots.",
        ],
        [
          "Mortgage term and yield curves from variable floating through five-year fixed terms, comparing market min–max bands and equity-backed special versus standard rate discounts.",
        ],
        [
          "Lender spread rankings in basis points against the market median, min–max range dumbbell plots, stacked rate distribution histograms (Big 5 banks versus challenger lenders), cross-family comparisons, and recent rate-change activity.",
        ],
        [
          "Category-specific deep dives including a Lender × Term mortgage rate matrix heatmap, a credit card annual fee versus purchase rate scatter plot, and secured versus unsecured loan plan comparisons.",
        ],
      ],
    },
    { kind: "heading", text: "Live API endpoints behind every chart" },
    {
      kind: "paragraph",
      content: [
        "Every figure on the analysis dashboard is fetched directly from the public Rates API endpoints without placeholder data. Read the ",
        { text: "API documentation", href: apiLinks.docs },
        ", inspect the ",
        { text: "OpenAPI specification", href: apiLinks.openapiJson },
        ", or learn more on the ",
        { text: "about page", href: "/about" },
        ". Rates are indicative and should be confirmed directly with the lender before making financial decisions.",
      ],
    },
  ],
};
