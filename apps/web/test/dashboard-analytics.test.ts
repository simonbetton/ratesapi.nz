import { describe, expect, test } from "bun:test";

import {
  buildCrossFamilySummary,
  buildHistoryBandSeries,
  buildLenderComparison,
  buildLenderHistorySeries,
  buildMortgageMatrix,
  buildMultiTermHistory,
  buildPlanBreakdown,
  buildRateDistribution,
  buildTermCurveBands,
  computeMarketKpis,
  defaultDashboardFilters,
  detectRecentRateChanges,
  filterDashboardRows,
  formatBps,
  formatDeltaPercent,
  isEquityBackedSpecial,
  isPromotionalOrClosedMortgage,
  percentile,
  sliceSnapshotsByWindow,
} from "../src/lib/dashboard-analytics";
import type {
  HistorySnapshot,
  RateRow,
  RatesSnapshot,
} from "../src/lib/rates-data";

const mortgageRows: RateRow[] = [
  {
    key: "anz-1y-spec",
    providerId: "institution:anz",
    provider: "ANZ",
    product: "Special",
    rate: 4.99,
    group: "1 year",
    term: "1 year",
    termInMonths: 12,
  },
  {
    key: "anz-1y-std",
    providerId: "institution:anz",
    provider: "ANZ",
    product: "Standard",
    rate: 5.59,
    group: "1 year",
    term: "1 year",
    termInMonths: 12,
  },
  {
    key: "anz-2y-spec",
    providerId: "institution:anz",
    provider: "ANZ",
    product: "Special",
    rate: 5.19,
    group: "2 years",
    term: "2 years",
    termInMonths: 24,
  },
  {
    key: "asb-1y-spec",
    providerId: "institution:asb",
    provider: "ASB",
    product: "Special",
    rate: 5.09,
    group: "1 year",
    term: "1 year",
    termInMonths: 12,
  },
  {
    key: "asb-2y-spec",
    providerId: "institution:asb",
    provider: "ASB",
    product: "Special",
    rate: 5.29,
    group: "2 years",
    term: "2 years",
    termInMonths: 24,
  },
  {
    key: "sbs-1y-spec",
    providerId: "institution:sbs-bank",
    provider: "SBS Bank",
    product: "First Home Special",
    rate: 4.79,
    group: "1 year",
    term: "1 year",
    termInMonths: 12,
  },
  {
    key: "sbs-2y-std",
    providerId: "institution:sbs-bank",
    provider: "SBS Bank",
    product: "Standard",
    rate: 5.39,
    group: "2 years",
    term: "2 years",
    termInMonths: 24,
  },
  {
    key: "avanti-1y-std",
    providerId: "institution:avanti",
    provider: "Avanti Finance",
    product: "Standard",
    rate: 6.49,
    group: "1 year",
    term: "1 year",
    termInMonths: 12,
  },
];

const snapshots: HistorySnapshot[] = [
  {
    date: "2026-06-15",
    snapshotDate: "2026-06-14",
    rows: mortgageRows.map((row) => ({
      ...row,
      rate: row.rate === null ? null : Number((row.rate + 0.6).toFixed(2)),
    })),
  },
  {
    date: "2026-09-15",
    snapshotDate: "2026-09-15",
    rows: mortgageRows.map((row) => ({
      ...row,
      rate: row.rate === null ? null : Number((row.rate + 0.25).toFixed(2)),
    })),
  },
  {
    date: "2026-12-15",
    snapshotDate: "2026-12-15",
    rows: mortgageRows,
  },
];

describe("dashboard analytics", () => {
  test("computes exact percentiles and basis-point formatting", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([4, 5, 6, 7, 8], 0.25)).toBe(5);
    expect(percentile([4, 5, 6, 7, 8], 0.5)).toBe(6);
    expect(percentile([4, 5, 6, 7, 8], 0.75)).toBe(7);
    expect(formatBps(-45)).toBe("−45 bps");
    expect(formatBps(25)).toBe("+25 bps");
    expect(formatBps(0)).toBe("0 bps");
    expect(formatBps(null)).toBe("—");
    expect(formatDeltaPercent(-0.6)).toBe("−0.60%");
    expect(formatDeltaPercent(0.25)).toBe("+0.25%");
    expect(formatDeltaPercent(0.001)).toBe("0.00%");
  });

  test("filters by lender presets (all, big-five, challengers) and selected provider", () => {
    const base = defaultDashboardFilters("mortgage");
    expect(filterDashboardRows(mortgageRows, base)).toHaveLength(5);

    const bigFive = filterDashboardRows(mortgageRows, {
      ...base,
      preset: "big-five",
    });
    expect(bigFive.map((row) => row.provider)).toEqual(["ANZ", "ANZ", "ASB"]);

    const challengers = filterDashboardRows(mortgageRows, {
      ...base,
      preset: "challengers",
    });
    expect(challengers.map((row) => row.provider)).toEqual([
      "SBS Bank",
      "Avanti Finance",
    ]);

    const single = filterDashboardRows(mortgageRows, {
      ...base,
      selectedProviderId: "institution:asb",
    });
    expect(single.map((row) => row.key)).toEqual(["asb-1y-spec"]);
  });

  test("computes market KPIs, spread, and window movement deltas", () => {
    const filters = defaultDashboardFilters("mortgage");
    const oneYear = filterDashboardRows(mortgageRows, filters);
    const history = buildHistoryBandSeries(snapshots, filters);
    const kpis = computeMarketKpis(oneYear, history);

    expect(kpis.lowest?.provider).toBe("SBS Bank");
    expect(kpis.lowest?.rate).toBe(4.79);
    expect(kpis.highest?.provider).toBe("Avanti Finance");
    expect(kpis.highest?.rate).toBe(6.49);
    expect(kpis.median).toBeCloseTo(5.09);
    expect(kpis.spreadBps).toBe(170);
    expect(kpis.windowMedianDeltaBps).toBe(-60);
    expect(kpis.windowLowestDeltaBps).toBe(-60);
    expect(kpis.activeLenders).toBe(4);
    expect(kpis.activeProducts).toBe(5);
    expect(kpis.medianSparkline).toHaveLength(3);
  });

  test("with no term selected, history covers the same all-term offers as the current KPIs", () => {
    const filters = { ...defaultDashboardFilters("mortgage"), term: "" };
    const current = filterDashboardRows(mortgageRows, filters);
    const history = buildHistoryBandSeries(snapshots, filters);
    const latest = history.at(-1);

    expect(current).toHaveLength(8);
    expect(latest?.count).toBe(8);
    expect(latest?.median).toBeCloseTo(5.24);
    expect(computeMarketKpis(current, history).median).toBeCloseTo(5.24);
  });

  test("slices history by time window", () => {
    const many: HistorySnapshot[] = Array.from({ length: 30 }, (_, index) => ({
      date: `2025-${String((index % 12) + 1).padStart(2, "0")}-01`,
      snapshotDate: `2025-${String((index % 12) + 1).padStart(2, "0")}-01`,
      rows: [],
    }));
    expect(sliceSnapshotsByWindow(many, "3m")).toHaveLength(4);
    expect(sliceSnapshotsByWindow(many, "6m")).toHaveLength(7);
    expect(sliceSnapshotsByWindow(many, "12m")).toHaveLength(13);
    expect(sliceSnapshotsByWindow(many, "24m")).toHaveLength(25);
  });

  test("builds multi-term and per-lender historical series", () => {
    const filters = defaultDashboardFilters("mortgage");
    const multiTerm = buildMultiTermHistory(snapshots, filters, [
      "1 year",
      "2 years",
    ]);
    expect(multiTerm).toHaveLength(6);
    expect(
      multiTerm.find(
        (point) => point.isoDate === "2026-12-15" && point.series === "1 year"
      )?.rate
    ).toBe(5.09);

    const lenderSeries = buildLenderHistorySeries(snapshots, filters, [
      "institution:anz",
      "institution:asb",
    ]);
    expect(lenderSeries.providers.map((item) => item.name)).toEqual([
      "ANZ",
      "ASB",
    ]);
    expect(lenderSeries.points).toHaveLength(6);
  });

  test("builds term curve bands including special vs standard discount", () => {
    const curve = buildTermCurveBands(mortgageRows);
    const oneYear = curve.find((point) => point.term === "1 year");
    expect(oneYear).toBeDefined();
    expect(oneYear?.lowest).toBe(4.79);
    expect(oneYear?.highest).toBe(6.49);
    expect(oneYear?.specialMedian).toBeCloseTo(4.99);
    expect(oneYear?.standardMedian).toBeCloseTo(6.04);
    expect(oneYear?.specialDiscountBps).toBe(105);
  });

  test("builds lender comparison spreads vs market median and special gaps", () => {
    const oneYear = filterDashboardRows(
      mortgageRows,
      defaultDashboardFilters("mortgage")
    );
    const { items, marketMedian } = buildLenderComparison(oneYear);
    expect(marketMedian).toBeCloseTo(5.09);
    expect(items.map((item) => item.provider)).toEqual([
      "SBS Bank",
      "ANZ",
      "ASB",
      "Avanti Finance",
    ]);
    expect(items[0]?.spreadVsMedianBps).toBe(-30);
    expect(items[1]?.specialGapBps).toBe(60);
    expect(items[3]?.spreadVsMedianBps).toBe(140);
  });

  test("ranks every lender, including a large group tied on the same rate", () => {
    const manyRows: RateRow[] = Array.from({ length: 16 }, (_, index) => ({
      key: `r-${index}`,
      providerId: `institution:bank-${index}`,
      provider: `Bank ${index}`,
      product: "Standard",
      rate: index < 10 ? 4.99 : 5 + index * 0.1,
      group: "1 year",
      term: "1 year",
      termInMonths: 12,
    }));
    const { items } = buildLenderComparison(manyRows);
    expect(items.map((item) => item.providerId).toSorted()).toEqual(
      manyRows.map((row) => row.providerId).toSorted()
    );
  });

  test("builds stacked rate distribution histogram bins", () => {
    const oneYear = filterDashboardRows(
      mortgageRows,
      defaultDashboardFilters("mortgage")
    );
    const bins = buildRateDistribution(oneYear);
    const totalCount = bins.reduce((sum, bin) => sum + bin.total, 0);
    const bigFiveCount = bins.reduce((sum, bin) => sum + bin.bigFive, 0);
    const challengerCount = bins.reduce((sum, bin) => sum + bin.challengers, 0);
    expect(totalCount).toBe(5);
    expect(bigFiveCount).toBe(3);
    expect(challengerCount).toBe(2);
  });

  test("labels every histogram bin with its own bounds when rates span more than 20 points", () => {
    const cards: RateRow[] = [9.9, 20.95, 29.95].map((rate) => ({
      key: `card-${rate}`,
      providerId: `issuer:card-${rate}`,
      provider: `Issuer ${rate}`,
      product: "Card",
      rate,
      group: "Purchase rate",
    }));
    const bins = buildRateDistribution(cards);
    expect(bins.reduce((sum, bin) => sum + bin.total, 0)).toBe(3);
    for (const bin of bins) {
      expect(bin.label).toBe(`${bin.min}–${bin.max}%`);
    }
  });

  test("summarises all lending families side-by-side", () => {
    const loanRow: RateRow = {
      key: "aa-loan",
      providerId: "institution:aa",
      provider: "AA Money",
      product: "Personal Loan",
      rate: 9.95,
      group: "Unsecured",
      plan: "Unsecured",
    };
    const allSnapshots: Partial<
      Record<"mortgage" | "personal-loan", RatesSnapshot>
    > = {
      mortgage: { rows: mortgageRows, lastUpdated: "2026-12-15T00:00:00Z" },
      "personal-loan": { rows: [loanRow], lastUpdated: "2026-12-14T00:00:00Z" },
    };
    const summary = buildCrossFamilySummary(allSnapshots, "all");
    expect(summary.map((item) => item.category)).toEqual([
      "mortgage",
      "personal-loan",
    ]);
    expect(summary[0]?.lowest).toBe(4.79);
    expect(summary[1]?.median).toBe(9.95);
  });

  test("detects real rate cuts and hikes across consecutive snapshots", () => {
    const filters = defaultDashboardFilters("mortgage");
    const earlier: HistorySnapshot = {
      date: "2026-12-10",
      snapshotDate: "2026-12-10",
      rows: mortgageRows,
    };
    const later: HistorySnapshot = {
      date: "2026-12-15",
      snapshotDate: "2026-12-15",
      rows: mortgageRows.map((row) => {
        if (row.key === "anz-1y-spec") {
          return { ...row, rate: 4.79 };
        }
        if (row.key === "avanti-1y-std") {
          return { ...row, rate: 6.74 };
        }
        return row;
      }),
    };
    const changes = detectRecentRateChanges([earlier, later], filters);
    expect(changes.cuts).toBe(1);
    expect(changes.hikes).toBe(1);
    expect(changes.events[0]).toMatchObject({
      provider: "Avanti Finance",
      deltaBps: 25,
    });
    expect(changes.events[1]).toMatchObject({
      provider: "ANZ",
      deltaBps: -20,
    });
  });

  test("builds mortgage lender-by-term matrix and loan plan breakdown", () => {
    const matrix = buildMortgageMatrix(mortgageRows);
    expect(matrix.rows.map((row) => row.provider)).toEqual([
      "ANZ",
      "ASB",
      "SBS Bank",
    ]);
    expect(matrix.rows[0]?.cells["1 year"]?.rate).toBe(4.99);
    expect(matrix.rows[2]?.cells["1 year"]?.heat).toBe(0);
    expect(matrix.rows[1]?.cells["1 year"]?.heat).toBe(1);

    const loanRows: RateRow[] = [
      {
        key: "p1",
        providerId: "institution:anz",
        provider: "ANZ",
        product: "Car",
        rate: 8.95,
        group: "Secured",
        plan: "Secured",
      },
      {
        key: "p2",
        providerId: "institution:asb",
        provider: "ASB",
        product: "Personal",
        rate: 12.95,
        group: "Unsecured",
        plan: "Unsecured",
      },
    ];
    const plans = buildPlanBreakdown(loanRows);
    expect(plans.map((item) => item.plan)).toEqual(["Secured", "Unsecured"]);

    const securedOnly = {
      ...defaultDashboardFilters("car-loan"),
      plan: "Secured",
    };
    expect(
      filterDashboardRows(loanRows, securedOnly).map((row) => row.plan)
    ).toEqual(["Secured"]);
    expect(
      buildPlanBreakdown(
        filterDashboardRows(loanRows, securedOnly, { ignorePlan: true })
      ).map((item) => item.plan)
    ).toEqual(["Secured", "Unsecured"]);
  });

  test("excludes eco top-up and closed mortgage offers by default, and classifies >=20% equity tiers across all Big 5 banks", () => {
    const extended: RateRow[] = [
      ...mortgageRows,
      {
        key: "anz-good-energy",
        providerId: "institution:anz",
        provider: "ANZ",
        product: "Good Energy - Up to $80K",
        rate: 1,
        group: "3 years",
        term: "3 years",
        termInMonths: 36,
        condition: "Eligible Good Energy home loan top-ups only.",
      },
      {
        key: "westpac-greater-choices",
        providerId: "institution:westpac",
        provider: "Westpac",
        product: "Greater Choices",
        rate: 0,
        group: "5 years",
        term: "5 years",
        termInMonths: 60,
      },
      {
        key: "asb-back-my-build",
        providerId: "institution:asb",
        provider: "ASB",
        product: "Back My Build",
        rate: 3.34,
        group: "Variable floating",
        term: "Variable floating",
        termInMonths: null,
        condition: "Closed to new applications.",
      },
      {
        key: "asb-standard-20",
        providerId: "institution:asb",
        provider: "ASB",
        product: "Standard",
        rate: 4.99,
        group: "1 year",
        term: "1 year",
        termInMonths: 12,
        condition:
          "Minimum 20% equity; a low equity margin may apply below 20%.",
      },
      {
        key: "kiwibank-low-equity",
        providerId: "institution:kiwibank",
        provider: "Kiwibank",
        product: "Standard",
        rate: 5.89,
        group: "1 year",
        term: "1 year",
        termInMonths: 12,
        condition: "Less than 20% equity.",
      },
    ];

    const ecoRow = extended.find((r) => r.key === "anz-good-energy");
    const closedRow = extended.find((r) => r.key === "asb-back-my-build");
    const asbEquity = extended.find((r) => r.key === "asb-standard-20");
    const kiwiLowEquity = extended.find((r) => r.key === "kiwibank-low-equity");
    if (!ecoRow || !closedRow || !asbEquity || !kiwiLowEquity) {
      throw new Error("Missing test rows");
    }

    expect(isPromotionalOrClosedMortgage(ecoRow)).toBe(true);
    expect(isPromotionalOrClosedMortgage(closedRow)).toBe(true);
    expect(isPromotionalOrClosedMortgage(asbEquity)).toBe(false);

    expect(isEquityBackedSpecial(asbEquity)).toBe(true);
    expect(isEquityBackedSpecial(kiwiLowEquity)).toBe(false);

    // Condition wordings published by the Bank of India, CFML and NBS collectors.
    const lvrCapped = [
      "LVR up to 80%; lending criteria and low-equity adjustments apply.",
      "Floating rate. LVR limit 80%; credit score above 700; fees and lending criteria apply.",
    ];
    for (const condition of lvrCapped) {
      expect(isEquityBackedSpecial({ ...kiwiLowEquity, condition })).toBe(true);
    }
    expect(
      isEquityBackedSpecial({
        ...kiwiLowEquity,
        condition:
          "LVR greater than 80% and less than 85%; residential term or redraw loans only.",
      })
    ).toBe(false);

    const allTermsDefault = filterDashboardRows(
      extended,
      { ...defaultDashboardFilters("mortgage"), term: "" },
      { ignoreTerm: true }
    );
    expect(allTermsDefault.some((r) => r.key === "anz-good-energy")).toBe(
      false
    );
    expect(
      allTermsDefault.some((r) => r.key === "westpac-greater-choices")
    ).toBe(false);
    expect(allTermsDefault.some((r) => r.key === "asb-back-my-build")).toBe(
      false
    );

    const allTermsWithPromo = filterDashboardRows(
      extended,
      {
        ...defaultDashboardFilters("mortgage"),
        term: "",
        includePromoAndClosed: true,
      },
      { ignoreTerm: true }
    );
    expect(allTermsWithPromo.some((r) => r.key === "anz-good-energy")).toBe(
      true
    );
    expect(
      allTermsWithPromo.some((r) => r.key === "westpac-greater-choices")
    ).toBe(true);
    expect(allTermsWithPromo.some((r) => r.key === "asb-back-my-build")).toBe(
      true
    );
  });
});
