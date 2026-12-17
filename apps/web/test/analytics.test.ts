import { afterEach, describe, expect, test } from "bun:test";

import { createElement, isValidElement } from "react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MortgageHeatmapCard } from "../src/components/dashboard/context-deep-dive";
import { RecentChangesCard } from "../src/components/dashboard/distribution-and-family-charts";
import { RatesAnalysisDashboard } from "../src/components/dashboard/rates-dashboard";
import { HeroSection } from "../src/components/hero-section";
import { RankingChart } from "../src/components/rate-charts";
import { RatesExplorer } from "../src/components/rates-explorer";
import {
  resetAnalyticsThrottle,
  sanitizeProperties,
  setAnalyticsSink,
  trackDebouncedEvent,
  trackEvent,
  trackThrottledEvent,
} from "../src/lib/analytics";
import type { AnalyticsPrimitive } from "../src/lib/analytics";

interface RecordedEvent {
  name: string;
  properties?: Record<string, AnalyticsPrimitive>;
}

const originalWindow = globalThis.window;

function withMockBrowserWindow(run: () => void) {
  const vaCalls: unknown[][] = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      va: (...args: unknown[]) => {
        vaCalls.push(args);
      },
    },
  });
  try {
    run();
  } finally {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: originalWindow,
      });
    }
  }
  return vaCalls;
}

function collectElements(
  node: ReactNode,
  predicate: (props: Record<string, unknown>, type: unknown) => boolean,
  found: { type: unknown; props: Record<string, unknown> }[] = []
) {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, predicate, found);
    }
    return found;
  }
  if (!isValidElement(node)) {
    return found;
  }
  const props = node.props as Record<string, unknown>;
  if (predicate(props, node.type)) {
    found.push({ type: node.type, props });
  }
  if (props.children !== undefined) {
    collectElements(props.children as ReactNode, predicate, found);
  }
  return found;
}

afterEach(() => {
  setAnalyticsSink(null);
  resetAnalyticsThrottle();
  if (originalWindow === undefined) {
    Reflect.deleteProperty(globalThis, "window");
  } else {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  }
});

describe("analytics helper", () => {
  test("sanitizes properties and caps string lengths at 255 characters", () => {
    const longValue = "a".repeat(300);
    expect(
      sanitizeProperties({
        ok: "value",
        count: 42,
        flag: true,
        empty: null,
        ignored: undefined,
        long: longValue,
      })
    ).toEqual({
      ok: "value",
      count: 42,
      flag: true,
      empty: null,
      long: "a".repeat(255),
    });

    expect(sanitizeProperties({ onlyUndefined: undefined })).toBeUndefined();
    expect(sanitizeProperties()).toBeUndefined();
  });

  test("no-ops safely during SSR when window is undefined", () => {
    const events: RecordedEvent[] = [];
    setAnalyticsSink((name, properties) => {
      events.push({ name, properties });
    });

    trackEvent("hero_cta_click", { cta: "quickstart", href: "#quickstart" });
    expect(events).toEqual([]);
  });

  test("forwards sanitized events to window.va via @vercel/analytics track()", () => {
    const vaCalls = withMockBrowserWindow(() => {
      trackEvent("analysis_theme_toggle", { theme: "dark" });
      trackEvent("explorer_analysis_link_click");
    });

    expect(vaCalls).toEqual([
      [
        "event",
        {
          name: "analysis_theme_toggle",
          data: { theme: "dark" },
          options: undefined,
        },
      ],
      [
        "event",
        {
          name: "explorer_analysis_link_click",
          options: undefined,
        },
      ],
    ]);
  });

  test("never throws even when the underlying analytics sink fails", () => {
    setAnalyticsSink(() => {
      throw new Error("blocked by privacy extension");
    });

    withMockBrowserWindow(() => {
      expect(() =>
        trackEvent("analysis_category_select", {
          category: "mortgage",
          source: "tab",
        })
      ).not.toThrow();
    });
  });

  test("throttles and deduplicates high-frequency chart hover events", () => {
    const events: RecordedEvent[] = [];
    setAnalyticsSink((name, properties) => {
      events.push({ name, properties });
    });

    let now = 1000;
    withMockBrowserWindow(() => {
      // First hover emits immediately.
      expect(
        trackThrottledEvent(
          "analysis-hover:term_curve",
          "market-band:1 year",
          1000,
          "analysis_chart_hover",
          {
            chart: "term_curve",
            category: "mortgage",
            mode: "market-band",
            term: "1 year",
          },
          () => now
        )
      ).toBe(true);

      // Different datum within cooldown is suppressed.
      now = 1400;
      expect(
        trackThrottledEvent(
          "analysis-hover:term_curve",
          "market-band:2 years",
          1000,
          "analysis_chart_hover",
          {
            chart: "term_curve",
            category: "mortgage",
            mode: "market-band",
            term: "2 years",
          },
          () => now
        )
      ).toBe(false);

      // Same datum after cooldown is still deduplicated.
      now = 2500;
      expect(
        trackThrottledEvent(
          "analysis-hover:term_curve",
          "market-band:1 year",
          1000,
          "analysis_chart_hover",
          {
            chart: "term_curve",
            category: "mortgage",
            mode: "market-band",
            term: "1 year",
          },
          () => now
        )
      ).toBe(false);

      // Different datum after cooldown emits.
      now = 2600;
      expect(
        trackThrottledEvent(
          "analysis-hover:term_curve",
          "market-band:2 years",
          1000,
          "analysis_chart_hover",
          {
            chart: "term_curve",
            category: "mortgage",
            mode: "market-band",
            term: "2 years",
          },
          () => now
        )
      ).toBe(true);

      // Separate bucket emits independently.
      expect(
        trackThrottledEvent(
          "analysis-hover:lender_comparison",
          "spread:institution:anz",
          1000,
          "analysis_chart_hover",
          {
            chart: "lender_comparison",
            category: "mortgage",
            mode: "spread",
            provider_id: "institution:anz",
            provider: "ANZ",
          },
          () => now
        )
      ).toBe(true);
    });

    expect(events).toEqual([
      {
        name: "analysis_chart_hover",
        properties: {
          chart: "term_curve",
          category: "mortgage",
          mode: "market-band",
          term: "1 year",
        },
      },
      {
        name: "analysis_chart_hover",
        properties: {
          chart: "term_curve",
          category: "mortgage",
          mode: "market-band",
          term: "2 years",
        },
      },
      {
        name: "analysis_chart_hover",
        properties: {
          chart: "lender_comparison",
          category: "mortgage",
          mode: "spread",
          provider_id: "institution:anz",
          provider: "ANZ",
        },
      },
    ]);
  });

  test("debounces search input bursts and emits only the final settled query", async () => {
    const events: RecordedEvent[] = [];
    setAnalyticsSink((name, properties) => {
      events.push({ name, properties });
    });

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {},
    });

    trackDebouncedEvent(
      "explorer-search:mortgage",
      "a",
      20,
      "explorer_filter_change",
      { category: "mortgage", filter: "search", value: "a" }
    );
    trackDebouncedEvent(
      "explorer-search:mortgage",
      "an",
      20,
      "explorer_filter_change",
      { category: "mortgage", filter: "search", value: "an" }
    );
    trackDebouncedEvent(
      "explorer-search:mortgage",
      "anz",
      20,
      "explorer_filter_change",
      { category: "mortgage", filter: "search", value: "anz" }
    );

    expect(events).toEqual([]);
    await Bun.sleep(40);

    expect(events).toEqual([
      {
        name: "explorer_filter_change",
        properties: { category: "mortgage", filter: "search", value: "anz" },
      },
    ]);

    trackDebouncedEvent(
      "explorer-search:mortgage",
      "anz",
      20,
      "explorer_filter_change",
      { category: "mortgage", filter: "search", value: "anz" }
    );
    await Bun.sleep(40);
    expect(events).toHaveLength(1);
  });
});

describe("component analytics instrumentation", () => {
  test("SSR renders HeroSection, RatesExplorer, and RatesAnalysisDashboard cleanly", () => {
    expect(renderToStaticMarkup(createElement(HeroSection))).toContain(
      "Open analysis dashboard"
    );
    expect(renderToStaticMarkup(createElement(RatesExplorer))).toContain(
      "Open the full analysis dashboard"
    );
    expect(
      renderToStaticMarkup(createElement(RatesAnalysisDashboard))
    ).toContain("New Zealand interest rates analysis");
  });

  test("HeroSection CTA clicks emit hero_cta_click events", () => {
    const events: RecordedEvent[] = [];
    setAnalyticsSink((name, properties) => {
      events.push({ name, properties });
    });

    const tree = HeroSection();
    const links = collectElements(
      tree,
      (props, type) => type === "a" && typeof props.onClick === "function"
    );
    expect(links).toHaveLength(3);

    withMockBrowserWindow(() => {
      for (const link of links) {
        (link.props.onClick as () => void)();
      }
    });

    expect(events.map((event) => event.name)).toEqual([
      "hero_cta_click",
      "hero_cta_click",
      "hero_cta_click",
    ]);
    expect(events.map((event) => event.properties?.cta)).toEqual([
      "quickstart",
      "analysis_dashboard",
      "api_docs",
    ]);
  });

  test("RecentChangesCard row click emits analysis_recent_change_click", () => {
    const events: RecordedEvent[] = [];
    setAnalyticsSink((name, properties) => {
      events.push({ name, properties });
    });

    let selectedProvider = "";
    const tree = RecentChangesCard({
      category: "mortgage",
      cuts: 1,
      hikes: 0,
      events: [
        {
          id: "change-1",
          date: "2026-12-15",
          providerId: "institution:anz",
          provider: "ANZ",
          product: "Special",
          termOrPlan: "1 year",
          previousRate: 4.99,
          currentRate: 4.79,
          deltaBps: -20,
        },
      ],
      onSelectProvider: (providerId) => {
        selectedProvider = providerId;
      },
    });

    const buttons = collectElements(
      tree,
      (props, type) => type === "button" && typeof props.onClick === "function"
    );
    expect(buttons).toHaveLength(1);

    const [firstButton] = buttons;
    expect(firstButton).toBeDefined();

    withMockBrowserWindow(() => {
      if (firstButton) {
        (firstButton.props.onClick as () => void)();
      }
    });

    expect(selectedProvider).toBe("institution:anz");
    expect(events).toEqual([
      {
        name: "analysis_recent_change_click",
        properties: {
          category: "mortgage",
          provider_id: "institution:anz",
          provider: "ANZ",
          delta_bps: -20,
          direction: "cut",
        },
      },
    ]);
  });

  test("RankingChart pointer enter invokes onItemHover callback", () => {
    const hovered: string[] = [];
    const tree = RankingChart({
      title: "Lowest rate by provider",
      items: [
        {
          key: "anz-1",
          label: "ANZ",
          detail: "Special",
          value: 4.69,
        },
      ],
      onItemHover: (item) => {
        hovered.push(item.label);
      },
    });

    const items = collectElements(
      tree,
      (props, type) =>
        type === "li" && typeof props.onPointerEnter === "function"
    );
    expect(items).toHaveLength(1);
    const [firstItem] = items;
    expect(firstItem).toBeDefined();
    if (firstItem) {
      (firstItem.props.onPointerEnter as () => void)();
    }
    expect(hovered).toEqual(["ANZ"]);
  });

  test("MortgageHeatmapCard renders cleanly with matrix cell tracking wired", () => {
    const html = renderToStaticMarkup(
      createElement(MortgageHeatmapCard, {
        activeTerm: "1 year",
        selectedProviderId: null,
        onSelectCell: () => {
          // no-op
        },
        rows: [
          {
            key: "anz-1y",
            providerId: "institution:anz",
            provider: "ANZ",
            product: "Special",
            rate: 4.79,
            group: "1 year",
            term: "1 year",
            termInMonths: 12,
          },
          {
            key: "anz-2y",
            providerId: "institution:anz",
            provider: "ANZ",
            product: "Special",
            rate: 4.99,
            group: "2 years",
            term: "2 years",
            termInMonths: 24,
          },
        ],
      })
    );
    expect(html).toContain("dash-matrix-wrap");
    expect(html).toContain("ANZ 1 year: 4.79%");
  });
});
