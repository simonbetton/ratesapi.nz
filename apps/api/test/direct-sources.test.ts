import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

import { load } from "cheerio";

import {
  collectDirectDataset,
  createSourceFetcher,
} from "../bin/direct/collect";
import {
  advertisedRate,
  percentage,
  requiredMatch,
} from "../bin/direct/parsing";
import { publishDirectBatch, publishDirectDataset } from "../bin/direct/run";
import { directSources, institutions } from "../bin/direct/sources";
import type {
  BrowserReadiness,
  DirectSource,
  Institution,
} from "../bin/direct/types";
import { loadFromD1 } from "../bin/utils";
import { MortgageRates } from "../src/models/mortgage-rates";
import responses from "./fixtures/direct/responses.json";

const pages = new Map(Object.entries(responses));

for (const [url, file] of [
  [
    "https://www.bnz.co.nz/personal-banking/home-loans/compare-bnz-home-loan-rates",
    "bnz-mortgages.html",
  ],
  [
    "https://www.westpac.co.nz/home-loans-mortgages/interest-rates/",
    "westpac-mortgages.html",
  ],
  ["https://www.nbs.co.nz/interest-rates-and-fees", "nbs-mortgages.html"],
] as const) {
  const fixture = readFileSync(
    new URL(`fixtures/direct/${file}`, import.meta.url),
    "utf-8"
  );
  // The NBS page also supplies the personal-loan fixture, whose table is unchanged.
  const existing =
    file === "nbs-mortgages.html"
      ? (pages.get(url) ?? "").replaceAll(
          /<table\b[^>]*>(?:(?!<\/table>)[\s\S])*?<\/table>/gu,
          (table) => (table.includes("NBS Home Loan rates") ? "" : table)
        )
      : "";
  pages.set(url, existing + fixture);
}
const captureDate = new Date("2026-10-05T00:00:00Z");

function source(id: string): DirectSource {
  const found = directSources.find((item) => item.id === id);
  if (!found) {
    throw new Error(`Missing source ${id}`);
  }
  return found;
}

function cardFee(
  rates: { product: string; primaryFeeNZD?: number | null }[],
  product: string
): number | null | undefined {
  return rates.find((rate) => rate.product === product)?.primaryFeeNZD;
}

const registry: Institution[] = [
  {
    id: "anz",
    name: "ANZ",
    datasets: {
      "mortgage-rates": {
        status: "active",
        reason: "Test",
        legacyProducts: [],
      },
    },
  },
];

async function fixtureFetch(url: string): Promise<string> {
  const response = pages.get(url);
  if (!response) {
    throw new Error(`Missing fixture ${url}`);
  }
  return response;
}

describe("direct source parsers", () => {
  test.each([
    ["mortgage-rates", "Home loans", 4, 8],
    ["personal-loan-rates", "Unsecured loans", 10, undefined],
    ["car-loan-rates", "Car loans", 8, 10],
  ] as const)(
    "Paraloan reads only the %s disclosure",
    (dataset, label, rate, maximum) => {
      const url = "https://www.paraloan.org.nz/costs-of-borrowing.htm";
      const adapter = source(`paraloan-${dataset}`);
      expect(adapter.urls).toEqual([url]);
      const [observation] = adapter.parse(pages);
      expect(observation).toMatchObject({ rate, sourceUrl: url });
      expect(observation?.rateMaximum).toBe(maximum);
      const missing = (pages.get(url) ?? "").replace(label, "Other loans");
      expect(() => adapter.parse(new Map([[url, missing]]))).toThrow("found 0");
    }
  );

  test("product labels are literal and require exactly one rate", () => {
    const rate = / (?<value>[\d.]+)%/gu;
    const text = "A+ 5% AA 6%";
    expect(requiredMatch(text, rate, "A+")[1]).toBe("5");
    expect(() => requiredMatch(text, rate, "A.")).toThrow("found 0");
    expect(() => requiredMatch("A+ 5% A+ 7%", rate, "A+")).toThrow("found 2");
  });

  test("Heartland collects both Tesla repayment plans without using default interest", async () => {
    const adapter = source("heartland-car");
    expect(adapter.parse(pages)).toMatchObject([
      {
        product: "Car Loan",
        rate: 8.95,
        rateMaximum: 13.95,
        rateType: "range",
      },
      {
        product: "Tesla Loan",
        plan: "Secured - Principal and interest (P&I)",
        rate: 7.2,
      },
      {
        product: "Tesla Loan",
        plan: "Secured - Guaranteed Future Value (GFV)",
        rate: 9.2,
      },
    ]);
    const collection = await collectDirectDataset(
      "car-loan-rates",
      institutions.filter((institution) => institution.id === "heartland-bank"),
      [adapter],
      fixtureFetch
    );
    expect(collection.blockers).toEqual([]);
    expect(collection.model).not.toBeNull();
  });

  test.each(["7.20", "9.20"])(
    "Heartland rejects missing, invalid, duplicate or misplaced Tesla rate %s",
    (value) => {
      const adapter = source("heartland-car");
      const url = adapter.urls[0] ?? "";
      const html = pages.get(url) ?? "";
      const sentence = html.match(
        new RegExp(
          `(?:Principal|Guranteed)[^\\n]+${value.replace(".", "\\.")}[^\\n]+`,
          "u"
        )
      )?.[0];
      if (!sentence) {
        throw new Error("Missing Tesla fixture sentence");
      }
      for (const input of [
        html.replace(sentence, "Rate available on request"),
        html.replace(`${value}%`, "900%"),
        html.replace(sentence, `${sentence} ${sentence}`),
        html.replace(
          sentence,
          sentence.replace("interest rate", "default interest rate")
        ),
        html.replace(sentence, "").replace("</body>", `${sentence}</body>`),
        `${html} ${html}`,
      ]) {
        expect(() => adapter.parse(new Map([[url, input]]))).toThrow();
      }
    }
  );

  test("Avanti reads the current contract-specific base rates, excluding fixed ranges and default interest", () => {
    expect(source("avanti-mortgage").parse(pages)).toMatchObject([
      { product: "Near Prime", rate: 6.85, termInMonths: null },
      { product: "First Mortgage Property Loan", rate: 8, termInMonths: null },
    ]);
  });

  test.each(["missing", "duplicate", "invalid"])(
    "Avanti rejects a %s contract-specific base rate",
    (failure) => {
      const url = "https://www.avantifinance.co.nz/rates-fees/";
      const html = pages.get(url) ?? "";
      const input =
        failure === "duplicate"
          ? `${html} ${html}`
          : html.replace(
              "your variable base rate is 8%",
              failure === "missing"
                ? "your rate is available on request"
                : "your variable base rate is 800%"
            );
      expect(() =>
        source("avanti-mortgage").parse(new Map([[url, input]]))
      ).toThrow();
    }
  );

  test("Welcome reads residential rates without requiring commercial products", () => {
    const rates = source("welcome-mortgage").parse(pages);
    expect(rates.map(({ termInMonths, rate }) => [termInMonths, rate])).toEqual(
      [
        [6, 6.85],
        [12, 6.95],
        [18, 6.95],
        [24, 7.25],
        [null, 6.75],
      ]
    );
    expect(rates.every(({ rateType }) => rateType === "from")).toBe(true);

    const url = "https://www.welcome.co.nz/borrow/";
    const updatedHtml = (pages.get(url) ?? "")
      .replace("18 months - from 6.95%", "3 years - from 7.45%")
      .replace("2 years - from 7.25%", "2 years - from 7.45%");
    expect(
      source("welcome-mortgage")
        .parse(new Map([[url, updatedHtml]]))
        .map(({ termInMonths, rate }) => [termInMonths, rate])
    ).toEqual([
      [6, 6.85],
      [12, 6.95],
      [36, 7.45],
      [24, 7.45],
      [null, 6.75],
    ]);
  });

  test("First Mortgage Trust parses Standard and Development rates across lending cap changes", () => {
    const url = "https://fmt.co.nz/lending-criteria-and-rates/";
    const adapter = source("fmt-mortgage");
    expect(adapter.parse(pages)).toEqual([
      {
        product: "Standard - from",
        rate: 6.95,
        rateType: "from",
        termInMonths: null,
        term: "By agreement",
        condition:
          "Loans up to $5 million; actual rate depends on credit assessment and security. Larger loans are priced individually.",
        sourceUrl: url,
      },
      {
        product: "Development - from",
        rate: 7.35,
        rateType: "from",
        termInMonths: null,
        term: "By agreement",
        condition:
          "Loans up to $5 million; actual rate depends on credit assessment and security. Larger loans are priced individually.",
        sourceUrl: url,
      },
    ]);

    const updatedHtml = (pages.get(url) ?? "")
      .replace(
        "from 6.95% on lending up to $5m",
        "from 7.30% on lending up to $3m"
      )
      .replace(
        "from 7.35% on lending up to $5m",
        "from 7.90% on lending up to $3m"
      );
    expect(adapter.parse(new Map([[url, updatedHtml]]))).toEqual([
      {
        product: "Standard - from",
        rate: 7.3,
        rateType: "from",
        termInMonths: null,
        term: "By agreement",
        condition:
          "Loans up to $3 million; actual rate depends on credit assessment and security. Larger loans are priced individually.",
        sourceUrl: url,
      },
      {
        product: "Development - from",
        rate: 7.9,
        rateType: "from",
        termInMonths: null,
        term: "By agreement",
        condition:
          "Loans up to $3 million; actual rate depends on credit assessment and security. Larger loans are priced individually.",
        sourceUrl: url,
      },
    ]);

    const missingDevelopment = updatedHtml.replace(
      "Development Loans",
      "Commercial Loans"
    );
    expect(() => adapter.parse(new Map([[url, missingDevelopment]]))).toThrow(
      "found 0"
    );
  });

  test("Welcome ignores commercial cards and rejects missing or duplicate residential rows", () => {
    const url = "https://www.welcome.co.nz/borrow/";
    const html = pages.get(url) ?? "";
    const $ = load(html);
    const residential = $("h3")
      .filter((_, heading) => $(heading).text() === "Residential Fixed Rates.")
      .closest(".rate-overview__card_content");
    const commercial = residential.clone();
    commercial.find("h3").text("Commercial Fixed Rates.");
    commercial.find("li").text("6 months - from 99%");
    residential.after(commercial);
    expect(
      source("welcome-mortgage").parse(new Map([[url, $.html()]]))
    ).toEqual(source("welcome-mortgage").parse(pages));
    residential.find("li").first().remove();
    expect(() =>
      source("welcome-mortgage").parse(new Map([[url, $.html()]]))
    ).toThrow();
    residential
      .find("li")
      .first()
      .after(residential.find("li").first().clone());
    expect(() =>
      source("welcome-mortgage").parse(new Map([[url, $.html()]]))
    ).toThrow();
  });

  for (const dataset of ["personal-loan-rates", "car-loan-rates"] as const) {
    test.each([
      ["14 January 2027", "2027-01-14T10:59:59.999Z", "ok"],
      ["14 JANUARY 2027", "2027-01-14T10:59:59.999Z", "ok"],
      ["14 January 2027", "2027-01-14T11:00:00Z", "failed"],
      ["14 July 2027", "2027-07-14T11:59:59.999Z", "ok"],
      ["14 July 2027", "2027-07-14T12:00:00Z", "failed"],
      ["31 February 2027", "2027-01-01T00:00:00Z", "failed"],
      ["14 Smarch 2027", "2027-01-01T00:00:00Z", "failed"],
    ] as const)(
      `Finance Now ${dataset} expiry %s at %s gives %s`,
      async (expiry, observedAt, status) => {
        const adapter = source(`finance-now-${dataset}`);
        const result = await collectDirectDataset(
          dataset,
          institutions.filter((item) => item.id === "finance-now"),
          [adapter],
          async (url) => {
            const html = await fixtureFetch(url);
            return html.replace("until 14 January 2027", `until ${expiry}`);
          },
          captureDate,
          { observationClock: () => new Date(observedAt) }
        );
        expect(result.sources[0]?.status).toBe(status);
        expect(result.publishable !== null).toBe(status === "ok");
      }
    );
  }

  test("Finance Now rechecks the current Auckland day when parsing after midnight", async () => {
    const started = new Date("2027-01-14T10:59:59.999Z");
    let observed = started;
    const result = await collectDirectDataset(
      "car-loan-rates",
      institutions.filter((item) => item.id === "finance-now"),
      [source("finance-now-car-loan-rates")],
      (url) => {
        observed = new Date("2027-01-14T11:00:00Z");
        return fixtureFetch(url);
      },
      started,
      { observationClock: () => observed }
    );
    expect(result.checkedAt).toBe(started.toISOString());
    expect(result.sources[0]?.error).toContain("promotion has expired");
    expect(result.publishable).toBeNull();
  });

  test.each(directSources)(
    "$id reads captured first-party content and rejects an empty page",
    (adapter) => {
      const rates = adapter.parse(pages, captureDate);
      expect(rates.length).toBeGreaterThan(0);
      expect(
        rates.every(
          (rate) =>
            Number.isFinite(rate.rate) &&
            [...adapter.urls, ...(adapter.discover?.(pages) ?? [])].includes(
              rate.sourceUrl
            )
        )
      ).toBe(true);
      expect(() =>
        adapter.parse(
          new Map(
            adapter.urls.map((url) => [
              url,
              "<html>Temporarily unavailable</html>",
            ])
          ),
          captureDate
        )
      ).toThrow();
    }
  );

  test("WBS collects newly published mortgage terms without assuming a fixed row count", async () => {
    const html = await readFile(
      new URL("fixtures/direct/wbs-home-loans.html", import.meta.url),
      "utf-8"
    );
    const adapter = source("wbs-mortgage");
    const [url] = adapter.urls;
    if (!url) {
      throw new Error("Missing WBS URL");
    }
    const rates = adapter.parse(new Map([[url, html]]));
    expect(rates.map(({ termInMonths, rate }) => [termInMonths, rate])).toEqual(
      [
        [null, 6.25],
        [12, 5.35],
        [18, 5.65],
        [24, 5.65],
        [36, 5.75],
      ]
    );
  });

  test.each([
    ["added term", "<tr><td>Fixed 5 years</td><td>6.15%</td></tr>", false],
    ["duplicate term", "<tr><td>Fixed 1 year</td><td>6.15%</td></tr>", true],
    ["unknown term", "<tr><td>Default interest</td><td>9%</td></tr>", true],
    ["missing rate", "<tr><td>Fixed 5 years</td><td></td></tr>", true],
    [
      "extra column",
      "<tr><td>Fixed 5 years</td><td>6.15%</td><td>unknown</td></tr>",
      true,
    ],
  ])(
    "WBS validates %s rather than ignoring additional rows",
    async (_label, row, rejects) => {
      const html = await readFile(
        new URL("fixtures/direct/wbs-home-loans.html", import.meta.url),
        "utf-8"
      );
      const input = html.replace("</tbody>", `${row}</tbody>`);
      const parse = () =>
        source("wbs-mortgage").parse(
          new Map([["https://wbs.net.nz/home-loans/", input]])
        );
      if (rejects) {
        expect(parse).toThrow();
      } else {
        expect(parse()).toHaveLength(6);
      }
    }
  );

  test("WBS rejects a truncated table even when it still contains valid rates", () => {
    const html =
      "<table><tr><th>Term</th> <th>Rate</th></tr><tr><td>Floating</td><td>6.25%</td></tr><tr><td>Fixed 1 year</td><td>5.35%</td></tr></table>";
    expect(() =>
      source("wbs-mortgage").parse(
        new Map([["https://wbs.net.nz/home-loans/", html]])
      )
    ).toThrow("missing a reviewed mortgage term");
  });

  test("ANZ matches published codes, including special rates with isfordisplay=0", () => {
    const rates = source("anz-mortgage").parse(pages);
    expect(
      rates.find(
        (rate) => rate.product === "Special" && rate.termInMonths === 12
      )?.rate
    ).toBe(4.99);
    expect(
      rates.find(
        (rate) => rate.product === "Standard" && rate.termInMonths === 12
      )?.rate
    ).toBe(5.59);
    expect(rates.some((rate) => rate.product.includes("Reno"))).toBe(false);
    expect(
      rates.some(
        (rate) => rate.product === "Special" && rate.termInMonths === 60
      )
    ).toBe(false);
    const modified = new Map(pages);
    const feed = "https://www.anz.co.nz/bin/anzconz/rates/?format=JSON";
    const rows = JSON.parse(modified.get(feed) ?? "[]");
    rows.find((row: { code: string }) => row.code === "HFRNZ1ILE").isactive =
      "0";
    modified.set(feed, JSON.stringify(rows));
    expect(() => source("anz-mortgage").parse(modified)).toThrow("inactive");
  });

  test("ANZ publishes current mortgages without the retired Reno page or code", async () => {
    const adapter = source("anz-mortgage");
    const feed = "https://www.anz.co.nz/bin/anzconz/rates/?format=JSON";
    const reno =
      "https://www.anz.co.nz/personal/home-loans-mortgages/loan-types/reno/";
    const rows: { code: string }[] = JSON.parse(pages.get(feed) ?? "[]");
    const requested: string[] = [];
    const result = await collectDirectDataset(
      "mortgage-rates",
      institutions.filter((institution) => institution.id === "anz"),
      [adapter],
      async (url) => {
        requested.push(url);
        if (url === feed) {
          return JSON.stringify(rows.filter((row) => row.code !== "HFRNZRL"));
        }
        return fixtureFetch(url);
      }
    );
    expect(requested).not.toContain(reno);
    expect(result.blockers).toEqual([]);
    expect(result.model).not.toBeNull();
    expect(result.sources[0]?.observations).toBe(15);
  });

  test("ANZ reads Account fee as the annual primary card fee", () => {
    const rates = source("anz-cards").parse(pages);
    expect(cardFee(rates, "Low Rate")).toBe(0);
    expect(cardFee(rates, "Airpoints Visa")).toBe(65);
    expect(cardFee(rates, "Airpoints Visa Platinum")).toBe(150);
    expect(cardFee(rates, "CashBack")).toBe(40);
    expect(cardFee(rates, "CashBack Platinum")).toBe(80);
  });

  test("ANZ still annualises the previous Primary card fee wording", () => {
    const modified = new Map(pages);
    const url = "https://www.anz.co.nz/rates-fees-agreements/credit-cards/";
    modified.set(
      url,
      (pages.get(url) ?? "")
        .replaceAll("Account&nbsp;fee", "Primary card fee")
        .replaceAll("Account fee", "Primary card fee")
    );
    const rates = source("anz-cards").parse(modified);
    expect(cardFee(rates, "Low Rate")).toBe(0);
    expect(cardFee(rates, "Airpoints Visa")).toBe(65);
    expect(cardFee(rates, "Airpoints Visa Platinum")).toBe(150);
    expect(cardFee(rates, "CashBack")).toBe(40);
    expect(cardFee(rates, "CashBack Platinum")).toBe(80);
  });

  test("Kiwibank resolves first-party placeholders and deduplicates responsive tables", () => {
    const rates = source("kiwibank-mortgage").parse(pages);
    expect(rates).toHaveLength(15);
    expect(
      rates.find(
        (rate) => rate.product === "Special" && rate.termInMonths === 12
      )?.rate
    ).toBe(5.15);
    expect(rates.find((rate) => rate.product === "Offset Mortgage")?.rate).toBe(
      6.25
    );
    const cards = source("kiwibank-cards").parse(pages);
    expect(cards.find((card) => card.product === "Platinum")).toMatchObject({
      primaryFeeNZD: 50,
      interestFreePeriodInMonths: 55,
      balanceTransferPeriod: "6 months",
      balanceTransferRate: 1.99,
    });
  });

  test("a disabled Kiwibank value is never published", () => {
    const modified = new Map(pages);
    const feed = source("kiwibank-mortgage").urls[1] ?? "";
    const json = JSON.parse(modified.get(feed) ?? "{}");
    json.results.find((row: { id: number }) => row.id === 563).enabled = false;
    modified.set(feed, JSON.stringify(json));
    expect(() => source("kiwibank-mortgage").parse(modified)).toThrow(
      "disabled"
    );
  });

  test("Co-operative Bank CMS personalLoans slot is a mortgage offer, not a personal loan", () => {
    const rates = source("cooperative-mortgage").parse(pages);
    expect(
      rates.find(
        (rate) =>
          rate.product === "First Home Buyer Special" &&
          rate.termInMonths === 12
      )?.rate
    ).toBe(5.09);
    expect(
      source("cooperative-personal-loan-rates").parse(pages)[0]
    ).toMatchObject({ rate: 9.95, rateMaximum: 17.75, rateType: "range" });
    expect(source("cooperative-cards").parse(pages)[0]).toMatchObject({
      primaryFeeNZD: 20,
      balanceTransferRate: 0,
      interestFreePeriodInMonths: 55,
    });
  });

  test("lending tables exclude deposit returns and default interest", () => {
    const sbs = source("sbs-mortgage").parse(pages);
    expect(sbs).toHaveLength(20);
    expect(
      sbs.find((rate) => rate.product === "Special" && rate.termInMonths === 12)
        ?.rate
    ).toBe(4.99);
    expect(sbs.some((rate) => rate.product.includes("Default"))).toBe(false);
    expect(
      sbs.find((rate) => rate.product === "Construction lending for FHB")
    ).toMatchObject({ rate: 3.79, termInMonths: null });
    expect(
      source("heartland-personal")
        .parse(pages)
        .find((rate) => rate.product === "YouChoose Overdraft")?.rate
    ).toBe(10);
    expect(
      source("nbs-mortgage")
        .parse(pages)
        .find(
          (rate) => rate.product === "Residential" && rate.termInMonths === 12
        )?.rate
    ).toBe(5.19);
  });

  test("SBS reads the original rate tables alongside generated mobile layouts", async () => {
    const html = await readFile(
      new URL("fixtures/direct/sbs-rendered-rates.html", import.meta.url),
      "utf-8"
    );
    const rates = source("sbs-mortgage").parse(
      new Map([["https://www.sbsbank.co.nz/rates", html]])
    );
    expect(rates).toHaveLength(20);
    expect(
      rates
        .filter((rate) => rate.product === "Special")
        .map(({ termInMonths, rate }) => [termInMonths, rate])
    ).toEqual([
      [6, 4.85],
      [12, 5.19],
      [18, 5.29],
      [24, 5.29],
      [36, 5.59],
      [48, 5.65],
      [60, 5.75],
    ]);
    expect(
      rates.find((rate) => rate.product === "First Home Combo")
    ).toMatchObject({ termInMonths: 12, rate: 4.69 });
    expect(
      rates.some((rate) => /Default|save|Investment/iu.test(rate.product))
    ).toBe(false);
  });

  test.each(["missing", "duplicate", "invalid"])(
    "SBS still rejects %s original tables when mobile layouts exist",
    async (failure) => {
      const html = await readFile(
        new URL("fixtures/direct/sbs-rendered-rates.html", import.meta.url),
        "utf-8"
      );
      const $ = load(html);
      const original = $("table.large-only").filter((_index, table) =>
        $(table).text().includes("First Home Loan Floating Rate")
      );
      if (failure === "missing") {
        original.remove();
      } else if (failure === "duplicate") {
        original.after(original.clone());
      } else {
        original
          .find("td")
          .filter((_index, cell) => $(cell).text().trim() === "5.19%")
          .text("unavailable");
      }
      expect(() =>
        source("sbs-mortgage").parse(
          new Map([["https://www.sbsbank.co.nz/rates", $.html()]])
        )
      ).toThrow();
    }
  );

  test("loan ranges retain their upper bound and security", () => {
    expect(source("toyota-personal-loan-rates").parse(pages)[0]).toMatchObject({
      rate: 12.95,
      rateMaximum: 19.95,
      rateType: "range",
    });
    expect(
      source("toyota-car-loan-rates")
        .parse(pages)
        .map((rate) => rate.product)
    ).toEqual([
      "Credit Contract",
      "Variable Rate Credit Contract",
      "Credit Contract Marine",
    ]);
    const rates = source("mtf-finance-personal-loan-rates").parse(pages);
    expect(rates.find((rate) => rate.plan === "Secured")).toMatchObject({
      rate: 10.3,
      rateMaximum: 22.3,
      rateType: "range",
    });
    expect(rates.find((rate) => rate.plan === "Unsecured")).toMatchObject({
      rate: 13.75,
      rateMaximum: 23.75,
    });
    expect(source("police-personal-loan-rates").parse(pages)[0]).toMatchObject({
      rate: 10.5,
      rateType: "from",
    });
  });
});

describe("strict percentages", () => {
  test.each([
    "",
    "—",
    "Call us",
    "5.99 to 12.99%",
    "$5.99",
    "5.99% plus 2%",
    "NaN",
    "Infinity",
    "101%",
    "-1%",
  ])("rejects %s", (value) => {
    expect(() => percentage(value)).toThrow();
  });
  test("accepts zero and represents ranges and from rates explicitly", () => {
    expect(percentage("0% p.a.")).toBe(0);
    expect(advertisedRate("9.90% - 19.90% p.a.")).toEqual({
      rate: 9.9,
      rateMaximum: 19.9,
      rateType: "range",
    });
    expect(advertisedRate("From 10.50% p.a.")).toEqual({
      rate: 10.5,
      rateType: "from",
    });
    expect(() => advertisedRate("19.90% - 9.90% p.a.")).toThrow("Inverted");
  });
});

describe("complete dataset publication", () => {
  test("a missing product needs a reviewed mapping, including products added after migration", async () => {
    const result = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [source("anz-mortgage")],
      fixtureFetch
    );
    if (!result.model || result.model.type !== "MortgageRates") {
      throw new Error("Expected mortgages");
    }
    const old = structuredClone(result.model);
    old.data[0]?.products.push({
      id: "product:anz:future-product",
      name: "Future product",
      rates: [],
    });
    let writes = 0;
    await expect(
      publishDirectDataset({
        collect: async () => result,
        load: async () => old,
        save: async () => {
          writes += 1;
          return true;
        },
        markChecked: async () => {
          writes += 1;
        },
        registry,
      })
    ).rejects.toThrow("without review");
    expect(writes).toBe(0);
  });

  test("batch publishes independent categories when another is incomplete or unreadable", async () => {
    const result = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [source("anz-mortgage")],
      fixtureFetch
    );
    let writes = 0;
    let reads = 0;
    const deps = {
      collect: async () => result,
      load: async () => {
        reads += 1;
        return null;
      },
      save: async () => {
        writes += 1;
        return true;
      },
      markChecked: async () => {
        writes += 1;
      },
      registry,
    };
    await expect(
      publishDirectBatch([
        deps,
        {
          ...deps,
          collect: async () => ({
            ...result,
            blockers: ["Missing source"],
            model: null,
            publishable: null,
          }),
        },
      ])
    ).rejects.toThrow("incomplete");
    expect(reads).toBe(1);
    expect(writes).toBe(1);
    await expect(
      publishDirectBatch([
        deps,
        {
          ...deps,
          load: async () => {
            throw new Error("D1 unavailable");
          },
        },
      ])
    ).rejects.toThrow("D1 unavailable");
    expect(writes).toBe(2);
  });

  test("strict D1 reads distinguish an empty database from errors and malformed results", async () => {
    const options = {
      target: { databaseName: "test", flags: ["--local"] },
      strict: true,
    };
    await expect(
      loadFromD1("mortgage-rates", MortgageRates, {
        ...options,
        run: () => '[{"success":true,"results":[]}]',
      })
    ).resolves.toBeNull();
    await Promise.all(
      [
        '{"success":false}',
        "[]",
        '[{"results":[{"data":null}]}]',
        '[{"results":[null]}]',
      ].map((response) =>
        expect(
          loadFromD1("mortgage-rates", MortgageRates, {
            ...options,
            run: () => response,
          })
        ).rejects.toThrow()
      )
    );
    await expect(
      loadFromD1("mortgage-rates", MortgageRates, {
        ...options,
        run: () => {
          throw new Error("Offline");
        },
      })
    ).rejects.toThrow("Offline");
  });

  test("pending institutions keep the run incomplete but do not block verified institutions", async () => {
    const result = await collectDirectDataset(
      "mortgage-rates",
      [
        ...institutions,
        {
          id: "unreviewed-lender",
          name: "Unreviewed lender",
          datasets: {
            "mortgage-rates": {
              status: "pending",
              reason: "Review required",
              legacyProducts: [],
            },
          },
        },
      ],
      directSources,
      fixtureFetch,
      captureDate,
      { observationClock: () => captureDate }
    );
    expect(result.sources.every((item) => item.status === "ok")).toBe(true);
    expect(result.preview?.data.length).toBeGreaterThan(0);
    expect(result.blockers.length).toBeGreaterThan(0);
    expect(result.model).toBeNull();
    let writes = 0;
    await expect(
      publishDirectDataset({
        collect: async () => result,
        load: async () => null,
        save: async () => {
          writes += 1;
          return true;
        },
        markChecked: async () => {
          writes += 1;
        },
        registry: institutions,
      })
    ).rejects.toThrow("partial publication saved");
    expect(writes).toBe(1);
  });

  test("an HTTP failure keeps the previous data and freshness timestamp untouched", async () => {
    const result = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [source("anz-mortgage")],
      async () => {
        throw new Error("HTTP 403");
      }
    );
    expect(result.model).toBeNull();
    expect(result.sources[0]?.status).toBe("failed");
    expect(result.blockers.join(" ")).toContain("HTTP 403");
  });

  test("publishes validated direct data while retaining an unreviewed institution", async () => {
    const result = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [source("anz-mortgage")],
      fixtureFetch
    );
    expect(result.model?.type).toBe("MortgageRates");
    expect(result.model?.data[0]?.id).toBe("institution:anz");
    let saved = 0;
    const deps = {
      collect: async () => result,
      load: async () => null,
      save: async () => {
        saved += 1;
        return true;
      },
      markChecked: async () => {},
      registry,
    };
    await expect(publishDirectDataset(deps)).resolves.toBe("saved");
    expect(saved).toBe(1);
    if (!result.model) {
      throw new Error("Expected a complete model");
    }
    const old = structuredClone(result.model);
    const [oldInstitution] = old.data;
    if (!oldInstitution) {
      throw new Error("Expected an institution");
    }
    oldInstitution.id = "institution:unexpected";
    await expect(
      publishDirectDataset({ ...deps, load: async () => old })
    ).rejects.toThrow("retained previous data");
    expect(saved).toBe(2);
    await expect(
      publishDirectDataset({ ...deps, load: async () => result.model })
    ).resolves.toBe("unchanged");
    expect(saved).toBe(2);
    await expect(
      publishDirectDataset({ ...deps, save: async () => false })
    ).rejects.toThrow("Failed to save");
    await expect(
      publishDirectDataset({
        ...deps,
        load: async () => result.model,
        markChecked: async () => {
          throw new Error("Check write failed");
        },
      })
    ).rejects.toThrow("Check write failed");
  });

  test("duplicate observations are rejected instead of overwriting IDs", async () => {
    const adapter = source("anz-mortgage");
    const result = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [
        {
          ...adapter,
          parse: (input) => {
            const rates = adapter.parse(input);
            return [...rates, ...rates];
          },
        },
      ],
      fixtureFetch
    );
    expect(result.model).toBeNull();
    expect(result.blockers.join(" ")).toContain("Duplicate");
  });

  test("a product ID collision blocks only the affected lender", async () => {
    const adapter = source("anz-mortgage");
    const result = await collectDirectDataset(
      "mortgage-rates",
      [...registry, ...institutions.filter((item) => item.id === "asb")],
      [
        {
          ...adapter,
          parse: () =>
            ["Home Loan", "Home-Loan"].map((product) => ({
              product,
              rate: 5,
              termInMonths: 12,
              sourceUrl: adapter.urls[0] ?? "",
            })),
        },
        source("asb-mortgage"),
      ],
      fixtureFetch
    );
    expect(result.blockers).toContainEqual(
      expect.stringContaining("anz: Duplicate product/rate identifiers")
    );
    expect(result.model).toBeNull();
    expect(result.publishable?.data.map((lender) => lender.id)).toEqual([
      "institution:asb",
    ]);
  });
});

describe("first-party fetch boundary", () => {
  test("retries a connection reset while reading the response body", async () => {
    let requests = 0;
    const fetchPage = createSourceFetcher(async () => {
      requests += 1;
      if (requests === 1) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(
                new TypeError("terminated", {
                  cause: Object.assign(new Error("socket closed"), {
                    code: "UND_ERR_SOCKET",
                  }),
                })
              );
            },
          })
        );
      }
      return new Response("verified disclosure");
    });
    expect(await fetchPage("https://bank.example/rates")).toBe(
      "verified disclosure"
    );
    expect(requests).toBe(2);
  });

  test("reports bounded network cause codes after exhausting retries", async () => {
    let requests = 0;
    const fetchPage = createSourceFetcher(async () => {
      requests += 1;
      throw new TypeError("fetch failed", {
        cause: new AggregateError(
          [
            Object.assign(new Error("sensitive connection details"), {
              code: "ETIMEDOUT",
            }),
            Object.assign(new Error("sensitive connection details"), {
              code: "ENETUNREACH",
            }),
          ],
          "Connection attempts failed"
        ),
      });
    });
    await expect(fetchPage("https://bank.example/rates")).rejects.toThrow(
      "fetch failed at https://bank.example/rates [ETIMEDOUT, ENETUNREACH]"
    );
    expect(requests).toBe(2);
  });

  test("shares a request within a run", async () => {
    let requests = 0;
    const fetchPage = createSourceFetcher(async () => {
      requests += 1;
      return new Response("rate data");
    });
    await Promise.all([
      fetchPage("https://bank.example/rates"),
      fetchPage("https://bank.example/rates"),
    ]);
    expect(requests).toBe(1);
  });

  test("rejects non-HTTPS sources and unapproved redirects", async () => {
    let requests = 0;
    const fetchPage = createSourceFetcher(async () => {
      requests += 1;
      return new Response(null, {
        status: 302,
        headers: { location: "https://other.example/rates" },
      });
    });
    await expect(fetchPage("http://bank.example/rates")).rejects.toThrow(
      "Not an allowed"
    );
    expect(requests).toBe(0);
    await expect(fetchPage("https://bank.example/rates")).rejects.toThrow(
      "Unapproved"
    );
    expect(requests).toBe(1);
  });
});

describe("rendered major-bank rate tables", () => {
  test("ASB reads the populated rate, not its embedded default or low-equity margins", () => {
    const rates = source("asb-mortgage").parse(pages);
    expect(rates).toHaveLength(11);
    expect(
      rates.find(
        (rate) => rate.product === "Standard" && rate.termInMonths === null
      )?.rate
    ).toBe(6.29);
    expect(
      rates.find((rate) => rate.product === "Better Homes Top Up")
    ).toMatchObject({ rate: 1, termInMonths: 36 });
  });

  test("BNZ maps named columns and rejects a reordered product header", () => {
    const rates = source("bnz-mortgage").parse(pages);
    expect(rates).toHaveLength(12);
    expect(rates.find((rate) => rate.product === "TotalMoney")?.rate).toBe(
      6.44
    );
    expect(
      rates.find(
        (rate) => rate.product === "Standard" && rate.termInMonths === null
      )?.rate
    ).toBe(6.34);
    const url = source("bnz-mortgage").urls[0] ?? "";
    const changed = new Map([
      ...pages,
      [
        url,
        (pages.get(url) ?? "").replaceAll("TotalMoney", "Unexpected column"),
      ],
    ]);
    expect(() => source("bnz-mortgage").parse(changed)).toThrow(
      "columns changed"
    );
  });

  test("BNZ collects the delivered rate table over HTTP and rejects incomplete data", async () => {
    const adapter = source("bnz-mortgage");
    const url = adapter.urls[0] ?? "";
    const fetchPage = async (request: string, browser?: BrowserReadiness) => {
      expect(request).toBe(url);
      expect(browser).toBeUndefined();
      return await fixtureFetch(request);
    };
    const result = await collectDirectDataset(
      "mortgage-rates",
      institutions.filter(({ id }) => id === "bnz"),
      [adapter],
      fetchPage
    );
    expect(result.blockers).toEqual([]);
    expect(result.sources).toMatchObject([
      { id: "bnz-mortgage", status: "ok", observations: 12 },
    ]);
    const html = pages.get(url) ?? "";
    for (const [before, after, error] of [
      ["18 months", "6 months", "duplicate BNZ mortgage term"],
      ["4.99%", "—", "Expected a published percentage"],
      ["<td>6.34%</td>", "", "Expected 5 rate rows"],
    ] as const) {
      expect(html).toContain(before);
      expect(() =>
        adapter.parse(new Map([[url, html.replace(before, after)]]))
      ).toThrow(error);
    }
  });

  test("Westpac excludes old floating rates in prose and preserves a genuine zero-interest offer", () => {
    const rates = source("westpac-mortgage").parse(pages);
    expect(rates).toHaveLength(11);
    expect(
      rates
        .filter((rate) => rate.product === "Choices Fixed")
        .map(({ termInMonths, rate }) => [termInMonths, rate])
    ).toEqual([
      [6, 4.89],
      [12, 4.99],
      [18, 5.19],
      [24, 5.35],
      [36, 5.49],
      [48, 5.55],
      [60, 5.59],
    ]);
    expect(rates.some((rate) => rate.product === "Special")).toBe(false);
    expect(
      rates.find((rate) => rate.product === "Choices Fixed")?.condition
    ).toContain("low equity margin");
    expect(
      rates.find(
        (rate) => rate.product === "Standard" && rate.termInMonths === null
      )?.rate
    ).toBe(6.39);
    expect(
      rates.find((rate) => rate.product === "Greater Choices")
    ).toMatchObject({ rate: 0, termInMonths: 60 });
    expect(rates.some((rate) => rate.rate === 6.14)).toBe(false);
  });

  test("Westpac refuses incomplete or duplicate fixed terms", () => {
    const adapter = source("westpac-mortgage");
    const url = adapter.urls[0] ?? "";
    const html = pages.get(url) ?? "";
    const $ = load(html);
    $("#choices-fixed tbody tr")
      .filter((_, row) => $(row).text().includes("18 months"))
      .remove();
    for (const changed of [$.html(), html.replace("18 months", "1 year")]) {
      expect(() =>
        adapter.parse(new Map([...pages, [url, changed]]))
      ).toThrow();
    }
  });

  test("NBS keeps the 5+4+4 rates and lender dates for each equity band", () => {
    const adapter = source("nbs-mortgage");
    const rates = adapter.parse(pages);
    expect(rates).toHaveLength(13);
    expect(
      rates
        .filter((rate) => rate.product === "Flexi Loan")
        .map((rate) => [rate.termInMonths, rate.rate])
    ).toEqual([[null, 7.74]]);
    expect(
      rates
        .filter((rate) => rate.termInMonths === 12)
        .map((rate) => [
          rate.product,
          rate.rate,
          rate.condition?.match(/current as of (?<date>[^;]+)/u)?.[1],
        ])
    ).toEqual([
      ["Residential", 5.19, "15 December 2026 per NBS"],
      ["Low equity (LVR >80% and <85%)", 5.49, "1 December 2026 per NBS"],
      ["Low equity (LVR >85% and <90%)", 5.94, "1 December 2026 per NBS"],
    ]);
    const url = adapter.urls[0] ?? "";
    const html = pages.get(url) ?? "";
    // NBS added the footnote marker on 15 December 2026; the earlier label is the same product.
    expect(
      adapter
        .parse(
          new Map([
            [
              url,
              html.replace("variable interest rate*", "variable interest rate"),
            ],
          ])
        )
        .filter((rate) => rate.product === "Flexi Loan")
    ).toHaveLength(1);
    expect(() =>
      adapter.parse(
        new Map([
          [
            url,
            html.replace(
              /greater than 85% and\s+less than 90%/u,
              "at least 85% and less than 90%"
            ),
          ],
        ])
      )
    ).toThrow("Expected one table");
  });

  test("reviewed lender changes replace obsolete current rows at publication", async () => {
    const adapters = [source("westpac-mortgage"), source("nbs-mortgage")];
    const lenders = institutions.filter(({ id }) =>
      adapters.some(({ institution }) => institution === id)
    );
    const result = await collectDirectDataset(
      "mortgage-rates",
      lenders,
      adapters,
      fixtureFetch
    );
    expect(result.blockers).toEqual([]);
    const live = result.model;
    if (live?.type !== "MortgageRates") {
      throw new Error("Missing mortgage candidate");
    }
    const old = {
      ...live,
      data: live.data.map((entry) => {
        const westpac = entry.id === "institution:westpac";
        const fixed = entry.products.find((product) =>
          westpac
            ? product.name === "Choices Fixed"
            : product.name.startsWith("Low equity")
        );
        if (!fixed) {
          throw new Error("Missing fixed-rate product");
        }
        return {
          ...entry,
          products: [
            ...entry.products,
            {
              ...fixed,
              id: `${fixed.id}-old`,
              name: westpac ? "Special" : "Low equity",
            },
          ],
        };
      }),
    };
    let didSave = false;
    await expect(
      publishDirectDataset({
        collect: async () => result,
        load: async () => old,
        markChecked: async () => {
          throw new Error("Expected a new snapshot");
        },
        registry: lenders,
        save: async (published, options) => {
          expect(options.complete).toBe(true);
          expect(published.data).toEqual(live.data);
          didSave = true;
          return true;
        },
      })
    ).resolves.toBe("saved");
    expect(didSave).toBe(true);
    expect(
      old.data.flatMap((entry) => entry.products.map(({ name }) => name))
    ).toContain("Special");
    expect(
      old.data.flatMap((entry) => entry.products.map(({ name }) => name))
    ).toContain("Low equity");
  });

  test("unpopulated browser cells fail extraction instead of producing a zero rate", () => {
    const adapter = source("asb-mortgage");
    const url = adapter.urls[0] ?? "";
    const changed = new Map([
      ...pages,
      [url, (pages.get(url) ?? "").replaceAll("4.79%", "%")],
    ]);
    expect(() => adapter.parse(changed)).toThrow("Expected one percentage");
  });
});

describe("TSB mortgage disclosure", () => {
  test("personal lending excludes default interest and preserves the existing-customer restriction", () => {
    const rates = source("tsb-personal").parse(pages);
    expect(rates).toHaveLength(2);
    expect(rates[0]).toMatchObject({ product: "Personal loan", rate: 12.95 });
    expect(rates[0]?.condition).toContain("Existing customers only");
    expect(rates[1]).toMatchObject({
      product: "Overdraft facilities",
      rate: 15.39,
    });
    const url = "https://www.tsb.co.nz/rates-fees-agreements/personal-loans";
    const changed = new Map([
      ...pages,
      [
        url,
        (pages.get(url) ?? "").replace(
          "Fixed interest rate",
          "Other interest rate"
        ),
      ],
    ]);
    expect(() => source("tsb-personal").parse(changed)).toThrow(
      "Expected one match"
    );
  });

  test("card disclosure keeps purchase rates, cash advances and annual fees distinct", () => {
    expect(source("tsb-cards").parse(pages)).toEqual([
      {
        product: "Low Rate",
        rate: 11.95,
        cashAdvanceRate: 11.95,
        primaryFeeNZD: 20,
        sourceUrl:
          "https://www.tsb.co.nz/rates-fees-agreements/credit-mastercard",
      },
      {
        product: "Platinum",
        rate: 20.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 90,
        sourceUrl:
          "https://www.tsb.co.nz/rates-fees-agreements/credit-mastercard",
      },
    ]);
    const url = source("tsb-cards").urls[0] ?? "";
    const changed = new Map([
      ...pages,
      [url, (pages.get(url) ?? "").replace("22.95% p.a.", "-")],
    ]);
    expect(() => source("tsb-cards").parse(changed)).toThrow(
      "Expected one percentage"
    );
  });

  test("keeps special and standard columns separate, including floating and revolving loans", () => {
    const rates = source("tsb-mortgage").parse(pages);
    expect(rates).toHaveLength(17);
    expect(
      rates.find(
        (rate) => rate.product === "Special" && rate.termInMonths === 12
      )?.rate
    ).toBe(5.19);
    expect(
      rates.find(
        (rate) => rate.product === "Standard" && rate.termInMonths === 12
      )?.rate
    ).toBe(5.99);
    expect(
      rates.find((rate) => rate.product === "Revolving Credit")
    ).toMatchObject({ rate: 6.39, termInMonths: null });
    expect(rates.every((rate) => rate.rate > 0)).toBe(true);
  });

  test("rejects missing rows and changed tier labels instead of accepting partial coverage", () => {
    const adapter = source("tsb-mortgage");
    const url = adapter.urls[0] ?? "";
    const html = pages.get(url) ?? "";
    const changed = new Map([
      ...pages,
      [url, html.replaceAll("Minimum 20% deposit", "Minimum 30% deposit")],
    ]);
    expect(() => adapter.parse(changed)).toThrow(
      "TSB mortgage columns changed"
    );
    const missing = new Map([
      ...pages,
      [url, html.replace(/<tr[^>]*>[\s\S]*?6 months[\s\S]*?<\/tr>/u, "")],
    ]);
    expect(() => adapter.parse(missing)).toThrow();
  });
});

describe("document and expanded-source safeguards", () => {
  test.each([
    "mortgage-rates",
    "personal-loan-rates",
    "car-loan-rates",
    "credit-card-rates",
  ] as const)("the reviewed %s catalogue is complete", async (dataset) => {
    const result = await collectDirectDataset(
      dataset,
      institutions,
      directSources,
      fixtureFetch,
      captureDate,
      { observationClock: () => captureDate }
    );
    expect(result.blockers).toEqual([]);
    expect(result.model).not.toBeNull();
  });

  test("Baroda consumer rates follow the published base plus margin, and India preserves its schedule date", () => {
    const adapter = source("baroda-car-loan-rates");
    expect(adapter.parse(pages)[0]?.rate).toBe(11.24);
    const url = adapter.urls[0] ?? "";
    const modified = new Map([
      ...pages,
      [url, (pages.get(url) ?? "").replaceAll("7.24%", "6.24%")],
    ]);
    expect(adapter.parse(modified)[0]?.rate).toBe(10.24);
    const india = source("bank-of-india-mortgage").parse(pages);
    expect(india).toHaveLength(5);
    expect(india[0]?.condition).toContain("01/03/2023");
    expect(india.some((rate) => rate.product.includes("Business"))).toBe(false);
  });

  test("newly discovered loans distinguish interest from deposit percentages and resolve the document base URL", () => {
    const ministry = source("christian-savings-mortgage").parse(pages);
    expect(ministry.map((rate) => [rate.termInMonths, rate.rate])).toEqual([
      [12, 4.8],
      [null, 5.45],
    ]);
    const gold = source("gold-band-personal-loan-rates");
    expect(gold.discover?.(pages)).toEqual([
      "https://goldbandfinance.nz/assets/files/schedule-of-interest_rates_standard-charges-gold-band-finance.pdf",
    ]);
    expect(gold.parse(pages)[0]).toMatchObject({
      rate: 6.99,
      rateMaximum: 25,
      rateType: "range",
    });
  });

  test("extracts a real first-party PDF and rejects a disguised HTML response", async () => {
    const pdf = await readFile(
      new URL("fixtures/direct/liberty-disclosure.pdf", import.meta.url)
    );
    const fetchPage = createSourceFetcher(
      async () =>
        new Response(pdf, { headers: { "content-type": "application/pdf" } })
    );
    const result = JSON.parse(
      await fetchPage("https://bank.example/current.pdf")
    );
    expect(result.type).toBe("pdf");
    expect(result.text).toContain("Prime");
    const invalid = createSourceFetcher(
      async () =>
        new Response("<html>Access denied</html>", {
          headers: { "content-type": "application/pdf" },
        })
    );
    await expect(invalid("https://bank.example/current.pdf")).rejects.toThrow(
      "Invalid or oversized PDF"
    );
  });

  test("discovered documents require approved origins before making a request", async () => {
    const requested: string[] = [];
    const adapter: DirectSource = {
      id: "test-document",
      institution: "anz",
      dataset: "mortgage-rates",
      urls: ["https://bank.example/rates"],
      discover: () => ["https://unapproved.example/rates.pdf"],
      discoveredBrowser: { selector: "td", minimumRates: 1 },
      parse: () => [
        {
          product: "Standard",
          rate: 5,
          sourceUrl: "https://unapproved.example/rates.pdf",
          termInMonths: 12,
        },
      ],
    };
    const fetchPage = async (url: string) => {
      requested.push(url);
      return "document";
    };
    const rejected = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [adapter],
      fetchPage
    );
    expect(rejected.model).toBeNull();
    expect(requested).toEqual(["https://bank.example/rates"]);
    const accepted = await collectDirectDataset(
      "mortgage-rates",
      registry,
      [{ ...adapter, documentOrigins: ["https://unapproved.example"] }],
      fetchPage
    );
    expect(accepted.blockers).toEqual([]);
    expect(accepted.sources[0]?.urls).toContain(
      "https://unapproved.example/rates.pdf"
    );
  });

  test("follows the currently linked disclosure instead of a pinned historical PDF", () => {
    const adapter = source("liberty-mortgage");
    const index = adapter.urls[0] ?? "";
    const original = adapter.discover?.(pages)[0] ?? "";
    const next = original.replace("/x/", "/updated/");
    const modified = new Map([
      ...pages,
      [index, (pages.get(index) ?? "").replaceAll(original, next)],
      [next, pages.get(original) ?? ""],
    ]);
    expect(adapter.discover?.(modified)).toEqual([next]);
    expect(
      adapter.parse(modified).every((rate) => rate.sourceUrl === next)
    ).toBe(true);
  });

  test("Bank of China renders the latest linked disclosure with the reviewed browser readiness", async () => {
    const adapter = source("bank-of-china-mortgage");
    const original = adapter.discover?.(pages)[0] ?? "";
    const index = adapter.urls[0] ?? "";
    const readiness = adapter.discoveredBrowser;
    if (!readiness || !("selector" in readiness)) {
      throw new Error("Bank of China must render its disclosure table");
    }
    const $ = load(pages.get(original) ?? "");
    const ratePattern = readiness.rateTextPattern;
    if (!ratePattern) {
      throw new Error("Expected a numeric cell pattern");
    }
    expect(
      $(readiness.selector)
        .toArray()
        .filter((cell) => ratePattern.test($(cell).text().trim())).length
    ).toBe(readiness.minimumRates);
    const next = original.replaceAll("20260820", "20260821");
    const modified = new Map([
      ...pages,
      [index, (pages.get(index) ?? "").replaceAll("20260820", "20260821")],
      [next, pages.get(original) ?? ""],
    ]);
    const requests: { url: string; readiness?: BrowserReadiness }[] = [];
    const result = await collectDirectDataset(
      "mortgage-rates",
      institutions.filter((institution) => institution.id === "bank-of-china"),
      [adapter],
      async (url, browserReadiness) => {
        requests.push({ url, readiness: browserReadiness });
        return modified.get(url) ?? "";
      }
    );
    expect(result.blockers).toEqual([]);
    expect(requests[1]).toEqual({
      url: next,
      readiness: adapter.discoveredBrowser,
    });
    expect(result.sources[0]?.urls).toContain(next);
    expect(result.sources[0]?.urls).not.toContain(original);
  });

  test("Bank of China keeps rates and conditions with their labelled products after rows move", () => {
    const adapter = source("bank-of-china-mortgage");
    const url = adapter.discover?.(pages)[0] ?? "";
    const $ = load(pages.get(url) ?? "");
    const standard = $("tr").has("th:contains('Standard Interest Rate')");
    const special = $("tr").has("th:contains('Special Interest Rate')");
    expect(standard).toHaveLength(1);
    expect(special).toHaveLength(1);
    standard.before(special);
    const rates = adapter.parse(new Map([...pages, [url, $.html()]]));
    expect(rates).toEqual(adapter.parse(pages));
    expect(rates.filter((rate) => rate.termInMonths === 12)).toMatchObject([
      {
        product: "Standard",
        rate: 5.68,
        condition:
          "Bank of China lending criteria, minimum loan amounts and fees apply.",
      },
      {
        product: "Special",
        rate: 4.68,
        condition:
          "Minimum 20% equity and $500,000 lending; subject to credit assessment.",
      },
    ]);
  });

  test.each([
    "Standard Interest Rate (% p.a.)",
    "",
    "New Special Interest Rate (% p.a.) *",
  ])(
    "Bank of China rejects a duplicate, missing or unknown product label %j",
    (label) => {
      const adapter = source("bank-of-china-mortgage");
      const url = adapter.discover?.(pages)[0] ?? "";
      const $ = load(pages.get(url) ?? "");
      const special = $("th:contains('Special Interest Rate')");
      expect(special).toHaveLength(1);
      special.text(label);
      expect(() =>
        adapter.parse(new Map([...pages, [url, $.html()]]))
      ).toThrow();
    }
  );

  test("PDF loan ranges retain both endpoints and do not turn fixed term ranges into floating loans", () => {
    expect(source("basecorp-mortgage").parse(pages)[0]).toMatchObject({
      rate: 7.5,
      rateMaximum: 9.5,
      rateType: "range",
      term: "By agreement",
    });
    expect(source("xceda-mortgage").parse(pages)[0]).toMatchObject({
      rate: 7.5,
      rateMaximum: 13.9,
      rateType: "range",
      term: "Fixed for 3–18 months",
    });
    expect(
      source("cfml-mortgage")
        .parse(pages)
        .find((rate) => rate.product === "321 Loan")?.rate
    ).toBe(7.2);
  });

  test("Resimac rejects changed product and term columns", () => {
    const adapter = source("resimac-mortgage");
    expect(adapter.parse(pages)).toHaveLength(68);
    const url = adapter.urls[0] ?? "";
    for (const label of [
      "Clear",
      "1 yr fixed",
      "Standard Prime Full Doc Rates.",
    ]) {
      const $ = load(pages.get(url) ?? "");
      const cell = $("h2, .table_row_layout > div")
        .filter((_, e) => $(e).text().trim() === label)
        .first();
      expect(cell.length).toBe(1);
      cell.text("Changed column");
      expect(() =>
        adapter.parse(new Map([...pages, [url, $.html()]]))
      ).toThrow();
    }
  });

  describe("Resimac December 2026 layout", () => {
    const adapter = source("resimac-mortgage");
    const url = adapter.urls[0] ?? "";
    const published = adapter.parse(pages);

    /** Edit the cells of each fixed-term row. */
    function withFixedRows(
      edit: (cells: string[], isHeader: boolean) => string[]
    ) {
      const $ = load(pages.get(url) ?? "");
      for (const element of $(
        ".table_row_layout, .resimac-library--table_row_layout"
      ).toArray()) {
        const row = $(element);
        const cells = row
          .children()
          .toArray()
          .map((cell) => $(cell).text().trim());
        if (cells.length === 7) {
          row.html(
            edit(cells, cells[1] === "Variable")
              .map((cell) => `<div>${cell}</div>`)
              .join("")
          );
        }
      }
      return new Map([...pages, [url, $.html()]]);
    }

    test("reads every fixed-term rate under its published header", () => {
      const terms = [null, 12, 24, 36, 48, 60];
      const table = Object.fromEntries(
        [
          "Prime Full Doc ≤80% LVR",
          "Prime Full Doc 80.01–90% LVR",
          "Prime Alt Doc ≤80% LVR",
          "Specialist Investment ≤65% LVR",
        ].map((product) => [
          product,
          terms.map(
            (term) =>
              published.find(
                (rate) => rate.product === product && rate.termInMonths === term
              )?.rate
          ),
        ])
      );
      expect(table).toEqual({
        "Prime Full Doc ≤80% LVR": [6.44, 4.99, 5.2, 5.35, 5.55, 5.7],
        "Prime Full Doc 80.01–90% LVR": [7.44, 6.15, 6.2, 6.35, 6.55, 6.7],
        "Prime Alt Doc ≤80% LVR": [7.19, 5.65, 5.7, 5.85, 6.05, 6.2],
        "Specialist Investment ≤65% LVR": [7.44, 5.75, 5.8, 5.95, 6.15, 6.3],
      });
    });

    test("reads the specialist tables and 24-month offers", () => {
      const rates = new Map(
        published.map((item) => [item.product, item.rate] as const)
      );
      for (const [product, rate] of [
        ["Specialist Full Doc Clear ≤ 60% LVR", 7.19],
        ["Specialist Full Doc Assist 85.01-90% LVR", 12.44],
        ["Specialist Alt Doc Clear ≤ 60% LVR", 7.69],
        ["Specialist Alt Doc Assist 85.01-90% LVR", 12.94],
        ["Specialist Clear Full Doc ≤80% LVR", 6.275],
        ["Specialist Clear Alt Doc ≤80% LVR", 6.75],
      ] as const) {
        expect(rates.get(product)).toBe(rate);
      }
    });

    test("an added term is published without moving other rates", () => {
      const rates = adapter.parse(
        withFixedRows((cells, isHeader) =>
          cells.toSpliced(2, 0, isHeader ? "6 months" : "4.44% p.a.")
        )
      );
      expect(rates.filter((rate) => rate.termInMonths !== 6)).toEqual(
        published
      );
      expect(
        rates.filter((rate) => rate.termInMonths === 6).map(({ rate }) => rate)
      ).toEqual([4.44, 4.44, 4.44, 4.44]);
    });

    test("a missing, repeated, unknown or misaligned column is rejected", () => {
      for (const edit of [
        (cells: string[]) => cells.slice(0, -1),
        (cells: string[], isHeader: boolean) =>
          isHeader ? cells.with(3, "1 yr fixed") : cells,
        (cells: string[], isHeader: boolean) =>
          isHeader ? cells.toSpliced(2, 0, "1 yr fixed") : cells,
        (cells: string[], isHeader: boolean) =>
          isHeader ? cells : cells.toSpliced(2, 0, "4.44% p.a."),
      ]) {
        expect(() => adapter.parse(withFixedRows(edit))).toThrow(
          "Resimac fixed term columns changed"
        );
      }
      expect(() =>
        adapter.parse(
          withFixedRows((cells, isHeader) =>
            isHeader ? cells.with(2, "Special") : cells
          )
        )
      ).toThrow("Unrecognised mortgage term: Special");
    });

    test("a blank or ambiguous rate is rejected", () => {
      for (const text of ["", "N/A", "5.15% - 5.25% p.a."]) {
        expect(() =>
          adapter.parse(
            withFixedRows((cells, isHeader) =>
              isHeader ? cells : cells.with(4, text)
            )
          )
        ).toThrow("Expected one percentage");
      }
    });
  });

  test("Lending Crowd only accepts personal tables with matching security grades", () => {
    const adapter = source("lending-crowd-personal");
    expect(adapter.parse(pages)).toHaveLength(45);
    const url = adapter.urls[0] ?? "";
    const modified = new Map([
      ...pages,
      [url, (pages.get(url) ?? "").replaceAll("A1-U", "A1-S")],
    ]);
    expect(() => adapter.parse(modified)).toThrow("credit grades");
  });

  test("Westpac card rates are matched by name even when the row order changes", () => {
    const adapter = source("westpac-cards");
    const url = adapter.urls[0] ?? "";
    const $ = load(pages.get(url) ?? "");
    const rows = $("tr")
      .toArray()
      .filter((row) => $(row).text().includes("%"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      $(row).parent().prepend(row);
    }
    expect(adapter.parse(new Map([...pages, [url, $.html()]]))).toEqual(
      adapter.parse(pages)
    );
  });

  test("Westpac Koru cards retain their purchase rates, cash rates and annual fees after the rename", async () => {
    const adapter = source("westpac-cards");
    const html = await readFile(
      new URL("fixtures/direct/westpac-koru-cards.html", import.meta.url),
      "utf-8"
    );
    const url = adapter.urls[0] ?? "";
    const parse = (input: string) => adapter.parse(new Map([[url, input]]));
    const collection = await collectDirectDataset(
      "credit-card-rates",
      institutions.filter((institution) => institution.id === "westpac"),
      [adapter],
      () => Promise.resolve(html)
    );
    expect(collection.blockers).toEqual([]);
    expect(collection.model).not.toBeNull();
    expect(parse(html)).toMatchObject([
      {
        product: "Fee Free",
        rate: 12.9,
        cashAdvanceRate: 19.95,
        primaryFeeNZD: 0,
      },
      {
        product: "Koru",
        rate: 20.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 70,
      },
      {
        product: "Koru Platinum",
        rate: 20.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 125,
      },
      {
        product: "Koru World",
        rate: 16.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 310,
      },
      {
        product: "Hotpoints",
        rate: 20.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 40,
      },
      {
        product: "Platinum Hotpoints",
        rate: 20.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 70,
      },
      {
        product: "Hotpoints World",
        rate: 16.95,
        cashAdvanceRate: 22.95,
        primaryFeeNZD: 285,
      },
    ]);

    const $ = load(html);
    const rows = $("tr").filter((_, row) =>
      $(row).text().includes("Westpac Koru Platinum Mastercard®")
    );
    expect(rows).toHaveLength(2);
    rows.first().remove();
    expect(() => parse($.html())).toThrow();
    const duplicate = load(html);
    const row = duplicate("tr")
      .filter((_, entry) =>
        duplicate(entry).text().includes("Westpac Koru Platinum Mastercard®")
      )
      .first();
    row.after(row.clone());
    expect(() => parse(duplicate.html())).toThrow();
    expect(() =>
      parse(html.replace('id="koru-platinum"', 'id="unknown-card"'))
    ).toThrow();
  });

  test("card eligibility and promotion conditions survive model construction", async () => {
    const adapter = source("amex-cards");
    const selected = institutions.filter(
      (institution) => institution.id === "amex"
    );
    const result = await collectDirectDataset(
      "credit-card-rates",
      selected,
      [adapter],
      fixtureFetch
    );
    expect(result.blockers).toEqual([]);
    expect(JSON.stringify(result.model)).toContain("first 6 months");
  });
});
